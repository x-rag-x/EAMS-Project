/**
 * services/autogen/notifier.js
 * Dispatches idempotent in-app notifications (M.Notification) and sanitized HTML emails (sendGenericMail)
 * when an AutoGen run reaches a terminal state (completed, partial, stopped, failed).
 * Failures or hangs in notification/mail delivery never alter the terminal run status.
 */
'use strict';

const crypto = require('node:crypto');
const M = require('../../models');
const ttAccess = require('../ttAccess');
const { sendGenericMail } = require('../../utils/mailer');
const optionWorkspacesSvc = require('./optionWorkspaces');

const DEFAULT_MAIL_TIMEOUT_MS = 8000;

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
}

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
  const safeStatus = escapeHtml(status.toUpperCase());
  const safeHeadline = escapeHtml(headline);
  const safeTrack = escapeHtml(String(run.trackId || run._id || ''));
  const safeUser = escapeHtml(String(run.startedBy || 'Coordinator'));

  const classListHtml = classNames.length
    ? classNames.map(name => `<li>${escapeHtml(name)} — 2 options generated</li>`).join('')
    : '<li>Review run details inside AutoGen Studio</li>';

  const html = [
    '<div style="font-family:Inter,Segoe UI,Arial,sans-serif;max-width:600px;margin:0 auto;color:#111827;">',
    '  <div style="background:#1b5e20;color:#ffffff;padding:16px 20px;border-radius:8px 8px 0 0;">',
    '    <h2 style="margin:0;font-size:18px;">Muster AutoGen Update</h2>',
    `    <div style="font-size:12px;opacity:0.9;margin-top:4px;">Run ${safeTrack} &middot; Status: ${safeStatus}</div>`,
    '  </div>',
    '  <div style="border:1px solid #e5e7eb;border-top:none;padding:20px;border-radius:0 0 8px 8px;">',
    `    <p style="margin:0 0 12px 0;">Hello ${safeUser},</p>`,
    `    <p style="margin:0 0 14px 0;">${safeHeadline}</p>`,
    `    <ul style="margin:0 0 16px 20px;padding:0;line-height:1.6;">${classListHtml}</ul>`,
    `    <p style="margin:0;font-size:13px;color:#374151;">Open AutoGen Studio at <code>${escapeHtml(link)}</code> to review and apply Option 1 or Option 2 per class.</p>`,
    '  </div>',
    '</div>'
  ].join('\n');

  const text = [
    `Muster AutoGen Update (${run.trackId || run._id})`,
    `Status: ${status.toUpperCase()}`,
    headline,
    classNames.length ? `Classes: ${classNames.join(', ')}` : '',
    `Open: ${link}`
  ].filter(Boolean).join('\n');

  const subject = `[Muster AutoGen] Run ${String(run.trackId || run._id || '').slice(0, 32)} ${status}`;
  return { subject, text, html, link, headline };
}

function createNotifier(deps = {}) {
  const RunModel = deps.RunModel || M.AutoGenRun;
  const NotificationModel = deps.NotificationModel || M.Notification;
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
    const { subject, text, html, link, headline } = buildRunEmailContent(run);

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
    if (NotificationModel && (NotificationModel !== M.Notification || ttAccess.isModelQueryable(NotificationModel, 'create'))) {
      try {
        const notifDoc = await NotificationModel.create({
          type: 'timetable-autogen',
          from: 'AutoGen',
          fromRole: 'System',
          toUserId: run.startedByUserId || null,
          toTeacherId: recipientTeacher?._id || (run.startedByUserId || null),
          toTeacherTrackId: recipientTeacher?.trackId || '',
          toTeacherName: run.startedBy || recipientTeacher?.fullName || '',
          message: headline,
          link,
          priority: run.status === 'failed' ? 'High' : 'Normal',
          status: 'Delivered',
          dedupeKey: `autogen:${String(run._id)}`,
          time: new Date()
        });
        statusUpdates['notifications.inApp.status'] = 'sent';
        statusUpdates['notifications.inApp.sentAt'] = new Date();
        statusUpdates['notifications.inApp.notificationId'] = notifDoc?._id || null;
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
  escapeHtml
};
