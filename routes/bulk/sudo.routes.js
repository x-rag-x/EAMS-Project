/**
 * routes/bulk/sudo.routes.js
 * Sudo Admin pages: overview (S1) and Login emails waiting (S3/S4, PROMPT §7.5).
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
const { postEvent } = require('../../services/bulk/messages');
const { bus } = require('../../services/bulk/progress');
const { sendWaiting, waitingRows, portalUrlFrom, isMailEnabled } = require('../../services/bulk/mail');
const { currentWindow, windowInfo } = require('../../services/bulk/window');
const { windowSections, countUnassignedSections } = require('./window.routes');
const { logAction } = require('../../utils/logAction');
const { bulkActionLimiter, bulkHeavyLimiter } = require('../../utils/rateLimiters');

function sudoOnly(req, res, next) {
  if (!isSudoCaller(req.user)) return res.status(403).json({ error: 'Only Sudo Admins can do this.' });
  return next();
}

function audit(req, action, details) {
  logAction({
    userId: req.user.trackId || req.user._id,
    userName: req.user.name || '',
    role: req.user.role || '',
    action,
    details,
    category: 'data',
    severity: 'info',
    req,
    module: 'admin',
    subType: 'bulk-import'
  }).catch(() => {});
}

const fmtWhen = d => new Date(d).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });

/** Batches that have approved rows whose login email is waiting (queued, or failed and retryable). */
async function waitingBatches(filter = {}) {
  const list = await M.BulkImportBatch.find({
    ...filter,
    eligibleRows: { $elemMatch: { isVerified: true, returned: { $ne: true }, mailStatus: { $in: ['queued', 'failed'] } } }
  }, { fileBufferBase64: 0 }).sort({ updatedAt: -1 }).limit(200);
  return list;
}

function queueItem(b) {
  const rows = waitingRows(b);
  const verifiers = Array.from(new Set(rows.map(r => r.verifiedBy).filter(Boolean)));
  const dates = rows.map(r => r.mailQueuedAt || r.verifiedAt).filter(Boolean).map(d => new Date(d).getTime());
  return {
    batchId: String(b._id),
    trackId: b.batchTrackId,
    title: b.title,
    status: b.status,
    advisor: { userId: b.uploadedBy && b.uploadedBy.userId ? String(b.uploadedBy.userId) : '', name: (b.uploadedBy && b.uploadedBy.name) || '' },
    className: (b.uploadedBy && b.uploadedBy.scope && b.uploadedBy.scope.className) || '',
    count: rows.length,
    queued: rows.filter(r => r.mailStatus === 'queued').length,
    failed: rows.filter(r => r.mailStatus === 'failed').length,
    verifiers,
    oldest: dates.length ? new Date(Math.min(...dates)) : null,
    schedule: { sendAt: (b.mail && b.mail.sendAt) || null, onFinalize: Boolean(b.mail && b.mail.onFinalize), by: (b.mail && b.mail.scheduledBy) || '' },
    kept: Boolean(b.mail && b.mail.keptAt)
  };
}

