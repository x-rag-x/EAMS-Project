'use strict';

/**
 * EAMS Smart Board WebSocket & Infrastructure Service (Plan 2: Board Integration)
 * - Mounts /ws/board for classroom Smart Board kiosks & ESP32 devices
 * - Mounts /ws/monitor for admin real-time monitoring dashboard
 * - Manages cryptographic board auth, auto-IP detection, heartbeats, & telemetry
 * - Resolves live timetable context (period, class, subject, teacher, overrides)
 * - Dispatches remote commands (reload, identify, resync, ping)
 */

const { WebSocketServer, WebSocket } = require('ws');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const cfg = require('../config');
const M = require('../models');
const { logAction } = require('../utils/logAction');
const { resolveRoomCurrentContext } = require('../utils/timetableResolver');
const { getClientIp } = require('../utils/clientIp');
const { parseBoardSocketMessage, createSocketGuard } = require('../validation/socket.schema');

// Active socket collections
const activeBoardSockets = new Map(); // deviceId -> { ws, boardId, deviceId, roomId, ip, connectedAt, lastHeartbeat, telemetry }
const activeMonitors = new Set();      // Set<WebSocket>

// Rate limiting & connection capping maps
const ipConnections = new Map();       // ip -> count
const MAX_CONCURRENT_PER_IP = 10;
const deviceAttempts = new Map();      // deviceId -> [timestamps]
const MAX_DEVICE_ATTEMPTS_PER_MIN = 20;
const MAX_DEVICE_ATTEMPT_KEYS = 2000;

function checkDeviceRateLimit(deviceId) {
  if (!deviceId) return true;
  const now = Date.now();
  const windowStart = now - 60000;
  let timestamps = deviceAttempts.get(deviceId) || [];
  timestamps = timestamps.filter(t => t > windowStart);
  if (timestamps.length >= MAX_DEVICE_ATTEMPTS_PER_MIN) {
    deviceAttempts.set(deviceId, timestamps);
    return false;
  }
  timestamps.push(now);
  if (!deviceAttempts.has(deviceId) && deviceAttempts.size >= MAX_DEVICE_ATTEMPT_KEYS) {
    for (const [k, tsList] of deviceAttempts.entries()) {
      const fresh = tsList.filter(t => t > windowStart);
      if (fresh.length === 0) deviceAttempts.delete(k);
    }
    if (deviceAttempts.size >= MAX_DEVICE_ATTEMPT_KEYS) {
      const oldestKey = deviceAttempts.keys().next().value;
      if (oldestKey) deviceAttempts.delete(oldestKey);
    }
  }
  deviceAttempts.set(deviceId, timestamps);
  return true;
}

// In-memory single-use tickets for WebSocket connection (30s lifetime)
const boardWsTickets = new Map(); // ticketString -> { deviceId, boardId, expiresAt }

function issueWsTicket(deviceId, boardId) {
  const ticket = crypto.randomBytes(24).toString('hex');
  boardWsTickets.set(ticket, {
    deviceId: String(deviceId).toUpperCase(),
    boardId: String(boardId),
    expiresAt: Date.now() + 30000 // seconds
  });
  return { ticket, expiresIn: 30 };
}

function consumeWsTicket(ticket) {
  if (!ticket || typeof ticket !== 'string') return null;
  const record = boardWsTickets.get(ticket);
  if (!record) return null;
  boardWsTickets.delete(ticket); // Single use!
  if (Date.now() > record.expiresAt) {
    return null; // Expired
  }
  return record;
}

// Single-use jti store for short-lived Admin Monitor WS tickets (M2)
const usedMonitorJtis = new Map(); // jti -> expiresAtMs

function issueMonitorTicket(user = {}) {
  const jti = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
  return jwt.sign(
    {
      type: 'monitor',
      jti,
      userId: user._id ? String(user._id) : '',
      trackId: user.trackId || '',
      sessionId: user.sessionId || ''
    },
    cfg.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '60s' }
  );
}

function consumeMonitorJti(jti, expSec) {
  if (!jti || typeof jti !== 'string') return false;
  const now = Date.now();
  for (const [k, exp] of usedMonitorJtis.entries()) {
    if (exp <= now) usedMonitorJtis.delete(k);
  }
  if (usedMonitorJtis.has(jti)) return false;
  const expMs = Number(expSec) ? Number(expSec) * 1000 : now + 120000;
  usedMonitorJtis.set(jti, expMs);
  if (usedMonitorJtis.size > 5000) {
    const oldest = usedMonitorJtis.keys().next().value;
    if (oldest) usedMonitorJtis.delete(oldest);
  }
  return true;
}

let wssBoard = null;
let wssMonitor = null;
let staleSweeperInterval = null;

/**
 * Clean & normalize IP address from HTTP request / WebSocket
 */
function cleanIp(req) {
  return getClientIp(req);
}

function detectIpType(ip) {
  if (!ip) return 'IPv4';
  return ip.includes(':') ? 'IPv6' : 'IPv4';
}

/**
 * Broadcast event to all active admin monitoring sockets
 */
function broadcastToMonitors(event, payload) {
  if (!activeMonitors.size) return;
  const msg = JSON.stringify({
    event,
    type: event,
    ...payload,
    data: payload,
    timestamp: new Date().toISOString()
  });
  for (const client of activeMonitors) {
    if (client.readyState === WebSocket.OPEN) {
      try { client.send(msg); } catch (e) { /* ignore */ }
    }
  }
}

/**
 * Generate a cryptographically secure high-entropy API key for a board
 */
function generateBoardApiKey() {
  return String(crypto.randomInt(100000, 1000000));
}

/**
 * Resolve active timetable slot, room metadata, and bell status for a room
 */
async function resolveRoomTimetableContext(roomId, customTime = null) {
  // Use the new shared resolver (handles calendar holidays, overrides, week instances, published templates)
  return resolveRoomCurrentContext(roomId, customTime);
}

