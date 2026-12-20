/**
 * services/timetable.socket.js
 * Real-Time Presence & Live Collaboration WebSocket Server:
 * - Mounts /ws/timetable for real-time collaboration in draft workspaces.
 * - Derives identity strictly from verified JWT (req.user); ignores client-supplied userId.
 * - Re-checks workspace & class permissions via services/ttAccess on JOIN_DRAFT, slot holds, and class switches.
 * - Tracks per-class presence so collaborators see who is currently viewing/editing which class.
 * - Broadcasts applied operations (OP_BROADCAST) and slot comments (COMMENT_CREATED / COMMENT_RESOLVED) to peers.
 * - Emits ACCESS_REVOKED, clears holds/presence, and closes live sockets immediately on revocation or expiry.
 */

'use strict';

const { WebSocketServer, WebSocket } = require('ws');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const cfg = require('../config');
const M = require('../models');
const ttAccess = require('./ttAccess');
const { isSudoAdmin, isSuperAdmin } = require('../utils/access');
const { getSettings } = require('../utils/settingsCache');
const maintenanceWindowService = require('./maintenanceWindow.service');
const { parseTimetableSocketMessage, createSocketGuard } = require('../validation/socket.schema');

// Active socket collections: roomKey (draftId or workspaceId) -> Set<ws>
const activeDraftRooms = new Map();
// Active slot locks: `${draftId}:${classId}:${slotKey}` -> { userId, userName, workspaceId, expiresAt, timer }
const activeSlotHolds = new Map();
// User sockets indexed by all canonical user keys (user._id, teacherId, trackId): key -> Set<ws>
const userSockets = new Map();

let wssTimetable = null;

function isModelQueryable(model, method = 'findOne') {
  if (!model || typeof model[method] !== 'function') return false;
  if (mongoose.connection && mongoose.connection.readyState === 1) return true;
  return Object.prototype.hasOwnProperty.call(model, method) ||
    (mongoose.Model && model[method] !== mongoose.Model[method]);
}

async function safeExec(q) {
  if (!q) return null;
  let res = q;
  if (typeof res.lean === 'function') res = res.lean();
  if (res && typeof res.exec === 'function') return res.exec();
  return res;
}

function getUserKeys(user) {
  if (!user) return [];
  return [...new Set(
    [user._id, user.id, user.teacherId, user.trackId]
      .filter(Boolean)
      .map(v => String(v))
  )];
}

function extractUpgradeToken(req) {
  // Task 14.3 / F13: Never accept token in URL query string to prevent leakage in access logs / Referers.
  const authHeader = req.headers['authorization'];
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  if (req.headers.cookie) {
    const cookies = req.headers.cookie.split(';');
    for (const c of cookies) {
      const parts = c.trim().split('=');
      const k = parts[0];
      const v = parts.slice(1).join('=');
      if (k === 'token' || k === 'eams_token' || k === 'authToken' || k === 'jwt') {
        try { return decodeURIComponent(v); } catch (_) { return v; }
      }
    }
  }
  const secProto = req.headers['sec-websocket-protocol'];
  if (secProto) {
    const candidate = secProto.split(',').map(s => s.trim()).find(s => s.startsWith('bearer.'));
    if (candidate) return candidate.slice(7);
  }
  return null;
}

async function resolveSocketWorkspace(draftId, workspaceIdHint = null) {
  let queryable = false;
  let workspace = null;

  if (workspaceIdHint && isModelQueryable(M.TimetableWorkspace, 'findById')) {
    queryable = true;
    workspace = await safeExec(M.TimetableWorkspace.findById(workspaceIdHint));
    if (workspace) return { workspace, queryable };
  }

  if (draftId && isModelQueryable(M.WorkspaceClassDraft, 'findById')) {
    queryable = true;
    const clsDraft = await safeExec(M.WorkspaceClassDraft.findById(draftId));
    if (clsDraft?.workspaceId && isModelQueryable(M.TimetableWorkspace, 'findById')) {
      workspace = await safeExec(M.TimetableWorkspace.findById(clsDraft.workspaceId));
      if (workspace) return { workspace, queryable };
    }
  }

  if (draftId && isModelQueryable(M.TimetableWorkspace, 'findById')) {
    queryable = true;
    workspace = await safeExec(M.TimetableWorkspace.findById(draftId));
    if (workspace) return { workspace, queryable };
  }

  if (draftId && isModelQueryable(M.TimetableDraft, 'findById')) {
    queryable = true;
    const legacyDraft = await safeExec(M.TimetableDraft.findById(draftId));
    if (legacyDraft?.workspaceId && isModelQueryable(M.TimetableWorkspace, 'findById')) {
      workspace = await safeExec(M.TimetableWorkspace.findById(legacyDraft.workspaceId));
      if (workspace) return { workspace, queryable };
    }
  }

  return { workspace: null, queryable };
}

