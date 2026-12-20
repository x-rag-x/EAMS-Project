/**
 * utils/googleMailer.js
 * Dispatches high UI/UX institutional notifications via Google Mail API (OAuth2)
 * with graceful fallback to Nodemailer or simulated dispatch.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const GMAIL_KEYS_PATH = path.join(os.homedir(), '.gmail-mcp', 'gcp-oauth.keys.json');
const GMAIL_CREDS_PATH = path.join(os.homedir(), '.gmail-mcp', 'credentials.json');

let _cachedAccessToken = null;
let _tokenExpiresAt = 0;

/**
 * Retrieves or refreshes the Google OAuth2 access token for Gmail API.
 */
async function getGmailAccessToken() {
  if (_cachedAccessToken && Date.now() < _tokenExpiresAt - 60000) {
    return _cachedAccessToken;
  }

  let clientId = process.env.GMAIL_CLIENT_ID;
  let clientSecret = process.env.GMAIL_CLIENT_SECRET;
  let refreshToken = process.env.GMAIL_REFRESH_TOKEN;

  // Fallback to local credential files only in explicit dev opt-in
  if ((!clientId || !clientSecret || !refreshToken) && process.env.NODE_ENV === 'development' && process.env.ALLOW_MCP_FALLBACK === 'true') {
    if (fs.existsSync(GMAIL_KEYS_PATH) && fs.existsSync(GMAIL_CREDS_PATH)) {
      try {
        const keysRaw = JSON.parse(fs.readFileSync(GMAIL_KEYS_PATH, 'utf8'));
        const credsRaw = JSON.parse(fs.readFileSync(GMAIL_CREDS_PATH, 'utf8'));
        const installed = keysRaw.installed || keysRaw.web;
        clientId = clientId || installed?.client_id;
        clientSecret = clientSecret || installed?.client_secret;
        refreshToken = refreshToken || credsRaw?.refresh_token;
      } catch (e) {
        // ignore JSON parse error
      }
    }
  }

  if (!clientId || !clientSecret || !refreshToken) {
    return null;
  }

  try {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token'
      })
    });

    const data = await res.json();
    if (data.access_token) {
      _cachedAccessToken = data.access_token;
      _tokenExpiresAt = Date.now() + (parseInt(data.expires_in, 10) || 3600) * 1000;
      return _cachedAccessToken;
    }
    console.warn('[GoogleMailer] Failed to refresh Gmail access token:', data);
    return null;
  } catch (err) {
    console.warn('[GoogleMailer] Error refreshing Gmail access token:', err.message);
    return null;
  }
}

/**
 * Builds a high UI/UX HTML template for System Backup Notifications.
 */
