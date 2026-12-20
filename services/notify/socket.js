'use strict';

/**
 * /ws/notify: pushes counts only (N-S8). The token travels in Sec-WebSocket-Protocol
 * (`new WebSocket(url, ['muster', token])`), never in the query string. One room per person.
 * A socket is closed when its sign-in session ends.
 */
const jwt = require('jsonwebtoken');
const { WebSocketServer } = require('ws');
const cfg = require('../../config');
const { eventBus } = require('../../utils/eventBus');

const RECHECK_MS = 4000;
const rooms = new Map(); // 'Teacher:<id>' | 'Student:<id>' | 'User:<trackId>' -> Set<ws>
let wss = null;
let timer = null;
let checkSession = null;
let busBound = false;

const roomKey = (model, id) => `${model}:${id}`;

function sessionCheck() {
  if (!checkSession) checkSession = require('../timetable.socket').validateSocketSession;
  return checkSession;
}

function readToken(req) {
  const offered = String(req.headers['sec-websocket-protocol'] || '').split(',').map(s => s.trim());
  return offered[0] === 'muster' && offered[1] ? offered[1] : null;
}

function refuse(socket, status, text) {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

function join(ws, key, decoded) {
  ws.decoded = decoded;
  if (!rooms.has(key)) rooms.set(key, new Set());
  rooms.get(key).add(ws);
  ws.on('close', () => {
    const set = rooms.get(key);
    if (!set) return;
    set.delete(ws);
    if (!set.size) rooms.delete(key);
  });
  ws.on('error', () => ws.terminate());
}

async function sweep() {
  for (const set of rooms.values()) {
    for (const ws of set) {
      const res = await sessionCheck()(ws.decoded, { checkIdle: false });
      if (!res.ok) ws.close(4401, 'Session ended');
    }
  }
}

async function handleNotifyUpgrade(req, socket, head) {
  const originHeader = req.headers.origin;
  if (originHeader) {
    const hostHeader = String(req.headers.host || '').trim().toLowerCase();
    const allowedList = String(cfg.CORS_ORIGIN || '').split(',').map(s => s.trim().replace(/\/+$/, '').toLowerCase()).filter(Boolean);
    let originOk = false;
    try {
      const originUrl = new URL(originHeader);
      if ((hostHeader && originUrl.host.toLowerCase() === hostHeader) || allowedList.includes(originUrl.origin.toLowerCase())) {
        originOk = true;
      }
    } catch (_) {}
    if (!originOk) return refuse(socket, 403, 'Forbidden');
  }
  const token = readToken(req);
  if (!token) return refuse(socket, 401, 'Unauthorized');
  let decoded;
  try {
    decoded = jwt.verify(token, cfg.JWT_SECRET, { algorithms: ['HS256'] });
  } catch (_) {
    return refuse(socket, 401, 'Unauthorized');
  }
  const allowedRoles = ['teacher', 'student', 'admin', 'sudo', 'hod', 'principal', 'hostel_warden'];
  if (!allowedRoles.includes(decoded.role)) return refuse(socket, 403, 'Forbidden');
  if (['teacher', 'student'].includes(decoded.role) && !decoded.roleId) return refuse(socket, 403, 'Forbidden');
  const session = await sessionCheck()(decoded, { checkIdle: true });
  if (!session.ok) return refuse(socket, 401, 'Unauthorized');

  if (!wss) wss = new WebSocketServer({ noServer: true, maxPayload: 1024, handleProtocols: () => 'muster' });
  if (!busBound) {
    busBound = true;
    eventBus.on('settings.changed', ({ key, version }) => {
      broadcastAll({ kind: 'settings', key, version });
    });
  }
  if (!timer) {
    timer = setInterval(() => sweep().catch(err => console.warn('[notify] socket sweep failed', err.name)), RECHECK_MS);
    timer.unref();
  }
  const key = decoded.role === 'student'
    ? roomKey('Student', decoded.roleId)
    : decoded.role === 'teacher'
      ? roomKey('Teacher', decoded.roleId)
      : roomKey('User', decoded.trackId || decoded.username || decoded._id || decoded.sessionId);
  wss.handleUpgrade(req, socket, head, ws => join(ws, key, decoded));
}

function hasListener(model, id) {
  return rooms.has(roomKey(model, id));
}

function emit(model, id, payload) {
  const set = rooms.get(roomKey(model, id));
  if (!set) return;
  const data = JSON.stringify({ kind: 'inbox', count: payload.count, latestId: payload.latestId });
  for (const ws of set) if (ws.readyState === 1) ws.send(data);
}

function broadcastAll(payload) {
  if (!rooms.size) return;
  const data = JSON.stringify(payload);
  for (const set of rooms.values()) {
    for (const ws of set) if (ws.readyState === 1) ws.send(data);
  }
}

function closeBlockedSocketsForMaintenance(state, isExemptFn) {
  if (!rooms.size) return 0;
  let closed = 0;
  const payload = JSON.stringify({
    kind: 'maintenance',
    phase: state?.phase || 'active',
    message: state?.message || 'System is under maintenance.'
  });
  for (const set of rooms.values()) {
    for (const ws of Array.from(set)) {
      try {
        if (typeof isExemptFn === 'function' && isExemptFn(ws.decoded)) continue;
        if (ws.readyState === 1) ws.send(payload);
        ws.close(1008, 'Maintenance started');
        closed++;
      } catch (_) {}
    }
  }
  return closed;
}

module.exports = { handleNotifyUpgrade, hasListener, emit, broadcastAll, sweep, closeBlockedSocketsForMaintenance, _setSessionCheck: fn => { checkSession = fn; } };