/**
 * Parse an incoming request URL safely using the WHATWG URL API.
 */
function parseRequestUrl(rawUrl) {
  try {
    return new URL(rawUrl || '/', 'http://localhost');
  } catch (_) {
    return null;
  }
}

/**
 * Handle incoming connection from a Smart Board kiosk / device
 */
async function handleBoardConnection(ws, req) {
  const parsedUrl = parseRequestUrl(req.url);
  const searchParams = parsedUrl ? parsedUrl.searchParams : new URLSearchParams();
  const ip = cleanIp(req);
  const ipType = detectIpType(ip);
  const userAgent = req.headers['user-agent'] || 'Muster-SmartBoard-Client';

  // Fix F15: Reject raw board API keys passed in URL query parameters
  if (searchParams.get('apiKey') || searchParams.get('key')) {
    ws.send(JSON.stringify({
      type: 'error',
      code: 'INSECURE_AUTH_METHOD',
      message: 'Passing board API keys in URLs is prohibited. Use one-time WebSocket ticket auth.'
    }));
    try {
      await logAction(
        'SYSTEM', 'Smart Board Gateway', 'system',
        'Board Connection Rejected - Insecure Key In URL',
        `Rejected connection from IP ${ip} because board API key was passed in URL query parameters`,
        'security', 'warn', ip, 'WS_BOARD',
        { ip, userAgent }
      );
    } catch (e) { /* ignore */ }
    ws.close(4003, 'API key in URL prohibited');
    return;
  }

  const ticket = (searchParams.get('ticket') || '').trim();
  let ticketRecord = null;
  if (ticket) {
    ticketRecord = consumeWsTicket(ticket);
    if (!ticketRecord) {
      ws.send(JSON.stringify({
        type: 'error',
        code: 'INVALID_OR_EXPIRED_TICKET',
        message: 'WebSocket authentication ticket is invalid or expired.'
      }));
      try {
        await logAction(
          'SYSTEM', 'Smart Board Gateway', 'system',
          'Board Connection Rejected - Invalid Ticket',
          `Rejected connection from IP ${ip} (invalid or expired ticket)`,
          'security', 'warn', ip, 'WS_BOARD',
          { ip, userAgent }
        );
      } catch (e) { /* ignore */ }
      ws.close(4001, 'Invalid or expired ticket');
      return;
    }
  }

  let authenticatedBoard = null;
  const rawDeviceId = (ticketRecord ? ticketRecord.deviceId : (searchParams.get('device') || searchParams.get('deviceId') || '')).trim().toUpperCase();
  const token = (searchParams.get('token') || '').trim();

  // Require deviceId parameter
  if (!rawDeviceId) {
    ws.send(JSON.stringify({
      type: 'error',
      code: 'DEVICE_ID_REQUIRED',
      message: 'Device ID is required for board connection.'
    }));
    try {
      await logAction(
        'SYSTEM', 'Smart Board Gateway', 'system',
        'Board Connection Rejected - Missing Device ID',
        `Rejected connection from IP ${ip} (no deviceId provided)`,
        'security', 'warn', ip, 'WS_BOARD',
        { ip, userAgent }
      );
    } catch (e) { /* ignore */ }
    ws.close(4003, 'Device ID required');
    return;
  }

  // Rate-limit device connection attempts
  if (!checkDeviceRateLimit(rawDeviceId)) {
    ws.send(JSON.stringify({
      type: 'error',
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'Too many connection attempts for this device. Please wait.'
    }));
    ws.close(4029, 'Rate limit exceeded');
    return;
  }

  // Try JWT verification if token provided (board token flow)
  let tokenValid = false;
  if (token) {
    try {
      const decoded = jwt.verify(token, cfg.BOARD_JWT_SECRET, { algorithms: ['HS256'] });
      if (decoded && decoded.deviceId === rawDeviceId && decoded.aud === 'board') {
        tokenValid = true;
      }
    } catch (err) {
      // token expired or invalid
    }
  }

  // Lookup board in DB by deviceId
  authenticatedBoard = await M.SmartBoard.findOne({ deviceId: rawDeviceId });

  // Reject unregistered or unauthorized boards
  if (!authenticatedBoard) {
    ws.send(JSON.stringify({
      type: 'error',
      code: 'UNREGISTERED_DEVICE',
      message: 'Unregistered smart board device.'
    }));
    try {
      await logAction(
        'SYSTEM', 'Smart Board Gateway', 'system',
        'Unauthorized Board Connection Attempt',
        `Rejected connection from IP ${ip} (Device ID: "${rawDeviceId}")`,
        'security', 'warn', ip, 'WS_BOARD',
        { deviceId: rawDeviceId, ip, userAgent }
      );
    } catch (e) { /* ignore */ }
    ws.close(4003, 'Unregistered device');
    return;
  }

  // Check board status
  if (authenticatedBoard.status !== 'Active') {
    ws.send(JSON.stringify({
      type: 'error',
      code: 'BOARD_INACTIVE',
      message: `Smart board is currently ${authenticatedBoard.status}. Contact administrator.`
    }));
    try {
      await logAction(
        'SYSTEM', 'Smart Board Gateway', 'system',
        'Board Connection Rejected - Inactive Status',
        `Board "${authenticatedBoard.boardName}" (${rawDeviceId}) rejected: status ${authenticatedBoard.status}`,
        'security', 'warn', ip, 'WS_BOARD',
        { deviceId: rawDeviceId, status: authenticatedBoard.status, ip }
      );
    } catch (e) { /* ignore */ }
    ws.close(4003, `Board status: ${authenticatedBoard.status}`);
    return;
  }

  // Require valid authentication: either ticketRecord OR valid board token
  if (!ticketRecord && !tokenValid) {
    ws.send(JSON.stringify({
      type: 'error',
      code: 'INVALID_CREDENTIALS',
      message: 'Authentication required via one-time ticket or valid board token.'
    }));
    try {
      await logAction(
        'SYSTEM', 'Smart Board Gateway', 'system',
        'Board Connection Rejected - Invalid Credentials',
        `Board "${authenticatedBoard.boardName}" (${rawDeviceId}) rejected: unauthenticated`,
        'security', 'warn', ip, 'WS_BOARD',
        { deviceId: rawDeviceId, ip }
      );
    } catch (e) { /* ignore */ }
    ws.close(4001, 'Authentication required');
    return;
  }

  const deviceId = authenticatedBoard?.deviceId;
  if (!deviceId) {
    ws.close(4001, 'Board deviceId is missing');
    return;
  }

  // Check if board already has an active socket; disconnect previous if replacing
  if (activeBoardSockets.has(deviceId)) {
    const existing = activeBoardSockets.get(deviceId);
    try {
      existing.ws.close(4000, 'Replaced by new connection session');
    } catch (e) { /* ignore */ }
  }

  // Update Board IP metadata & connection status
  const now = new Date();
  const previousIp = authenticatedBoard.currentIp;
  const ipChanged = previousIp && previousIp !== ip;

  authenticatedBoard.connectionStatus = 'Connected';
  authenticatedBoard.networkStatus = 'online';
  authenticatedBoard.currentIp = ip;
  authenticatedBoard.ipType = ipType;
  authenticatedBoard.lastConnectedAt = now;
  authenticatedBoard.lastSeenAt = now;
  authenticatedBoard.lastHeartbeatAt = now;

  if (ipChanged || !authenticatedBoard.ipHistory.length) {
    authenticatedBoard.ipHistory.unshift({
      ip,
      ipType,
      detectedAt: now,
      userAgent
    });
    // Keep max 20 historical IP entries
    if (authenticatedBoard.ipHistory.length > 20) {
      authenticatedBoard.ipHistory = authenticatedBoard.ipHistory.slice(0, 20);
    }
  }

  await authenticatedBoard.save();

  // Audit Connection
  try {
    await logAction(
      'SYSTEM', 'Smart Board Gateway', 'system',
      'Smart Board Connected',
      `Board "${authenticatedBoard.boardName}" (${deviceId}) connected from IP ${ip}${ipChanged ? ` (IP changed from ${previousIp})` : ''}`,
      'system', 'info', ip, 'WS_BOARD',
      { deviceId, ip, boardName: authenticatedBoard.boardName, roomId: authenticatedBoard.roomId }
    );
  } catch (e) { /* ignore */ }

  // Resolve board department metadata for scoped Smart Board broadcasts
  let boardDeptId = null;
  let boardDeptCode = '';
  let boardDeptName = '';
  try {
    if (authenticatedBoard.roomId && (mongoose.connection.readyState === 1 || Object.prototype.hasOwnProperty.call(M.Room, 'findById'))) {
      const roomDoc = await M.Room.findById(authenticatedBoard.roomId).select('deptId deptName').lean();
      if (roomDoc?.deptId) {
        boardDeptId = String(roomDoc.deptId);
        boardDeptName = roomDoc.deptName || '';
        const deptDoc = await M.Department.findById(roomDoc.deptId).select('code threeLetterCode name').lean();
        boardDeptCode = String(deptDoc?.code || deptDoc?.threeLetterCode || '').trim().toUpperCase();
        if (!boardDeptName && deptDoc?.name) boardDeptName = deptDoc.name;
      }
    }
  } catch (_) {}

  // Store in active connections
  const sessionEntry = {
    ws,
    boardId: authenticatedBoard._id,
    deviceId,
    boardName: authenticatedBoard.boardName,
    roomId: authenticatedBoard.roomId,
    deptId: boardDeptId,
    deptCode: boardDeptCode,
    deptName: boardDeptName,
    ip,
    ipType,
    userAgent,
    connectedAt: now,
    lastHeartbeat: Date.now(),
    telemetry: authenticatedBoard.telemetry || {}
  };
  activeBoardSockets.set(deviceId, sessionEntry);

  // Notify Admin Monitors
  broadcastToMonitors('board:connected', {
    deviceId,
    boardId: authenticatedBoard._id,
    boardName: authenticatedBoard.boardName,
    roomId: authenticatedBoard.roomId,
    ip,
    ipType,
    connectedAt: now.toISOString()
  });

  // Resolve initial Timetable Context
  const context = await resolveRoomTimetableContext(authenticatedBoard.roomId);

  // Send init acknowledgment to board
  ws.send(JSON.stringify({
    type: 'init_ack',
    activeBroadcast: getActiveBoardBroadcast(authenticatedBoard.roomId ? String(authenticatedBoard.roomId._id || authenticatedBoard.roomId) : null),
    deviceId,
    boardName: authenticatedBoard.boardName,
    status: 'Connected',
    ip,
    ipType,
    serverTime: now.toISOString(),
    context,
    roomContext: context
  }));

  // Check active or upcoming (30 min prior) timetable maintenance window (PUB-23)
  try {
    const maintenanceWindowService = require('./maintenanceWindow.service');
    maintenanceWindowService.getCachedActiveMaintenanceWindow().then(async (activeWindow) => {
      if (activeWindow && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          type: 'maintenance',
          active: true,
          message: 'Timetable push deployment is in progress. The classroom display will resume automatically once complete.',
          windowTrackId: activeWindow.trackId,
          endTime: activeWindow.endTime
        }));
      } else if (ws.readyState === WebSocket.OPEN && (mongoose.connection.readyState === 1 || Object.prototype.hasOwnProperty.call(M.MaintenanceWindow, 'findOne'))) {
        const curTime = new Date();
        const horizon = new Date(curTime.getTime() + 30 * 60 * 1000);
        const upcomingWin = await M.MaintenanceWindow.findOne({
          status: 'scheduled',
          startTime: { $gt: curTime, $lte: horizon },
          endTime: { $gt: curTime }
        }).sort({ startTime: 1 }).lean().catch(() => null);
        if (upcomingWin && ws.readyState === WebSocket.OPEN) {
          const hhmm = new Date(upcomingWin.startTime).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true });
          ws.send(JSON.stringify({
            type: 'broadcast',
            active: true,
            category: 'announcement',
            emergency: false,
            statusTier: 'imp',
            label: 'Maintenance Scheduled',
            message: `Timetable maintenance ahead, scheduled at ${hhmm}. Display may briefly pause during deployment.`,
            endsAt: upcomingWin.endTime,
            senderName: 'Timetable Coordinator',
            senderRole: 'coordinator'
          }));
        }
      }
    }).catch(() => {});
  } catch (_) {}

  // Handle incoming messages from Board
  const socketGuard = createSocketGuard({ maxPerSec: 20, maxInvalid: 10 });
  ws.on('message', async (data) => {
    try {
      if (!socketGuard.checkRate(ws)) return;
      const parsed = parseBoardSocketMessage(data);
      if (!parsed.ok) {
        socketGuard.recordInvalid(ws);
        return;
      }
      const msg = parsed.data;
      sessionEntry.lastHeartbeat = Date.now();

      if (msg.type === 'heartbeat') {
        const tel = msg.telemetry || {};
        sessionEntry.telemetry = { ...sessionEntry.telemetry, ...tel };

        // Respond with heartbeat ACK
        ws.send(JSON.stringify({
          type: 'heartbeat_ack',
          timestamp: Date.now(),
          ping: msg.ping || null
        }));

        // Throttled update to database (every 60s)
        if (Date.now() - (sessionEntry._lastDbSync || 0) > 60000) {
          sessionEntry._lastDbSync = Date.now();
          M.SmartBoard.updateOne(
            { deviceId },
            { $set: { lastSeenAt: new Date(), lastHeartbeatAt: new Date(), telemetry: sessionEntry.telemetry } }
          ).exec().catch(() => {});
        }

        // Broadcast telemetry to admin monitor
        broadcastToMonitors('board:heartbeat', {
          deviceId,
          lastSeenAt: new Date().toISOString(),
          telemetry: sessionEntry.telemetry
        });
      }

      if (msg.type === 'request_context') {
        const freshBoard = await M.SmartBoard.findById(authenticatedBoard._id).select('roomId status').lean().catch(() => null);
        const currentRoomId = freshBoard ? freshBoard.roomId : sessionEntry.roomId;
        sessionEntry.roomId = currentRoomId || null;
        if (!currentRoomId) {
          ws.send(JSON.stringify({
            type: 'board_unlinked',
            deviceId,
            unlinked: true
          }));
        } else {
          const freshContext = await resolveRoomTimetableContext(currentRoomId);
          ws.send(JSON.stringify({
            type: 'context_update',
            context: freshContext
          }));
        }
      }

      if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', clientTime: msg.time, serverTime: Date.now() }));
      }
    } catch (err) {
      console.error('Error parsing board WS message:', err);
    }
  });

  // Handle Socket Closure (only mark offline if this ws is still the active socket for deviceId)
  ws.on('close', async (code, reason) => {
    const currentEntry = activeBoardSockets.get(deviceId);
    if (currentEntry && currentEntry.ws !== ws) {
      return;
    }
    activeBoardSockets.delete(deviceId);
    const closeTime = new Date();

    try {
      await M.SmartBoard.updateOne(
        { deviceId },
        { $set: { connectionStatus: 'Disconnected', networkStatus: 'offline', lastSeenAt: closeTime } }
      );
      await logAction(
        'SYSTEM', 'Smart Board Gateway', 'system',
        'Smart Board Disconnected',
        `Board "${authenticatedBoard.boardName}" (${deviceId}) disconnected (Code: ${code}, Reason: ${reason || 'Normal'})`,
        'system', 'info', ip, 'WS_BOARD',
        { deviceId, code, reason: reason ? reason.toString() : '' }
      );
    } catch (e) { /* ignore */ }

    broadcastToMonitors('board:disconnected', {
      deviceId,
      disconnectedAt: closeTime.toISOString(),
      code,
      reason: reason ? reason.toString() : ''
    });
  });

  ws.on('error', (err) => {
    console.error(`WebSocket error on board ${deviceId}:`, err.message);
  });
}

