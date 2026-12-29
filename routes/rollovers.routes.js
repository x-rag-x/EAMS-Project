'use strict';

/** The semester switch: booking it, what is still missing, and force, resume and undo. The job itself runs the steps. */
const express = require('express');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const M = require('../models');
const asyncHandler = require('../utils/asyncHandler');
const { authMiddleware, requireRole, requirePage } = require('../middleware/auth');
const { confirmPassword } = require('../middleware/confirmPassword');
const { validate } = require('../middleware/validate');
const S = require('../validation/rollovers.schema');
const { isHodUser, isSudoAdmin, isSudo } = require('../utils/access');
const { holdsTab } = require('../utils/notificationScope');
const { normalizeYearRange } = require('../utils/yearFormat');
const booking = require('../services/terms/booking');
const { readinessTogether } = require('../services/terms/readiness');

const view = requirePage('manage', 'view', { tab: 'years' });
const edit = requirePage('manage', 'edit', { tab: 'years' });

const sudoOnly = (req, res, next) => (isSudo(req) ? next() : res.status(403).json({ error: 'Only a sudo admin can do this' }));

const shown = r => ({ ...(r.toObject ? r.toObject() : r), readiness: undefined, movingTermIds: undefined });

router.get('/', authMiddleware, view, validate(S['GET /']), asyncHandler(async (req, res) => {
  const { batch, open } = req.query;
  const rows = await M.TermRollover.find({ ...(batch ? { batch: normalizeYearRange(batch) } : {}), ...(open ? { open: true } : {}) }).select('-readiness -movingTermIds').sort({ createdAt: -1 }).limit(200).lean();
  const windows = new Map((await M.SystemMaintenanceWindow.find({ trackId: { $in: rows.map(r => r.windowTrackId).filter(Boolean) } }).select('trackId startTime endTime status').lean()).map(w => [w.trackId, w]));
  res.json({ ok: true, data: rows.map(r => ({ ...r, window: windows.get(r.windowTrackId) || null })) });
}));

router.get('/:id', authMiddleware, view, validate(S['GET /:id']), asyncHandler(async (req, res) => {
  const rollover = await booking.mustFind(req.params.id);
  const window = await M.SystemMaintenanceWindow.findOne({ trackId: rollover.windowTrackId }).select('trackId startTime endTime status').lean();
  res.json({ ok: true, data: { ...shown(rollover), window, undoRefused: await booking.whyNoUndo(rollover) } });
}));

// The checks of now. HODs see the classes of their own department
router.get('/:id/readiness', authMiddleware, requireRole('teacher', 'admin'), validate(S['GET /:id/readiness']), asyncHandler(async (req, res) => {
  const all = isSudoAdmin(req.user) || holdsTab(req.access, 'manage', 'years');
  if (!all && !isHodUser(req.user)) return res.status(403).json({ error: 'Access denied: insufficient page rights' });
  const rollover = await booking.mustFind(req.params.id);
  const same = rollover.status === 'scheduled' ? await M.TermRollover.find({ windowTrackId: rollover.windowTrackId, status: 'scheduled' }).lean() : [rollover];
  const terms = await M.Term.find({ trackId: { $in: same.map(r => r.toTermId) } }).lean();
  const { byBatch } = await readinessTogether(terms.map(term => ({ term, forced: false })));
  const found = byBatch.get(rollover.batch) || { ready: false, classes: [] };
  const classes = all ? found.classes : found.classes.filter(c => c.deptId === String(req.user.deptId || ''));
  return res.json({ ok: true, data: { batch: rollover.batch, semester: rollover.semester, effectiveDate: rollover.effectiveDate, status: rollover.status, ready: classes.every(c => !c.problems.length), classes } });
}));

// POST /api/rollovers/preview: what the form shows before it books. Changes nothing
router.post('/preview', authMiddleware, edit, validate(S['POST /preview']), asyncHandler(async (req, res) => {
  res.json({ ok: true, data: await booking.preview(req.body), windows: await booking.windowsNear(req.body.startDate) });
}));

router.post('/', authMiddleware, edit, validate(S['POST /']), asyncHandler(async (req, res) => {
  const booked = await booking.schedule(req.body, req.user, req);
  res.status(201).json({ ok: true, message: 'Booked', data: booked.map(shown) });
}));

router.patch('/:id', authMiddleware, edit, validate(S['PATCH /:id']), asyncHandler(async (req, res) => {
  res.json({ ok: true, message: 'Saved', data: shown(await booking.reschedule(req.params.id, req.body, req.user, req)) });
}));

router.post('/:id/cancel', authMiddleware, edit, validate(S['POST /:id/cancel']), asyncHandler(async (req, res) => {
  res.json({ ok: true, message: 'Cancelled', data: shown(await booking.cancel(req.params.id, req.body.reason, req.user, req)) });
}));

router.post('/:id/force', authMiddleware, sudoOnly, validate(S['POST /:id/force']), confirmPassword('once'), asyncHandler(async (req, res) => {
  const { rollover, now } = await booking.force(req.params.id, req.body.reason, req.user);
  res.json({ ok: true, message: now ? 'The switch starts now' : 'The switch will not wait for classes that are not ready', data: shown(rollover) });
}));

router.post('/:id/resume', authMiddleware, sudoOnly, validate(S['POST /:id/resume']), asyncHandler(async (req, res) => {
  res.json({ ok: true, message: 'The switch goes on', data: shown(await booking.resume(req.params.id, req.user)) });
}));

router.post('/:id/undo', authMiddleware, sudoOnly, validate(S['POST /:id/undo']), confirmPassword('once'), asyncHandler(async (req, res) => {
  res.json({ ok: true, message: 'The switch is being taken back', data: shown(await booking.undo(req.params.id, req.body.reason, req.user)) });
}));

module.exports = router;
