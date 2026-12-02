'use strict';

/**
 * /ws/notify: pushes counts only (N-S8). The token travels in Sec-WebSocket-Protocol
 * (`new WebSocket(url, ['muster', token])`), never in the query string. One room per person.
 * A socket is closed when its sign-in session ends.
 */
const jwt = require('jsonwebtoken');
const { WebSocketServer } = require('ws');
const cfg = require('../../config');

const RECHECK_MS = 4000;
const rooms = new Map(); // 'Teacher:<id>' -> Set<ws>
let wss = null;
let timer = null;
let checkSession = null;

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
  const token = readToken(req);
  if (!token) return refuse(socket, 401, 'Unauthorized');
  let decoded;
  try {
    decoded = jwt.verify(token, cfg.JWT_SECRET);
  } catch (_) {
    return refuse(socket, 401, 'Unauthorized');
  }
  if (!['teacher', 'student'].includes(decoded.role) || !decoded.roleId) return refuse(socket, 403, 'Forbidden');
  const session = await sessionCheck()(decoded, { checkIdle: true });
  if (!session.ok) return refuse(socket, 401, 'Unauthorized');

  if (!wss) wss = new WebSocketServer({ noServer: true, maxPayload: 1024, handleProtocols: () => 'muster' });
  if (!timer) {
    timer = setInterval(() => sweep().catch(err => console.warn('[notify] socket sweep failed', err.name)), RECHECK_MS);
    timer.unref();
  }
  const model = decoded.role === 'student' ? 'Student' : 'Teacher';
  wss.handleUpgrade(req, socket, head, ws => join(ws, roomKey(model, decoded.roleId), decoded));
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

module.exports = { handleNotifyUpgrade, hasListener, emit, sweep, _setSessionCheck: fn => { checkSession = fn; } };