// ── S1 OVERVIEW ──
router.get('/overview', authMiddleware, validate(S['GET /overview']), requireBulk('view'), sudoOnly, asyncHandler(async (req, res) => {
  const [approvals, finalize, waiting, w] = await Promise.all([
    M.BulkImportBatch.find({ status: 'pending_sudo_initial' }).select('title batchTrackId uploadedBy eligibleCount updatedAt').sort({ updatedAt: 1 }).lean(),
    M.BulkImportBatch.find({ status: 'pending_final_approval' }).select('title batchTrackId uploadedBy eligibleCount updatedAt').sort({ updatedAt: 1 }).lean(),
    waitingBatches(),
    currentWindow()
  ]);
  const info = windowInfo(w);
  const [sections, sectionsUnassigned] = await Promise.all([windowSections(info), countUnassignedSections(info)]);
  const byDept = new Map();
  for (const s of sections) {
    const k = s.deptId;
    if (!byDept.has(k)) byDept.set(k, { deptId: k, name: s.deptName, code: s.deptCode, total: 0, done: 0, inProgress: 0 });
    const d = byDept.get(k);
    d.total++;
    if (s.status === 'committed') d.done++;
    else if (s.status !== 'none') d.inProgress++;
  }
  const queue = waiting.map(queueItem);
  const mailWaiting = queue.reduce((n, q) => n + q.count, 0);
  const pick = (b, kind, count) => ({
    batchId: String(b._id), kind, title: b.title, trackId: b.batchTrackId,
    advisor: (b.uploadedBy && b.uploadedBy.name) || '', count, at: b.updatedAt
  });
  const needs = [
    ...approvals.map(b => pick(b, 'approval', b.eligibleCount)),
    ...finalize.map(b => pick(b, 'finalize', b.eligibleCount)),
    ...queue.filter(q => !q.schedule.sendAt && !q.schedule.onFinalize).map(q => ({ batchId: q.batchId, kind: 'mail', title: q.title, trackId: q.trackId, advisor: q.advisor.name, count: q.count, at: q.oldest }))
  ];
  const data = {
    kpis: {
      approvals: approvals.length,
      finalize: finalize.length,
      mailWaiting,
      sectionsDone: sections.filter(s => s.status === 'committed').length,
      sectionsTotal: sections.length,
      sectionsUnassigned
    },
    mailEnabled: await isMailEnabled(),
    window: info,
    departments: Array.from(byDept.values()).sort((a, b) => a.name.localeCompare(b.name)),
    needs
  };
  res.json({ ok: true, data, ...data });
}));

// ── S4 LOGIN EMAILS WAITING ──
router.get('/mail-queue', authMiddleware, validate(S['GET /mail-queue']), requireBulk('view'), sudoOnly, asyncHandler(async (req, res) => {
  const waiting = (await waitingBatches()).map(queueItem);
  const recent = await M.BulkImportBatch.find({ 'mail.sentCount': { $gt: 0 } })
    .select('title batchTrackId uploadedBy mail updatedAt').sort({ updatedAt: -1 }).limit(20).lean();
  const history = recent.map(b => ({
    batchId: String(b._id), title: b.title, trackId: b.batchTrackId,
    advisor: (b.uploadedBy && b.uploadedBy.name) || '', sent: (b.mail && b.mail.sentCount) || 0, at: b.updatedAt
  }));
  const scheduled = waiting.filter(q => q.schedule.sendAt || q.schedule.onFinalize);
  const data = { mailEnabled: await isMailEnabled(), total: waiting.reduce((n, q) => n + q.count, 0), queue: waiting, scheduled, history };
  res.json({ ok: true, data, ...data });
}));

// ── SEND NOW (one, several or all) ──
router.post('/mail-queue/send', authMiddleware, bulkHeavyLimiter, validate(S['POST /mail-queue/send']), requireBulk('approve'), sudoOnly, asyncHandler(async (req, res) => {
  if (!(await isMailEnabled())) {
    return res.status(403).json({
      error: 'Mail notifications are turned off in Settings › Mail Notifications. Turn Mail on to send queued login emails.',
      code: 'MAIL_DISABLED',
      featureDisabled: true,
      disabledSettings: [{ key: 'mailer.enabled', label: 'Enable Mail Notifications (mailer.enabled)' }]
    });
  }
  const ids = Array.isArray(req.body.batchIds) && req.body.batchIds.length ? req.body.batchIds.map(String) : null;
  const targets = await waitingBatches(ids ? { _id: { $in: ids } } : {});
  if (!targets.length) return res.status(404).json({ error: 'No login emails are waiting.' });
  const portalUrl = portalUrlFrom(req);
  let sent = 0;
  let failed = 0;
  const errors = [];
  for (const b of targets) {
    const r = await sendWaiting(b._id, { portalUrl });
    sent += r.sent;
    failed += r.failed;
    errors.push(...r.errors);
    await postEvent(b._id, req.user, `${req.user.name || 'The Sudo Admin'} sent ${r.sent} login email${r.sent === 1 ? '' : 's'}${r.failed ? ` · ${r.failed} could not be sent` : ''}`, { ev: 'mail', tone: r.failed ? 'amber' : '' });
    bus.emit(`batch:${b._id}`, { type: 'mail', data: { sent: r.sent, failed: r.failed } });
  }
  audit(req, 'BULK_MAIL_SEND', { batches: targets.length, sent, failed });
  const message = failed
    ? `${sent} sent, ${failed} could not be sent. ${errors[0] || 'Check Settings › Mail.'}`
    : `${sent} login email${sent === 1 ? '' : 's'} sent.`;
  res.json({ ok: true, sent, failed, errors: errors.slice(0, 5), message });
}));

