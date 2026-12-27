const nodemailer = require('nodemailer');
const { getSettings } = require('./settingsCache');

/**
 * Resolve runtime mailer configuration from cached institutional Settings with env fallback.
 */
async function getMailerConfig() {
  let mail = {};
  let inst = {};
  try {
    const s = await getSettings(['mailer', 'institution']);
    mail = (s && s.mailer) || {};
    inst = (s && s.institution) || {};
  } catch (_) {}

  const smtpPortEnv = parseInt(process.env.SMTP_PORT, 10) || 587;
  const smtpPort = (mail.smtpPort !== undefined && mail.smtpPort !== null && mail.smtpPort !== '')
    ? (Number(mail.smtpPort) || 587)
    : smtpPortEnv;
  const rawPass = mail.smtpPass;
  const hasStoredPass = rawPass && rawPass !== '********' && rawPass !== '__MASKED__' && rawPass !== '[REDACTED]';

  return {
    enabled: mail.enabled !== false,
    provider: String(mail.provider || 'gmail_api').trim().toLowerCase() || 'gmail_api',
    fromName: String(mail.fromName || mail.senderName || inst.institutionName || 'Muster Institutional Core').trim(),
    fromEmail: String(mail.fromEmail || mail.senderEmail || '').trim(),
    smtpHost: String(mail.smtpHost || process.env.SMTP_HOST || '').trim(),
    smtpPort,
    smtpSecure: mail.smtpSecure !== undefined ? Boolean(mail.smtpSecure) : (smtpPort === 465),
    smtpUser: String(mail.smtpUser || process.env.SMTP_USER || '').trim(),
    smtpPass: hasStoredPass ? String(rawPass) : String(process.env.SMTP_PASS || ''),
    notifyOnAbsence: mail.notifyOnAbsence !== undefined ? Boolean(mail.notifyOnAbsence) : (mail.notifyDefaulterAlerts !== false),
    notifyOnLeaveStatus: mail.notifyOnLeaveStatus !== undefined ? Boolean(mail.notifyOnLeaveStatus) : (mail.notifyLeaveStatus !== false),
    notifyOnSudoLogin: mail.notifyOnSudoLogin !== undefined ? Boolean(mail.notifyOnSudoLogin) : (mail.notifySecurityAlerts !== false),
    notifySudoOnBackup: mail.notifySudoOnBackup !== false,
    notifyWelcomeCredentials: mail.notifyWelcomeCredentials !== false
  };
}

function reportFailure() {
  require('../services/opsAlert').raise('email', 'Muster could not send an email. Password codes and login details are not reaching people. Check Settings › Mail Notifications.', { email: false }).catch(() => {});
}

/** No email left the server, so nobody may be told that one was sent. */
function notSent() {
  console.warn('[Mailer] Email not sent: no mail service accepted it');
  reportFailure();
  return { sent: false, simulated: true, provider: 'none', error: 'The email could not be sent. Check the mail settings.' };
}

async function isMailEventEnabled(eventKey) {
  const cfg = await getMailerConfig();
  if (!cfg.enabled || cfg.provider === 'none') return false;
  if (eventKey && cfg[eventKey] === false) return false;
  return true;
}

/**
 * Configure Nodemailer transport using resolved settings or environment variables.
 */
function getTransporter(mailCfg = null) {
  const host = (mailCfg && mailCfg.smtpHost) || process.env.SMTP_HOST;
  const port = (mailCfg && mailCfg.smtpPort) || parseInt(process.env.SMTP_PORT, 10) || 587;
  const secure = (mailCfg && mailCfg.smtpSecure !== undefined) ? Boolean(mailCfg.smtpSecure) : (port === 465);
  const user = (mailCfg && mailCfg.smtpUser) || process.env.SMTP_USER;
  const pass = (mailCfg && mailCfg.smtpPass) || process.env.SMTP_PASS;

  if (host && user && pass) {
    return nodemailer.createTransport({
      host,
      port,
      secure,
      auth: { user, pass },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000
    });
  }

  // Fallback in-memory or simulated transport for environments without external SMTP
  return null;
}

