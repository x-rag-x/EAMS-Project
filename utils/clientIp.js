'use strict';

/**
 * utils/clientIp.js
 * Reliable Client IP Resolution using proxy-addr and Express trust configuration.
 * Agrees with Express req.ip and prevents header spoofing when not behind a trusted proxy.
 */

const proxyaddr = require('proxy-addr');
const { compileTrust } = require('express/lib/utils');
const cfg = require('../config');

// Trust reverse proxy if explicitly enabled, running on Railway, or in production (unless explicitly false)
const isBehindProxy = process.env.TRUST_PROXY === 'true' ||
  Boolean(process.env.RAILWAY_ENVIRONMENT) ||
  Boolean(process.env.RAILWAY_STATIC_URL) ||
  (cfg.NODE_ENV === 'production' && process.env.TRUST_PROXY !== 'false');

const trustFn = compileTrust(isBehindProxy ? 1 : false);

/**
 * Extracts and normalizes client IP address from HTTP request or WebSocket upgrade request.
 * @param {import('http').IncomingMessage} req
 * @returns {string} Normalized IP (e.g. '127.0.0.1')
 */
function normalizeIp(rawIp) {
  if (!rawIp || typeof rawIp !== 'string') return '127.0.0.1';
  let ip = rawIp.trim();
  if (ip.startsWith('::ffff:')) {
    ip = ip.substring(7);
  }
  if (ip === '::1' || ip === '0:0:0:0:0:0:0:1' || ip === 'localhost') {
    return '127.0.0.1';
  }
  return ip || '127.0.0.1';
}

function getClientIp(req) {
  if (!req) return '127.0.0.1';

  let ip = '';
  try {
    ip = proxyaddr(req, trustFn);
  } catch (_) {
    ip = req.ip || req.socket?.remoteAddress || req.connection?.remoteAddress || '127.0.0.1';
  }

  return normalizeIp(typeof ip === 'string' ? ip : String(ip || ''));
}

module.exports = {
  getClientIp,
  normalizeIp,
  isBehindProxy,
  trustFn
};