/**
 * Session check for the live socket: the same rules authMiddleware applies to an HTTP call (session exists,
 * is active, was not logged out, is inside its absolute lifetime, and, at connect time, is not idle),
 * but read-only: a socket never extends the session. Fails closed: if the check cannot be made, access is denied.
 *
 * @param {object} decoded  verified JWT payload
 * @param {{checkIdle?: boolean}} [opts]  checkIdle is true at connect, false for later per-action checks
 */
async function validateSocketSession(decoded, { checkIdle = false } = {}) {
  const deny = (reason) => ({ ok: false, status: 401, code: 'VIEW-1', reason });
  try {
    if (!decoded || !decoded.sessionId || !decoded.trackId) return deny('Session required (Rule VIEW-1)');
    if (decoded.aud === 'board') return deny('Invalid token type for a user session');
    if (!isModelQueryable(M.LoginSession, 'findOne')) return deny('Session cannot be verified right now');

    let session = await safeExec(M.LoginSession.findOne({ sessionId: decoded.sessionId }));
    if (!session && isModelQueryable(M.LoginHistory, 'findOne')) {
      // Legacy sessions created before LoginSession existed (same fallback as authMiddleware)
      const hist = await safeExec(M.LoginHistory.findOne(
        { trackId: decoded.trackId, 'history.sessionId': decoded.sessionId },
        { 'history.$': 1 }
      ));
      if (hist && hist.history && hist.history[0]) session = hist.history[0];
    }
    if (!session) return deny('Session not found');
    if (!session.active) return deny('Session expired');
    if (session.logoutAt || session.current === 'Logged Out') return deny('Logged out');

    const sec = ((await getSettings(['security'])) || {}).security || {};
    if (sec.sessionTimeout !== false) {
      const isStudentDevice = session.sessionClass === 'student-device';
      const startedAt = new Date(session.createdAt || session.loginTime || session.time || 0).getTime();

      const isSudoCaller = decoded.role === 'sudo' || Boolean(decoded.isSudo);
      let hours = isSudoCaller
        ? Number(sec.sudoMaxSessionLifetimeHours)
        : Number(sec.maxSessionLifetimeHours);
      if (!Number.isFinite(hours) || hours <= 0) hours = Number(sec.maxSessionLifetimeHours);
      if (!Number.isFinite(hours) || hours <= 0) hours = 24;
      let studentDays = Number(sec.studentDeviceSessionLifetimeDays);
      if (!Number.isFinite(studentDays) || studentDays <= 0) studentDays = 15;
      const maxMs = (isStudentDevice ? studentDays * 24 : hours) * 60 * 60 * 1000;
      if (!Number.isFinite(startedAt) || Date.now() - startedAt > maxMs) return deny('Session maximum lifetime exceeded');

      if (checkIdle && !isStudentDevice) {
        let mins = (isSudoCaller && sec.sudoSessionTimeoutMins !== undefined && Number(sec.sudoSessionTimeoutMins) > 0)
          ? Number(sec.sudoSessionTimeoutMins)
          : (decoded.role === 'teacher' && sec.teacherInactivityMins !== undefined
            ? Number(sec.teacherInactivityMins)
            : (sec.sessionTimeoutMins !== undefined ? Number(sec.sessionTimeoutMins) : 10));
        if (!Number.isFinite(mins) || mins <= 0) mins = 10;
        const lastAct = session.lastActivity ? new Date(session.lastActivity).getTime() : startedAt;
        if (Date.now() - lastAct > mins * 60 * 1000) return deny('Session expired due to inactivity');
      }
    }
    return { ok: true };
  } catch (_) {
    return deny('Session cannot be verified right now');
  }
}

