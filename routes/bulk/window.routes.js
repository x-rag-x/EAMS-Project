/**
 * routes/bulk/window.routes.js
 * Student import window (PROMPT §7.2). Read: anyone with bulk access. Change: Sudo Admin only.
 */
const express = require('express');
const asyncHandler = require('../../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../../middleware/paramChecks');
registerParamChecks(router);
const M = require('../../models');
const { authMiddleware } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const S = require('../../validation/bulk.schema');
const { requireBulk, isSudoCaller } = require('../../services/bulk/access');
const { currentWindow, windowInfo, effectiveStatus } = require('../../services/bulk/window');
const { notifyTeachers } = require('../../services/bulk/notifications');
const { logAction } = require('../../utils/logAction');
const { bulkActionLimiter } = require('../../utils/rateLimiters');

function sudoOnly(req, res, next) {
  if (!isSudoCaller(req.user)) return res.status(403).json({ error: 'Only Sudo Admins can manage the import window.' });
  return next();
}

function audit(req, action, details) {
  logAction({
    userId: req.user.trackId || req.user._id,
    userName: req.user.name || '',
    role: req.user.role || '',
    action,
    details,
    category: 'settings',
    severity: 'info',
    req,
    module: 'admin',
    subType: 'bulk-import'
  }).catch(() => {});
}

const fmtDay = d => new Date(d).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });

/**
 * Classes in the window's departments that have an advisor, with their latest student import.
 * Exported for the overview.
 */
async function windowSections(info) {
  const q = { $or: [{ advisorTeacherId: { $ne: null } }, { secondaryAdvisorTeacherId: { $ne: null } }] };
  if (info && info.deptIds && info.deptIds.length) q.deptId = { $in: info.deptIds };
  const classes = await M.Class.find(q)
    .select('name batch deptId deptName deptCode advisorTeacherId advisorTeacherName secondaryAdvisorTeacherId secondaryAdvisorTeacherName')
    .sort({ deptName: 1, name: 1 }).lean();
  const since = info && info.opensAt ? new Date(info.opensAt) : new Date(new Date().getFullYear(), 0, 1);
  const batches = await M.BulkImportBatch.find({
    type: 'student',
    'uploadedBy.scope.classId': { $in: classes.map(c => String(c._id)) },
    status: { $nin: ['cancelled'] },
    createdAt: { $gte: since }
  }).select('status uploadedBy.scope.classId verifiedCount eligibleCount createdAt title').sort({ createdAt: -1 }).lean();
  const latest = new Map();
  for (const b of batches) {
    const id = b.uploadedBy && b.uploadedBy.scope && String(b.uploadedBy.scope.classId);
    if (id && !latest.has(id)) latest.set(id, b);
  }
  return classes.map(c => {
    const b = latest.get(String(c._id));
    return {
      classId: String(c._id),
      name: c.name,
      batch: c.batch,
      deptId: String(c.deptId),
      deptName: c.deptName || '',
      deptCode: c.deptCode || '',
      advisor: c.advisorTeacherId ? { userId: String(c.advisorTeacherId), name: c.advisorTeacherName || '' } : null,
      secondary: c.secondaryAdvisorTeacherId ? { userId: String(c.secondaryAdvisorTeacherId), name: c.secondaryAdvisorTeacherName || '' } : null,
      status: b ? b.status : 'none',
      batchId: b ? String(b._id) : null,
      verifiedCount: b ? b.verifiedCount : 0,
      eligibleCount: b ? b.eligibleCount : 0
    };
  });
}

function advisorIdsOf(sections) {
  const ids = [];
  for (const s of sections) {
    if (s.advisor) ids.push(s.advisor.userId);
    if (s.secondary) ids.push(s.secondary.userId);
  }
  return Array.from(new Set(ids));
}