/**
 * Handle incoming connection from an Admin Monitor dashboard
 */
async function handleMonitorConnection(ws, req) {
  const parsedUrl = parseRequestUrl(req.url);
  const ticket = parsedUrl ? parsedUrl.searchParams.get('ticket') : null;

  if (!ticket) {
    ws.close(4001, 'Monitor ticket required');
    return;
  }

  try {
    const decoded = jwt.verify(ticket, cfg.JWT_SECRET, { algorithms: ['HS256'] });
    if (decoded.type !== 'monitor' || !decoded.jti || !decoded.userId) {
      ws.close(4001, 'Invalid monitor ticket claims');
      return;
    }
    if (!consumeMonitorJti(decoded.jti, decoded.exp)) {
      ws.close(4001, 'Monitor ticket already used');
      return;
    }
    if (decoded.sessionId && M.LoginSession && mongoose.connection?.readyState === 1) {
      const sess = await M.LoginSession.findOne({ sessionId: decoded.sessionId, active: true }).select('_id').lean().catch(() => null);
      if (!sess) {
        ws.close(4001, 'Monitor session revoked');
        return;
      }
    }
    ws._monitorSessionId = decoded.sessionId || null;
  } catch (err) {
    ws.close(4001, 'Invalid or expired monitor ticket');
    return;
  }

  const ip = cleanIp(req);
  activeMonitors.add(ws);

  // Send current active board states
  const liveBoards = [];
  activeBoardSockets.forEach((entry, dId) => {
    liveBoards.push({
      deviceId: dId,
      boardId: entry.boardId,
      boardName: entry.boardName,
      roomId: entry.roomId,
      ip: entry.ip,
      ipType: entry.ipType,
      connectedAt: entry.connectedAt,
      lastHeartbeat: new Date(entry.lastHeartbeat).toISOString(),
      telemetry: entry.telemetry
    });
  });

  ws.send(JSON.stringify({
    event: 'monitor:init',
    liveBoards,
    activeCount: liveBoards.length,
    timestamp: new Date().toISOString()
  }));

  ws.on('close', () => {
    activeMonitors.delete(ws);
  });

  ws.on('error', () => {
    activeMonitors.delete(ws);
  });
}

