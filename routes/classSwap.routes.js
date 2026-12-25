'use strict';

/** /api/swaps: two teachers swap a class. The rules are in services/classSwap.service.js. */
const express = require('express');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const asyncHandler = require('../utils/asyncHandler');
const { authMiddleware } = require('../middleware/auth');
const { checkModuleGuard } = require('../middleware/portalGuard');
const { validate } = require('../middleware/validate');
const { leaveApplyLimiter } = require('../utils/rateLimiters');
const { getSetting } = require('../utils/settingsCache');
const { logAction } = require('../utils/logAction');
const S = require('../validation/classSwap.schema');
const swaps = require('../services/classSwap.service');

/** Staff only, and only while staff leave and swaps are switched on. */
const staff = [authMiddleware, checkModuleGuard('modelStaffLeave', 'Faculty Leave'), (req, res, next) => (
  req.user.role === 'student' || !req.user.trackId ? res.status(403).json({ error: 'Only staff can swap classes' }) : next())];
const switchedOn = asyncHandler(async (req, res, next) => {
  const teachers = await getSetting('teachers');
  if (teachers && teachers.allowSwaps === false) return res.status(403).json({ error: 'Swapping classes is switched off in Settings' });
  return next();
});
const log = (req, action, swap) => logAction(req.user.trackId, req.user.fullName || req.user.name || '', req.user.role, action,
  `${swap.requester.name}: ${swaps.lessonText(swap.give)} with ${swap.colleague.name}: ${swaps.lessonText(swap.take)}`, 'attendance', 'info', req.ip, req.user.sessionId,
  { module: 'timetable', subType: 'action', swapId: String(swap._id) });

router.get('/mine', ...staff, validate(S['GET /mine']), asyncHandler(async (req, res) => {
  res.json({ ok: true, data: await swaps.mine(req.user) });
}));

router.get('/classes', ...staff, switchedOn, validate(S['GET /classes']), asyncHandler(async (req, res) => {
  const { date, classId, period } = req.query;
  const out = await swaps.choices(req.user, { colleague: req.query.with, at: { date, classId, period } });
  res.json({ ok: true, data: { classes: out.classes.map(swaps.brief) } });
}));

router.post('/', ...staff, switchedOn, leaveApplyLimiter, validate(S['POST /']), asyncHandler(async (req, res) => {
  const { give, take, reason } = req.body;
  const swap = await swaps.ask(req.user, { colleague: req.body.with, give, take, reason });
  await log(req, 'Swap Requested', swap);
  res.status(201).json({ ok: true, message: `${swap.colleague.name} was asked`, data: { id: String(swap._id) } });
}));

const step = (name, action, message, run) => router.post(`/:id/${name}`, ...staff, validate(S[`POST /:id/${name}`]), asyncHandler(async (req, res) => {
  const swap = await run(req);
  await log(req, action, swap);
  res.json({ ok: true, message });
}));
step('accept', 'Swap Accepted', 'The classes are swapped', req => swaps.accept(req.user, req.params.id));
step('decline', 'Swap Declined', 'The swap was declined', req => swaps.decline(req.user, req.params.id, req.body.reason));
step('withdraw', 'Swap Withdrawn', 'The request was withdrawn', req => swaps.withdraw(req.user, req.params.id));
step('cancel', 'Swap Cancelled', 'The swap was cancelled', req => swaps.cancel(req.user, req.params.id, req.body.reason));

module.exports = router;