async function verifySocketAction(jwtUser, action, { workspaceIdHint, draftId, classId } = {}) {
  if (!jwtUser) {
    return { allowed: false, status: 401, code: 'VIEW-1', reason: 'Authentication required (Rule VIEW-1)' };
  }
  if (jwtUser.role === 'student' || jwtUser.kind === 'student') {
    return { allowed: false, status: 403, code: 'VIEW-2', reason: 'Students do not have timetable workspace access (Rule VIEW-2)' };
  }

  // A logged-out, expired or forcibly ended session loses access on its next action (invariant: session security).
  const sess = await validateSocketSession(jwtUser, { checkIdle: false });
  if (!sess.ok) {
    return { allowed: false, status: 401, code: sess.code, reason: sess.reason };
  }

  const { workspace } = await resolveSocketWorkspace(draftId, workspaceIdHint);
  if (workspace) {
    const perm = await ttAccess.checkWorkspacePermission({
      user: jwtUser,
      workspace,
      classId: classId || null,
      action
    });
    return { ...perm, workspace };
  }

  // Fail closed: no workspace (not found, or the database cannot be queried) means no access.
  // There is deliberately no "allow" fallback here; tests must supply a workspace stub.
  return {
    allowed: false,
    status: 403,
    code: 'SHR-2',
    reason: 'Workspace not found, or access cannot be verified right now'
  };
}

/**
 * Handles HTTP Upgrade for /ws/timetable.
 */
function handleTimetableUpgrade(req, socket, head) {
  let pathname = '';
  try {
    pathname = new URL(req.url || '/', 'http://localhost').pathname;
  } catch (_) {
    return;
  }
  if (pathname !== '/ws/timetable') {
    return;
  }

  // CSWSH protection: validate Origin against request Host / CORS_ORIGIN when browser sends Origin or cookie auth
  const originHeader = req.headers.origin;
  const hostHeader = String(req.headers.host || '').trim().toLowerCase();
  const hasCookieAuth = !req.headers.authorization && !(req.headers['sec-websocket-protocol'] || '').includes('bearer.') && Boolean(req.headers.cookie);
  if (originHeader || hasCookieAuth) {
    let originOk = false;
    if (originHeader) {
      try {
        const originUrl = new URL(originHeader);
        const allowedList = String(cfg.CORS_ORIGIN || '').split(',').map(s => s.trim().replace(/\/+$/, '').toLowerCase()).filter(Boolean);
        if ((hostHeader && originUrl.host.toLowerCase() === hostHeader) || allowedList.includes(originUrl.origin.toLowerCase())) {
          originOk = true;
        }
      } catch (_) {}
    }
    if (!originOk) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\nForbidden: Invalid WebSocket origin');
      socket.destroy();
      return;
    }
  }

  const token = extractUpgradeToken(req);
  if (!token) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\nUnauthorized: Missing token');
    socket.destroy();
    return;
  }

  let decoded = null;
  try {
    decoded = jwt.verify(token, cfg.JWT_SECRET, { algorithms: ['HS256'] });
  } catch (_) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\nUnauthorized: Invalid token');
    socket.destroy();
    return;
  }

  if (decoded.role === 'student' || decoded.kind === 'student') {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\nForbidden: Students excluded from timetable live workspace');
    socket.destroy();
    return;
  }

  // Timetable Maintenance Window Gate (PUB-23)
  maintenanceWindowService.getCachedActiveMaintenanceWindow().catch(() => null).then(async (activeWindow) => {
    if (socket.destroyed) return;
    if (activeWindow) {
      // The login JWT has roleId = Teacher._id, and _id = shadow User._id
      const teacherIdStr = String(decoded.roleId || decoded.teacherId || decoded._id || decoded.trackId || '');
      const isCoordinator = Boolean(
        teacherIdStr && (
          teacherIdStr === String(activeWindow.coordinatorId) ||
          (Array.isArray(activeWindow.allowedUsers) && activeWindow.allowedUsers.some(id => String(id) === teacherIdStr || String(id) === String(decoded._id)))
        )
      );
      const isRunFinished = Boolean(activeWindow.runFinishedAt && Date.now() >= new Date(activeWindow.runFinishedAt).getTime());
      let isSudoOrSuperAdmin = Boolean(
        decoded.isSudoAdmin || decoded.isSuperAdmin || decoded.role === 'sudo' ||
        (decoded.role === 'admin' && decoded.adminFlag !== 'subadmin')
      );

      // Resolve sudo/super admin from Teacher document when JWT only has roleId
      if (!isSudoOrSuperAdmin && decoded.roleId && M.Teacher) {
        try {
          const tDoc = await M.Teacher.findById(decoded.roleId).select('pageRights specials role').lean();
          if (tDoc) {
            isSudoOrSuperAdmin = ttAccess.isRealSudoUser(tDoc) || isSuperAdmin(tDoc) || isSudoAdmin(tDoc);
          }
        } catch (_) {}
      }

      if (!(isCoordinator || (isRunFinished && isSudoOrSuperAdmin))) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\nService Unavailable: Timetable push maintenance in progress\r\n\r\n');
        socket.destroy();
        return;
      }
      req.isSudoOrSuperAdmin = isSudoOrSuperAdmin;
    }

    // The JWT alone is not enough: the session behind it must still be live (logout, expiry, forced end).
    validateSocketSession(decoded, { checkIdle: true }).then((sess) => {
      if (socket.destroyed) return;
      if (!sess.ok) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\nUnauthorized: Session is not active');
        socket.destroy();
        return;
      }
      req.user = decoded;
      req.teacherId = decoded.roleId || decoded.teacherId || '';
      wssTimetable.handleUpgrade(req, socket, head, (ws) => {
        ws.user = req.user;
        ws.teacherId = req.teacherId;
        ws.isSudoOrSuperAdmin = req.isSudoOrSuperAdmin;
        wssTimetable.emit('connection', ws, req);
      });
    }).catch(() => {
      try { socket.destroy(); } catch (_) {}
    });
  }).catch(() => {
    try { socket.destroy(); } catch (_) {}
  });
}

