'use strict';

const jwt = require('jsonwebtoken');
const cfg = require('../config');

const BOARD_DEVICE_COOKIE = 'eams_board_device';
const COOKIE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

function parseCookieHeader(req) {
  if (req && req.cookies && typeof req.cookies === 'object') {
    return req.cookies;
  }
  const header = (req && req.headers && req.headers.cookie) || '';
  const out = {};
  if (!header || typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch (_) {
      out[key] = rawVal;
    }
  }
  return out;
}

function signBoardSelfCookie(board) {
  return jwt.sign(
    {
      aud: 'board-self',
      boardId: String(board._id),
      deviceId: String(board.deviceId || '').toUpperCase()
    },
    cfg.BOARD_JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '30d' }
  );
}

function verifyBoardSelfCookie(req) {
  try {
    const cookies = parseCookieHeader(req);
    const raw = cookies[BOARD_DEVICE_COOKIE];
    if (!raw) return null;
    const dec = jwt.verify(raw, cfg.BOARD_JWT_SECRET, { algorithms: ['HS256'] });
    if (!dec || dec.aud !== 'board-self' || !dec.deviceId) return null;
    // A cookie without a usable id (written by the code sign-in until 25 Dec 2026) still names its board by device id
    if (!/^[a-f0-9]{24}$/i.test(String(dec.boardId || ''))) dec.boardId = null;
    return dec;
  } catch (_) {
    return null;
  }
}

function isCookieSecure(req) {
  if (!req) return false;
  if (req.secure) return true;
  const proto = String(req.headers?.['x-forwarded-proto'] || '').toLowerCase();
  return proto === 'https';
}

function setBoardSelfCookie(res, req, token) {
  if (!res || typeof res.cookie !== 'function') return;
  res.cookie(BOARD_DEVICE_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isCookieSecure(req),
    path: '/',
    maxAge: COOKIE_MAX_AGE_MS
  });
}

function clearBoardSelfCookie(res, req) {
  if (!res || typeof res.clearCookie !== 'function') return;
  res.clearCookie(BOARD_DEVICE_COOKIE, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isCookieSecure(req),
    path: '/'
  });
}

module.exports = {
  BOARD_DEVICE_COOKIE,
  parseCookieHeader,
  signBoardSelfCookie,
  verifyBoardSelfCookie,
  setBoardSelfCookie,
  clearBoardSelfCookie
};