/**
 * Sweeper running every 10 seconds to detect stale board sockets
 */
function startStaleSweeper() {
  if (staleSweeperInterval) clearInterval(staleSweeperInterval);
  staleSweeperInterval = setInterval(async () => {
    const now = Date.now();
    const timeoutMs = 45000; // without heartbeat = disconnected

    // Clean expired WebSocket tickets (30s lifetime)
    for (const [t, data] of boardWsTickets.entries()) {
      if (now > data.expiresAt) boardWsTickets.delete(t);
    }

    // Disconnect open /ws/monitor sockets whose backing LoginSession was logged out / revoked
    if (activeMonitors.size > 0 && M.LoginSession && mongoose.connection?.readyState === 1) {
      const monitorSids = [];
      for (const mws of activeMonitors) {
        if (mws._monitorSessionId) monitorSids.push(mws._monitorSessionId);
      }
      if (monitorSids.length > 0) {
        try {
          const live = await M.LoginSession.find({ sessionId: { $in: monitorSids }, active: true }).select('sessionId').lean();
          const liveSet = new Set(live.map(s => s.sessionId));
          for (const mws of activeMonitors) {
            if (mws._monitorSessionId && !liveSet.has(mws._monitorSessionId)) {
              try { mws.close(4001, 'Monitor session revoked'); } catch (_) {}
              activeMonitors.delete(mws);
            }
          }
        } catch (_) {}
      }
    }

    for (const [deviceId, session] of activeBoardSockets.entries()) {
      if (now - session.lastHeartbeat > timeoutMs) {
        console.log(`Smart board ${deviceId} heartbeat timed out (>45s). Marking Disconnected.`);
        try {
          session.ws.close(4008, 'Heartbeat timeout');
        } catch (e) { /* ignore */ }
        activeBoardSockets.delete(deviceId);

        if (mongoose.connection && mongoose.connection.readyState === 1) {
          try {
            await M.SmartBoard.updateOne(
              { deviceId },
              { $set: { connectionStatus: 'Disconnected', networkStatus: 'offline', lastSeenAt: new Date() } }
            );
          } catch (e) { /* ignore */ }
        }

        broadcastToMonitors('board:disconnected', {
          deviceId,
          disconnectedAt: new Date().toISOString(),
          reason: 'Heartbeat timeout'
        });
      }
    }
  }, 10000);
}

