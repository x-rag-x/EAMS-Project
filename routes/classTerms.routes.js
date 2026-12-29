'use strict';

/** The coming semester of single classes: what is missing, and the home hall and class reps chosen for it. */
const express = require('express');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const M = require('../models');
const asyncHandler = require('../utils/asyncHandler');
const { authMiddleware, requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/classTerms.schema');
const { isHodUser, isSudoAdmin } = require('../utils/access');
const { holdsTab } = require('../utils/notificationScope');
const { logAction } = require('../utils/logAction');
const { classByRef } = require('../services/terms/termOf');
const { comingOf, openForCorrection, planOf, savePlan, advisedBy, isAdvisor } = require('../services/terms/plans');

const staff = requireRole('teacher', 'admin');
const office = (req, action) => isSudoAdmin(req.user) || holdsTab(req.access, 'manage', 'years', action);
const ownDept = req => (isHodUser(req.user) && req.user.deptId ? String(req.user.deptId) : '');

/** HODs choose the hall and the reps of their department, advisors the reps of their class. */
function rightsOn(req, cls) {
  const all = office(req, 'edit') || (ownDept(req) && ownDept(req) === String(cls.deptId));
  return { hall: Boolean(all), reps: Boolean(all || isAdvisor(req.user, cls)) };
}

const loadClass = asyncHandler(async function loadClass(req, res, next) {
  const found = await classByRef(req.params.id);
  req.cls = found && await M.Class.findById(found._id).lean();
  if (!req.cls || req.cls.status === 'archived') return res.status(404).json({ error: 'Class not found' });
  req.planRights = rightsOn(req, req.cls);
  return req.planRights.reps ? next() : res.status(403).json({ error: 'Only the HOD, the class advisor or the office can choose this.' });
});

// GET /api/class-terms?deptId=: the coming semester of the classes this person looks after, and what can still be corrected
router.get('/', authMiddleware, staff, validate(S['GET /']), asyncHandler(async (req, res) => {
  const { deptId, mine } = req.query;
  let filter = advisedBy(req.user);
  if (!mine && office(req, 'view')) filter = deptId ? { deptId } : {};
  else if (!mine && ownDept(req)) filter = { deptId: ownDept(req) };
  const [coming, open] = await Promise.all([comingOf(filter), openForCorrection(req.user)]);
  res.json({ ok: true, data: { coming, open } });
}));

router.get('/:id/plan', authMiddleware, staff, validate(S['GET /:id/plan']), loadClass, asyncHandler(async (req, res) => {
  const { rooms, ...plan } = await planOf(req.cls);
  res.json({ ok: true, data: { ...plan, rights: req.planRights, rooms: req.planRights.hall ? rooms : [] } });
}));

// PUT /api/class-terms/:id/plan: `id` is the class. It changes nothing in the running semester
router.put('/:id/plan', authMiddleware, staff, validate(S['PUT /:id/plan']), loadClass, asyncHandler(async (req, res) => {
  const { roomId, repTrackIds } = req.body;
  if (roomId !== undefined && !req.planRights.hall) return res.status(403).json({ error: 'Only the HOD or the office can choose the home hall.' });
  const { term, text } = await savePlan(req.cls, { roomId, repTrackIds });
  await logAction(req.user.trackId || req.user._id, req.user.name, req.user.role, 'Next Semester Plan Saved', text, 'class', 'info', req.ip, req.user.sessionId,
    { module: 'manage', subType: 'field-edit', termId: term.trackId });
  return res.json({ ok: true, message: 'Saved', data: { roomId, repTrackIds } });
}));

module.exports = router;
