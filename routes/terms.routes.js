'use strict';

/** Terms: one batch in one semester. Dates are entered here; nothing on these routes moves a class to another semester. */
const express = require('express');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const M = require('../models');
const asyncHandler = require('../utils/asyncHandler');
const { authMiddleware, requireRole, requirePage } = require('../middleware/auth');
const { confirmPassword } = require('../middleware/confirmPassword');
const { validate } = require('../middleware/validate');
const S = require('../validation/terms.schema');
const { logAction } = require('../utils/logAction');
const { normalizeYearRange } = require('../utils/yearFormat');
const { toRoman } = require('../utils/semester');
const { knownDates, checkDates, checkWorkingDay, runningSemesters, datesTable } = require('../services/terms/dates');
const { termOf } = require('../services/terms/termOf');
const { linkSets } = require('../services/terms/subjectSets');
const { effectOf, shown, redate } = require('../services/terms/redate');
const booking = require('../services/terms/booking');
const { isSudo } = require('../utils/access');

const staff = requireRole('teacher', 'admin');

// GET /api/terms?batch=&status=
router.get('/', authMiddleware, staff, validate(S['GET /']), asyncHandler(async (req, res) => {
  const { batch, status } = req.query;
  const data = await M.Term.find({ ...(batch ? { batch: normalizeYearRange(batch) } : {}), ...(status ? { status } : {}) }).select('-history').sort({ batch: 1, semester: 1 }).lean();
  res.json({ ok: true, data });
}));

// GET /api/terms/dates: the semester dates table of Manage, Years
router.get('/dates', authMiddleware, requirePage('manage', 'view', { tab: 'years' }), validate(S['GET /dates']), asyncHandler(async (req, res) => {
  res.json({ ok: true, data: await datesTable() });
}));

// GET /api/terms/of?classId=&date=
router.get('/of', authMiddleware, staff, validate(S['GET /of']), asyncHandler(async (req, res) => {
  res.json({ ok: true, data: await termOf(req.query.classId, req.query.date) });
}));

/** Checks the dates and saves them on the term, with its history and the action log. */
async function saveDates(req, res, term) {
  const { startDate, plannedEnd = '' } = req.body;
  const semesters = [...((await runningSemesters()).get(term.batch) || [])].filter(Boolean);
  if (!semesters.length) return res.status(404).json({ error: `No class of batch ${term.batch} was found.` });
  checkDates({ semester: term.semester, startDate, plannedEnd, current: Math.max(...semesters) }, await knownDates(term.batch));
  if (startDate !== term.startDate) await checkWorkingDay(startDate, term.semester);
  const from = term.startDate || '';
  Object.assign(term, { startDate, plannedEnd });
  term.history.push({ at: new Date(), by: req.user.fullName || req.user.name || '', change: from ? 'dates changed' : 'planned', from, to: startDate });
  try {
    await term.save();
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ error: 'Someone else has just entered this semester. Reload the page.' });
    throw err;
  }
  await linkSets(term);
  await logAction(req.user.trackId || req.user._id, req.user.name, req.user.role, 'Semester Dates Saved',
    `${term.batch}, semester ${toRoman(term.semester)}: ${from ? `${from} to ` : ''}${startDate}`, 'year', 'info', req.ip, req.user.sessionId,
    { module: 'manage', subType: 'field-edit', termId: term.trackId });
  return res.status(from ? 200 : 201).json({ ok: true, message: 'Saved', data: term });
}

// POST /api/terms: enters the dates of a semester. A planned term changes nothing by itself.
router.post('/', authMiddleware, requirePage('manage', 'edit', { tab: 'years' }), validate(S['POST /']), asyncHandler(async (req, res) => {
  const batch = normalizeYearRange(req.body.batch);
  const { semester } = req.body;
  if (await M.Term.exists({ batch, semester })) return res.status(409).json({ error: `Semester ${toRoman(semester)} of ${batch} already has dates.` });
  return saveDates(req, res, new M.Term({ batch, semester }));
}));

const loadTerm = asyncHandler(async function loadTerm(req, res, next) {
  req.term = await M.Term.findOne({ trackId: req.params.id });
  return req.term ? next() : res.status(404).json({ error: 'Semester not found' });
});
const isOver = term => ['correcting', 'closed'].includes(term.status);
const OVER = { error: 'This semester is over. Its last day follows the first day of the next one.', code: 'TERM_IN_USE' };

// POST /api/terms/:id/dates/preview: what a new date would change. Saves nothing
router.post('/:id/dates/preview', authMiddleware, requirePage('manage', 'edit', { tab: 'years' }), validate(S['POST /:id/dates/preview']), loadTerm, asyncHandler(async (req, res) => {
  const { term } = req;
  if (isOver(term)) return res.status(409).json(OVER);
  if (term.status === 'active') return res.json({ ok: true, data: { status: 'active', ...shown(await effectOf(term.toObject(), req.body)) } });
  const effect = await booking.previewMove(term, req.body);
  return res.json({ ok: true, data: { status: term.status, registers: 0, subjects: [], ...effect } });
}));

/** The dates of a running semester decide saved registers: a sudo admin, with a reason, and the password for a new first day. */
const runningOnlySudo = asyncHandler(async function runningOnlySudo(req, res, next) {
  const { term } = req;
  if (term.status !== 'active') return next();
  if (!isSudo(req)) return res.status(403).json({ error: 'Only a sudo admin can change a semester that is running.' });
  const moved = req.body.startDate !== term.startDate;
  if (moved) await effectOf(term.toObject(), req.body); // a day that is refused needs no reason and no password
  if ((req.body.reason || '').length < 3) return res.status(400).json({ error: 'Write the reason for the change.', code: 'REASON' });
  if (!moved) return next();
  return confirmPassword('once')(req, res, next);
});

// PATCH /api/terms/:id/dates: a planned term at once, a booked one with its window, a running one with its registers
router.patch('/:id/dates', authMiddleware, requirePage('manage', 'edit', { tab: 'years' }), validate(S['PATCH /:id/dates']), loadTerm, runningOnlySudo, asyncHandler(async (req, res) => {
  const { term } = req;
  if (isOver(term)) return res.status(409).json(OVER);
  if (term.status === 'planned') return saveDates(req, res, term);
  const { startDate, plannedEnd, reason } = req.body;
  if (term.status === 'scheduled') {
    await booking.moveDates(term, { startDate, plannedEnd }, req.user, req);
    return res.json({ ok: true, message: 'Saved', data: await M.Term.findOne({ trackId: term.trackId }).lean() });
  }
  const effect = await redate(term.toObject(), { startDate, plannedEnd, reason, by: req.user.fullName || req.user.name || '' });
  await logAction(req.user.trackId || req.user._id, req.user.name, req.user.role, 'Running Semester Moved',
    `${term.batch}, semester ${toRoman(term.semester)}: ${term.startDate} to ${startDate}, ${effect.registers} registers. ${reason}`, 'year', 'warning', req.ip, req.user.sessionId,
    { module: 'manage', subType: 'field-edit', termId: term.trackId });
  return res.json({ ok: true, message: 'Saved', data: { ...await M.Term.findOne({ trackId: term.trackId }).lean(), effect } });
}));

module.exports = router;
