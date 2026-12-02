const express = require('express');
const asyncHandler = require('../../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../../middleware/paramChecks');
registerParamChecks(router);
const JSZip = require('jszip');
const bcrypt = require('@node-rs/bcrypt');
const M = require('../../models');
const cfg = require('../../config');
const { authMiddleware } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const S = require('../../validation/bulk.schema');
const { loadBatch, isSudoCaller, toClient, requireBulk } = require('../../services/bulk/access');
const { transition } = require('../../services/bulk/stateMachine');
const { postMessage } = require('../../services/bulk/messages');
const { bus } = require('../../services/bulk/progress');
const { get24HourVerificationCount } = require('./batches.routes');
const { normalizeYearRange, toBatchTrackId, buildStudentTrackId } = require('../../utils/yearFormat');
const { sanitizeFullName, splitFirstLastName } = require('../../utils/nameFormat');
const { logAction } = require('../../utils/logAction');
const crypto = require('crypto');
const { sendWelcomeCredentialsMail } = require('../../utils/mailer');
const { notifySudoOnForward, notifySudoOnSubmitFinal, notifyUploaderOnDecision } = require('../../services/bulk/notifications');
const { canVerifyRow, rowHolderName } = require('../../services/bulk/access');
const { postEvent } = require('../../services/bulk/messages');
const { approveRow, afterApprovals } = require('../../services/bulk/verify');

function generateTempPassword(role) {
  const rand = crypto.randomBytes(4).toString('hex');
  return `${role === 'teacher' ? 'Teach' : 'Stud'}#${rand}!`;
}

function getPortalUrl(req) {
  if (process.env.PORTAL_URL && String(process.env.PORTAL_URL).trim()) {
    let p = String(process.env.PORTAL_URL).trim().replace(/\/+$/, '');
    if (!p.endsWith('/index.html') && !p.endsWith('.html')) {
      p = `${p}/index.html`;
    }
    return p;
  }
  const origin = req.get ? req.get('origin') : (req.headers && req.headers.origin);
  if (origin) {
    return `${origin.replace(/\/+$/, '')}/index.html`;
  }
  const host = (req.get ? req.get('host') : (req.headers && req.headers.host)) || 'localhost:3000';
  const protocol = req.protocol || (req.secure ? 'https' : 'http');
  return `${protocol}://${host}/index.html`;
}

// ── RESOLVE SKIPPED ROWS (PERSIST DONE TICKS) ──
router.post('/batches/:id/resolve-skipped', authMiddleware, validate(S['POST /batches/:id/resolve-skipped']), requireBulk('create'), loadBatch('ownerOrSudo'), asyncHandler(async (req, res, next) => {
  try {
    const doneRows = req.body.doneRows || req.body.resolved || [];
    if (!Array.isArray(doneRows)) {
      return res.status(400).json({ error: 'doneRows or resolved must be an array of row numbers' });
    }

    const batch = req.batch;
    let anyChanged = false;

    for (const r of (batch.skippedRows || [])) {
      const match = doneRows.includes(r.rowNumber);
      if (match && (!r.isDone || !r.isResolved)) {
        r.isDone = true;
        r.isResolved = true;
        r.doneAt = new Date();
        anyChanged = true;
      } else if (!match && (r.isDone || r.isResolved)) {
        r.isDone = false;
        r.isResolved = false;
        anyChanged = true;
      }
    }

    if (anyChanged) {
      await batch.save();
    }

    const allDone = (batch.skippedRows || []).every(r => r.isDone || r.isResolved);
    let currentStatus = batch.status;
    if (allDone && batch.status === 'staged') {
      const updated = await transition(batch._id, 'skipped_resolved', {
        from: ['staged'],
        user: req.user
      });
      currentStatus = updated.status;
    }

    res.json({
      ok: true,
      allDone,
      status: currentStatus,
      skippedRows: batch.skippedRows
    });
  } catch (err) {
    return next(err);
  }
}));

