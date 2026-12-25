'use strict';

/**
 * Renews Muster's Gmail sign-in: node scripts/renew-gmail.js
 * Opens Google in the browser, saves the new GMAIL_REFRESH_TOKEN in .env, and sends one test email
 * from the sender address to itself. Shows no keys, touches no database, changes no other line of .env.
 */
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const dotenv = require('dotenv');

const GOOGLE = {
  signIn: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  send: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send'
};
const SCOPE = 'openid email https://www.googleapis.com/auth/gmail.send'; // send only: Muster never reads the mailbox
const WAIT_MS = 5 * 60 * 1000;

function openBrowser(address) {
  const [cmd, args] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', address]]
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', [address]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

/** The settings text with only the Gmail token replaced. */
function withToken(text, token) {
  const line = /^[ \t]*GMAIL_REFRESH_TOKEN[ \t]*=.*$/gm;
  const found = (text.match(line) || []).length;
  if (found !== 1) throw new Error(`Expected one GMAIL_REFRESH_TOKEN line in .env, found ${found}. Nothing was changed.`);
  return text.replace(line, () => `GMAIL_REFRESH_TOKEN=${token}`);
}

async function renew({ envFile, google = GOOGLE, open = openBrowser, port = 53682, say = console.log, waitMs = WAIT_MS }) {
  const env = dotenv.parse(fs.readFileSync(envFile));
  for (const name of ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_SENDER_EMAIL']) {
    if (!String(env[name] || '').trim()) throw new Error(`${name} is empty in .env.`);
  }
  withToken(fs.readFileSync(envFile, 'utf8'), 'x'); // find a problem with the file before anyone signs in
  const sender = env.GMAIL_SENDER_EMAIL.trim();
  const state = crypto.randomBytes(24).toString('hex');
  const verifier = crypto.randomBytes(48).toString('base64url');
  const server = http.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  const here = `http://127.0.0.1:${server.address().port}`;

  let code;
  try {
    code = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Nobody signed in within 5 minutes. Nothing was changed.')), waitMs);
      server.on('request', (req, res) => {
        const url = new URL(req.url, here);
        const page = (status, text) => { res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' }); res.end(text); };
        if (url.pathname === '/start') {
          res.writeHead(302, { Connection: 'close', Location: `${google.signIn}?${new URLSearchParams({
            client_id: env.GMAIL_CLIENT_ID, redirect_uri: here, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent',
            login_hint: sender, state, code_challenge_method: 'S256', code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url')
          })}` });
          return res.end();
        }
        if (url.pathname !== '/' || (!url.searchParams.has('code') && !url.searchParams.has('error'))) return page(404, 'Not found');
        if (url.searchParams.get('state') !== state) return page(400, 'This answer does not belong to this sign-in.');
        clearTimeout(timer);
        if (url.searchParams.has('error')) { page(200, 'Google did not give permission. You can close this tab.'); return reject(new Error('Google did not give permission. Nothing was changed.')); }
        page(200, 'Thank you. You can close this tab and go back to the terminal.');
        resolve(url.searchParams.get('code'));
      });
      say(`Opening Google in your browser. If nothing opens, go to ${here}/start`);
      say('Sign in with the Gmail account that Muster sends from, and allow it to send email.');
      open(`${here}/start`);
    });
  } finally { server.close(); }

  const reply = await fetch(google.token, { method: 'POST', body: new URLSearchParams({
    client_id: env.GMAIL_CLIENT_ID, client_secret: env.GMAIL_CLIENT_SECRET, code, code_verifier: verifier, redirect_uri: here, grant_type: 'authorization_code' }) });
  const data = await reply.json().catch(() => ({}));
  if (!data.access_token || !data.refresh_token) throw new Error(`Google refused the sign-in (${data.error || reply.status}). Nothing was changed.`);
  if (!String(data.scope || '').includes('gmail.send')) throw new Error('Permission to send email was not given. Run this again and tick that box. Nothing was changed.');
  const who = JSON.parse(Buffer.from(String(data.id_token || '').split('.')[1] || 'e30', 'base64url').toString() || '{}');
  if (String(who.email || '').toLowerCase() !== sender.toLowerCase()) throw new Error('That is not the account in GMAIL_SENDER_EMAIL. Run this again with that account. Nothing was changed.');

  fs.writeFileSync(envFile, withToken(fs.readFileSync(envFile, 'utf8'), data.refresh_token));
  say('Saved the new sign-in in .env.');
  if (data.refresh_token_expires_in) say(`WARNING: Google will end this sign-in after ${Math.round(data.refresh_token_expires_in / 86400)} days. In Google Cloud, change the app from "Testing" to "In production", then run this again.`);

  const mail = [`From: Muster <${sender}>`, `To: ${sender}`, 'Subject: Muster test email', 'Content-Type: text/plain; charset=utf-8', '', 'Muster can send email again. You can delete this message.'].join('\r\n');
  const sent = await fetch(google.send, { method: 'POST', headers: { Authorization: `Bearer ${data.access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ raw: Buffer.from(mail).toString('base64url') }) });
  if (!sent.ok) throw new Error(`The sign-in is saved, but Gmail refused the test email (${sent.status}).`);
  say('Sent one test email to the sender address. Please check that inbox.');
  say('Restart Muster so it uses the new sign-in, and put the same GMAIL_REFRESH_TOKEN in Railway.');
}

if (require.main === module) {
  renew({ envFile: path.join(__dirname, '..', '.env') }).catch(err => { console.error(err.message); process.exitCode = 1; });
}

module.exports = { renew, withToken };