// ── PICK A DAY (or "when I finalize this import") ──
router.post('/mail-queue/schedule', authMiddleware, bulkActionLimiter, validate(S['POST /mail-queue/schedule']), requireBulk('approve'), sudoOnly, asyncHandler(async (req, res) => {
  const ids = req.body.batchIds.map(String);
  const onFinalize = req.body.onFinalize === true;
  const sendAt = onFinalize ? null : new Date(req.body.sendAt);
  if (!onFinalize && !(sendAt > new Date())) return res.status(400).json({ error: 'Pick a time in the future.' });
  const targets = await waitingBatches({ _id: { $in: ids } });
  if (!targets.length) return res.status(404).json({ error: 'No login emails are waiting for those imports.' });
  for (const b of targets) {
    await M.BulkImportBatch.updateOne({ _id: b._id }, {
      $set: { 'mail.sendAt': sendAt, 'mail.onFinalize': onFinalize, 'mail.scheduledBy': req.user.name || '', 'mail.scheduledAt': new Date(), 'mail.keptAt': null, 'mail.keptBy': '' }
    });
    const n = waitingRows(b).length;
    const when = onFinalize ? 'when this import is finalized' : `for ${fmtWhen(sendAt)}`;
    await postEvent(b._id, req.user, `${req.user.name || 'The Sudo Admin'} scheduled ${n} login email${n === 1 ? '' : 's'} ${when}`, { ev: 'mail' });
    bus.emit(`batch:${b._id}`, { type: 'mail', data: { scheduled: true, sendAt, onFinalize } });
  }
  audit(req, 'BULK_MAIL_SCHEDULE', { batches: targets.length, sendAt, onFinalize });
  res.json({ ok: true, message: onFinalize ? 'They will be sent when you finalize.' : `Scheduled for ${fmtWhen(sendAt)}.` });
}));

// ── CANCEL A SCHEDULE ──
router.delete('/mail-queue/schedule/:batchId', authMiddleware, bulkActionLimiter, validate(S['DELETE /mail-queue/schedule/:batchId']), requireBulk('approve'), sudoOnly, asyncHandler(async (req, res) => {
  const b = await M.BulkImportBatch.findById(req.params.batchId).select('_id mail').lean();
  if (!b) return res.status(404).json({ error: 'Import not found' });
  await M.BulkImportBatch.updateOne({ _id: b._id }, { $set: { 'mail.sendAt': null, 'mail.onFinalize': false, 'mail.scheduledBy': '', 'mail.scheduledAt': null } });
  await postEvent(b._id, req.user, `${req.user.name || 'The Sudo Admin'} cancelled the scheduled login emails`, { ev: 'mail' });
  audit(req, 'BULK_MAIL_UNSCHEDULE', { batchId: String(b._id) });
  res.json({ ok: true, message: 'Schedule cancelled. The logins keep waiting.' });
}));

// ── KEEP WAITING (hides the in-chat card) ──
router.post('/mail-queue/keep', authMiddleware, bulkActionLimiter, validate(S['POST /mail-queue/keep']), requireBulk('approve'), sudoOnly, asyncHandler(async (req, res) => {
  const b = await M.BulkImportBatch.findById(req.body.batchId).select('_id').lean();
  if (!b) return res.status(404).json({ error: 'Import not found' });
  await M.BulkImportBatch.updateOne({ _id: b._id }, { $set: { 'mail.keptAt': new Date(), 'mail.keptBy': req.user.name || '' } });
  await postEvent(b._id, req.user, `${req.user.name || 'The Sudo Admin'} kept the login emails waiting`, { ev: 'mail' });
  audit(req, 'BULK_MAIL_KEEP', { batchId: String(b._id) });
  res.json({ ok: true, message: 'They keep waiting. Send them any day from Login emails waiting.' });
}));

module.exports = router;
module.exports.queueItem = queueItem;