/**
 * Dispatch remote command to a connected board
 * For 'ping' command, waits for pong response up to 5s to measure latency
 */
async function sendCommandToBoard(deviceId, command, payload = {}) {
  const session = activeBoardSockets.get(deviceId);
  if (!session || session.ws.readyState !== WebSocket.OPEN) {
    return { success: false, reason: 'Board is currently offline or unreachable.' };
  }

  // For ping command, wait for pong response
  if (command === 'ping') {
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        session.ws.removeListener('message', pongHandler);
        resolve({ success: false, reason: 'Board did not respond to ping within 5 seconds.', latencyMs: null });
      }, 5000);

      const startTime = Date.now();

      function pongHandler(data) {
        try {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'pong') {
            clearTimeout(timeout);
            session.ws.removeListener('message', pongHandler);
            const latencyMs = Date.now() - startTime;
            resolve({ success: true, command: 'ping', deviceId, latencyMs });
          }
        } catch (e) { /* ignore */ }
      }

      session.ws.on('message', pongHandler);

      const message = JSON.stringify({
        type: 'command',
        command,
        payload,
        dispatchedAt: new Date().toISOString()
      });
      session.ws.send(message);
    });
  }

  // For other commands, send and return immediately
  const message = JSON.stringify({
    type: 'command',
    command,
    payload,
    dispatchedAt: new Date().toISOString()
  });

  session.ws.send(message);

  broadcastToMonitors('board:command_dispatched', {
    deviceId,
    command,
    dispatchedAt: new Date().toISOString()
  });

  return { success: true, command, deviceId };
}

/**
 * Public function to push refreshed timetable context to a specific board or all boards in a room
 */
async function pushContextToRoomBoards(roomId) {
  if (!roomId) return;
  const context = await resolveRoomTimetableContext(roomId);
  const boardsInRoom = await M.SmartBoard.find({ roomId, status: { $ne: 'Inactive' } }).lean().catch(() => []);
  const roomBoardDeviceIds = new Set((boardsInRoom || []).map(b => String(b.deviceId).toUpperCase()));

  let roomDeptId = null;
  let roomDeptCode = '';
  try {
    if (mongoose.connection.readyState === 1 || Object.prototype.hasOwnProperty.call(M.Room, 'findById')) {
      const rDoc = await M.Room.findById(roomId).select('deptId').lean();
      if (rDoc?.deptId) {
        roomDeptId = String(rDoc.deptId);
        const dDoc = await M.Department.findById(rDoc.deptId).select('code threeLetterCode').lean();
        roomDeptCode = String(dDoc?.code || dDoc?.threeLetterCode || '').trim().toUpperCase();
      }
    }
  } catch (_) {}

  for (const [deviceId, session] of activeBoardSockets.entries()) {
    const devUpper = String(deviceId).toUpperCase();
    if (roomBoardDeviceIds.has(devUpper)) {
      if (session.ws.readyState === WebSocket.OPEN) {
        session.roomId = roomId;
        session.deptId = roomDeptId;
        session.deptCode = roomDeptCode;
        session.ws.send(JSON.stringify({
          type: 'context_update',
          context
        }));
      }
    } else if (session.roomId && String(session.roomId) === String(roomId)) {
      session.roomId = null;
      session.deptId = null;
      session.deptCode = '';
    }
  }
}

