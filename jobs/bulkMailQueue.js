/**
 * jobs/bulkMailQueue.js
 * Every 5 minutes: sends queued bulk-import login emails whose "Pick a day" time has come
 * (PROMPT §7.5). Uses the configured mailer once; never changes Settings.
 * "When I finalize this import" is sent by services/bulk/commit.js after the commit.
 */
'use strict';

const mongoose = require('mongoose');
const M = require('../models');

let timer = null;
let isRunning = false;

async function sweep(now = new Date()) {
  if (isRunning) return { batches: 0, sent: 0, failed: 0 };
  if (!mongoose.connection || mongoose.connection.readyState !== 1) return { batches: 0, sent: 0, failed: 0 };
  isRunning = true;
  let sent = 0;
  let failed = 0;
  let batches = 0;
  try {
    const { sendWaiting, isMailEnabled } = require('../services/bulk/mail');
    const { postEvent } = require('../services/bulk/messages');
    if (!(await isMailEnabled())) {
      return { batches: 0, sent: 0, failed: 0, skipped: true, disabled: true };
    }
    const due = await M.BulkImportBatch.find({ 'mail.sendAt': { $ne: null, $lte: now } }).select('_id mail').limit(50).lean();
    for (const b of due) {
      // Claim it so two servers never send the same batch twice.
      const claim = await M.BulkImportBatch.updateOne({ _id: b._id, 'mail.sendAt': b.mail.sendAt }, { $set: { 'mail.sendAt': null } });
      if (!claim.modifiedCount) continue;
      batches++;
      const r = await sendWaiting(b._id, { portalUrl: '' });
      sent += r.sent;
      failed += r.failed;
      await postEvent(b._id, null, `${r.sent} scheduled login email${r.sent === 1 ? '' : 's'} sent${r.failed ? ` · ${r.failed} could not be sent` : ''}`, { ev: 'mail', tone: r.failed ? 'amber' : '' }).catch(() => {});
    }
    return { batches, sent, failed };
  } catch (err) {
    console.error('[BulkMailQueue Job] sweep error:', err.message);
    return { batches, sent, failed, error: err.message };
  } finally {
    isRunning = false;
  }
}

function startJob(intervalMs = 5 * 60 * 1000) {
  if (timer) return;
  timer = setInterval(() => { sweep().catch(() => {}); }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
}

function stopJob() {
  if (timer) clearInterval(timer);
  timer = null;
  isRunning = false;
}

module.exports = { sweep, startJob, stopJob };