// ── CURRENT WINDOW ──
router.get('/window', authMiddleware, validate(S['GET /window']), requireBulk('view'), asyncHandler(async (req, res) => {
  const w = await currentWindow();
  const info = windowInfo(w);
  let history;
  if (isSudoCaller(req.user)) {
    const list = await M.ImportWindow.find({}).sort({ opensAt: -1 }).limit(10).lean();
    history = list.map(x => windowInfo(x));
  }
  const data = { window: info, history };
  res.json({ ok: true, data, ...data });
}));

// ── OPEN (OR SCHEDULE) A WINDOW ──
router.post('/window', authMiddleware, bulkActionLimiter, validate(S['POST /window']), requireBulk('approve'), sudoOnly, asyncHandler(async (req, res) => {
  const opensAt = new Date(req.body.opensAt || Date.now());
  const closesAt = new Date(req.body.closesAt);
  if (!(closesAt > opensAt)) return res.status(400).json({ error: 'The closing date must be after the opening date.' });
  const existing = await M.ImportWindow.find({ status: { $ne: 'closed' } }).lean();
  if (existing.some(w => effectiveStatus(w) !== 'closed')) {
    return res.status(409).json({ error: 'A window is already open or scheduled. Extend or close it instead.' });
  }
  const doc = await M.ImportWindow.create({
    year: req.body.year || opensAt.getFullYear(),
    opensAt,
    closesAt,
    roles: req.body.roles && req.body.roles.length ? req.body.roles : ['classAdvisor', 'secondaryClassAdvisor'],
    deptIds: req.body.deptIds || [],
    status: opensAt <= new Date() ? 'open' : 'scheduled',
    createdBy: req.user.name || '',
    createdById: req.user._id || null,
    history: [{ action: 'created', by: req.user.name || '', detail: `${fmtDay(opensAt)} – ${fmtDay(closesAt)}` }]
  });
  const info = windowInfo(doc);
  if (info.open) {
    const sections = await windowSections(info);
    notifyTeachers(advisorIdsOf(sections), {
      message: `Student import is open until ${fmtDay(closesAt)}. Start your class's import from Bulk imports.`,
      from: req.user.name || 'Muster',
      actor: req.user
    }).catch(() => {});
  }
  audit(req, 'BULK_WINDOW_CREATE', { windowId: String(doc._id), opensAt, closesAt });
  res.status(201).json({ ok: true, message: info.open ? 'Student import is open.' : 'Student import is scheduled.', data: { window: info }, window: info });
}));

// ── EXTEND, CHANGE OR CLOSE ──
router.patch('/window/:id', authMiddleware, bulkActionLimiter, validate(S['PATCH /window/:id']), requireBulk('approve'), sudoOnly, asyncHandler(async (req, res) => {
  const w = await M.ImportWindow.findById(req.params.id);
  if (!w) return res.status(404).json({ error: 'Import window not found' });
  const before = windowInfo(w);
  const notes = [];
  if (req.body.status === 'closed') {
    w.status = 'closed';
    w.closedBy = req.user.name || '';
    w.closedAt = new Date();
    notes.push('closed');
  }
  if (req.body.closesAt) {
    const c = new Date(req.body.closesAt);
    if (!(c > new Date(w.opensAt))) return res.status(400).json({ error: 'The closing date must be after the opening date.' });
    w.closesAt = c;
    if (w.status === 'closed' && req.body.status !== 'closed' && c > new Date()) {
      w.status = 'open';
      w.closedBy = '';
      w.closedAt = null;
    }
    notes.push(`closes ${fmtDay(c)}`);
  }
  if (Array.isArray(req.body.roles)) { w.roles = req.body.roles; notes.push('roles'); }
  if (Array.isArray(req.body.deptIds)) { w.deptIds = req.body.deptIds; notes.push('departments'); }
  if (w.status !== 'closed') w.status = effectiveStatus(w);
  w.history.push({ action: req.body.status === 'closed' ? 'closed' : 'changed', by: req.user.name || '', detail: notes.join(', ') });
  await w.save();
  const info = windowInfo(w);

  const sections = await windowSections(info);
  const msg = !info.open && before.open
    ? 'Student import is now closed. Imports already started can still be finished.'
    : (info.open ? `Student import is open until ${fmtDay(info.closesAt)}.` : '');
  if (msg) notifyTeachers(advisorIdsOf(sections), { message: msg, from: req.user.name || 'Muster', actor: req.user }).catch(() => {});
  audit(req, req.body.status === 'closed' ? 'BULK_WINDOW_CLOSE' : 'BULK_WINDOW_UPDATE', { windowId: String(w._id), changes: notes });
  res.json({ ok: true, message: info.open ? 'Saved.' : 'Student import is closed.', data: { window: info }, window: info });
}));