/**
 * Push a lightweight single-student attendance mark to online boards in a room (zero DB queries).
 */
function pushAttendanceMarkToRoomBoards(roomId, markPayload) {
  if (!roomId || !markPayload) return 0;
  const targetRoomStr = String(roomId);
  const msg = JSON.stringify({
    type: 'attendance_mark',
    mark: markPayload
  });
  let sent = 0;
  for (const [, session] of activeBoardSockets.entries()) {
    if (session && session.roomId && String(session.roomId) === targetRoomStr && session.ws && session.ws.readyState === WebSocket.OPEN) {
      try {
        session.ws.send(msg);
        sent++;
      } catch (_) {}
    }
  }
  return sent;
}

/**
 * Notify an active board socket & monitors that it was unlinked from its room
 */
function notifyBoardUnlinked(deviceId, oldRoomId = null) {
  if (!deviceId) return;
  const devUpper = String(deviceId).trim().toUpperCase();
  const session = activeBoardSockets.get(devUpper);
  if (session) {
    session.roomId = null;
    if (session.ws && session.ws.readyState === WebSocket.OPEN) {
      try {
        session.ws.send(JSON.stringify({
          type: 'board_unlinked',
          deviceId: devUpper,
          oldRoomId: oldRoomId ? String(oldRoomId) : null
        }));
      } catch (e) { /* ignore */ }
    }
  }
  broadcastToMonitors('board:unlinked', {
    deviceId: devUpper,
    oldRoomId: oldRoomId ? String(oldRoomId) : null
  });
}

/**
 * Disconnect an active board socket & notify monitors when a board is deregistered/deleted
 */
function notifyBoardDeleted(deviceId, oldRoomId = null) {
  if (!deviceId) return;
  const devUpper = String(deviceId).trim().toUpperCase();
  const session = activeBoardSockets.get(devUpper);
  if (session) {
    activeBoardSockets.delete(devUpper);
    if (session.ws) {
      try {
        if (session.ws.readyState === WebSocket.OPEN) {
          session.ws.send(JSON.stringify({
            type: 'board_deleted',
            deviceId: devUpper,
            message: 'Smart board was deregistered by an administrator.'
          }));
        }
        session.ws.close(4003, 'Board deregistered');
      } catch (e) { /* ignore */ }
    }
  }
  broadcastToMonitors('board:deleted', {
    deviceId: devUpper,
    oldRoomId: oldRoomId ? String(oldRoomId) : null
  });
}

/**
 * Initialize WebSocket service attaching to Node HTTP Server
 */
function handleBoardUpgrade(req, socket, head) {
  const parsedUrl = parseRequestUrl(req.url);
  const pathname = parsedUrl ? parsedUrl.pathname : '';

  if (pathname !== '/ws/board' && pathname !== '/ws/monitor') {
    return;
  }

  // Enforce IP-level connection ceiling to prevent socket exhaustion DoS
  const clientIp = cleanIp(req);
  const activeIpCount = ipConnections.get(clientIp) || 0;
  if (activeIpCount >= MAX_CONCURRENT_PER_IP) {
    socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }

  ipConnections.set(clientIp, activeIpCount + 1);
  socket.on('close', () => {
    const cur = ipConnections.get(clientIp) || 1;
    if (cur <= 1) ipConnections.delete(clientIp);
    else ipConnections.set(clientIp, cur - 1);
  });

  if (pathname === '/ws/board') {
    wssBoard.handleUpgrade(req, socket, head, (ws) => {
      wssBoard.emit('connection', ws, req);
    });
  } else if (pathname === '/ws/monitor') {
    wssMonitor.handleUpgrade(req, socket, head, (ws) => {
      wssMonitor.emit('connection', ws, req);
    });
  }
}

function initBoardSocket(httpServer, opts = {}) {
  const MAX_PAYLOAD_BYTES = 64 * 1024; // KiB ceiling to prevent memory exhaustion DoS
  wssBoard = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });
  wssMonitor = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });

  if (opts.attachUpgrade !== false && httpServer) {
    httpServer.on('upgrade', (req, socket, head) => {
      handleBoardUpgrade(req, socket, head);
    });
  }

  wssBoard.on('connection', (ws, req) => handleBoardConnection(ws, req));
  wssMonitor.on('connection', (ws, req) => handleMonitorConnection(ws, req));

  startStaleSweeper();
  if (staleSweeperInterval && typeof staleSweeperInterval.unref === 'function') {
    staleSweeperInterval.unref();
  }
}

function stopStaleSweeper() {
  if (staleSweeperInterval) {
    clearInterval(staleSweeperInterval);
    staleSweeperInterval = null;
  }
}

/**
 * Broadcasts maintenance window status to all connected Smart Boards (PUB-23).
 * Connected boards show the maintenance screen while the window is active.
 * When activeWindow is null or ended_early/cancelled, boards resume normal display.
 */
