'use strict';

const express = require('express');
const jwt = require('jsonwebtoken');
const router = express.Router();
const cfg = require('../config');
const M = require('../models');
const { validate } = require('../middleware/validate');
const { authMiddleware } = require('../middleware/auth');
const asyncHandler = require('../utils/asyncHandler');
const errorReports = require('../services/errorReports');
const S = require('../validation/security.schema');
const { logAction } = require('../utils/logAction');
const { getClientIp } = require('../utils/clientIp');
const { sendError } = require('../utils/sendError');
const { clientLogLimiter, publicSettingsLimiter } = require('../utils/rateLimiters');
const {
  SYSTEM_LOCK_COOKIE_NAME,
  createDevtoolsSystemBlock,
  checkSystemBlock,
} = require('../utils/securityBlockService');

function resolveActorFromRequest(req) {
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.slice(7).trim();
    if (!token) return null;
    const decoded = jwt.verify(token, cfg.JWT_SECRET, { algorithms: ['HS256'] });
    if (!decoded || typeof decoded !== 'object') return null;
    return {
      trackId: decoded.trackId || '',
      username: decoded.username || '',
      name: decoded.name || decoded.username || '',
      role: decoded.role || 'unknown',
      sessionId: decoded.sessionId || '',
    };
  } catch (_) {
    return null;
  }
}

function isHttpsRequest(req) {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

// POST /api/security/page-error - a page failed in somebody's browser (public/js/core/errorReport.js). Kept without who it was.
router.post('/page-error', authMiddleware, clientLogLimiter, validate(S['POST /page-error']), asyncHandler(async (req, res) => {
  await errorReports.pageError(req.body);
  res.json({ ok: true });
}));

// GET /api/security/block-status — Check whether current system is under 2-hour DevTools block
router.get('/block-status', publicSettingsLimiter, validate(S['GET /block-status']), async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    if (cfg.NODE_ENV !== 'production') {
      return res.json({ ok: true, blocked: false, env: cfg.NODE_ENV });
    }

    const deviceId = String(req.headers['x-device-id'] || '').trim();
    const fingerprintHash = String(req.headers['x-device-fingerprint'] || '').trim();
    const status = await checkSystemBlock({
      cookieHeader: req.headers.cookie || '',
      deviceId,
      fingerprintHash,
    });

    return res.json({
      ok: true,
      blocked: Boolean(status.blocked),
      code: status.blocked ? 'SYSTEM_DEVTOOLS_BLOCKED' : null,
      blockedUntil: status.blockedUntil || null,
      remainingSeconds: status.remainingSeconds || 0,
      reason: status.reason || null,
    });
  } catch (err) {
    return sendError(res, err, 500);
  }
});

