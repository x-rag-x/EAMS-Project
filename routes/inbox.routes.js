'use strict';

/** /api/inbox (muster-features Notifications §6). The recipient is always the signed-in user (N-S3). */
const express = require('express');
const mongoose = require('mongoose');
const rateLimit = require('express-rate-limit');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const M = require('../models');
const { authMiddleware } = require('../middleware/auth');
const { checkModuleGuard } = require('../middleware/portalGuard');
const { validate } = require('../middleware/validate');
const S = require('../validation/inbox.schema');
const notify = require('../services/notify');
const { CATEGORIES } = require('../services/notify/types');
const actions = require('../services/notify/actions');

const limiter = max => rateLimit({
  windowMs: 60 * 1000,
  max,
  keyGenerator: req => String(req.user._id),
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many requests. Please try again in a minute.', code: 'RATE_LIMITED' },
  standardHeaders: true,
  legacyHeaders: false
});
const readLimit = limiter(120);
const writeLimit = limiter(60);
const actLimit = limiter(20);

function staffOrStudent(req, res, next) {
  if (!['teacher', 'student'].includes(req.user.role)) {
    return res.status(403).json({ error: 'This account has no inbox', code: 'FORBIDDEN' });
  }
  next();
}

const mine = req => ({ recipientId: req.user._id, recipientModel: req.user.role === 'student' ? 'Student' : 'Teacher' });
const owner = req => ({ userId: req.user._id, userModel: mine(req).recipientModel });
const notFound = res => res.status(404).json({ error: 'Notice not found', code: 'NOT_FOUND' });

router.use(authMiddleware, checkModuleGuard('modelNotifications', 'Notifications'));
router.use((req, res, next) => {
  if (req.method === 'GET') {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
  }
  next();
});
// Each route validates its input first, then checks that the account has an inbox.

router.get('/', authMiddleware, readLimit, validate(S['GET /']), staffOrStudent, asyncHandler(async (req, res) => {
  const { tab, cat, noticeType, q, page, limit } = req.query;
  const out = await notify.list(mine(req), { tab, cat, noticeType, q, page: Number(page) || 1, limit: Number(limit) || 50 }, { access: req.access });
  res.json({ ok: true, data: out.data, meta: out.meta });
}));

router.get('/summary', authMiddleware, readLimit, validate(S['GET /summary']), staffOrStudent, asyncHandler(async (req, res) => {
  res.json({ ok: true, data: Object.assign(await notify.summary(mine(req)), { home: actions.homeFor(req.access) }) });
}));

/**
 * Permanent Circulars Archive: reads directly from M.BroadcastHistory (never purged by the 90-day inbox retention job).
 */
router.get('/circulars', authMiddleware, readLimit, validate(S['GET /circulars']), staffOrStudent, asyncHandler(async (req, res) => {
  const page = Number(req.query.page) || 1;
  const limit = Number(req.query.limit) || 50;
  const role = String(req.user.role || '').toLowerCase();
  let deptId = req.user.deptId ? String(req.user.deptId) : null;
  let deptCode = req.user.deptCode ? String(req.user.deptCode).trim().toUpperCase() : '';
  if (!deptId && !deptCode && mongoose.connection.readyState === 1) {
    const ProfileModel = role === 'student' ? M.Student : M.Teacher;
    if (ProfileModel && typeof ProfileModel.findById === 'function') {
      const prof = await ProfileModel.findById(req.user._id).select('deptId deptCode department').lean().catch(() => null);
      if (prof) {
        if (prof.deptId) deptId = String(prof.deptId);
        deptCode = String(prof.deptCode || prof.department || '').trim().toUpperCase();
      }
    }
  }

  const allCirculars = await M.BroadcastHistory.find({ category: 'circular', active: { $ne: false } })
    .sort({ dispatchedAt: -1 })
    .limit(500)
    .lean();

  const isPrivilegedRole = Boolean(req.user.isPrincipal || req.user.isSudoAdmin || req.access?.flags?.isPrincipal);
  const visible = (allCirculars || []).filter((doc) => {
    const roles = Array.isArray(doc.targetRoles) && doc.targetRoles.length ? doc.targetRoles : ['all'];
    if (!doc.isForcedAll && !roles.includes('all')) {
      const okRole = roles.includes(role)
        || ((req.user.isHod || req.access?.flags?.isHod) && roles.includes('hod'))
        || (isPrivilegedRole && roles.includes('principal'));
      if (!okRole) return false;
    }
    if (!isPrivilegedRole && (doc.targetDeptId || doc.targetDeptCode)) {
      const matchId = doc.targetDeptId && deptId && String(doc.targetDeptId) === deptId;
      const matchCode = doc.targetDeptCode && deptCode && String(doc.targetDeptCode).trim().toUpperCase() === deptCode;
      if (!matchId && !matchCode) return false;
    }
    return true;
  });

  const total = visible.length;
  const paged = visible.slice((page - 1) * limit, page * limit).map(doc => ({
    id: String(doc._id),
    category: 'circular',
    statusTier: doc.statusTier || 'normal',
    pushPriority: doc.pushPriority || 'P1',
    message: doc.message,
    senderName: doc.dispatchedBy?.name || 'Muster Administration',
    senderRole: doc.tag || doc.dispatchedBy?.role || 'admin',
    deptCode: doc.targetDeptCode || '',
    dispatchedAt: doc.dispatchedAt || doc.createdAt
  }));

  res.json({
    ok: true,
    data: paged,
    meta: { page, limit, total, pages: Math.ceil(total / limit) }
  });
}));