function broadcastBoardMaintenance(activeWindow = null) {
  const isMaintActive = Boolean(activeWindow && ['active', 'scheduled'].includes(activeWindow.status));
  const payload = JSON.stringify({
    type: 'maintenance',
    active: isMaintActive,
    message: isMaintActive
      ? 'Timetable push deployment is in progress. The classroom display will resume automatically once complete.'
      : 'Maintenance completed. Resuming normal classroom display.',
    windowTrackId: activeWindow?.trackId || null,
    endTime: activeWindow?.endTime || null
  });

  for (const [, entry] of activeBoardSockets.entries()) {
    if (entry?.ws && entry.ws.readyState === WebSocket.OPEN) {
      try {
        entry.ws.send(payload);
      } catch (_) {}
    }
  }

  // Also notify/close monitor sockets during active maintenance
  if (isMaintActive && activeMonitors.size) {
    for (const monitor of activeMonitors) {
      if (monitor.readyState === WebSocket.OPEN || monitor.readyState === WebSocket.CONNECTING) {
        try {
          monitor.send(JSON.stringify({
            event: 'maintenance',
            type: 'maintenance',
            active: true,
            message: 'Timetable push maintenance in progress.'
          }));
          monitor.close(1008, 'Timetable maintenance in progress');
        } catch (_) {}
      }
    }
  }
}

/**
 * Push a live broadcast notice or clear signal to connected Smart Boards (college-wide or dept-scoped).
 */
function broadcastBoardBroadcast(payload = {}, { deptId = null, deptCode = '' } = {}) {
  const targetDeptId = deptId ? String(deptId) : null;
  const targetDeptCode = deptCode ? String(deptCode).trim().toUpperCase() : '';
  const hasDeptScope = Boolean(targetDeptId || targetDeptCode);
  const msg = JSON.stringify({
    type: 'broadcast',
    active: payload.active !== false,
    id: payload.id ? String(payload.id) : null,
    category: payload.category || 'announcement',
    emergency: Boolean(payload.emergency),
    statusTier: payload.statusTier || 'normal',
    label: payload.label || 'Broadcast',
    message: String(payload.message || ''),
    endsAt: payload.endsAt || null,
    expiresAt: payload.expiresAt || null,
    senderName: payload.senderName || '',
    senderRole: payload.senderRole || '',
    deptId: targetDeptId,
    deptCode: targetDeptCode,
    dispatchedAt: new Date().toISOString()
  });

  let targetedCount = 0;
  let sentCount = 0;
  for (const [, entry] of activeBoardSockets.entries()) {
    if (!entry) continue;
    if (hasDeptScope) {
      const entryDeptId = entry.deptId ? String(entry.deptId) : '';
      const entryDeptCode = entry.deptCode ? String(entry.deptCode).trim().toUpperCase() : '';
      const matchesDeptId = Boolean(targetDeptId && entryDeptId && entryDeptId === targetDeptId);
      const matchesDeptCode = Boolean(targetDeptCode && entryDeptCode && entryDeptCode === targetDeptCode);
      if (!matchesDeptId && !matchesDeptCode) continue;
    }
    targetedCount++;
    if (entry.ws && entry.ws.readyState === WebSocket.OPEN) {
      try {
        entry.ws.send(msg);
        sentCount++;
      } catch (_) {}
    }
  }
  return { targetedCount, sentCount };
}


// ─────────────────────────────────────────────────────────
// Temporary 10-Minute 6-Digit Board Re-Login Codes (in-memory)
// ─────────────────────────────────────────────────────────
const tempBoardCodes = new Map(); // Map<boardIdStr, { code: string, expiresAtMs: number }>

function issueTempBoardCode(boardId, ttlMs = 10 * 60 * 1000) {
  const key = String(boardId || '');
  if (!key) return null;
  const code = String(crypto.randomInt(100000, 1000000));
  const expiresAtMs = Date.now() + Math.max(60 * 1000, Number(ttlMs) || 10 * 60 * 1000);
  tempBoardCodes.set(key, { code, expiresAtMs });
  return { code, expiresAt: new Date(expiresAtMs).toISOString(), ttlSec: Math.round((expiresAtMs - Date.now()) / 1000) };
}

function verifyTempBoardCode(boardId, rawCode) {
  const key = String(boardId || '');
  if (!key || !rawCode) return false;
  const rec = tempBoardCodes.get(key);
  if (!rec) return false;
  if (Date.now() > rec.expiresAtMs) {
    tempBoardCodes.delete(key);
    return false;
  }
  const supplied = String(rawCode).trim();
  if (supplied.length !== rec.code.length) return false;
  try {
    const ok = crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(rec.code));
    if (ok) tempBoardCodes.delete(key); // Single-use temp code
    return ok;
  } catch (_) {
    return false;
  }
}

// ─────────────────────────────────────────────────────────
// Scoped Timed Broadcasts (All / Building / Room) + Active Cache
// ─────────────────────────────────────────────────────────
const activeScopedBroadcasts = new Map(); // Map<'global' | 'room:<id>', payloadObj>

function getActiveBoardBroadcast(roomId) {
  const now = Date.now();
  const keys = [];
  if (roomId) keys.push('room:' + String(roomId));
  keys.push('global');
  for (const k of keys) {
    const rec = activeScopedBroadcasts.get(k);
    if (!rec) continue;
    if (rec.endsAt && new Date(rec.endsAt).getTime() <= now) {
      activeScopedBroadcasts.delete(k);
      continue;
    }
    return rec;
  }
  return null;
}

