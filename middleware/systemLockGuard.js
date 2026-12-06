'use strict';

/**
 * middleware/systemLockGuard.js
 * Enforces the 2-hour system-wide API block when developer tools are opened in production.
 * Inactive in development and test environments.
 */

const cfg = require('../config');
const { checkSystemBlock } = require('../utils/securityBlockService');

function isExemptSecurityRoute(req) {
  if (req.baseUrl !== '/api') return false;
  if (req.method === 'GET' && req.path === '/security/block-status') return true;
  if (req.method === 'POST' && req.path === '/security/devtools-detected') return true;
  return false;
}

async function systemLockGuard(req, res, next) {
  if (cfg.NODE_ENV !== 'production') {
    return next();
  }
  if (isExemptSecurityRoute(req)) {
    return next();
  }

  try {
    const cookieHeader = req.headers.cookie || '';
    const deviceId = String(req.headers['x-device-id'] || '').trim();
    const fingerprintHash = String(req.headers['x-device-fingerprint'] || '').trim();

    const status = await checkSystemBlock({
      cookieHeader,
      deviceId,
      fingerprintHash,
    });

    if (status && status.blocked) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(403).json({
        error: 'All API calls from this system are blocked for 2 hours due to unauthorized developer tools access.',
        code: 'SYSTEM_DEVTOOLS_BLOCKED',
        blockedUntil: status.blockedUntil,
        remainingSeconds: status.remainingSeconds,
      });
    }
  } catch (err) {
    console.error('[systemLockGuard] Check failed:', err && err.message ? err.message : err);
  }

  return next();
}

module.exports = { systemLockGuard };
