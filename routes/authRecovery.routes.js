'use strict';

/** Forgot password and recent sign-ins (v3.11 plans 3 and 4). Mounted at /api/auth beside auth.routes.js. */
const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/authRecovery.schema');
const { forgotStartLimiter, forgotCodeLimiter, authLimiter } = require('../utils/rateLimiters');
const { parseUserAgent, normalizeIp, logAction } = require('../utils/logAction');
const passwordReset = require('../services/security/passwordReset');
const unknownLogin = require('../services/security/unknownLogin');

const router = express.Router();
const clientOf = req => {
  const userAgent = req.headers['user-agent'] || '';
  return { ip: normalizeIp(req.ip), userAgent, ...parseUserAgent(userAgent) };
};

router.post('/forgot/start', forgotStartLimiter, validate(S['POST /forgot/start']), asyncHandler(async (req, res) => {
  const { username, email } = req.body;
  // The reply waits a fixed time, so its speed does not tell whether the account exists.
  const [out] = await Promise.all([
    passwordReset.start({ username, email, client: clientOf(req) }),
    new Promise(resolve => setTimeout(resolve, 600))
  ]);
  res.json({ ok: true, message: 'If the username and email belong together, a code is on its way.', data: { resetId: out.resetId, minutes: passwordReset.CODE_MINS } });
}));

router.post('/forgot/verify', forgotCodeLimiter, validate(S['POST /forgot/verify']), asyncHandler(async (req, res) => {
  const out = await passwordReset.verify({ resetId: req.body.resetId, code: req.body.code, client: clientOf(req) });
  if (!out.ok) return res.status(out.status).json({ error: out.error, code: out.code });
  res.json({ ok: true, message: 'Code accepted', data: { token: out.token } });
}));

router.post('/forgot/finish', forgotCodeLimiter, validate(S['POST /forgot/finish']), asyncHandler(async (req, res) => {
  const out = await passwordReset.finish({ resetId: req.body.resetId, token: req.body.token, newPassword: req.body.newPassword, client: clientOf(req) });
  if (!out.ok) return res.status(out.status).json({ error: out.error, code: out.code });
  res.json({ ok: true, message: 'Password changed. Sign in with your new password.' });
}));

router.get('/recent-logins', authMiddleware, validate(S['GET /recent-logins']), asyncHandler(async (req, res) => {
  res.json({ ok: true, data: await unknownLogin.recent(req.user.trackId, req.user.sessionId) });
}));

router.post('/report-unknown', authMiddleware, authLimiter, validate(S['POST /report-unknown']), asyncHandler(async (req, res) => {
  const name = req.user.fullName || req.user.name || req.user.username;
  const user = { _id: req.user._id, trackId: req.user.trackId, username: req.user.username, name, role: req.user.role };
  const out = await unknownLogin.report({
    user, sessionId: req.body.sessionId, client: clientOf(req),
    actor: { id: String(req.user._id), model: req.user.role === 'student' ? 'Student' : 'Teacher', name, roleKey: req.user.role === 'student' ? 'stu' : 'fac' }
  });
  if (out.error) return res.status(out.status).json({ error: out.error });
  await logAction(user.trackId, name, user.role, 'Unknown Login Reported', `Session ${req.body.sessionId} reported as unknown (${out.ticketNo})`,
    'security', 'warning', req.ip, req.user.sessionId, { module: 'system', subType: 'security', trackId: user.trackId });
  res.clearCookie('eams_refresh', { path: '/api/auth/refresh' });
  res.json({ ok: true, message: 'Reported. All sessions were ended. Sign in again to choose a new password.', data: { ticketNo: out.ticketNo } });
}));

module.exports = router;