function pushScopedBoardBroadcast({
  scope = 'all',
  roomId = null,
  roomIds = [],
  message = '',
  label = 'Notice',
  category = 'announcement',
  emergency = false,
  durationMin = 10,
  active = true,
  senderName = '',
  senderRole = ''
} = {}) {
  const mins = Math.max(1, Math.min(240, Number(durationMin) || 10));
  const endsAt = active ? new Date(Date.now() + mins * 60 * 1000).toISOString() : null;
  const payloadObj = {
    type: 'broadcast',
    active: active !== false && Boolean(String(message || '').trim()),
    id: 'bc_' + Date.now(),
    category: emergency ? 'alert' : (category || 'announcement'),
    emergency: Boolean(emergency),
    statusTier: emergency ? 'imp' : 'normal',
    label: String(label || (emergency ? 'URGENT ALERT' : 'Notice')).trim(),
    message: String(message || '').trim(),
    endsAt,
    expiresAt: endsAt,
    durationMin: mins,
    senderName: String(senderName || '').trim(),
    senderRole: String(senderRole || '').trim(),
    scope,
    dispatchedAt: new Date().toISOString()
  };

  const targetRoomSet = new Set();
  if (scope === 'room' && roomId) targetRoomSet.add(String(roomId));
  if (scope === 'building' && Array.isArray(roomIds)) {
    for (const rid of roomIds) if (rid) targetRoomSet.add(String(rid));
  }

  if (!payloadObj.active) {
    if (scope === 'all') activeScopedBroadcasts.clear();
    else for (const rid of targetRoomSet) activeScopedBroadcasts.delete('room:' + rid);
  } else {
    if (scope === 'all') activeScopedBroadcasts.set('global', payloadObj);
    else for (const rid of targetRoomSet) activeScopedBroadcasts.set('room:' + rid, payloadObj);
  }

  const serialized = JSON.stringify(payloadObj);
  let targetedCount = 0;
  let sentCount = 0;
  for (const [, entry] of activeBoardSockets.entries()) {
    if (!entry) continue;
    if (scope !== 'all') {
      const entryRoomId = entry.roomId ? String(entry.roomId) : '';
      if (!entryRoomId || !targetRoomSet.has(entryRoomId)) continue;
    }
    targetedCount++;
    if (entry.ws && entry.ws.readyState === WebSocket.OPEN) {
      try {
        entry.ws.send(serialized);
        sentCount++;
      } catch (_) {}
    }
  }
  return { targetedCount, sentCount, endsAt, payload: payloadObj };
}

function bulkCommandBoards(command, deviceIds = null) {
  const allowed = new Set(['reload', 'resync', 'ping']);
  const cmd = String(command || '').trim().toLowerCase();
  if (!allowed.has(cmd)) return { ok: false, targetedCount: 0, sentCount: 0, error: 'Unsupported bulk command' };
  const filterSet = Array.isArray(deviceIds) && deviceIds.length
    ? new Set(deviceIds.map(d => String(d).trim().toUpperCase()))
    : null;
  const serialized = JSON.stringify({ type: 'command', command: cmd, dispatchedAt: new Date().toISOString() });
  let targetedCount = 0;
  let sentCount = 0;
  for (const [devId, entry] of activeBoardSockets.entries()) {
    if (!entry) continue;
    if (filterSet && !filterSet.has(String(devId).toUpperCase())) continue;
    targetedCount++;
    if (entry.ws && entry.ws.readyState === WebSocket.OPEN) {
      try {
        entry.ws.send(serialized);
        sentCount++;
      } catch (_) {}
    }
  }
  return { ok: true, command: cmd, targetedCount, sentCount };
}

/**
 * Push a live substitution or hall-shift banner to connected Smart Boards for a room/class.
 */
function emitBoardLiveBanner({ roomId = null, hallNo = '', classId = null, kind = 'substitution', title = '', message = '', periodNumber = null, date = '', durationMs = 45 * 60 * 1000 } = {}) {
  const payload = {
    type: 'board_live_banner',
    kind,
    title: String(title || (kind === 'hall_shift' ? 'Hall Shift Update' : 'Substitution Update')),
    message: String(message || ''),
    periodNumber: periodNumber != null ? Number(periodNumber) : null,
    date: String(date || ''),
    hallNo: String(hallNo || ''),
    classId: classId ? String(classId) : '',
    endsAt: new Date(Date.now() + Math.max(60000, Number(durationMs) || 45 * 60 * 1000)).toISOString()
  };

  let sent = 0;
  const targetRoom = roomId ? String(roomId) : '';
  const targetHall = String(hallNo || '').trim().toLowerCase();
  const targetClass = classId ? String(classId) : '';

  for (const [, entry] of activeBoardSockets.entries()) {
    const ws = entry && entry.ws;
    if (!ws || ws.readyState !== 1) continue;
    const bRoom = entry.roomId ? String(entry.roomId) : (entry.board && entry.board.roomId ? String(entry.board.roomId) : '');
    const bHall = String(entry.hallNo || (entry.board && entry.board.hallNo) || '').trim().toLowerCase();
    const bClass = entry.classId ? String(entry.classId) : '';
    const match = (targetRoom && bRoom && targetRoom === bRoom) ||
      (targetHall && bHall && targetHall === bHall) ||
      (targetClass && bClass && targetClass === bClass);
    if (match) {
      try {
        ws.send(JSON.stringify(payload));
        sent++;
      } catch (_) {}
    }
  }

  if (targetRoom && typeof pushContextToRoomBoards === 'function') {
    Promise.resolve(pushContextToRoomBoards(targetRoom)).catch(() => {});
  }
  return { ok: true, sent };
}

module.exports = {
  initBoardSocket,
  stopStaleSweeper,
  handleBoardUpgrade,
  generateBoardApiKey,
  issueWsTicket,
  issueMonitorTicket,
  consumeWsTicket,
  resolveRoomTimetableContext,
  sendCommandToBoard,
  pushContextToRoomBoards,
  pushAttendanceMarkToRoomBoards,
  notifyBoardUnlinked,
  notifyBoardDeleted,
  broadcastToMonitors,
  broadcastBoardMaintenance,
  broadcastBoardBroadcast,
  activeBoardSockets,
  activeMonitors,
  issueTempBoardCode,
  verifyTempBoardCode,
  pushScopedBoardBroadcast,
  getActiveBoardBroadcast,
  bulkCommandBoards,
  emitBoardLiveBanner
};
