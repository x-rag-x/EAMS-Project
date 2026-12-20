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

  const roleLabel = role === 'teacher' ? 'Faculty Member' : 'Student';

  // Format loginUrl ensuring a valid absolute URL with protocol scheme
  let loginUrl = (portalUrl || '').trim();
  if (!loginUrl) {
    let domain = (process.env.PRODUCTION_DOMAIN || '').trim();
    if (!domain) domain = 'http://localhost:3000';
    if (!/^https?:\/\//i.test(domain)) {
      domain = (/localhost|127\.0\.0\.1/i.test(domain)) ? `http://${domain}` : `https://${domain}`;
    }
    loginUrl = `${domain.replace(/\/+$/, '')}/index.html`;
  } else if (!/^https?:\/\//i.test(loginUrl)) {
    loginUrl = `http://${loginUrl}`;
  }

  const escapeMailHtml = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const stripHeaderCrlf = (v) => String(v ?? '').replace(/[\r\n\0]+/g, ' ').trim();
  const safeLoginUrl = /^https?:\/\//i.test(loginUrl) ? loginUrl : '';
  const escInst = escapeMailHtml(institutionName);
  const escFull = escapeMailHtml(fullName);
  const escRole = escapeMailHtml(roleLabel);
  const escUser = escapeMailHtml(username);
  const escPass = escapeMailHtml(password);
  const escTo = escapeMailHtml(to);
  const escLoginUrl = escapeMailHtml(safeLoginUrl);

  const subject = `Welcome to Muster – Your ${stripHeaderCrlf(roleLabel)} Account & Credentials`;

  const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: 'Segoe UI', Arial, sans-serif; background-color: #f4f7f4; margin: 0; padding: 24px; color: #1a2e1a; }
    .card { max-width: 580px; margin: 0 auto; background: #ffffff; border-radius: 16px; border: 1.5px solid #a5d6a7; overflow: hidden; box-shadow: 0 4px 24px rgba(27,94,32,0.08); }
    .header { background: linear-gradient(135deg, #1b5e20, #2e7d32); color: #ffffff; padding: 28px 24px; text-align: center; }
    .header h1 { margin: 0; font-size: 22px; font-weight: 700; letter-spacing: -0.2px; }
    .header p { margin: 6px 0 0; font-size: 13px; opacity: 0.9; }
    .body { padding: 28px 24px; }
    .greeting { font-size: 16px; font-weight: 600; margin-bottom: 12px; }
    .intro { font-size: 13.5px; line-height: 1.6; color: #405940; margin-bottom: 20px; }
    .cred-box { background: #e8f5e9; border: 1.5px solid #a5d6a7; border-radius: 12px; padding: 18px; margin-bottom: 22px; }
    .cred-row { display: flex; justify-content: space-between; padding: 6px 0; font-size: 13.5px; border-bottom: 1px solid rgba(27,94,32,0.1); }
    .cred-row:last-child { border-bottom: none; }
    .cred-label { color: #5a7a5a; font-weight: 500; }
    .cred-val { font-weight: 700; color: #1b5e20; font-family: 'Consolas', monospace; }
    .btn { display: inline-block; background: #1b5e20; color: #ffffff !important; text-decoration: none; font-weight: 600; font-size: 14px; padding: 12px 28px; border-radius: 22px; margin-top: 8px; text-align: center; }
    .notice { font-size: 12px; color: #d97706; background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 10px 14px; margin-top: 20px; line-height: 1.5; }
    .footer { background: #fafbfa; padding: 18px 24px; text-align: center; font-size: 11.5px; color: #5a7a5a; border-top: 1px solid rgba(27,94,32,0.08); }
  </style>
</head>
<body>
  <div class="card">
    <div class="header">
      <h1>${escInst}</h1>
      <p>Muster Attendance Management System</p>
    </div>
    <div class="body">
      <div class="greeting">Hello, ${escFull}!</div>
      <div class="intro">
        Your institutional profile has been verified and registered on <b>Muster</b> as a <b>${escRole}</b>.
        You can now access digital attendance tracking, timetable schedules, session records, and institutional tools.
      </div>

      <div class="cred-box">
        <div class="cred-row">
          <span class="cred-label">Login Username:</span>
          <span class="cred-val">${escUser}</span>
        </div>
        <div class="cred-row">
          <span class="cred-label">Initial Password:</span>
          <span class="cred-val">${escPass}</span>
        </div>
        <div class="cred-row">
          <span class="cred-label">Registered Email:</span>
          <span class="cred-val">${escTo}</span>
        </div>
      </div>

      <div style="text-align:center;margin:26px 0 20px;">
        <table role="presentation" border="0" cellpadding="0" cellspacing="0" style="margin:0 auto;border-collapse:collapse;">
          <tr>
            <td align="center" style="border-radius:24px;background:#1b5e20;">
              <a href="${escLoginUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:14px 34px;font-family:'Segoe UI',Arial,sans-serif;font-size:14.5px;color:#ffffff !important;font-weight:700;text-decoration:none;border-radius:24px;background-color:#1b5e20;border:1px solid #1b5e20;cursor:pointer;line-height:1.2;">
                <span style="color:#ffffff !important;text-decoration:none;">Sign in to Muster Portal &rarr;</span>
              </a>
            </td>
          </tr>
        </table>
        <div style="margin-top:12px;font-size:12px;color:#5a7a5a;line-height:1.5;">
          Direct login link: <a href="${escLoginUrl}" target="_blank" rel="noopener noreferrer" style="color:#1b5e20;font-weight:600;text-decoration:underline;word-break:break-all;">${escLoginUrl}</a>
        </div>
      </div>

      <div class="notice">
        <b>Security Notice:</b> You are required to change your temporary password upon your first sign in.
        Never disclose your credentials to anyone.
      </div>
    </div>
    <div class="footer">
      This is an automated notification from ${escInst} Muster.<br>
      If you did not expect this message, please contact your departmental administrator.
    </div>
  </div>
</body>
</html>
  `;

  const textContent = `
Hello ${fullName},

Welcome to ${institutionName} Muster Attendance Management System.
Your account (${roleLabel}) has been verified.

Your Login Credentials:
- Username: ${username}
- Password: ${password}
- Portal URL: ${loginUrl}

Please change your password upon first login.
  `.trim();

  const mailFromName = mailCfg.fromName || 'Muster Institutional Core';
  const mailFromEmail = mailCfg.fromEmail || process.env.GMAIL_SENDER_EMAIL || 'emas.project.siet@gmail.com';

  async function tryGmailApi() {
    try {
      const { getGmailAccessToken } = require('./googleMailer');
      const accessToken = await getGmailAccessToken();
      if (accessToken) {
        const cleanFromName = stripHeaderCrlf(mailFromName);
        const cleanFromEmail = stripHeaderCrlf(mailFromEmail);
        const cleanTo = stripHeaderCrlf(to);
        if (!cleanTo || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(cleanTo)) return null;
        const fromAddr = `${cleanFromName} <${cleanFromEmail}>`;
        const rawMessage = [
          `From: ${fromAddr}`,
          `To: ${cleanTo}`,
          `Subject: =?UTF-8?B?${Buffer.from(stripHeaderCrlf(subject)).toString('base64')}?=`,
          'MIME-Version: 1.0',
          'Content-Type: text/html; charset=UTF-8',
          'Content-Transfer-Encoding: 7bit',
          '',
          htmlContent
        ].join('\r\n');

        const base64UrlMessage = Buffer.from(rawMessage).toString('base64url');

        const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ raw: base64UrlMessage }),
          signal: AbortSignal.timeout(15000)
        });

        const result = await response.json();
        if (result.id) {
          console.log(`[Mailer:GmailAPI] Credentials email delivered to ${to} for user @${username} (Msg ID: ${result.id})`);
          return { sent: true, simulated: false, provider: 'gmail-api', messageId: result.id };
        }
        console.warn('[Mailer:GmailAPI] Gmail API dispatch warning, response:', result);
      }
    } catch (gmailErr) {
      console.warn('[Mailer:GmailAPI] Error dispatching via Gmail API:', gmailErr.message);
    }
    return null;
  }

  async function trySmtp() {
    const transporter = getTransporter(mailCfg);
    if (!transporter) return null;
    try {
      const smtpFallbackEmail = mailCfg.fromEmail || process.env.SMTP_FROM || `noreply@${mailCfg.smtpHost || 'muster.edu'}`;
      const fromAddr = smtpFallbackEmail.includes('<') ? smtpFallbackEmail : `${mailFromName} <${smtpFallbackEmail}>`;
      const info = await transporter.sendMail({
        from: fromAddr,
        to,
        subject,
        text: textContent,
        html: htmlContent
      });
      return { sent: true, simulated: false, provider: 'smtp', messageId: info.messageId };
    } catch (err) {
      console.warn('[Mailer] SMTP delivery error:', err.message);
      return { sent: false, simulated: false, provider: 'smtp', error: 'SMTP delivery failed' };
    }
  }

  if (mailCfg.provider === 'smtp') {
    const smtpRes = await trySmtp();
    if (smtpRes) return smtpRes;
  } else {
    const gmailRes = await tryGmailApi();
    if (gmailRes) return gmailRes;
    const smtpRes = await trySmtp();
    if (smtpRes) return smtpRes;
  }

  // Simulated delivery when no email transport configured
  console.log(`[Mailer:Simulated] Credentials email simulated to ${to} for user @${username}`);
  return { sent: true, simulated: true, provider: 'simulated' };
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

  const stripHdr = (v) => String(v ?? '').replace(/[\r\n\0]+/g, ' ').trim();
  const escTextHtml = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const htmlContent = html || `<div style="font-family:sans-serif;line-height:1.6;color:#333;">${escTextHtml(text || '').replace(/\n/g, '<br>')}</div>`;
  const textContent = text || (html ? html.replace(/<[^>]+>/g, '') : '');
  const mailFromName = stripHdr(mailCfg.fromName || 'Muster Institutional Core');
  const mailFromEmail = stripHdr(mailCfg.fromEmail || process.env.GMAIL_SENDER_EMAIL || 'emas.project.siet@gmail.com');
  const cleanRecipient = stripHdr(to);
  const safeSubject = stripHdr(subject);

  async function tryGmailApi() {
    try {
      const { getGmailAccessToken } = require('./googleMailer');
      const accessToken = await getGmailAccessToken();
      if (accessToken) {
        const fromAddr = `${mailFromName} <${mailFromEmail}>`;
        const validAtts = Array.isArray(attachments) ? attachments.filter(a => a && a.filename && a.content !== undefined) : [];
        const safeMimeType = (m) => {
          const s = stripHdr(m);
          return /^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/.test(s) ? s : 'application/octet-stream';
        };
        let rawLines;
        if (validAtts.length > 0) {
          const boundary = `muster_mix_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
          rawLines = [
            `From: ${fromAddr}`,
            `To: ${cleanRecipient}`,
            `Subject: =?UTF-8?B?${Buffer.from(safeSubject).toString('base64')}?=`,
            'MIME-Version: 1.0',
            `Content-Type: multipart/mixed; boundary="${boundary}"`,
            '',
            `--${boundary}`,
            'Content-Type: text/html; charset=UTF-8',
            'Content-Transfer-Encoding: 7bit',
            '',
            htmlContent
          ];
          for (const att of validAtts) {
            const buf = Buffer.isBuffer(att.content) ? att.content : Buffer.from(String(att.content), 'utf8');
            const safeName = String(att.filename).replace(/[^A-Za-z0-9._-]/g, '_');
            const mime = safeMimeType(att.mimeType);
            rawLines.push(
              `--${boundary}`,
              `Content-Type: ${mime}; name="${safeName}"`,
              `Content-Disposition: attachment; filename="${safeName}"`,
              'Content-Transfer-Encoding: base64',
              '',
              buf.toString('base64').replace(/(.{76})/g, '$1\r\n')
            );
          }
          rawLines.push(`--${boundary}--`);
        } else {
          rawLines = [
            `From: ${fromAddr}`,
            `To: ${cleanRecipient}`,
            `Subject: =?UTF-8?B?${Buffer.from(safeSubject).toString('base64')}?=`,
            'MIME-Version: 1.0',
            'Content-Type: text/html; charset=UTF-8',
            'Content-Transfer-Encoding: 7bit',
            '',
            htmlContent
          ];
        }
        const rawMessage = rawLines.join('\r\n');

        const base64UrlMessage = Buffer.from(rawMessage).toString('base64url');

        const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ raw: base64UrlMessage }),
          signal: AbortSignal.timeout(15000)
        });

        const result = await response.json();
        if (result.id) {
          console.log(`[Mailer:GmailAPI] Email dispatched to ${to} (Msg ID: ${result.id})`);
          return { sent: true, simulated: false, provider: 'gmail-api', messageId: result.id };
        }
        console.warn('[Mailer:GmailAPI] Gmail API dispatch warning, response:', result);
      }
    } catch (gmailErr) {
      console.warn('[Mailer:GmailAPI] Error dispatching via Gmail API:', gmailErr.message);
    }
    return null;
  }

  async function trySmtp() {
    const transporter = getTransporter(mailCfg);
    if (!transporter) return null;
    try {
      const smtpFallbackEmail = mailCfg.fromEmail || process.env.SMTP_FROM || `noreply@${mailCfg.smtpHost || 'muster.edu'}`;
      const fromAddr = smtpFallbackEmail.includes('<') ? smtpFallbackEmail : `${mailFromName} <${smtpFallbackEmail}>`;
      const validAtts = Array.isArray(attachments) ? attachments.filter(a => a && a.filename && a.content !== undefined) : [];
      const info = await transporter.sendMail({
        from: fromAddr,
        to,
        subject,
        text: textContent,
        html: htmlContent,
        ...(validAtts.length ? {
          attachments: validAtts.map(a => ({
            filename: String(a.filename).replace(/[^A-Za-z0-9._-]/g, '_'),
            content: Buffer.isBuffer(a.content) ? a.content : Buffer.from(String(a.content), 'utf8'),
            contentType: a.mimeType || 'application/octet-stream'
          }))
        } : {})
      });
      return { sent: true, simulated: false, provider: 'smtp', messageId: info.messageId };
    } catch (err) {
      console.warn('[Mailer] SMTP delivery error:', err.message);
      return { sent: false, simulated: false, provider: 'smtp', error: 'SMTP delivery failed' };
    }
  }

  if (mailCfg.provider === 'smtp') {
    const smtpRes = await trySmtp();
    if (smtpRes) return smtpRes;
  } else {
    const gmailRes = await tryGmailApi();
    if (gmailRes) return gmailRes;
    const smtpRes = await trySmtp();
    if (smtpRes) return smtpRes;
  }

  // Simulated delivery when no email transport configured
  console.log(`[Mailer:Simulated] Email simulated to ${to}: ${subject}`);
  return { sent: true, simulated: true, provider: 'simulated' };
}

module.exports = {
  sendWelcomeCredentialsMail,
  sendGenericMail,
  getMailerConfig,
  isMailEventEnabled
};
