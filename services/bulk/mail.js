/**
 * services/bulk/mail.js
 * Login emails for approved bulk rows.
 *
 * Mail switch: Settings 'mailer'.enabled only (user decision 2026-11-27).
 *  - On:  approving a row sends the login now (sendWelcomeCredentialsMail) -> mailStatus 'sent'.
 *  - Off: the temporary password is sealed with BULK_SECRET_KEY into pendingSecret -> mailStatus 'queued'.
 *         Sudo Admins send it later from "Login emails waiting" (once, without turning mail on).
 *  - A simulated or failed send counts as not sent -> mailStatus 'failed' (retryable from the queue).
 */
const M = require('../../models');
const { getSettings } = require('../../utils/settingsCache');
const { sendWelcomeCredentialsMail } = require('../../utils/mailer');
const secret = require('./secret');

async function isMailEnabled() {
  try {
    const s = await getSettings(['mailer', 'models']);
    const mailOn = s?.mailer ? (s.mailer.enabled !== false && s.mailer.provider !== 'none' && s.mailer.notifyWelcomeCredentials !== false) : true;
    const bulkMailOn = s?.models ? s.models.bulkMailCredentials !== false : true;
    return mailOn && bulkMailOn;
  } catch (_) {
    return true;
  }
}

function isSafeHttpUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch (_) {
    return false;
  }
}

function portalUrlFrom(req) {
  const configuredPortal = (process.env.PORTAL_URL && String(process.env.PORTAL_URL).trim()) || '';
  if (configuredPortal && isSafeHttpUrl(configuredPortal)) {
    let p = configuredPortal.replace(/\/+$/, '');
    if (!p.endsWith('.html')) p = `${p}/index.html`;
    return p;
  }
  const prodDomain = (process.env.PRODUCTION_DOMAIN && String(process.env.PRODUCTION_DOMAIN).trim()) || '';
  if (prodDomain) {
    const candidate = /^https?:\/\//i.test(prodDomain) ? prodDomain : `https://${prodDomain}`;
    if (isSafeHttpUrl(candidate)) {
      return `${candidate.replace(/\/+$/, '')}/index.html`;
    }
  }
  const allowedOrigins = String(process.env.CORS_ORIGIN || '')
    .split(',')
    .map(s => s.trim().replace(/\/+$/, ''))
    .filter(s => s && isSafeHttpUrl(s));
  if (req) {
    const origin = String((req.get ? req.get('origin') : (req.headers && req.headers.origin)) || '').trim().replace(/\/+$/, '');
    if (origin && allowedOrigins.includes(origin)) {
      return `${origin}/index.html`;
    }
  }
  if (allowedOrigins.length > 0) {
    return `${allowedOrigins[0]}/index.html`;
  }
  return process.env.NODE_ENV === 'production' ? '' : `http://localhost:${process.env.PORT || 3000}/index.html`;
}

function passwordFor(entry) {
  if (entry.data && entry.data.password && String(entry.data.password).trim()) return String(entry.data.password);
  if (entry.pendingSecret) return secret.open(entry.pendingSecret);
  return '';
}

/** Sends one row's login. Mutates entry; never throws for a mail failure. */
async function deliver(batch, entry, portalUrl, { force = false } = {}) {
  const password = passwordFor(entry);
  const to = entry.data && entry.data.email;
  if (!to || !password) {
    entry.mailStatus = 'failed';
    return { sent: false, error: !to ? 'No email address on this row' : 'The first password is no longer stored' };
  }
  let result;
  try {
    result = await sendWelcomeCredentialsMail({
      to,
      fullName: entry.data.fullName || entry.data.name || '',
      username: entry.data.username,
      password,
      role: batch.type === 'teacher' ? 'teacher' : 'student',
      institutionName: 'Muster Institution',
      portalUrl,
      force
    });
  } catch (err) {
    result = { sent: false, error: err.message };
  }
  const ok = Boolean(result && result.sent && !result.simulated);
  entry.emailRecipient = String(to).toLowerCase();
  entry.emailSentAt = new Date();
  if (ok) {
    entry.emailSent = true;
    entry.mailStatus = 'sent';
    entry.pendingSecret = '';
  } else {
    entry.emailSent = false;
    entry.mailStatus = 'failed';
    // Keep a sealed copy so the queue can retry after the commit wipes data.password.
    if (!entry.pendingSecret && secret.hasKey()) entry.pendingSecret = secret.seal(password);
  }
  return { sent: ok, error: ok ? '' : ((result && result.error) || 'The mail server did not accept the message') };
}

/**
 * Called when a row is approved. Mail on: send now. Mail off: queue (seal the password).
 * Throws secret.MissingKeyError when mail is off and BULK_SECRET_KEY is missing (route returns 500).
 * @returns {Promise<{mail:'sent'|'queued'|'failed'|'none', error?:string}>}
 */