// Client-supplied ids that become part of a room/hold key: max 64 chars, no ':' separator or control chars.
function cleanKeyPart(v) {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  const s = String(v);
  return s.length > 0 && s.length <= 64 && !s.includes(':') && !/[\u0000-\u001f]/.test(s) ? s : '';
}

function initTimetableSocket(httpServer, opts = {}) {
  if (wssTimetable) return;

  wssTimetable = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  wssTimetable.on('error', (_err) => {
    // Gracefully handle server-level WebSocket errors
  });

  if (opts.attachUpgrade !== false && httpServer) {
    httpServer.on('upgrade', (req, socket, head) => {
      handleTimetableUpgrade(req, socket, head);
    });
  }

  wssTimetable.on('connection', (ws, req) => {
    handleConnection(ws, req);
  });
}

function cleanupSocketRoomsAndHolds(ws) {
  const roomIds = ws._roomIds instanceof Set ? [...ws._roomIds] : [];
  const currentUserId = ws._userId || '';
  const currentUserName = ws._userName || 'Collaborator';

  for (const key of ws._userKeys || []) {
    const set = userSockets.get(key);
    if (set) {
      set.delete(ws);
      if (!set.size) userSockets.delete(key);
    }
  }

  for (const roomId of roomIds) {
    const room = activeDraftRooms.get(roomId);
    if (room) {
      room.delete(ws);
      if (!room.size) activeDraftRooms.delete(roomId);
    }

    activeSlotHolds.forEach((hold, holdKey) => {
      if (holdKey.startsWith(`${roomId}:`) && hold.userId === currentUserId) {
        if (hold.timer) clearTimeout(hold.timer);
        activeSlotHolds.delete(holdKey);
        broadcastToDraft(roomId, {
          type: 'SLOT_RELEASED',
          classId: hold.classId,
          slotKey: hold.slotKey
        });
      }
    });

    broadcastToDraft(roomId, {
      type: 'PEER_LEFT',
      userId: currentUserId,
      userName: currentUserName
    });
  }
}

/**
 * Handles incoming connection and message dispatch.
 */