// POST /api/security/devtools-detected — Trigger 2-hour system API block & terminate active session
router.post('/devtools-detected', clientLogLimiter, validate(S['POST /devtools-detected']), async (req, res) => {
  try {
    if (cfg.NODE_ENV !== 'production') {
      return res.json({ ok: true, blocked: false, ignored: true });
    }

    const body = req.body || {};
    const fingerprintHash = String(body.fingerprintHash || req.headers['x-device-fingerprint'] || '').trim();
    const pagePath = String(body.pagePath || '').trim();
    const signal = String(body.signal || 'devtools_open').trim();
    const ip = getClientIp(req);
    const userAgent = String(req.headers['user-agent'] || '').slice(0, 400);
    // The device id in the request is never trusted: it could name somebody else's device. Only the device saved on the
    // caller's own active session is blocked. Everybody else only gets their own HttpOnly lock cookie.
    const claimed = resolveActorFromRequest(req);
    const session = claimed && claimed.sessionId && claimed.trackId
      ? await M.LoginSession.findOne({
          sessionId: String(claimed.sessionId),
          trackId: String(claimed.trackId),
          active: true,
          expiresAt: { $gt: new Date() }
        }).select('deviceId deviceInstallId').lean()
      : null;
    const actor = session ? claimed : null;
    const deviceId = session ? String(session.deviceId || session.deviceInstallId || '').trim() : '';

    const lock = await createDevtoolsSystemBlock({
      deviceId,
      fingerprintHash: actor ? fingerprintHash : '',
      ip,
      userAgent,
      trackId: actor?.trackId || '',
      username: actor?.username || '',
      pagePath,
    });

    res.cookie(SYSTEM_LOCK_COOKIE_NAME, lock.cookieValue, {
      httpOnly: true,
      sameSite: 'lax',
      secure: isHttpsRequest(req),
      maxAge: lock.durationMs,
      path: '/',
    });

    setImmediate(async () => {
      try {
        if (actor && actor.sessionId) {
          const now = new Date();
          await Promise.allSettled([
            M.LoginSession.updateOne(
              { sessionId: actor.sessionId },
              { $set: { active: false, logoutAt: now, logoutMethod: 'security_lock' } }
            ),
            actor.trackId
              ? M.LoginHistory.updateOne(
                  { trackId: actor.trackId, 'history.sessionId': actor.sessionId },
                  {
                    $set: {
                      'history.$.logoutTime': now,
                      'history.$.logoutMethod': 'security_lock',
                      'history.$.current': 'Security Lockout (DevTools)',
                      'history.$.active': false,
                    },
                  }
                )
              : Promise.resolve(),
          ]);
        }

        await logAction(
          actor?.trackId || null,
          actor?.name || actor?.username || 'Anonymous',
          actor?.role || 'system',
          'DevTools Blocked (2h API Lock)',
          `Developer tools detected on ${pagePath || 'unknown page'} (${signal}); API access blocked for 2 hours.`,
          'security',
          'critical',
          ip,
          actor?.sessionId || '',
          {
            module: 'security',
            subType: 'devtools_lock',
            trackId: actor?.trackId || '',
            deviceId: deviceId || '',
            changes: {
              before: null,
              after: {
                signal,
                pagePath,
                blockedUntil: lock.blockedUntil,
                blockId: lock.blockId,
              },
            },
          }
        );
      } catch (_) {}
    });

    return res.json({
      ok: true,
      blocked: true,
      code: 'SYSTEM_DEVTOOLS_BLOCKED',
      blockedUntil: lock.blockedUntil,
      remainingSeconds: lock.remainingSeconds,
    });
  } catch (err) {
    return sendError(res, err, 500);
  }
});

// POST /api/security/extension-detected — Audit log when a third-party extension restricts a page
router.post('/extension-detected', clientLogLimiter, validate(S['POST /extension-detected']), async (req, res) => {
  try {
    if (cfg.NODE_ENV !== 'production') {
      return res.json({ ok: true, ignored: true });
    }

    const body = req.body || {};
    const deviceId = String(body.deviceId || req.headers['x-device-id'] || '').trim();
    const pagePath = String(body.pagePath || '').trim();
    const indicators = Array.isArray(body.indicators) ? body.indicators.slice(0, 10) : [];
    const ip = getClientIp(req);
    const actor = resolveActorFromRequest(req);

    setImmediate(() => {
      logAction(
        actor?.trackId || null,
        actor?.name || actor?.username || 'Anonymous',
        actor?.role || 'system',
        'Browser Extension Restricted Page',
        `Active third-party browser extension detected on ${pagePath || 'unknown page'}${indicators.length ? ` (${indicators.join(', ')})` : ''}.`,
        'security',
        'warning',
        ip,
        actor?.sessionId || '',
        {
          module: 'security',
          subType: 'extension_restriction',
          trackId: actor?.trackId || '',
          deviceId: deviceId || '',
          changes: {
            before: null,
            after: { pagePath, indicators },
          },
        }
      ).catch(() => {});
    });

    return res.json({ ok: true, logged: true });
  } catch (err) {
    return sendError(res, err, 500);
  }
});

module.exports = router;