function defaultPrefs() {
  return { channels: {}, quietHours: { on: false, from: '22:00', to: '07:00' }, digest: 'off' };
}
function prefView(doc) {
  const base = doc || defaultPrefs();
  const channels = {};
  for (const c of CATEGORIES) {
    const saved = (base.channels && base.channels[c]) || {};
    channels[c] = c === 'sec' ? { email: true, locked: true } : { email: saved.email === true };
  }
  const quiet = base.quietHours || defaultPrefs().quietHours;
  return { channels, quietHours: { on: quiet.on === true, from: quiet.from, to: quiet.to }, digest: base.digest || 'off', push: 'coming_soon' };
}

router.get('/prefs', authMiddleware, readLimit, validate(S['GET /prefs']), staffOrStudent, asyncHandler(async (req, res) => {
  res.json({ ok: true, data: prefView(await M.NotificationPref.findOne(owner(req)).lean()) });
}));

router.put('/prefs', authMiddleware, writeLimit, validate(S['PUT /prefs']), staffOrStudent, asyncHandler(async (req, res) => {
  const { channels, quietHours, digest } = req.body;
  if (channels && channels.sec && channels.sec.email === false) {
    return res.status(400).json({ error: 'Security notices cannot be turned off', code: 'LOCKED_CATEGORY' });
  }
  const set = {};
  for (const c of CATEGORIES) {
    if (c !== 'sec' && channels && channels[c]) set[`channels.${c}`] = { email: channels[c].email === true };
  }
  if (quietHours) set.quietHours = quietHours;
  if (digest) set.digest = digest;
  const doc = await M.NotificationPref.findOneAndUpdate(owner(req), { $set: set }, { returnDocument: 'after', upsert: true }).lean();
  res.json({ ok: true, data: prefView(doc) });
}));

router.post('/read', authMiddleware, writeLimit, validate(S['POST /read']), staffOrStudent, asyncHandler(async (req, res) => {
  const changed = await notify.markRead(mine(req), { ids: req.body.ids, cat: req.body.cat });
  res.json({ ok: true, data: { changed } });
}));

// A group of repeated notices moves together.
router.post('/move', authMiddleware, writeLimit, validate(S['POST /move']), staffOrStudent, asyncHandler(async (req, res) => {
  res.json({ ok: true, data: { changed: await notify.setStates(mine(req), req.body.ids, req.body.to) } });
}));

for (const move of ['unread', 'archive', 'restore']) {
  router.post(`/:id/${move}`, authMiddleware, writeLimit, validate(S['POST /:id/move']), staffOrStudent, asyncHandler(async (req, res) => {
    const out = await notify.setState(mine(req), req.params.id, move);
    if (!out) return notFound(res);
    res.json({ ok: true, data: out });
  }));
}

// Actions and links are checked again when pressed (N-S4, N-S5).
const caller = req => ({ user: req.user, access: req.access, ip: req.ip, headers: req.headers });
const answer = fn => asyncHandler(async (req, res) => {
  try {
    res.json({ ok: true, data: await fn(req) });
  } catch (err) {
    if (err instanceof actions.ActionError) return res.status(err.status).json({ error: err.publicMessage, code: err.code });
    throw err;
  }
});

router.post('/:id/act', authMiddleware, actLimit, validate(S['POST /:id/act']), staffOrStudent,
  answer(req => actions.act(mine(req), req.params.id, req.body.action, { from: caller(req), note: req.body.note })));
router.get('/:id/open', authMiddleware, readLimit, validate(S['GET /:id/open']), staffOrStudent,
  answer(req => actions.open(mine(req), req.params.id, { from: caller(req) })));

module.exports = router;