// ── FORWARD TO SUDO ADMIN FOR INITIAL APPROVAL ──
router.post('/batches/:id/forward-sudo', authMiddleware, validate(S['POST /batches/:id/forward-sudo']), requireBulk('create'), loadBatch('ownerOrSudo'), asyncHandler(async (req, res, next) => {
  try {
    const batch = req.batch;

    // Guard: All skipped issues must be acknowledged as Done before forwarding
    const unresolvedSkipped = (batch.skippedRows || []).filter(r => !r.isDone && !r.isResolved);
    if (unresolvedSkipped.length > 0) {
      return res.status(409).json({
        error: `Cannot forward: ${unresolvedSkipped.length} skipped row(s) still have unacknowledged issues.`
      });
    }

    const isSudo = isSudoCaller(req.user);
    if (isSudo) {
      // Sudo uploader automatically advances past initial review
      const isAutoVerified = ['dept', 'class', 'subject'].includes(batch.type);
      const nextStatus = isAutoVerified ? 'verified_all' : 'sudo_initial_approved';

      await transition(batch, nextStatus, {
        user: req.user,
        from: ['staged', 'skipped_resolved'],
        details: { autoApproved: true }
      });

      await postMessage(batch._id, {
        kind: 'card',
        card: isAutoVerified ? 'final' : 'verify',
        author: 'system',
        payload: { autoApproved: true, type: batch.type }
      });

      return res.json({
        ok: true,
        status: nextStatus,
        message: 'Auto-approved for verification (uploaded by Sudo)'
      });
    }

    // Standard flow: forward for sudo review
    await transition(batch, 'pending_sudo_initial', {
      user: req.user,
      from: ['staged', 'skipped_resolved']
    });

    await postEvent(batch._id, req.user, `${req.user.name || 'The class advisor'} sent this to Sudo Admin`, { ev: 'sent' });
    logAction({
      trackId: `BULK-${batch.batchTrackId}`,
      action: 'BULK_FORWARD_SUDO',
      req,
      details: { batchId: batch._id, eligible: batch.eligibleCount, skipped: batch.skippedCount }
    }).catch(() => {});

    await postMessage(batch._id, {
      kind: 'card',
      card: 'sudo-review',
      author: 'system',
      payload: { forwarded: true }
    });

    notifySudoOnForward(batch, req.user);

    res.json({
      ok: true,
      status: 'pending_sudo_initial',
      message: 'Batch forwarded for Sudo Admin approval.'
    });
  } catch (err) {
    return next(err);
  }
}));

// ── SUDO ADMIN INITIAL APPROVAL ──
router.post('/batches/:id/approve-initial', authMiddleware, validate(S['POST /batches/:id/approve-initial']), requireBulk('approve'), loadBatch('sudo'), asyncHandler(async (req, res, next) => {
  try {
    const batch = req.batch;
    const isAutoVerified = ['dept', 'class', 'subject'].includes(batch.type);
    const targetStatus = isAutoVerified ? 'verified_all' : 'sudo_initial_approved';

    const approvalData = {
      approved: true,
      approvedBy: req.user.name || 'Sudo Admin',
      approvedAt: new Date(),
      notes: req.body.notes || 'Initial batch import approved'
    };

    await transition(batch, targetStatus, {
      user: req.user,
      from: ['pending_sudo_initial', 'skipped_resolved', 'staged'],
      extraSet: { sudoInitialApproval: approvalData },
      details: approvalData
    });

    await postMessage(batch._id, {
      kind: 'card',
      card: isAutoVerified ? 'final' : 'verify',
      author: 'system',
      actor: req.user,
      payload: { approved: true, notes: approvalData.notes, type: batch.type }
    });

    notifyUploaderOnDecision(batch, 'approved for initial verification', approvalData.notes, req.user);
    await postEvent(batch._id, req.user, `${req.user.name || 'The Sudo Admin'} approved the import`, { ev: 'approved' });
    logAction({
      trackId: `BULK-${batch.batchTrackId}`,
      action: 'BULK_APPROVE_INITIAL',
      req,
      details: { batchId: batch._id }
    }).catch(() => {});

    res.json({
      ok: true,
      status: targetStatus,
      message: isAutoVerified
        ? 'Batch approved — ready for final commit.'
        : 'Batch approved — verification panel is now open.'
    });
  } catch (err) {
    return next(err);
  }
}));

