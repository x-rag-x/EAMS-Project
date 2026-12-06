'use strict';

const express = require('express');
const router = express.Router();
const asyncHandler = require('../utils/asyncHandler');
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);

const { authMiddleware, requirePage } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/maintenance.schema');
const systemMaint = require('../services/systemMaintenance.service');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const { isSudoAdmin } = require('../utils/access');
const { publicSettingsLimiter } = require('../utils/rateLimiters');

const viewMaint = requirePage('control', 'view', { tab: 'maintenance' });
const editMaint = requirePage('control', 'edit', { tab: 'maintenance' });

function requireSudoMaint(req, res, next) {
  if (req.access?.flags?.isSudo || isSudoAdmin(req.user)) return next();
  return res.status(403).json({ error: 'Only Sudo Admin can modify maintenance schedules, blocked roles, or special access.' });
}

async function requireViewOrSpecialMaint(req, res, next) {
  if (req.access?.flags?.isSudo || isSudoAdmin(req.user)) return next();
  const state = await systemMaint.getMaintenanceRuntimeState().catch(() => null);
  if (systemMaint.isUserSpecialAccess(req.user, req.access, state)) return next();
  return viewMaint(req, res, next);
}

// GET /api/system/maintenance/public-status — Read-only status for splash & login pages (no roles, no names)
router.get('/public-status', publicSettingsLimiter, validate(S['GET /public-status']), asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  const status = await systemMaint.getPublicMaintenanceStatus();
  res.json({ ok: true, data: status, ...status });
}));

// GET /api/system/maintenance/special-users — Special access list (visible to Control viewers and Special-Access users)
router.get('/special-users', authMiddleware, requireViewOrSpecialMaint, validate(S['GET /special-users']), asyncHandler(async (req, res) => {
  const data = await systemMaint.listSpecialUsers();
  res.json({ ok: true, data, ...data });
}));

// GET /api/system/maintenance/staff-search — Search active staff for special access (Sudo only)
router.get('/staff-search', authMiddleware, requireSudoMaint, validate(S['GET /staff-search']), asyncHandler(async (req, res) => {
  const q = sanitizeToString(req.query.q) || '';
  const staff = await systemMaint.searchStaffForSpecialAccess(q);
  res.json({ ok: true, data: { staff }, staff });
}));

// POST /api/system/maintenance/special-users — Add special-access staff member (Sudo only, max 5)
router.post('/special-users', authMiddleware, requireSudoMaint, validate(S['POST /special-users']), asyncHandler(async (req, res) => {
  const result = await systemMaint.addSpecialUser(req.body.trackId, req.user, req);
  if (!result.ok) {
    return res.status(result.status || 400).json({ error: result.error });
  }
  res.status(201).json({ ok: true, message: 'Special access granted.', data: result, ...result });
}));

// DELETE /api/system/maintenance/special-users/:trackId — Remove special-access staff member (Sudo only)
router.delete('/special-users/:trackId', authMiddleware, requireSudoMaint, validate(S['DELETE /special-users/:trackId']), asyncHandler(async (req, res) => {
  const result = await systemMaint.removeSpecialUser(req.params.trackId, req.user, req);
  if (!result.ok) {
    return res.status(result.status || 400).json({ error: result.error });
  }
  res.json({ ok: true, message: 'Special access removed.', data: result, ...result });
}));

// GET /api/system/maintenance/diagnostics
router.get('/diagnostics', authMiddleware, viewMaint, validate(S['GET /diagnostics']), asyncHandler(async (req, res) => {
  const windowEnd = sanitizeToString(req.query.windowEnd) || null;
  const rolesRaw = sanitizeToString(req.query.roles) || '';
  const affectedRoles = rolesRaw ? rolesRaw.split(',').map(s => s.trim()).filter(Boolean) : undefined;
  const diag = await systemMaint.getDiagnostics({ windowEnd, affectedRoles });
  res.json({ ok: true, data: diag, ...diag });
}));