function handleConnection(ws, req) {
  const jwtUser = req.user || null;
  const userKeys = getUserKeys(jwtUser);
  const canonicalUserId = String(jwtUser?._id || jwtUser?.id || jwtUser?.teacherId || jwtUser?.trackId || 'anon');
  const canonicalUserName = String(jwtUser?.fullName || jwtUser?.name || jwtUser?.username || 'Collaborator');

  ws._userId = canonicalUserId;
  ws._userName = canonicalUserName;
  ws._userKeys = userKeys.length ? userKeys : [canonicalUserId];
  ws._roomIds = new Set();

  let currentDraftId = null;

  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('error', (_err) => {});

  const socketGuard = createSocketGuard({ maxPerSec: 20, maxInvalid: 10 });
  ws.on('message', async (raw) => {
    try {
      if (!socketGuard.checkRate(ws)) return;
      const parsed = parseTimetableSocketMessage(raw);
      if (!parsed.ok) {
        socketGuard.recordInvalid(ws);
        return;
      }
      const msg = parsed.data;

      switch (msg.type) {
        case 'JOIN_DRAFT': {
          const { draftId, workspaceId, classId, className } = msg;
          if (!draftId && !workspaceId) return;

          const safeDraftId = draftId !== undefined && draftId !== null ? cleanKeyPart(draftId) : '';
          const safeWorkspaceId = workspaceId !== undefined && workspaceId !== null ? cleanKeyPart(workspaceId) : '';
          if ((draftId !== undefined && draftId !== null && !safeDraftId) ||
              (workspaceId !== undefined && workspaceId !== null && !safeWorkspaceId)) {
            safeSend(ws, { type: 'ERROR', error: 'Invalid draftId', message: 'Invalid draftId' });
            return;
          }
          const safeClassId = classId ? cleanKeyPart(classId) : '';
          if (classId && !safeClassId) {
            safeSend(ws, { type: 'ERROR', error: 'Invalid classId', message: 'Invalid classId' });
            return;
          }

          const primaryRoom = safeDraftId || safeWorkspaceId;
          const perm = await verifySocketAction(jwtUser, 'view', {
            workspaceIdHint: safeWorkspaceId || primaryRoom,
            draftId: primaryRoom,
            classId: safeClassId || null
          });

          if (!perm.allowed) {
            safeSend(ws, {
              type: 'ACCESS_DENIED',
              code: perm.code || 'SHR-2',
              error: perm.reason || 'Access denied',
              draftId: primaryRoom
            });
            try {
              await ttAccess.logPermissionRefusal({ user: jwtUser, ip: req?.socket?.remoteAddress || '127.0.0.1' }, 'ws_join', perm, {
                workspaceId: workspaceId || primaryRoom,
                classId
              });
            } catch (_) {}
            try { ws.close(4003, perm.code || 'ACCESS_DENIED'); } catch (_) {}
            return;
          }

          currentDraftId = primaryRoom;
          const resolvedWsId = perm.workspace?._id ? String(perm.workspace._id) : String(workspaceId || primaryRoom);
          ws._workspaceId = resolvedWsId;
          ws._primaryRoomId = currentDraftId;

          for (const key of ws._userKeys) {
            if (!userSockets.has(key)) userSockets.set(key, new Set());
            userSockets.get(key).add(ws);
          }

          const roomsToJoin = [...new Set([currentDraftId, resolvedWsId].filter(Boolean))];
          for (const rId of roomsToJoin) {
            if (!activeDraftRooms.has(rId)) activeDraftRooms.set(rId, new Set());
            activeDraftRooms.get(rId).add(ws);
            ws._roomIds.add(rId);
          }

          ws._peerInfo = {
            userId: canonicalUserId,
            userName: canonicalUserName,
            role: perm.role || 'collaborator',
            shareLevel: perm.shareLevel || null,
            classId: safeClassId,
            className: className ? String(className).slice(0, 120) : '',
            activeAt: Date.now()
          };

          const room = activeDraftRooms.get(currentDraftId) || new Set();
          const activePeers = [];
          const seenPeerIds = new Set();
          for (const peerWs of room) {
            if (peerWs._peerInfo && !seenPeerIds.has(peerWs._peerInfo.userId)) {
              seenPeerIds.add(peerWs._peerInfo.userId);
              activePeers.push(peerWs._peerInfo);
            }
          }

          const existingHolds = [];
          const now = Date.now();
          activeSlotHolds.forEach((hold, key) => {
            if (key.startsWith(`${currentDraftId}:`) && hold.expiresAt > now) {
              existingHolds.push({
                classId: hold.classId,
                slotKey: hold.slotKey,
                userId: hold.userId,
                userName: hold.userName,
                expiresAt: hold.expiresAt
              });
            }
          });

          safeSend(ws, {
            type: 'ROOM_JOINED',
            draftId: currentDraftId,
            workspaceId: resolvedWsId,
            self: ws._peerInfo,
            peers: activePeers,
            holds: existingHolds
          });

          broadcastToDraft(currentDraftId, {
            type: 'PEER_JOINED',
            peer: ws._peerInfo,
            userId: canonicalUserId,
            userName: canonicalUserName,
            classId: ws._peerInfo.classId,
            className: ws._peerInfo.className
          }, ws);
          break;
        }

        case 'SET_ACTIVE_CLASS': {
          if (!currentDraftId || !ws._peerInfo) return;
          const nextClassId = msg.classId ? String(msg.classId) : '';
          const nextClassName = msg.className ? String(msg.className) : '';
          const perm = await verifySocketAction(jwtUser, 'view', {
            workspaceIdHint: ws._workspaceId,
            draftId: currentDraftId,
            classId: nextClassId || null
          });
          if (!perm.allowed) {
            safeSend(ws, {
              type: 'ACCESS_DENIED',
              code: perm.code || 'SHR-2',
              error: perm.reason || 'Class not in shared scope'
            });
            return;
          }
          ws._peerInfo.classId = nextClassId;
          ws._peerInfo.className = nextClassName;
          ws._peerInfo.activeAt = Date.now();
          broadcastToDraft(currentDraftId, {
            type: 'PEER_UPDATED',
            peer: ws._peerInfo,
            userId: canonicalUserId,
            userName: canonicalUserName,
            classId: nextClassId,
            className: nextClassName
          }, ws);
          break;
        }

        case 'USER_EDITING_SLOT': {
          const classId = cleanKeyPart(msg.classId);
          const slotKey = cleanKeyPart(msg.slotKey);
          if (!currentDraftId || !classId || !slotKey) return;

          const perm = await verifySocketAction(jwtUser, 'editSlot', {
            workspaceIdHint: ws._workspaceId,
            draftId: currentDraftId,
            classId
          });
          // Also permit fill-only sharees to hold a slot while filling
          let allowed = perm.allowed;
          let finalPerm = perm;
          if (!allowed && perm.capabilities?.isFillOnly) {
            const fillPerm = await verifySocketAction(jwtUser, 'fillSlot', {
              workspaceIdHint: ws._workspaceId,
              draftId: currentDraftId,
              classId
            });
            if (fillPerm.allowed) {
              allowed = true;
              finalPerm = fillPerm;
            }
          }

          if (!allowed) {
            safeSend(ws, {
              type: 'ACCESS_DENIED',
              code: finalPerm.code || 'ROLE-2',
              error: finalPerm.reason || 'Edit access required to hold slot'
            });
            return;
          }

          const holdKey = `${currentDraftId}:${classId}:${slotKey}`;
          const existingHold = activeSlotHolds.get(holdKey);
          if (existingHold && String(existingHold.userId) !== String(canonicalUserId) && existingHold.expiresAt > Date.now()) {
            safeSend(ws, {
              type: 'SLOT_HELD_BY_OTHER',
              code: 'SLOT_LOCKED',
              classId,
              slotKey,
              heldBy: existingHold.userName,
              error: `Slot is currently being edited by ${existingHold.userName}`
            });
            return;
          }
          if (existingHold?.timer) clearTimeout(existingHold.timer);

          const expiresAt = Date.now() + 30000;
          const timer = setTimeout(() => {
            activeSlotHolds.delete(holdKey);
            broadcastToDraft(currentDraftId, {
              type: 'SLOT_RELEASED',
              classId,
              slotKey
            });
          }, 30000);

          activeSlotHolds.set(holdKey, {
            classId,
            slotKey,
            userId: canonicalUserId,
            userName: canonicalUserName,
            workspaceId: ws._workspaceId,
            expiresAt,
            timer
          });

          broadcastToDraft(currentDraftId, {
            type: 'SLOT_HELD',
            classId,
            slotKey,
            userId: canonicalUserId,
            userName: canonicalUserName,
            expiresAt
          }, ws);
          break;
        }

        case 'USER_LEFT_SLOT': {
          const classId = cleanKeyPart(msg.classId);
          const slotKey = cleanKeyPart(msg.slotKey);
          if (!currentDraftId || !classId || !slotKey) return;

          const holdKey = `${currentDraftId}:${classId}:${slotKey}`;
          const existing = activeSlotHolds.get(holdKey);
          if (!existing || existing.userId !== canonicalUserId) return;

          if (existing.timer) clearTimeout(existing.timer);
          activeSlotHolds.delete(holdKey);

          broadcastToDraft(currentDraftId, {
            type: 'SLOT_RELEASED',
            classId,
            slotKey
          });
          break;
        }

        case 'PING':
          safeSend(ws, { type: 'PONG', timestamp: Date.now() });
          break;

        default:
          break;
      }
    } catch (_) {}
  });

  ws.on('close', () => {
    cleanupSocketRoomsAndHolds(ws);
  });
}