// ── SUDO ADMIN REJECT BATCH ──
const rejectBatchHandler = asyncHandler(async (req, res, next) => {
  try {
    if (typeof req.body.reason !== 'string') {
      return res.status(400).json({ error: 'Rejection reason must be a string.' });
    }
    const reason = req.body.reason.trim();
    if (!reason || reason.length < 3) {
      return res.status(400).json({ error: 'A rejection reason is required (at least 3 characters).' });
    }

    const rejection = {
      by: req.user.name || 'Sudo Admin',
      at: new Date(),
      reason,
      stage: req.batch.status
    };

    // New flow: at either approval step a Sudo Admin sends the import back with the reason
    // (approval -> Fixing problems, final -> Verifying). 'rejected' stays for older states only.
    const backTo = { pending_sudo_initial: 'staged', pending_final_approval: 'verifying' }[req.batch.status];
    if (backTo) {
      const sentBack = { by: rejection.by, byId: req.user._id || null, at: rejection.at, reason, stage: req.batch.status };
      await transition(req.batch, backTo, {
        user: req.user,
        from: [req.batch.status],
        extraSet: backTo === 'staged'
          ? { sentBack, sudoInitialApproval: { approved: false, approvedBy: '', approvedAt: null, notes: '' } }
          : { sentBack },
        details: sentBack
      });
      await postEvent(req.batch._id, req.user, `${rejection.by} sent it back: \u201c${reason}\u201d`, { ev: 'sentback', tone: 'red', data: { reason } });
      notifyUploaderOnDecision(req.batch, 'sent back', reason, req.user);
      logAction({
        trackId: `BULK-${req.batch.batchTrackId}`,
        action: 'BULK_SEND_BACK',
        req,
        details: { batchId: req.batch._id, from: req.batch.status, to: backTo }
      }).catch(() => {});
      return res.json({ ok: true, status: backTo, message: backTo === 'staged' ? 'Sent back to the class advisor to fix.' : 'Sent back for verification.' });
    }

    await transition(req.batch, 'rejected', {
      user: req.user,
      from: ['pending_sudo_initial', 'pending_final_approval', 'staged', 'skipped_resolved', 'sudo_initial_approved', 'verifying', 'verified_all'],
      extraSet: { rejection },
      details: rejection
    });

    await M.BulkImportBatch.updateOne(
      { _id: req.batch._id },
      { $unset: { 'eligibleRows.$[].data.password': '', 'skippedRows.$[].data.password': '' } }
    );

    await postMessage(req.batch._id, {
      kind: 'card',
      card: 'rejected',
      author: 'system',
      actor: req.user,
      payload: rejection
    });

    notifyUploaderOnDecision(req.batch, 'rejected', reason, req.user);

    res.json({
      ok: true,
      status: 'rejected',
      message: 'Batch import rejected by Sudo Admin'
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/batches/:id/reject', authMiddleware, validate(S['POST /batches/:id/reject']), requireBulk('approve'), loadBatch('sudo'), rejectBatchHandler);
router.post('/batches/:id/reject-initial', authMiddleware, validate(S['POST /batches/:id/reject-initial']), requireBulk('approve'), loadBatch('sudo'), rejectBatchHandler);

// ── VERIFY INDIVIDUAL ENTRY (APPROVE A ROW; 500/24h LIMIT; LOGIN EMAIL OR QUEUE) ──
// The owner may approve any row; a verify-share only their assigned rows; Sudo/Super Admins never
// (they review every change at final approval), except a Sudo Admin's own import.
router.post('/batches/:id/verify-entry', authMiddleware, validate(S['POST /batches/:id/verify-entry']), requireBulk('view'), loadBatch('verifier'), asyncHandler(async (req, res, next) => {
  try {
    const batch = req.batch;
    if (!['sudo_initial_approved', 'verifying'].includes(batch.status)) {
      return res.status(409).json({ error: 'Rows can be approved only while the import is being verified.' });
    }
    const { rowNumber, updatedData, resendEmail } = req.body;

    const entry = (batch.eligibleRows || []).find(r => r.rowNumber === rowNumber);
    if (!entry || entry.returned) {
      return res.status(404).json({ error: `Row ${rowNumber} is not in this import` });
    }
    if (!canVerifyRow(req.user, batch, rowNumber)) {
      return res.status(403).json({ error: `Assigned to ${rowHolderName(batch, rowNumber)}` });
    }

    // 24-HOUR RATE LIMIT CHECK (Max 500 entries in 24 hours for student/teacher)
    if (['student', 'teacher'].includes(batch.type) && !entry.isVerified) {
      const current24hCount = await get24HourVerificationCount();
      if (current24hCount >= 500) {
        return res.status(429).json({
          error: 'Daily verification limit reached (500/500 entries verified in the last 24 hours). Please wait 24 hours to proceed.',
          current24hCount
        });
      }
    }

    // Readable errors (bad field values, missing BULK_SECRET_KEY) carry status + expose for the error handler
    const result = await approveRow(batch, entry, req, { updatedData, resend: Boolean(resendEmail) });
    await batch.save();

    const after = await afterApprovals(batch, req, { queuedNow: result.mail === 'queued' ? 1 : 0 });

    bus.emit(`batch:${batch._id}`, {
      type: 'row',
      data: {
        rowNumber,
        isVerified: true,
        verifiedBy: entry.verifiedBy,
        verifiedCount: after.verifiedCount,
        totalEligible: after.total,
        mail: result.mail,
        edits: result.edits
      }
    });

    logAction({
      trackId: entry.data.trackId || `BULK-${batch.batchTrackId || batch._id}`,
      action: 'BULK_VERIFY_ROW',
      req,
      details: {
        batchId: batch._id,
        rowNumber,
        type: batch.type,
        edits: result.edits,
        mail: result.mail,
        identifier: entry.data.registerNo || entry.data.employeeNo || entry.data.username
      }
    }).catch(console.error);

    res.json({
      ok: true,
      rowNumber,
      isVerified: true,
      verifiedCount: after.verifiedCount,
      total: after.total,
      allVerified: after.verifiedCount >= after.total,
      movedToFinal: after.movedToFinal,
      mail: result.mail,
      mailError: result.mailError || undefined,
      edits: result.edits,
      emailSent: entry.emailSent
    });
  } catch (err) {
    return next(err);
  }
}));

// ── APPROVE SELECTED ROWS (SAME RULES AS verify-entry) ──
router.post('/batches/:id/verify-entries', authMiddleware, validate(S['POST /batches/:id/verify-entries']), requireBulk('view'), loadBatch('verifier'), asyncHandler(async (req, res, next) => {
  try {
    const batch = req.batch;
    if (!['sudo_initial_approved', 'verifying'].includes(batch.status)) {
      return res.status(409).json({ error: 'Rows can be approved only while the import is being verified.' });
    }
    const wanted = Array.from(new Set(req.body.rowNumbers || []));
    const byRow = new Map((batch.eligibleRows || []).map(r => [r.rowNumber, r]));
    const notMine = wanted.filter(n => !canVerifyRow(req.user, batch, n));
    if (notMine.length) {
      return res.status(403).json({ error: `Row ${notMine[0]} is assigned to ${rowHolderName(batch, notMine[0])}` });
    }
    const todo = wanted.map(n => byRow.get(n)).filter(e => e && !e.returned && !e.isVerified);
    if (!todo.length) return res.json({ ok: true, approved: 0, message: 'Those rows are already approved.' });

    if (['student', 'teacher'].includes(batch.type)) {
      const used = await get24HourVerificationCount();
      if (used + todo.length > 500) {
        return res.status(429).json({ error: `Daily verification limit: ${Math.max(0, 500 - used)} more rows can be approved in the next 24 hours.` });
      }
    }

    let queued = 0;
    let sent = 0;
    for (const entry of todo) {
      const r = await approveRow(batch, entry, req, {});
      if (r.mail === 'queued') queued++;
      if (r.mail === 'sent') sent++;
    }
    await batch.save();
    const after = await afterApprovals(batch, req, { queuedNow: queued });

    bus.emit(`batch:${batch._id}`, { type: 'row', data: { rowNumbers: todo.map(e => e.rowNumber), isVerified: true, verifiedCount: after.verifiedCount, totalEligible: after.total } });

    logAction({
      trackId: `BULK-${batch.batchTrackId || batch._id}`,
      action: 'BULK_VERIFY_ROWS',
      req,
      details: { batchId: batch._id, count: todo.length, queued, sent }
    }).catch(console.error);

    res.json({ ok: true, approved: todo.length, queued, sent, verifiedCount: after.verifiedCount, total: after.total, movedToFinal: after.movedToFinal });
  } catch (err) {
    return next(err);
  }
}));

// ── VERIFY ALL REMAINING ENTRIES (WITH 500/24h LIMIT) ──
router.post('/batches/:id/verify-all', authMiddleware, validate(S['POST /batches/:id/verify-all']), requireBulk('create'), loadBatch('ownerOrSudo'), asyncHandler(async (req, res, next) => {
  try {
    const batch = req.batch;
    if (!isSudoCaller(req.user)) {
      return res.status(403).json({ error: 'Approve rows from the rows panel. Approving everything at once is for Sudo Admin imports only.' });
    }
    if (!['sudo_initial_approved', 'verifying'].includes(batch.status)) {
      return res.status(409).json({ error: `Cannot verify entries in batch status "${batch.status}" — must be sudo_initial_approved or verifying.` });
    }

    const unverified = (batch.eligibleRows || []).filter(r => !r.isVerified);
    if (!unverified.length) {
      return res.json({ ok: true, message: 'All entries already verified.' });
    }

    const current24hCount = await get24HourVerificationCount();
    const quotaRemaining = Math.max(0, 500 - current24hCount);
    if (quotaRemaining === 0) {
      return res.status(429).json({
        error: 'Daily verification limit reached (500/500 entries verified in the last 24 hours).',
        current24hCount
      });
    }

    const portalUrl = getPortalUrl(req);
    const toProcess = unverified.slice(0, quotaRemaining);
    let emailsDispatched = 0;
    for (const entry of toProcess) {
      if (!entry.data.password || !String(entry.data.password).trim()) {
        entry.data.password = generateTempPassword(batch.type);
      }

      const recipientEmail = entry.data.email;
      const recipientName = entry.data.fullName || entry.data.name || '';
      const identifier = entry.data.registerNo || entry.data.employeeNo || entry.data.username || '';

      if (recipientEmail && !entry.emailSent) {
        try {
          const emailResult = await sendWelcomeCredentialsMail({
            to: recipientEmail,
            fullName: recipientName,
            username: entry.data.username,
            password: entry.data.password,
            role: batch.type === 'teacher' ? 'teacher' : 'student',
            institutionName: 'Muster Institution',
            portalUrl
          });
          if (emailResult.sent && !emailResult.simulated) emailsDispatched++;
          entry.emailSent = Boolean(emailResult.sent && !emailResult.simulated);
          entry.emailSentAt = new Date();
          entry.emailRecipient = recipientEmail;
        } catch (_) {}
      }

      entry.isVerified = true;
      entry.verifiedAt = new Date();
      entry.verifiedBy = (req.user.name || 'Admin') + ' [BATCH]';

      if (!Array.isArray(batch.verificationAudit)) {
        batch.verificationAudit = [];
      }
      batch.verificationAudit.push({
        rowNumber: entry.rowNumber,
        entityName: recipientName,
        identifier,
        email: recipientEmail || '',
        verifiedBy: (req.user.name || 'Admin') + ' [BATCH]',
        verifiedAt: new Date(),
        ip: req.ip || '',
        userAgent: (req.headers && req.headers['user-agent']) || ''
      });
    }

    batch.verifiedCount = batch.eligibleRows.filter(r => r.isVerified).length;
    await batch.save();

    logAction({
      trackId: `BULK-${batch.batchTrackId || batch.trackId || batch._id}`,
      action: 'BULK_VERIFY_ALL',
      req,
      details: {
        batchId: batch._id,
        type: batch.type,
        processedCount: toProcess.length,
        verifiedCount: batch.verifiedCount,
        emailsDispatched
      }
    }).catch(console.error);

    if (batch.verifiedCount >= batch.eligibleCount) {
      await transition(batch._id, 'verified_all', {
        from: ['sudo_initial_approved', 'verifying'],
        user: req.user
      });
      const existingFinal = await M.BulkChatMessage.findOne({
        batchId: batch._id,
        kind: 'card',
        card: 'final'
      }).lean();
      if (!existingFinal) {
        await postMessage(batch._id, {
          kind: 'card',
          card: 'final',
          author: 'system',
          actor: req.user,
          payload: { eligibleCount: batch.eligibleCount, type: batch.type }
        });
      }
    } else if (batch.status === 'sudo_initial_approved') {
      await transition(batch._id, 'verifying', {
        from: ['sudo_initial_approved'],
        user: req.user
      });
    }

    res.json({
      ok: true,
      processed: toProcess.length,
      emailsDispatched,
      verifiedCount: batch.verifiedCount,
      allVerified: batch.verifiedCount >= batch.eligibleCount
    });
  } catch (err) {
    return next(err);
  }
}));

// ── DEV BYPASS VERIFY (DEVELOPMENT ONLY - A15) ──
router.post('/batches/:id/dev-bypass-verify', authMiddleware, validate(S['POST /batches/:id/dev-bypass-verify']), requireBulk('create'), loadBatch('ownerOrSudo'), asyncHandler(async (req, res, next) => {
  try {
    const isDev = process.env.NODE_ENV === 'development' || cfg.NODE_ENV === 'development';
    if (!isDev) {
      return res.status(403).json({ error: 'Dev bypass is only available in development environment' });
    }

    const batch = req.batch;
    if (!['sudo_initial_approved', 'verifying'].includes(batch.status)) {
      return res.status(409).json({ error: `Cannot verify entries in batch status "${batch.status}" — must be sudo_initial_approved or verifying.` });
    }

    let bypassedCount = 0;

    for (const entry of (batch.eligibleRows || [])) {
      if (!entry.isVerified) {
        entry.isVerified = true;
        entry.devBypass = true;
        entry.verifiedBy = (req.user.name || 'Admin') + ' [DEV_BYPASS]';
        entry.emailSent = false;
        entry.notes = 'DEV bypass: skipped confirmation and credential emails';
        bypassedCount++;
      }
    }

    batch.verifiedCount = batch.eligibleRows.length;
    await batch.save();

    await transition(batch._id, 'verified_all', {
      from: ['sudo_initial_approved', 'verifying'],
      user: req.user
    });

    const existingFinal = await M.BulkChatMessage.findOne({
      batchId: batch._id,
      kind: 'card',
      card: 'final'
    }).lean();
    if (!existingFinal) {
      await postMessage(batch._id, {
        kind: 'card',
        card: 'final',
        author: 'system',
        actor: req.user,
        payload: { eligibleCount: batch.eligibleCount, type: batch.type }
      });
    }

    res.json({
      ok: true,
      bypassedCount,
      message: `DEV: Successfully bypassed verification for ${bypassedCount} entries.`
    });
  } catch (err) {
    return next(err);
  }
}));

// ── SUBMIT FOR FINAL APPROVAL ──
router.post('/batches/:id/submit-final', authMiddleware, validate(S['POST /batches/:id/submit-final']), requireBulk('create'), loadBatch('ownerOrSudo'), asyncHandler(async (req, res, next) => {
  try {
    const batch = req.batch;
    if (batch.verifiedCount < batch.eligibleCount && ['student', 'teacher'].includes(batch.type)) {
      return res.status(409).json({
        error: `Cannot submit: Only ${batch.verifiedCount} of ${batch.eligibleCount} records have been verified.`
      });
    }

    await transition(batch, 'pending_final_approval', {
      user: req.user,
      from: ['verified_all', 'sudo_initial_approved']
    });

    await postMessage(batch._id, {
      kind: 'card',
      card: 'final',
      author: 'system',
      payload: { readyForCommit: true }
    });

    notifySudoOnSubmitFinal(batch, req.user);

    res.json({
      ok: true,
      status: 'pending_final_approval',
      message: 'Batch submitted for final Sudo Admin approval and commit.'
    });
  } catch (err) {
    return next(err);
  }
}));

// ── SUDO APPROVE FINAL & COMMIT TO DATABASE ──
router.post('/batches/:id/approve-final', authMiddleware, validate(S['POST /batches/:id/approve-final']), requireBulk('approve'), loadBatch('sudo'), asyncHandler(async (req, res, next) => {
  try {
    const batch = req.batch;
    if (batch.status === 'committed') {
      return res.status(400).json({ error: 'Batch has already been committed to the live database.' });
    }

    const { runCommitJob } = require('../../services/bulk/commit');

    // Check if synchronous execution requested (e.g. legacy/curl/test)
    if (req.query.sync === 'true' || req.headers['x-sync-commit'] === 'true') {
      await transition(batch, 'committing', {
        user: req.user,
        from: ['pending_final_approval', 'verified_all']
      });
      const result = await runCommitJob(batch._id, req.user, {
        ip: req.ip,
        sessionId: req.user.sessionId,
        userAgent: req.headers['user-agent'],
        notes: req.body.notes
      });
      return res.json({
        ok: true,
        message: `Bulk import complete: ${result.addedCount} records committed to database.`,
        addedCount: result.addedCount,
        commitErrors: result.commitErrors,
        backup: result.backup
      });
    }

    // Modern 202 Accepted Async Job
    await transition(batch, 'committing', {
      user: req.user,
      from: ['pending_final_approval', 'verified_all'],
      extraSet: {
        finalApproval: {
          approved: true,
          approvedBy: req.user.name || 'Sudo Admin',
          approvedAt: new Date(),
          notes: req.body.notes || 'Final approval and commit executed'
        }
      }
    });

    await postMessage(batch._id, {
      kind: 'card',
      card: 'progress',
      author: 'system',
      payload: { jobKind: 'commit' }
    });

    res.status(202).json({
      ok: true,
      status: 'committing',
      message: 'Commit job started in background'
    });

    setImmediate(() => {
      runCommitJob(batch._id, req.user, {
        ip: req.ip,
        sessionId: req.user.sessionId,
        userAgent: req.headers['user-agent'],
        notes: req.body.notes
      }).catch(err => {
        console.error('[Async runCommitJob Uncaught]:', err);
      });
    });
  } catch (err) {
    return next(err);
  }
}));

// ── RETRY BACKUP TO GOOGLE DRIVE ONLY ──
router.post('/batches/:id/retry-backup', authMiddleware, validate(S['POST /batches/:id/retry-backup']), requireBulk('create'), loadBatch('sudo'), asyncHandler(async (req, res, next) => {
  try {
    const { retryBackupOnly } = require('../../services/bulk/commit');
    const backup = await retryBackupOnly(req.batch._id, req.user);
    res.json({ ok: true, backup });
  } catch (err) {
    return next(err);
  }
}));

module.exports = router;