// POST /api/system/maintenance/notify-live-attendance
router.post('/notify-live-attendance', authMiddleware, editMaint, validate(S['POST /notify-live-attendance']), asyncHandler(async (req, res) => {
  const result = await systemMaint.notifyLiveAttendanceTeachers(req.user, req);
  res.json({ ok: true, message: result.message, data: result, ...result });
}));

// POST /api/system/maintenance/retry-mail
router.post('/retry-mail', authMiddleware, editMaint, validate(S['POST /retry-mail']), asyncHandler(async (req, res) => {
  const result = await systemMaint.retryFailedLoginEmails(req);
  const msg = result.sent > 0
    ? `Retried mail queue: ${result.sent} sent${result.failed ? `, ${result.failed} failed` : ''}.`
    : (result.failed > 0 ? `Retry finished with ${result.failed} failure(s).` : 'No failed login emails to retry.');
  res.json({ ok: true, message: msg, data: result, ...result });
}));

// GET /api/system/maintenance/slots
router.get('/slots', authMiddleware, viewMaint, validate(S['GET /slots']), asyncHandler(async (req, res) => {
  const weekStart = sanitizeToString(req.query.weekStart) || undefined;
  const data = await systemMaint.getScheduleSlots({ weekStart });
  res.json({ ok: true, data, ...data });
}));

// POST /api/system/maintenance/schedule (Sudo only)
router.post('/schedule', authMiddleware, editMaint, requireSudoMaint, validate(S['POST /schedule']), asyncHandler(async (req, res) => {
  const { startTime, endTime, durationMinutes, durationPreset, headsUpMinutes, freezeMinutes, signOutMinutes, affectedRoles, message } = req.body;
  const result = await systemMaint.scheduleWindow({
    startTime,
    endTime,
    durationMinutes,
    durationPreset,
    headsUpMinutes,
    freezeMinutes,
    signOutMinutes,
    affectedRoles,
    message,
    actor: req.user,
    req
  });
  if (!result.ok) {
    return res.status(result.status || 400).json({ error: result.error, conflicts: result.conflicts || [] });
  }
  res.status(201).json({ ok: true, message: 'Maintenance window scheduled.', data: result.window, window: result.window });
}));

// PUT /api/system/maintenance/schedule/:trackId (Sudo only)
router.put('/schedule/:trackId', authMiddleware, editMaint, requireSudoMaint, validate(S['PUT /schedule/:trackId']), asyncHandler(async (req, res) => {
  const { startTime, endTime, durationMinutes, durationPreset, headsUpMinutes, freezeMinutes, signOutMinutes, affectedRoles, message } = req.body;
  const result = await systemMaint.updateScheduledWindow(req.params.trackId, {
    startTime,
    endTime,
    durationMinutes,
    durationPreset,
    headsUpMinutes,
    freezeMinutes,
    signOutMinutes,
    affectedRoles,
    message,
    actor: req.user,
    req
  });
  if (!result.ok) {
    return res.status(result.status || 400).json({ error: result.error, conflicts: result.conflicts || [] });
  }
  res.json({ ok: true, message: 'Scheduled maintenance window updated.', data: result.window, window: result.window });
}));

// DELETE /api/system/maintenance/schedule/:trackId (Sudo only)
router.delete('/schedule/:trackId', authMiddleware, editMaint, requireSudoMaint, validate(S['DELETE /schedule/:trackId']), asyncHandler(async (req, res) => {
  const result = await systemMaint.cancelScheduledWindow(req.params.trackId, { actor: req.user, req });
  if (!result.ok) {
    return res.status(result.status || 400).json({ error: result.error });
  }
  res.json({ ok: true, message: 'Scheduled maintenance window cancelled.', data: result.window, window: result.window });
}));

// GET /api/system/maintenance/activity-log
router.get('/activity-log', authMiddleware, viewMaint, validate(S['GET /activity-log']), asyncHandler(async (req, res) => {
  const logs = await systemMaint.getActivityLog(req.query.limit || 30);
  res.json({ ok: true, data: { logs }, logs });
}));

module.exports = router;
