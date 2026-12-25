/**
 * services/autogen/notifier.js
 * Dispatches one in-app notice and sanitized HTML emails (sendGenericMail)
 * when an AutoGen run reaches a terminal state (completed, partial, stopped, failed).
 * Failures or hangs in notification/mail delivery never alter the terminal run status.
 */
'use strict';

const crypto = require('node:crypto');
const M = require('../../models');
const ttAccess = require('../ttAccess');
const { sendGenericMail } = require('../../utils/mailer');
const { sendNotice } = require('../notify/legacy');
const optionWorkspacesSvc = require('./optionWorkspaces');
const mailFormats = require('../mail/formats');

const DEFAULT_MAIL_TIMEOUT_MS = 8000;

function withTimeout(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function summarizeRunForNotify(run) {
  const results = Array.isArray(run.classResults) ? run.classResults : [];
  const classNames = results.map(c => String(c.className || c.classId || '')).filter(Boolean);
  const count = classNames.length;
  const status = String(run.status || 'completed');
  const runIdStr = String(run._id || run.trackId || '');
  const link = `/timetable/autogen?runId=${encodeURIComponent(runIdStr)}`;

  let headline;
  if (status === 'completed') {
    headline = `AutoGen completed: 2 options ready for ${count || 'selected'} class(es).`;
  } else if (status === 'partial') {
    headline = `AutoGen finished with partial coverage for ${count || 'selected'} class(es). Review both options.`;
  } else if (status === 'stopped') {
    headline = 'AutoGen was stopped early. Best-so-far options saved for review.';
  } else {
    const errText = (run.telemetry && run.telemetry.message) ? String(run.telemetry.message) : 'Unexpected solver interruption';
    headline = `AutoGen failed: ${errText}`;
  }

  return { status, count, classNames, link, headline: headline.slice(0, 480) };
}

function buildRunEmailContent(run) {
  const { status, classNames, link, headline } = summarizeRunForNotify(run);
  const mail = mailFormats.autogenFinished({
    name: run.startedBy || 'Coordinator', trackId: String(run.trackId || run._id || ''), status, headline, classes: classNames, url: link
  });
  return { ...mail, link, headline };
}

function createNotifier(deps = {}) {
  const RunModel = deps.RunModel || M.AutoGenRun;
  const raiseNotice = deps.sendNotice || sendNotice;
  const TeacherModel = deps.TeacherModel === undefined ? M.Teacher : deps.TeacherModel;
  const mailer = typeof deps.mailer === 'function' ? deps.mailer : sendGenericMail;
  const mailTimeoutMs = Math.max(20, Number(deps.mailTimeoutMs || DEFAULT_MAIL_TIMEOUT_MS));

  async function notifyRunFinished(runId) {
    if (!runId) return { ok: false, error: 'Missing runId' };

    if (RunModel === M.AutoGenRun) {
      try {
        await optionWorkspacesSvc.syncOptionWorkspacesFromRun(runId);
      } catch (err) {
        console.warn('[AutoGen Notifier] Option workspace sync warning:', err && err.message ? err.message : err);
      }
    }

    const claimToken = crypto.randomUUID();
    const claimed = await RunModel.findOneAndUpdate(
      { _id: runId, 'notifications.claimedAt': null },
      { $set: { 'notifications.claimedAt': new Date(), 'notifications.claimToken': claimToken } },
      { returnDocument: 'after' }
    );
    if (!claimed) {
      return { ok: true, alreadyClaimed: true };
    }

    const run = typeof claimed.toObject === 'function' ? claimed.toObject() : claimed;
    const { subject, text, html, headline } = buildRunEmailContent(run);

    let recipientTeacher = null;
    if (TeacherModel && run.startedByUserId && ttAccess.isModelQueryable(TeacherModel, 'findById')) {
      try {
        recipientTeacher = await TeacherModel.findById(run.startedByUserId).lean();
      } catch {
        // Teacher lookup failure falls back gracefully to run metadata
      }
    }

    const toEmail = String(run.startedByEmail || recipientTeacher?.email || '').trim();
    const statusUpdates = {};

    // 1. In-App Notification
    if (run.startedByUserId) {
      try {
        const notice = await raiseNotice('tt.autogen', {
          type: 'timetable-autogen',
          from: 'AutoGen',
          fromRole: 'System',
          ...(recipientTeacher ? { toTeacherId: recipientTeacher._id } : { toUserId: run.startedByUserId }),
          message: headline,
          priority: run.status === 'failed' ? 'High' : 'Normal',
          dedupeKey: `autogen:${String(run._id)}`
        }, { reason: 'own_request', once: true, email: false, params: { status: run.status }, subject: { kind: 'autogen', id: run._id } }); // the email below is this module's own
        statusUpdates['notifications.inApp.status'] = notice.recipients ? 'sent' : 'failed';
        statusUpdates['notifications.inApp.sentAt'] = notice.recipients ? new Date() : null;
        statusUpdates['notifications.inApp.notificationId'] = notice._id;
        if (!notice.recipients) statusUpdates['notifications.inApp.error'] = 'Nobody was reached';
      } catch (err) {
        statusUpdates['notifications.inApp.status'] = 'failed';
        statusUpdates['notifications.inApp.error'] = String(err?.message || 'Notification create failed').slice(0, 290);
      }
    }

    // 2. Email Delivery (bounded timeout + reject SMTP simulation fallback as failed)
    if (!toEmail) {
      statusUpdates['notifications.email.status'] = 'skipped';
      statusUpdates['notifications.email.to'] = '';
      statusUpdates['notifications.email.error'] = 'No recipient email configured';
    } else {
      statusUpdates['notifications.email.to'] = toEmail;
      try {
        const mailRes = await withTimeout(
          Promise.resolve(mailer({ to: toEmail, subject, text, html })),
          mailTimeoutMs,
          'AutoGen email delivery'
        );
        if (mailRes && mailRes.sent === true && !mailRes.simulated && !mailRes.error) {
          statusUpdates['notifications.email.status'] = 'sent';
          statusUpdates['notifications.email.sentAt'] = new Date();
        } else {
          statusUpdates['notifications.email.status'] = 'failed';
          statusUpdates['notifications.email.error'] = String(
            mailRes?.error || (mailRes?.simulated ? 'Mail transport unavailable (SMTP fallback)' : 'Mail not sent')
          ).slice(0, 290);
        }
      } catch (err) {
        statusUpdates['notifications.email.status'] = 'failed';
        statusUpdates['notifications.email.error'] = String(err?.message || 'Mail send error').slice(0, 290);
      }
    }

    // Record notification outcomes strictly without mutating terminal run.status
    try {
      await RunModel.updateOne({ _id: run._id }, { $set: statusUpdates });
    } catch {
      // Status already persisted before notification attempt
    }

    return { ok: true, statusUpdates };
  }

  return { notifyRunFinished, buildRunEmailContent };
}

const defaultNotifier = createNotifier();

// Register notification callback on default runner cleanly when loaded
try {
  const defaultRunner = require('./runner');
  if (typeof defaultRunner.setOnRunFinished === 'function') {
    defaultRunner.setOnRunFinished((runId) => defaultNotifier.notifyRunFinished(runId));
  }
} catch {
  // Runner hook registration is optional in isolated unit tests
}

module.exports = {
  createNotifier,
  notifyRunFinished: defaultNotifier.notifyRunFinished,
  buildRunEmailContent,
};