const stripHeader = v => String(v ?? '').replace(/[\r\n\0]+/g, ' ').trim();
const safeFileName = name => String(name).replace(/[^A-Za-z0-9._-]/g, '_');
const bytesOf = content => (Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8'));
const safeMimeType = m => {
  const s = stripHeader(m);
  return /^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/.test(s) ? s : 'application/octet-stream';
};

/** The message as Gmail takes it: headers, the HTML part and any attachments. */
function gmailMessage({ from, to, subject, html, attachments }) {
  const headers = [`From: ${from}`, `To: ${to}`, `Subject: =?UTF-8?B?${Buffer.from(stripHeader(subject)).toString('base64')}?=`, 'MIME-Version: 1.0'];
  const htmlPart = ['Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: 7bit', '', html];
  if (!attachments.length) return [...headers, ...htmlPart].join('\r\n');

  const boundary = `muster_mix_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  return [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    ...htmlPart,
    ...attachments.flatMap(att => [
      `--${boundary}`,
      `Content-Type: ${safeMimeType(att.mimeType)}; name="${safeFileName(att.filename)}"`,
      `Content-Disposition: attachment; filename="${safeFileName(att.filename)}"`,
      'Content-Transfer-Encoding: base64',
      '',
      bytesOf(att.content).toString('base64').replace(/(.{76})/g, '$1\r\n')
    ]),
    `--${boundary}--`
  ].join('\r\n');
}

async function sendByGmail(mailCfg, { fromName, to, subject, html, attachments = [], checkAddress, sentNote }) {
  try {
    const accessToken = await require('./googleMailer').getGmailAccessToken();
    if (!accessToken) return null;
    const cleanTo = stripHeader(to);
    if (checkAddress && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(cleanTo)) return null;
    const oauthSvc = require('../services/googleOAuth.service');
    const configuredFrom = String(mailCfg.fromEmail || '').trim();
    const isPlaceholderFrom = oauthSvc.DEFAULT_SENDER_PLACEHOLDERS.has(configuredFrom.toLowerCase());
    const linkedEmail = isPlaceholderFrom ? await oauthSvc.getLinkedEmail('gmail') : '';
    const fromEmail = stripHeader((!isPlaceholderFrom && configuredFrom) || linkedEmail || process.env.GMAIL_SENDER_EMAIL || configuredFrom || 'emas.project.siet@gmail.com');
    const raw = Buffer.from(gmailMessage({ from: `${stripHeader(fromName)} <${fromEmail}>`, to: cleanTo, subject, html, attachments })).toString('base64url');

    const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw }),
      signal: AbortSignal.timeout(15000)
    });

    const result = await response.json();
    if (result.id) {
      console.log(`[Mailer:GmailAPI] ${sentNote} (Msg ID: ${result.id})`);
      return { sent: true, simulated: false, provider: 'gmail-api', messageId: result.id };
    }
    console.warn('[Mailer:GmailAPI] Gmail API dispatch warning, response:', result);
  } catch (gmailErr) {
    console.warn('[Mailer:GmailAPI] Error dispatching via Gmail API:', gmailErr.message);
  }
  return null;
}

async function sendBySmtp(mailCfg, { fromName, to, subject, text, html, attachments = [] }) {
  const transporter = getTransporter(mailCfg);
  if (!transporter) return null;
  try {
    const fromEmail = mailCfg.fromEmail || process.env.SMTP_FROM || `noreply@${mailCfg.smtpHost || 'muster.edu'}`;
    const info = await transporter.sendMail({
      from: fromEmail.includes('<') ? fromEmail : `${fromName} <${fromEmail}>`,
      to,
      subject,
      text,
      html,
      ...(attachments.length ? {
        attachments: attachments.map(a => ({
          filename: safeFileName(a.filename),
          content: bytesOf(a.content),
          contentType: a.mimeType || 'application/octet-stream'
        }))
      } : {})
    });
    return { sent: true, simulated: false, provider: 'smtp', messageId: info.messageId };
  } catch (err) {
    console.warn('[Mailer] SMTP delivery error:', err.message);
    reportFailure();
    return { sent: false, simulated: false, provider: 'smtp', error: 'SMTP delivery failed' };
  }
}

/** Gmail first unless SMTP is chosen, then SMTP. notSent() when nothing is set up to carry it, or nothing accepted it. */
async function deliver(mailCfg, mail) {
  return (mailCfg.provider !== 'smtp' && await sendByGmail(mailCfg, mail)) || await sendBySmtp(mailCfg, mail) || notSent();
}

/**
 * Send welcome email with login credentials and EAMS overview.
 * @param {Object} params
 * @param {string} params.to - Recipient email
 * @param {string} params.fullName - Recipient name
 * @param {string} params.username - Login username
 * @param {string} params.password - Initial temporary password
 * @param {string} params.role - 'student' | 'teacher'
 * @param {string} [params.institutionName] - Optional institution name
 * @param {string} [params.portalUrl] - Login portal link
 * @returns {Promise<{ sent: boolean, simulated: boolean, messageId?: string, error?: string }>}
 */
async function sendWelcomeCredentialsMail({
  to,
  fullName,
  username,
  password,
  role = 'student',
  institutionName = 'Muster Institution',
  portalUrl = '',
  force = false
}) {
  if (!to || !to.includes('@')) {
    return { sent: false, simulated: true, error: 'No valid recipient email provided' };
  }

  const mailCfg = await getMailerConfig();
  if (!mailCfg.enabled || mailCfg.provider === 'none') {
    return { sent: false, simulated: false, disabled: true, provider: 'disabled', error: 'Mail notifications are turned off in Settings › Mail Notifications.' };
  }
  if (!force && !mailCfg.notifyWelcomeCredentials) {
    return { sent: false, simulated: false, disabled: true, provider: 'disabled', error: 'Welcome email dispatch is turned off in Settings › Mail Notifications.' };
  }

  let loginUrl = (portalUrl || '').trim();
  if (!loginUrl) loginUrl = '/index.html'; // formats.js adds the live address
  else if (!/^https?:\/\//i.test(loginUrl)) loginUrl = `http://${loginUrl}`;

  const { subject, text, html } = require('../services/mail/formats').welcome({
    fullName, username, password, email: to, role, institution: institutionName, url: loginUrl
  });
  return deliver(mailCfg, {
    fromName: mailCfg.fromName || 'Muster Institutional Core',
    to,
    subject,
    text,
    html,
    checkAddress: true,
    sentNote: `Credentials email delivered to ${to} for user @${username}`
  });
}

/**
 * Send a generic institutional email notification with fallback.
 * @param {Object} params
 * @param {string} params.to - Recipient email
 * @param {string} params.subject - Subject line
 * @param {string} [params.text] - Plain text content
 * @param {string} [params.html] - HTML content
 * @param {string} [params.eventKey] - Optional settings.mailer boolean switch name
 * @param {boolean} [params.force] - Bypass mail disabled switches (for locked security notices)
 * @returns {Promise<{ sent: boolean, simulated: boolean, messageId?: string, error?: string }>}
 */
async function sendGenericMail({
  to,
  subject,
  text = '',
  html = '',
  eventKey = '',
  force = false,
  attachments = []
}) {
  if (!to || !to.includes('@')) {
    return { sent: false, simulated: true, error: 'No valid recipient email provided' };
  }

  const mailCfg = await getMailerConfig();
  if (!mailCfg.enabled || mailCfg.provider === 'none') {
    return { sent: false, simulated: false, disabled: true, provider: 'disabled', error: 'Mail notifications are turned off in Settings › Mail Notifications.' };
  }
  if (!force && eventKey && mailCfg[eventKey] === false) {
    return { sent: false, simulated: false, disabled: true, provider: 'disabled', error: 'Mail dispatch for this event is turned off in Settings › Mail Notifications.' };
  }

  return deliver(mailCfg, {
    fromName: stripHeader(mailCfg.fromName || 'Muster Institutional Core'),
    to,
    subject,
    text: text || (html ? html.replace(/<[^>]+>/g, '') : ''),
    // A message without a format of its own still gets the Muster frame.
    html: html || require('../services/mail/formats').plain({ subject, text }).html,
    attachments: Array.isArray(attachments) ? attachments.filter(a => a && a.filename && a.content !== undefined) : [],
    sentNote: `Email dispatched to ${to}`
  });
}

module.exports = {
  sendWelcomeCredentialsMail,
  sendGenericMail,
  getMailerConfig,
  isMailEventEnabled
};