async function onRowApproved(batch, entry, { portalUrl, resend = false, defer = false } = {}) {
  if (!entry.data || !entry.data.email) return { mail: 'none' };
  if ((entry.mailStatus === 'sent' || entry.emailSent) && !resend) return { mail: 'sent' };
  const enabled = await isMailEnabled();
  if (!enabled) {
    const password = passwordFor(entry);
    entry.pendingSecret = secret.seal(password);
    entry.mailStatus = 'queued';
    entry.mailQueuedAt = entry.mailQueuedAt || new Date();
    return { mail: 'queued' };
  }
  if (defer) {
    const password = passwordFor(entry);
    if (password && secret.hasKey()) entry.pendingSecret = secret.seal(password);
    entry.mailStatus = 'queued';
    entry.mailQueuedAt = entry.mailQueuedAt || new Date();
    return { mail: 'deferred' };
  }
  const r = await deliver(batch, entry, portalUrl);
  return { mail: r.sent ? 'sent' : 'failed', error: r.error };
}

/**
 * Dispatches login emails for specific verified rows in bounded concurrency batches,
 * updating each row atomically so concurrent batch transitions/saves never collide.
 */
async function sendRowsAsync(batchId, rowNumbers, { portalUrl } = {}) {
  const rowSet = new Set(Array.isArray(rowNumbers) ? rowNumbers : []);
  if (!rowSet.size) return { sent: 0, failed: 0 };
  if (!(await isMailEnabled())) return { sent: 0, failed: 0, disabled: true };
  const batch = await M.BulkImportBatch.findById(batchId, { fileBufferBase64: 0 }).lean();
  if (!batch) return { sent: 0, failed: 0 };

  const targets = (batch.eligibleRows || []).filter(r => r && !r.returned && r.isVerified && !r.emailSent && rowSet.has(r.rowNumber));
  let sent = 0;
  let failed = 0;
  const CONCURRENCY = 5;
  for (let i = 0; i < targets.length; i += CONCURRENCY) {
    const chunk = targets.slice(i, i + CONCURRENCY);
    await Promise.all(chunk.map(async (entry) => {
      const clone = { ...entry, data: { ...(entry.data || {}) } };
      let res;
      try {
        res = await deliver(batch, clone, portalUrl);
      } catch (err) {
        res = { sent: false, error: err.message };
        clone.mailStatus = 'failed';
      }
      if (res.sent) sent++;
      else failed++;

      const upd = {
        $set: {
          'eligibleRows.$.emailSent': Boolean(clone.emailSent),
          'eligibleRows.$.mailStatus': clone.mailStatus || (res.sent ? 'sent' : 'failed'),
          'eligibleRows.$.emailSentAt': clone.emailSentAt || new Date(),
          'eligibleRows.$.emailRecipient': clone.emailRecipient || '',
          'eligibleRows.$.pendingSecret': clone.pendingSecret || ''
        }
      };
      if (res.sent) upd.$inc = { 'mail.sentCount': 1 };
      await M.BulkImportBatch.updateOne(
        { _id: batchId, 'eligibleRows.rowNumber': entry.rowNumber },
        upd
      ).catch(() => {});
    }));
  }

  try {
    const { bus } = require('./progress');
    bus.emit(`batch:${batchId}`, { type: 'mail', data: { sent, failed } });
  } catch (_) {}

  return { sent, failed };
}

function waitingRows(batch) {
  return (batch.eligibleRows || []).filter(r => r && r.isVerified && !r.returned && ['queued', 'failed'].includes(r.mailStatus));
}

/**
 * Sends every waiting login of one batch. Saves the batch.
 * @returns {Promise<{sent:number, failed:number, errors:string[]}>}
 */
async function sendWaiting(batchId, { portalUrl } = {}) {
  const batch = await M.BulkImportBatch.findById(batchId, { fileBufferBase64: 0 });
  if (!batch) return { sent: 0, failed: 0, errors: ['Import not found'] };
  const targets = waitingRows(batch);
  if (!(await isMailEnabled())) {
    return {
      sent: 0,
      failed: 0,
      skipped: targets.length,
      disabled: true,
      errors: ['Mail notifications are turned off in Settings › Mail Notifications. Turn Mail on to send queued login emails.']
    };
  }
  let sent = 0;
  let failed = 0;
  const errors = [];
  for (const entry of targets) {
    let r;
    try {
      r = await deliver(batch, entry, portalUrl);
    } catch (err) {
      r = { sent: false, error: err.message };
      entry.mailStatus = 'failed';
    }
    if (r.sent) sent++;
    else {
      failed++;
      if (errors.length < 5 && r.error) errors.push(`Row ${entry.rowNumber}: ${r.error}`);
    }
  }
  batch.mail = batch.mail || {};
  batch.mail.sentCount = (batch.mail.sentCount || 0) + sent;
  if (!waitingRows(batch).length) {
    batch.mail.sendAt = null;
    batch.mail.onFinalize = false;
  }
  batch.markModified('eligibleRows');
  await batch.save();
  return { sent, failed, errors };
}

function mailCounts(batch) {
  const rows = (batch.eligibleRows || []).filter(r => r && !r.returned);
  return {
    sent: rows.filter(r => r.mailStatus === 'sent' || (r.emailSent && r.mailStatus !== 'queued')).length,
    queued: rows.filter(r => r.isVerified && r.mailStatus === 'queued').length,
    failed: rows.filter(r => r.isVerified && r.mailStatus === 'failed').length
  };
}

module.exports = { isMailEnabled, portalUrlFrom, onRowApproved, sendWaiting, sendRowsAsync, waitingRows, mailCounts, deliver };