/**
 * Count classes in the window's departments that do not yet have an advisor assigned.
 */
async function countUnassignedSections(info) {
  const q = { advisorTeacherId: null, secondaryAdvisorTeacherId: null };
  if (info && info.deptIds && info.deptIds.length) q.deptId = { $in: info.deptIds };
  return M.Class.countDocuments(q).catch(() => 0);
}

// ── SECTIONS (ALL DEPARTMENTS / NO WINDOW REQUIRED) ──
router.get('/window/sections', authMiddleware, validate(S['GET /window/sections']), requireBulk('approve'), sudoOnly, asyncHandler(async (req, res) => {
  const [sections, unassignedCount] = await Promise.all([windowSections(null), countUnassignedSections(null)]);
  res.json({ ok: true, data: { sections, unassignedCount }, sections, unassignedCount });
}));

// ── SECTIONS IN THE WINDOW ──
router.get('/window/:id/sections', authMiddleware, validate(S['GET /window/:id/sections']), requireBulk('approve'), sudoOnly, asyncHandler(async (req, res) => {
  const w = await M.ImportWindow.findById(req.params.id).lean();
  if (!w) return res.status(404).json({ error: 'Import window not found' });
  const info = windowInfo(w);
  const [sections, unassignedCount] = await Promise.all([windowSections(info), countUnassignedSections(info)]);
  res.json({ ok: true, data: { sections, unassignedCount }, sections, unassignedCount });
}));

// ── REMIND ADVISORS WHO HAVEN'T STARTED ──
router.post('/window/:id/remind', authMiddleware, bulkActionLimiter, validate(S['POST /window/:id/remind']), requireBulk('approve'), sudoOnly, asyncHandler(async (req, res) => {
  const w = await M.ImportWindow.findById(req.params.id);
  if (!w) return res.status(404).json({ error: 'Import window not found' });
  const info = windowInfo(w);
  if (!info.open) return res.status(409).json({ error: 'The window is closed. Open or extend it before reminding advisors.' });
  let sections = (await windowSections(info)).filter(s => s.status === 'none');
  if (Array.isArray(req.body.classIds) && req.body.classIds.length) {
    const want = new Set(req.body.classIds.map(String));
    sections = sections.filter(s => want.has(s.classId));
  }
  const ids = advisorIdsOf(sections).filter(id => String(id) !== String(req.user._id));
  for (const s of sections) {
    const to = [s.advisor && s.advisor.userId, s.secondary && s.secondary.userId].filter(Boolean);
    await notifyTeachers(to, {
      message: `Reminder: the student import for ${s.name} hasn't started. The window closes ${fmtDay(info.closesAt)}.`,
      from: req.user.name || 'Muster',
      subject: `[Muster] Student import for ${s.name}`,
      actor: req.user
    });
  }
  w.remindersSentAt = new Date();
  w.history.push({ action: 'reminded', by: req.user.name || '', detail: `${ids.length} advisors` });
  await w.save();
  audit(req, 'BULK_WINDOW_REMIND', { windowId: String(w._id), advisors: ids.length, classes: sections.length });
  res.json({ ok: true, reminded: ids.length, classes: sections.length, message: `Reminded ${ids.length} advisor${ids.length === 1 ? '' : 's'}.` });
}));

module.exports = router;
module.exports.windowSections = windowSections;
module.exports.countUnassignedSections = countUnassignedSections;