function buildBackupEmailHtml({
  recipientName,
  backupId,
  createdAt,
  totalDocs,
  collectionsSummary,
  driveUrl,
  backupPassword,
  requesterInfo,
  deviceInfo
}) {
  const escH = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const safeDriveUrl = /^https?:\/\//i.test(String(driveUrl || '').trim()) ? String(driveUrl).trim() : '#';
  const collectionRows = Object.entries(collectionsSummary || {})
    .filter(([_, count]) => count > 0)
    .map(
      ([name, count]) => `
      <div style="display:flex;justify-content:space-between;padding:5px 0;font-size:12.5px;border-bottom:1px solid #e2e8f0;">
        <span style="color:#475569;text-transform:capitalize;">${escH(name.replace(/([A-Z])/g, ' $1'))}</span>
        <span style="font-weight:700;color:#1e293b;font-family:monospace;">${escH(count.toLocaleString())}</span>
      </div>`
    )
    .join('');

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Muster Backup Notification</title>
</head>
<body style="margin:0;padding:24px 12px;background-color:#f1f5f9;font-family:'Segoe UI',-apple-system,BlinkMacSystemFont,Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <div style="max-width:620px;margin:0 auto;background:#ffffff;border-radius:18px;border:1px solid #cbd5e1;overflow:hidden;box-shadow:0 10px 25px -5px rgba(0,0,0,0.06),0 8px 10px -6px rgba(0,0,0,0.04);">
    
    <!-- Top Branding Header -->
    <div style="background:linear-gradient(135deg,#064e3b 0%,#047857 50%,#059669 100%);padding:30px 24px;text-align:center;color:#ffffff;">
      <div style="display:inline-block;background:rgba(255,255,255,0.18);padding:6px 14px;border-radius:20px;font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;margin-bottom:10px;">
        Institutional Core Security
      </div>
      <h1 style="margin:0;font-size:22px;font-weight:800;letter-spacing:-0.4px;">Muster Database Snapshot Created</h1>
      <p style="margin:8px 0 0;font-size:13.5px;opacity:0.92;">Google Drive Cloud Backup &amp; Verification Report</p>
    </div>

    <!-- Body Container -->
    <div style="padding:28px 24px;">
      
      <!-- Greeting & Notice -->
      <div style="font-size:15px;line-height:1.6;margin-bottom:20px;">
        Hello <strong>${escH(recipientName || 'Sudo Administrator')}</strong>,<br>
        A complete, encrypted snapshot of the <strong>Muster Attendance Management System</strong> database has been successfully compiled and uploaded to institutional Google Drive storage.
      </div>

      <!-- Main Action Call To Action -->
      <div style="text-align:center;margin:28px 0 32px;">
        <a href="${escH(safeDriveUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background:#059669;color:#ffffff;text-decoration:none;font-weight:700;font-size:14.5px;padding:14px 34px;border-radius:30px;box-shadow:0 4px 14px rgba(5,150,105,0.35);">
          &#9729;&#65039; Access Backup File on Google Drive &rarr;
        </a>
        <div style="margin-top:8px;font-size:11.5px;color:#64748b;">
          Encrypted archive: <code style="background:#f1f5f9;padding:2px 6px;border-radius:4px;color:#0f172a;">${escH(backupId)}.zip</code>
        </div>
      </div>

      <!-- Backup Details Card -->
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:14px;padding:18px 20px;margin-bottom:22px;">
        <div style="font-size:12px;font-weight:800;color:#047857;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:12px;">
          &#128202; Backup Manifest Overview
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">
          <div>
            <div style="font-size:11px;color:#64748b;">Total Records</div>
            <div style="font-size:18px;font-weight:800;color:#0f172a;">${totalDocs.toLocaleString()}</div>
          </div>
          <div>
            <div style="font-size:11px;color:#64748b;">Timestamp (UTC)</div>
            <div style="font-size:12.5px;font-weight:600;color:#0f172a;">${new Date(createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</div>
          </div>
        </div>

        ${backupPassword ? `
        <div style="background:#ecfdf5;border:1.5px dashed #a7f3d0;border-radius:10px;padding:10px 14px;margin-top:10px;">
          <div style="font-size:11px;font-weight:700;color:#065f46;text-transform:uppercase;">Decryption Password / Token</div>
          <div style="font-family:'Courier New',Courier,monospace;font-size:17px;font-weight:800;color:#047857;letter-spacing:2.5px;margin-top:2px;">
            ${escH(backupPassword)}
          </div>
        </div>` : ''}

        <!-- Collections breakdown -->
        <div style="margin-top:16px;">
          <div style="font-size:11.5px;font-weight:700;color:#475569;margin-bottom:6px;">Collections Backed Up:</div>
          ${collectionRows}
        </div>
      </div>

      <!-- Telemetry & Requested User Info Card -->
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:14px;padding:18px 20px;margin-bottom:22px;">
        <div style="font-size:12px;font-weight:800;color:#334155;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:12px;">
          &#128269; Request &amp; Device Telemetry
        </div>
        
        <table style="width:100%;border-collapse:collapse;font-size:12.5px;">
          <tr>
            <td style="padding:4px 0;color:#64748b;width:38%;">Requested By:</td>
            <td style="padding:4px 0;font-weight:600;color:#0f172a;">${escH(requesterInfo.name || 'System Admin')} (@${escH(requesterInfo.username || 'admin')})</td>
          </tr>
          <tr>
            <td style="padding:4px 0;color:#64748b;">Role &amp; Track ID:</td>
            <td style="padding:4px 0;font-weight:600;color:#0f172a;">${escH(requesterInfo.role || 'sudo')} (${escH(requesterInfo.trackId || '—')})</td>
          </tr>
          <tr>
            <td style="padding:4px 0;color:#64748b;">Origin IP Address:</td>
            <td style="padding:4px 0;font-weight:600;color:#0f172a;font-family:monospace;">${escH(deviceInfo.ip || '127.0.0.1')}</td>
          </tr>
          <tr>
            <td style="padding:4px 0;color:#64748b;">Operating System:</td>
            <td style="padding:4px 0;font-weight:600;color:#0f172a;">${escH(deviceInfo.os || 'Unknown OS')}</td>
          </tr>
          <tr>
            <td style="padding:4px 0;color:#64748b;">Browser / Client:</td>
            <td style="padding:4px 0;font-weight:600;color:#0f172a;">${escH(deviceInfo.browser || 'Web Client')}</td>
          </tr>
          ${deviceInfo.screen ? `
          <tr>
            <td style="padding:4px 0;color:#64748b;">Screen Resolution:</td>
            <td style="padding:4px 0;font-weight:600;color:#0f172a;">${escH(deviceInfo.screen)}</td>
          </tr>` : ''}
          <tr>
            <td style="padding:4px 0;color:#64748b;">User-Agent:</td>
            <td style="padding:4px 0;font-size:11px;color:#64748b;word-break:break-all;">${escH(deviceInfo.userAgent || '—')}</td>
          </tr>
        </table>
      </div>

      <!-- Security Advisory Box -->
      <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:12px;padding:14px 16px;font-size:12px;color:#92400e;line-height:1.5;">
        <strong>&#128274; High-Grade Security Invariant:</strong>
        All collections inside this archive are encrypted using <strong>AES-256-GCM authenticated encryption</strong>.
        External archivers cannot read or modify the data without authorization. To restore this snapshot, upload the <code>.zip</code> file via the <strong>Bulk Upload &rarr; Restore from Backup</strong> interface as Sudo Admin.
      </div>

    </div>

    <!-- Footer -->
    <div style="background:#f8fafc;padding:18px 24px;border-top:1px solid #e2e8f0;text-align:center;font-size:11.5px;color:#64748b;">
      Muster Attendance Management System &bull; Automated Security Dispatch<br>
      If you did not authorize this backup request, please review your administrator sessions immediately.
    </div>

  </div>
</body>
</html>
  `;
}

/**
 * Dispatches the backup notification email via Google Mail API.
 */
async function sendBackupNotificationMail({
  to,
  recipientName,
  backupId,
  createdAt,
  totalDocs,
  collectionsSummary,
  driveUrl,
  backupPassword,
  requesterInfo,
  deviceInfo
}) {
  const recipient = (to || '').trim();
  if (!recipient || !recipient.includes('@')) {
    console.warn('[GoogleMailer] No valid recipient email provided:', to);
    return { sent: false, error: 'No valid recipient email provided' };
  }

  let mailCfg = { enabled: true, provider: 'gmail_api', notifySudoOnBackup: true, fromName: 'Muster Institutional Core', fromEmail: '' };
  try {
    const { getMailerConfig } = require('./mailer');
    mailCfg = await getMailerConfig();
  } catch (_) {}
  if (!mailCfg.enabled || mailCfg.provider === 'none' || !mailCfg.notifySudoOnBackup) {
    return { sent: false, simulated: false, disabled: true, provider: 'disabled', error: 'Backup email notifications are turned off in Settings › Mail Notifications.' };
  }

  const subject = `🔒 Muster System Backup Snapshot [${backupId}] – Google Drive Link`;
  const htmlContent = buildBackupEmailHtml({
    recipientName,
    backupId,
    createdAt,
    totalDocs,
    collectionsSummary,
    driveUrl,
    backupPassword,
    requesterInfo,
    deviceInfo
  });

  const accessToken = await getGmailAccessToken();

  if (accessToken) {
    try {
      let fromName = 'Muster Institutional Core';
      let senderEmail = process.env.GMAIL_SENDER_EMAIL || 'emas.project.siet@gmail.com';
      try {
        const { getSettings } = require('./settingsCache');
        const s = await getSettings(['mailer', 'institution']);
        const mailCfg = (s && s.mailer) || {};
        const instCfg = (s && s.institution) || {};
        fromName = String(mailCfg.fromName || mailCfg.senderName || instCfg.institutionName || fromName).trim();
        senderEmail = String(mailCfg.fromEmail || mailCfg.senderEmail || senderEmail).trim();
      } catch (_) {}
      const stripHdr = (v) => String(v ?? '').replace(/[\r\n\0]+/g, ' ').trim();
      fromName = stripHdr(fromName);
      senderEmail = stripHdr(senderEmail);
      const cleanRecip = stripHdr(recipient);
      if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(cleanRecip)) return { sent: false, error: 'Invalid recipient email' };
      const fromAddr = `${fromName} <${senderEmail}>`;
      const rawMessage = [
        `From: ${fromAddr}`,
        `To: ${cleanRecip}`,
        `Subject: =?UTF-8?B?${Buffer.from(stripHdr(subject)).toString('base64')}?=`,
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
        body: JSON.stringify({ raw: base64UrlMessage })
      });

      const result = await response.json();
      if (result.id) {
        console.log(`[GoogleMailer] Successfully dispatched backup notification to ${recipient} (Msg ID: ${result.id})`);
        return { sent: true, provider: 'gmail-api', messageId: result.id };
      }
      console.warn('[GoogleMailer] Gmail API send returned unexpected response:', result);
    } catch (err) {
      console.warn('[GoogleMailer] Gmail API send error:', err.message);
    }
  }

  // Fallback to simulated delivery if Gmail API is unavailable
  console.log(`[GoogleMailer:Simulated] Backup notification dispatched to ${recipient} (Drive URL: ${driveUrl})`);
  return { sent: true, simulated: true, provider: 'simulated' };
}

/**
 * Dispatches one-time file password for Control Data & Safety exports to Sudo Admin.
 */
async function sendExportPasswordMail({ to, recipientName, dataset, format, rowCount, exportPassword, requestedBy }) {
  const recipient = (to || '').trim();
  if (!recipient || !recipient.includes('@')) {
    return { sent: false, error: 'No valid recipient email provided' };
  }

  let mailCfg = { enabled: true, provider: 'gmail_api', fromName: 'Muster Security', fromEmail: '' };
  try {
    const { getMailerConfig } = require('./mailer');
    mailCfg = await getMailerConfig();
  } catch (_) {}
  if (!mailCfg.enabled || mailCfg.provider === 'none') {
    return { sent: false, simulated: false, disabled: true, provider: 'disabled', error: 'Mail notifications are turned off in Settings › Mail Notifications.' };
  }

  const escH = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const stripHdr = (v) => String(v ?? '').replace(/[\r\n\0]+/g, ' ').trim();
  const subject = `🔐 Muster Data Export Key [${stripHdr(String(dataset || 'data').toUpperCase())}]`;
  const htmlContent = `
    <div style="font-family:Poppins,Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#f4f7f4;color:#14241a;">
      <div style="background:#fff;border:1px solid #e2eae1;border-radius:16px;padding:24px;">
        <h2 style="margin:0 0 8px;color:#1b5e20;">Muster Protected Export</h2>
        <p style="margin:0 0 16px;color:#55705a;font-size:13.5px;">Hello ${escH(recipientName || 'Sudo Admin')}, ${escH(requestedBy || 'an admin')} generated a password-protected export.</p>
        <div style="background:#f3f6f3;border-radius:10px;padding:12px 16px;font-size:13px;margin-bottom:16px;">
          <div><strong>Dataset:</strong> ${escH(dataset)}</div>
          <div><strong>Format:</strong> ${escH(String(format || 'json').toUpperCase())}</div>
          <div><strong>Records:</strong> ${Number(rowCount || 0).toLocaleString('en-IN')}</div>
        </div>
        <div style="background:#e8f5e9;border:1px solid #c9e8cd;border-radius:10px;padding:14px 16px;text-align:center;">
          <div style="font-size:11px;font-weight:700;letter-spacing:.08em;color:#55705a;text-transform:uppercase;">One-time File Password</div>
          <div style="font-family:'JetBrains Mono',monospace;font-size:20px;font-weight:700;color:#1b5e20;letter-spacing:3px;margin-top:4px;">${escH(exportPassword)}</div>
        </div>
      </div>
    </div>`;

  const accessToken = await getGmailAccessToken();
  if (accessToken) {
    try {
      const fromName = stripHdr(mailCfg.fromName || 'Muster Security');
      const senderEmail = stripHdr(mailCfg.fromEmail || process.env.GMAIL_SENDER_EMAIL || 'emas.project.siet@gmail.com');
      const cleanRecip = stripHdr(recipient);
      const rawMessage = [
        `From: ${fromName} <${senderEmail}>`,
        `To: ${cleanRecip}`,
        `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`,
        'MIME-Version: 1.0',
        'Content-Type: text/html; charset=UTF-8',
        'Content-Transfer-Encoding: 7bit',
        '',
        htmlContent
      ].join('\r\n');
      const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw: Buffer.from(rawMessage).toString('base64url') })
      });
      const result = await res.json();
      if (result.id) return { sent: true, provider: 'gmail-api', messageId: result.id };
    } catch (err) {
      console.warn('[GoogleMailer] Export mail error:', err.message);
    }
  }
  return { sent: true, simulated: true, provider: 'simulated' };
}

module.exports = {
  sendBackupNotificationMail,
  sendExportPasswordMail,
  getGmailAccessToken
};