function safeSend(ws, obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(obj));
    } catch (_) {}
  }
}

/**
 * Broadcasts an event to all connected peers in a specific draft/workspace room.
 */
function broadcastToDraft(draftId, message, senderWs = null) {
  if (!draftId) return;
  const room = activeDraftRooms.get(String(draftId));
  if (!room) return;

  const payload = JSON.stringify(message);
  for (const client of room) {
    if (client !== senderWs && client.readyState === WebSocket.OPEN) {
      try {
        client.send(payload);
      } catch (_) {}
    }
  }
}

/**
 * Emits ACCESS_REVOKED to a user across active sessions for a workspace,
 * cleans up room memberships & holds, and closes sockets immediately.
 */
function emitAccessRevoked(userId, workspaceId) {
  if (!userId) return;
  const sockets = userSockets.get(String(userId));
  if (!sockets || !sockets.size) return;

  const targetWsId = workspaceId ? String(workspaceId) : '';
  const payload = JSON.stringify({
    type: 'ACCESS_REVOKED',
    workspaceId: targetWsId
  });

  for (const ws of [...sockets]) {
    if (targetWsId && ws._workspaceId && String(ws._workspaceId) !== targetWsId) {
      continue;
    }
    if (ws.readyState === WebSocket.OPEN) {
      try { ws.send(payload); } catch (_) {}
    }
    cleanupSocketRoomsAndHolds(ws);
    try { ws.close(4003, 'ACCESS_REVOKED'); } catch (_) {}
  }
}

/**
 * Closes open timetable sockets when a maintenance window is in effect (PUB-23).
 * Exempts the coordinator who booked the window.
 * After runFinishedAt, also exempts sudo admin and super admin (PUB-24).
 */
function closeTimetableSocketsForMaintenance(activeWindow) {
  if (!wssTimetable || !wssTimetable.clients) return;
  const isRunFinished = Boolean(activeWindow?.runFinishedAt && Date.now() >= new Date(activeWindow.runFinishedAt).getTime());

  for (const ws of wssTimetable.clients) {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      const u = ws.user || {};
      const teacherIdStr = String(ws.teacherId || u.roleId || u.teacherId || u._id || u.trackId || '');
      const isCoordinator = activeWindow && (
        teacherIdStr === String(activeWindow.coordinatorId) ||
        (Array.isArray(activeWindow.allowedUsers) && activeWindow.allowedUsers.some(id => String(id) === teacherIdStr || String(id) === String(u._id)))
      );
      const isSudoOrSuperAdmin = Boolean(ws.isSudoOrSuperAdmin || u.isSudoAdmin || u.isSuperAdmin || u.role === 'sudo');

      if (!(isCoordinator || (isRunFinished && isSudoOrSuperAdmin))) {
        try {
          ws.send(JSON.stringify({
            type: 'MAINTENANCE_MODE',
            maintenance: true,
            message: 'System is undergoing scheduled timetable maintenance.',
            windowTrackId: activeWindow?.trackId,
            endTime: activeWindow?.endTime
          }));
        } catch (_) {}
        cleanupSocketRoomsAndHolds(ws);
        try { ws.close(1008, 'Timetable maintenance in progress'); } catch (_) {}
      }
    }
  }
}

function closeBlockedSocketsForSystemMaintenance(state, isExemptFn) {
  if (!wssTimetable || !wssTimetable.clients) return 0;
  let closed = 0;
  const payload = JSON.stringify({
    type: 'MAINTENANCE_MODE',
    maintenance: true,
    message: state?.message || 'System is under maintenance.',
    endTime: state?.endsAt || null
  });
  for (const ws of wssTimetable.clients) {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      const u = ws.user || {};
      if (typeof isExemptFn === 'function' && isExemptFn(u)) continue;
      if (ws.readyState === WebSocket.OPEN) {
        try { ws.send(payload); } catch (_) {}
      }
      cleanupSocketRoomsAndHolds(ws);
      try { ws.close(1008, 'System maintenance started'); closed++; } catch (_) {}
    }
  }
  return closed;
}

module.exports = {
  initTimetableSocket,
  handleTimetableUpgrade,
  broadcastToDraft,
  emitAccessRevoked,
  closeTimetableSocketsForMaintenance,
  closeBlockedSocketsForSystemMaintenance,
  // exported for tests/timetable/socket-security.test.js
  validateSocketSession,
  verifySocketAction
};
