'use strict';

/**
 * services/googleOAuth.service.js
 * Central encrypted Google OAuth2 vault & runtime token manager for BOTH
 * Google Drive (Storage / Backups / Archive / Evidence) and Gmail (Notifications).
 *
 * - Supports Account Mode:
 *     'same'     -> one Google account linked for both Drive and Gmail scopes
 *     'separate' -> independent Google accounts for Drive and Gmail
 * - Secrets (clientSecret, refreshToken, PKCE codeVerifier) are AES-256-GCM encrypted
 *   with LOG_ENCRYPTION_KEY in MongoDB Settings (`google_oauth_vault` / `google_oauth_states`).
 * - Falls back seamlessly to .env variables unless the admin explicitly disconnected.
 * - Zero circular dependencies (never requires googleDrive/googleMailer/mailer/logAction).
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const M = require('../models');
const cfg = require('../config');
const { encryptLog, decryptLog } = require('../utils/logCrypto');
const { getSettings, invalidateSettingsCache } = require('../utils/settingsCache');

const VAULT_KEY = 'google_oauth_vault';
const STATES_KEY = 'google_oauth_states';
const ENC_PREFIX = 'enc:';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

const SCOPE_OPENID = 'openid';
const SCOPE_EMAIL = 'email';
const SCOPE_PROFILE = 'profile';
const SCOPE_DRIVE = 'https://www.googleapis.com/auth/drive';
const SCOPE_GMAIL_SEND = 'https://www.googleapis.com/auth/gmail.send';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 20;
const STATUS_CACHE_TTL_MS = 45 * 1000; // avoid hammering Google on rapid refreshes

const DEFAULT_SENDER_PLACEHOLDERS = new Set([
  '',
  'no-reply@institution.edu',
  'notifications@institution.edu',
  'backup@institution.edu',
  'emas.project.siet@gmail.com'
]);

// Runtime access token & probe caches (never persisted)
const _tokenCache = {
  drive: { token: null, expiresAt: 0, error: null, state: null, probedAt: 0, email: '' },
  gmail: { token: null, expiresAt: 0, error: null, state: null, probedAt: 0, email: '' }
};

function encryptSecret(plain) {
  const s = String(plain || '').trim();
  if (!s) return '';
  return ENC_PREFIX + encryptLog(s);
}

function decryptSecret(stored) {
  const s = String(stored || '').trim();
  if (!s) return '';
  if (!s.startsWith(ENC_PREFIX)) return '';
  const val = decryptLog(s.slice(ENC_PREFIX.length));
  if (typeof val !== 'string' || !val || val === s.slice(ENC_PREFIX.length)) return '';
  return val.trim();
}

function isPlaceholder(val) {
  const s = String(val || '').trim();
  if (!s) return true;
  const lower = s.toLowerCase();
  if (/^your[_-]|replace[_-]?with|example|placeholder|changeme/.test(lower)) return true;
  if (lower.includes('your_gdrive_') || lower.includes('your_gmail_')) return true;
  return false;
}

function maskClientId(id) {
  const s = String(id || '').trim();
  if (!s) return '';
  const dotIdx = s.indexOf('.apps.googleusercontent.com');
  if (dotIdx > 10) {
    return s.slice(0, 6) + '…' + s.slice(dotIdx - 6);
  }
  if (s.length <= 12) return s.slice(0, 4) + '…';
  return s.slice(0, 6) + '…' + s.slice(-4);
}

function emptySlot() {
  return {
    clientId: '',
    clientSecretEnc: '',
    refreshTokenEnc: '',
    email: '',
    displayName: '',
    photoLink: '',
    scopes: [],
    linkedAt: null,
    linkedBy: '',
    disconnected: false
  };
}

function normalizeVault(raw) {
  const v = (raw && typeof raw === 'object') ? raw : {};
  const oa = (v.oauthApp && typeof v.oauthApp === 'object') ? v.oauthApp : {};
  return {
    mode: v.mode === 'separate' ? 'separate' : 'same',
    oauthApp: {
      clientId: String(oa.clientId || '').trim(),
      clientSecretEnc: String(oa.clientSecretEnc || '').trim(),
      updatedAt: oa.updatedAt || null,
      updatedBy: String(oa.updatedBy || '').trim()
    },
    drive: Object.assign(emptySlot(), v.drive && typeof v.drive === 'object' ? v.drive : {}),
    gmail: Object.assign(emptySlot(), v.gmail && typeof v.gmail === 'object' ? v.gmail : {})
  };
}

async function readVault() {
  try {
    const doc = await M.Settings.findOne({ key: VAULT_KEY }).lean();
    return normalizeVault(doc && doc.value);
  } catch (_) {
    return normalizeVault(null);
  }
}

async function writeVault(vault, updatedBy = 'Sudo Admin') {
  const normalized = normalizeVault(vault);
  await M.Settings.findOneAndUpdate(
    { key: VAULT_KEY },
    {
      $set: {
        key: VAULT_KEY,
        card: 'Google OAuth Vault',
        value: normalized,
        updatedBy: String(updatedBy || 'Sudo Admin').slice(0, 64),
        updatedAt: new Date()
      }
    },
    { upsert: true, returnDocument: 'after' }
  );
  invalidateTokenCache('both');
  return normalized;
}

function invalidateTokenCache(target = 'both') {
  const keys = target === 'drive' ? ['drive'] : (target === 'gmail' ? ['gmail'] : ['drive', 'gmail']);
  for (const k of keys) {
    _tokenCache[k] = { token: null, expiresAt: 0, error: null, state: null, probedAt: 0, email: '' };
  }
}

function readEnvCreds(service) {
  const prefix = service === 'gmail' ? 'GMAIL' : 'GDRIVE';
  let clientId = String(process.env[`${prefix}_CLIENT_ID`] || '').trim();
  let clientSecret = String(process.env[`${prefix}_CLIENT_SECRET`] || '').trim();
  let refreshToken = String(process.env[`${prefix}_REFRESH_TOKEN`] || '').trim();
  const envEmail = String(
    service === 'gmail' ? (process.env.GMAIL_SENDER_EMAIL || '') : (process.env.GDRIVE_USER_EMAIL || '')
  ).trim();

  if (isPlaceholder(clientId)) clientId = '';
  if (isPlaceholder(clientSecret)) clientSecret = '';
  if (isPlaceholder(refreshToken)) refreshToken = '';

  // Optional dev-only local MCP credential fallback (strictly matching existing behavior)
  if ((!clientId || !clientSecret || !refreshToken) && process.env.NODE_ENV === 'development' && process.env.ALLOW_MCP_FALLBACK === 'true') {
    try {
      if (service === 'drive') {
        const localTokenPath = path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'gdrive', 'token.json');
        if (fs.existsSync(localTokenPath)) {
          const raw = JSON.parse(fs.readFileSync(localTokenPath, 'utf8'));
          clientId = clientId || String(raw.client_id || '').trim();
          clientSecret = clientSecret || String(raw.client_secret || '').trim();
          refreshToken = refreshToken || String(raw.token?.refresh_token || '').trim();
        }
      } else {
        const keysPath = path.join(os.homedir(), '.gmail-mcp', 'gcp-oauth.keys.json');
        const credsPath = path.join(os.homedir(), '.gmail-mcp', 'credentials.json');
        if (fs.existsSync(keysPath) && fs.existsSync(credsPath)) {
          const keysRaw = JSON.parse(fs.readFileSync(keysPath, 'utf8'));
          const credsRaw = JSON.parse(fs.readFileSync(credsPath, 'utf8'));
          const installed = keysRaw.installed || keysRaw.web;
          clientId = clientId || String(installed?.client_id || '').trim();
          clientSecret = clientSecret || String(installed?.client_secret || '').trim();
          refreshToken = refreshToken || String(credsRaw?.refresh_token || '').trim();
        }
      }
    } catch (_) { /* ignore local file errors */ }
  }

  const missingEnv = [];
  if (!clientId) missingEnv.push(`${prefix}_CLIENT_ID`);
  if (!clientSecret) missingEnv.push(`${prefix}_CLIENT_SECRET`);
  if (!refreshToken) missingEnv.push(`${prefix}_REFRESH_TOKEN`);

  return { clientId, clientSecret, refreshToken, envEmail: isPlaceholder(envEmail) ? '' : envEmail, missingEnv };
}

/**
 * Resolves OAuth App clientId + clientSecret to initiate a Google OAuth flow.
 * Priority: service-specific DB override -> shared DB oauthApp -> .env matching service -> .env other service.
 */
function resolveOAuthClient(vault, target) {
  const driveEnv = readEnvCreds('drive');
  const gmailEnv = readEnvCreds('gmail');

  const appId = vault.oauthApp.clientId;
  const appSecret = decryptSecret(vault.oauthApp.clientSecretEnc);

  const checkPair = (id, secret, source) => (id && secret ? { clientId: id, clientSecret: secret, source } : null);

  if (target === 'drive') {
    const slotSecret = decryptSecret(vault.drive.clientSecretEnc);
    return checkPair(vault.drive.clientId, slotSecret, 'db-drive')
      || checkPair(appId, appSecret, 'db-app')
      || checkPair(driveEnv.clientId, driveEnv.clientSecret, 'env-drive')
      || checkPair(gmailEnv.clientId, gmailEnv.clientSecret, 'env-gmail')
      || { clientId: '', clientSecret: '', source: 'none' };
  }
  if (target === 'gmail') {
    const slotSecret = decryptSecret(vault.gmail.clientSecretEnc);
    return checkPair(vault.gmail.clientId, slotSecret, 'db-gmail')
      || checkPair(appId, appSecret, 'db-app')
      || checkPair(gmailEnv.clientId, gmailEnv.clientSecret, 'env-gmail')
      || checkPair(driveEnv.clientId, driveEnv.clientSecret, 'env-drive')
      || { clientId: '', clientSecret: '', source: 'none' };
  }
  // target === 'both'
  return checkPair(appId, appSecret, 'db-app')
    || checkPair(vault.drive.clientId, decryptSecret(vault.drive.clientSecretEnc), 'db-drive')
    || checkPair(driveEnv.clientId, driveEnv.clientSecret, 'env-drive')
    || checkPair(gmailEnv.clientId, gmailEnv.clientSecret, 'env-gmail')
    || { clientId: '', clientSecret: '', source: 'none' };
}

/**
 * Resolves effective runtime credentials for Drive or Gmail token refresh.
 */
function resolveEffectiveCreds(vault, service) {
  const env = readEnvCreds(service);
  const slot = (vault.mode === 'same') ? vault.drive : vault[service];
  const slotRefresh = decryptSecret(slot.refreshTokenEnc);
  const slotSecret = decryptSecret(slot.clientSecretEnc);
  const appSecret = decryptSecret(vault.oauthApp.clientSecretEnc);

  // Explicit UI disconnect suppresses silent .env fallback until re-linked or "Use .env" clicked
  if (slot.disconnected && !slotRefresh) {
    return {
      source: 'none',
      disconnected: true,
      clientId: '',
      clientSecret: '',
      refreshToken: '',
      email: '',
      displayName: '',
      photoLink: '',
      scopes: [],
      linkedAt: null,
      missingEnv: env.missingEnv
    };
  }

  if (slotRefresh) {
    const clientId = slot.clientId || vault.oauthApp.clientId || env.clientId || readEnvCreds(service === 'drive' ? 'gmail' : 'drive').clientId;
    const clientSecret = slotSecret || appSecret || env.clientSecret || readEnvCreds(service === 'drive' ? 'gmail' : 'drive').clientSecret;
    return {
      source: 'db',
      disconnected: false,
      clientId,
      clientSecret,
      refreshToken: slotRefresh,
      email: slot.email || '',
      displayName: slot.displayName || '',
      photoLink: slot.photoLink || '',
      scopes: Array.isArray(slot.scopes) ? slot.scopes : [],
      linkedAt: slot.linkedAt || null,
      missingEnv: env.missingEnv
    };
  }

  if (vault.mode === 'same' && service === 'gmail') {
    // In same mode with no DB link yet, prefer GDRIVE env if GMAIL env is absent
    const driveEnv = readEnvCreds('drive');
    if (env.clientId && env.clientSecret && env.refreshToken) {
      return {
        source: 'env',
        disconnected: false,
        clientId: env.clientId,
        clientSecret: env.clientSecret,
        refreshToken: env.refreshToken,
        email: env.envEmail,
        displayName: '',
        photoLink: '',
        scopes: [SCOPE_GMAIL_SEND],
        linkedAt: null,
        missingEnv: env.missingEnv
      };
    }
    if (driveEnv.clientId && driveEnv.clientSecret && driveEnv.refreshToken) {
      return {
        source: 'env',
        disconnected: false,
        clientId: driveEnv.clientId,
        clientSecret: driveEnv.clientSecret,
        refreshToken: driveEnv.refreshToken,
        email: driveEnv.envEmail,
        displayName: '',
        photoLink: '',
        scopes: [], // may not include gmail.send until re-authorized
        linkedAt: null,
        missingEnv: env.missingEnv
      };
    }
  }

  if (env.clientId && env.clientSecret && env.refreshToken) {
    return {
      source: 'env',
      disconnected: false,
      clientId: env.clientId,
      clientSecret: env.clientSecret,
      refreshToken: env.refreshToken,
      email: env.envEmail,
      displayName: '',
      photoLink: '',
      scopes: [service === 'drive' ? SCOPE_DRIVE : SCOPE_GMAIL_SEND],
      linkedAt: null,
      missingEnv: env.missingEnv
    };
  }

  return {
    source: 'none',
    disconnected: false,
    clientId: vault.oauthApp.clientId || env.clientId || '',
    clientSecret: appSecret || env.clientSecret || '',
    refreshToken: '',
    email: '',
    displayName: '',
    photoLink: '',
    scopes: [],
    linkedAt: null,
    missingEnv: env.missingEnv
  };
}

function hasRequiredScope(scopes, service) {
  if (!Array.isArray(scopes) || !scopes.length) return true; // legacy/unknown env token verified by live call
  const needed = service === 'drive' ? SCOPE_DRIVE : SCOPE_GMAIL_SEND;
  if (scopes.includes(needed)) return true;
  if (service === 'drive' && scopes.some(s => s.includes('/auth/drive.file') || s.includes('/auth/drive'))) return true;
  if (service === 'gmail' && scopes.some(s => s.includes('mail.google.com') || s.includes('/auth/gmail.'))) return true;
  return false;
}

function classifyTokenError(status, payload) {
  const errCode = String((payload && payload.error) || '').toLowerCase();
  if (errCode === 'invalid_grant') {
    return { state: 'expired', message: 'Google access expired or was revoked. Sign in with Google to relink.' };
  }
  if (errCode === 'invalid_client' || errCode === 'unauthorized_client') {
    return { state: 'expired', message: 'OAuth Client ID or Secret is invalid. Check OAuth App Setup or .env.' };
  }
  if (status >= 400 && status < 500) {
    return { state: 'expired', message: 'Google rejected the saved sign-in. Sign in with Google to relink.' };
  }
  return { state: 'error', message: 'Could not reach Google right now. Try Refresh in a moment.' };
}

async function refreshWithCreds(service, creds) {
  if (creds.disconnected) {
    return { token: null, state: 'disconnected', message: 'Disconnected. Sign in with Google to connect.' };
  }
  if (!creds.clientId || !creds.clientSecret || !creds.refreshToken) {
    return {
      token: null,
      state: 'missing',
      message: creds.missingEnv.length
        ? `Not configured (${creds.missingEnv.join(', ')} missing). Sign in with Google or add OAuth credentials.`
        : 'Not connected yet. Sign in with Google to link an account.'
    };
  }
  if (creds.source === 'db' && !hasRequiredScope(creds.scopes, service)) {
    return {
      token: null,
      state: 'scope_missing',
      message: service === 'gmail'
        ? 'Linked account is missing Gmail send permission. Sign in with Google to grant access.'
        : 'Linked account is missing Google Drive permission. Sign in with Google to grant access.'
    };
  }

  try {
    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        refresh_token: creds.refreshToken,
        grant_type: 'refresh_token'
      }),
      signal: AbortSignal.timeout(10000)
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.access_token) {
      // Check scope returned if Google included it
      if (data.scope) {
        const returnedScopes = String(data.scope).split(/\s+/).filter(Boolean);
        if (!hasRequiredScope(returnedScopes, service)) {
          return {
            token: null,
            state: 'scope_missing',
            message: service === 'gmail'
              ? 'This token does not have Gmail send access. Sign in with Google to grant it.'
              : 'This token does not have Google Drive access. Sign in with Google to grant it.'
          };
        }
      }
      const expiresAt = Date.now() + (parseInt(data.expires_in, 10) || 3600) * 1000;
      return { token: data.access_token, expiresAt, state: 'connected', message: '' };
    }
    const classified = classifyTokenError(res.status, data);
    console.warn(`[GoogleOAuth:${service}] Token refresh failed (${res.status}):`, data.error || 'unknown');
    return { token: null, state: classified.state, message: classified.message };
  } catch (err) {
    console.warn(`[GoogleOAuth:${service}] Token refresh network error:`, err.message);
    return { token: null, state: 'error', message: 'Could not reach Google OAuth right now. Please retry.' };
  }
}

/**
 * Runtime access token getter used by utils/googleDrive.js, utils/googleMailer.js, and archive/drive.js.
 */
async function getAccessToken(service) {
  const svc = service === 'gmail' ? 'gmail' : 'drive';
  const cache = _tokenCache[svc];
  if (cache.token && Date.now() < cache.expiresAt - 60000) {
    return cache.token;
  }
  const vault = await readVault();
  const creds = resolveEffectiveCreds(vault, svc);
  const res = await refreshWithCreds(svc, creds);
  if (res.token) {
    _tokenCache[svc] = {
      token: res.token,
      expiresAt: res.expiresAt,
      error: null,
      state: 'connected',
      probedAt: Date.now(),
      email: creds.email || cache.email || ''
    };
    return res.token;
  }
  _tokenCache[svc] = {
    token: null,
    expiresAt: 0,
    error: res.message,
    state: res.state,
    probedAt: Date.now(),
    email: creds.email || ''
  };
  return null;
}

/**
 * Returns the currently linked Google email for a service (used as Gmail sender fallback).
 */
async function getLinkedEmail(service) {
  const svc = service === 'gmail' ? 'gmail' : 'drive';
  const vault = await readVault();
  const creds = resolveEffectiveCreds(vault, svc);
  return String(creds.email || _tokenCache[svc].email || '').trim();
}

/**
 * Safely computes the OAuth callback redirect URI from config or trusted request host.
 */
function resolveRedirectUri(req) {
  const explicit = String(process.env.GOOGLE_OAUTH_REDIRECT_URI || '').trim();
  if (explicit) {
    try {
      const u = new URL(explicit);
      if (u.protocol === 'https:' || (u.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/i.test(u.hostname))) {
        return u.toString();
      }
    } catch (_) { /* fall through */ }
  }
  const prod = String(cfg.PRODUCTION_DOMAIN || '').trim();
  if (prod) {
    try {
      const raw = /^https?:\/\//i.test(prod) ? prod : `https://${prod}`;
      const u = new URL(raw);
      return `${u.origin}/api/drive/oauth/callback`;
    } catch (_) { /* fall through */ }
  }
  if (req && typeof req.get === 'function') {
    const host = String(req.get('host') || '').trim();
    const isLocal = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
    const proto = isLocal ? 'http' : (req.protocol === 'http' ? 'http' : 'https');
    if (host && /^[A-Za-z0-9._:-]+$/.test(host)) {
      return `${proto}://${host}/api/drive/oauth/callback`;
    }
  }
  return `http://localhost:${cfg.PORT || 3000}/api/drive/oauth/callback`;
}

async function probeServiceStatus(vault, service, { force = false } = {}) {
  const creds = resolveEffectiveCreds(vault, service);
  const env = readEnvCreds(service);
  const cache = _tokenCache[service];

  let state = 'missing';
  let error = '';
  let email = creds.email || '';
  let displayName = creds.displayName || '';
  let photoLink = creds.photoLink || '';

  if (creds.disconnected) {
    state = 'disconnected';
    error = 'Disconnected by Sudo Admin. Sign in with Google to reconnect.';
  } else if (!creds.clientId || !creds.clientSecret || !creds.refreshToken) {
    state = 'missing';
    error = env.missingEnv.length
      ? `Missing .env credentials (${env.missingEnv.join(', ')}). Sign in with Google to link an account.`
      : 'Not connected yet. Sign in with Google to link an account.';
  } else if (!force && cache.probedAt && (Date.now() - cache.probedAt < STATUS_CACHE_TTL_MS)) {
    state = cache.state || (cache.token ? 'connected' : 'error');
    error = cache.error || '';
    if (!email && cache.email) email = cache.email;
  } else {
    const res = await refreshWithCreds(service, creds);
    state = res.state;
    error = res.message || '';
    _tokenCache[service] = {
      token: res.token || null,
      expiresAt: res.expiresAt || 0,
      error: res.message || null,
      state: res.state,
      probedAt: Date.now(),
      email: email || cache.email || ''
    };
    // Best-effort live Drive identity lookup when env-linked email is blank
    if (res.token && service === 'drive' && !email) {
      try {
        const about = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress,photoLink)', {
          headers: { Authorization: `Bearer ${res.token}` },
          signal: AbortSignal.timeout(6000)
        });
        const aData = await about.json().catch(() => ({}));
        if (aData && aData.user) {
          email = aData.user.emailAddress || email;
          displayName = aData.user.displayName || displayName;
          photoLink = aData.user.photoLink || photoLink;
          _tokenCache.drive.email = email;
        }
      } catch (_) { /* ignore identity probe failure */ }
    }
  }

  const slot = (vault.mode === 'same') ? vault.drive : vault[service];
  return {
    service,
    state,
    connected: state === 'connected',
    error,
    source: creds.source,
    disconnected: Boolean(creds.disconnected),
    email,
    displayName,
    photoLink,
    scopes: creds.scopes,
    linkedAt: creds.linkedAt,
    hasEnvCredentials: env.missingEnv.length === 0,
    missingEnv: env.missingEnv,
    hasDbClientOverride: Boolean(slot.clientId && decryptSecret(slot.clientSecretEnc)),
    clientIdHint: maskClientId(slot.clientId || '')
  };
}

/**
 * Public-safe status snapshot for the Control -> Drive & Storage UI. NEVER returns any secret or token.
 */
async function getAuthStatus(req, { force = false } = {}) {
  const vault = await readVault();
  const [drive, gmail, settings] = await Promise.all([
    probeServiceStatus(vault, 'drive', { force }),
    probeServiceStatus(vault, 'gmail', { force }),
    getSettings(['driveSync', 'mailer']).catch(() => ({}))
  ]);

  const driveEnv = readEnvCreds('drive');
  const gmailEnv = readEnvCreds('gmail');
  const oauthClient = resolveOAuthClient(vault, vault.mode === 'same' ? 'both' : 'drive');
  const appClientSecretSet = Boolean(decryptSecret(vault.oauthApp.clientSecretEnc));
  const mailerCfg = (settings && settings.mailer) || {};
  const driveSyncCfg = (settings && settings.driveSync) || {};

  return {
    mode: vault.mode,
    redirectUri: resolveRedirectUri(req),
    drive,
    gmail,
    oauthApp: {
      configured: Boolean(oauthClient.clientId && oauthClient.clientSecret),
      source: oauthClient.source,
      hasDbOverride: Boolean(vault.oauthApp.clientId && appClientSecretSet),
      clientIdHint: maskClientId(vault.oauthApp.clientId || oauthClient.clientId || ''),
      hasClientSecret: Boolean(appClientSecretSet || oauthClient.clientSecret),
      hasEnvDriveClient: Boolean(driveEnv.clientId && driveEnv.clientSecret),
      hasEnvGmailClient: Boolean(gmailEnv.clientId && gmailEnv.clientSecret),
      updatedAt: vault.oauthApp.updatedAt || null
    },
    driveSyncEnabled: driveSyncCfg.enabled !== false,
    mailerEnabled: mailerCfg.enabled !== false,
    mailerProvider: String(mailerCfg.provider || 'gmail_api'),
    mailerSenderEmail: String(mailerCfg.senderEmail || mailerCfg.fromEmail || '').trim(),
    isDefaultSenderEmail: DEFAULT_SENDER_PLACEHOLDERS.has(String(mailerCfg.senderEmail || mailerCfg.fromEmail || '').trim().toLowerCase())
  };
}

/**
 * Switches between 'same' (one account for Drive + Gmail) and 'separate' (two accounts).
 */
async function setAccountMode(mode, updatedBy = 'Sudo Admin') {
  const nextMode = mode === 'separate' ? 'separate' : 'same';
  const vault = await readVault();
  if (vault.mode === nextMode) return vault;

  if (nextMode === 'separate' && vault.mode === 'same') {
    // Preserve working Gmail link when splitting into separate mode so emails never silently drop
    const driveHasGmail = hasRequiredScope(vault.drive.scopes, 'gmail');
    if (!vault.gmail.refreshTokenEnc && !vault.gmail.disconnected && vault.drive.refreshTokenEnc && driveHasGmail) {
      vault.gmail = {
        ...vault.drive,
        linkedBy: updatedBy
      };
    }
  } else if (nextMode === 'same' && vault.mode === 'separate') {
    // Keep drive slot as primary; if drive is empty but gmail is linked, promote gmail slot
    if (!vault.drive.refreshTokenEnc && !vault.drive.disconnected && vault.gmail.refreshTokenEnc) {
      vault.drive = { ...vault.gmail };
    }
  }

  vault.mode = nextMode;
  return writeVault(vault, updatedBy);
}

/**
 * Saves or clears optional DB-backed Google OAuth App Client ID & Secret (AES-256-GCM encrypted).
 */
async function saveOAuthCredentials({ target = 'app', clientId = '', clientSecret = '', clear = false }, updatedBy = 'Sudo Admin') {
  const vault = await readVault();
  const cleanId = String(clientId || '').trim();
  const cleanSecret = String(clientSecret || '').trim();
  const slotKey = target === 'drive' ? 'drive' : (target === 'gmail' ? 'gmail' : 'app');

  if (clear) {
    if (slotKey === 'app') {
      vault.oauthApp = { clientId: '', clientSecretEnc: '', updatedAt: new Date(), updatedBy };
    } else {
      vault[slotKey].clientId = '';
      vault[slotKey].clientSecretEnc = '';
    }
    return writeVault(vault, updatedBy);
  }

  if (!cleanId) {
    throw Object.assign(new Error('Google OAuth Client ID is required.'), { status: 400 });
  }
  if (!/^[A-Za-z0-9._-]{8,240}$/.test(cleanId)) {
    throw Object.assign(new Error('Client ID format looks invalid.'), { status: 400 });
  }

  if (slotKey === 'app') {
    const nextSecretEnc = cleanSecret ? encryptSecret(cleanSecret) : vault.oauthApp.clientSecretEnc;
    if (!nextSecretEnc) {
      throw Object.assign(new Error('Google OAuth Client Secret is required.'), { status: 400 });
    }
    vault.oauthApp = {
      clientId: cleanId,
      clientSecretEnc: nextSecretEnc,
      updatedAt: new Date(),
      updatedBy
    };
  } else {
    const nextSecretEnc = cleanSecret ? encryptSecret(cleanSecret) : vault[slotKey].clientSecretEnc;
    if (!nextSecretEnc) {
      throw Object.assign(new Error('Google OAuth Client Secret is required.'), { status: 400 });
    }
    vault[slotKey].clientId = cleanId;
    vault[slotKey].clientSecretEnc = nextSecretEnc;
  }

  return writeVault(vault, updatedBy);
}

/**
 * Generates an OAuth2 authorization URL with CSPRNG state + PKCE (S256) stored in MongoDB.
 */
async function startOAuthFlow(req, { target = 'both', syncSenderEmail = true } = {}) {
  const vault = await readVault();
  const normTarget = (target === 'drive' || target === 'gmail') ? target : 'both';
  const client = resolveOAuthClient(vault, normTarget);

  if (!client.clientId || !client.clientSecret) {
    const err = new Error('Google OAuth Client ID and Client Secret are not configured yet. Open "OAuth App Setup" below to enter them or add them to .env.');
    err.status = 400;
    err.code = 'OAUTH_CLIENT_MISSING';
    throw err;
  }

  const redirectUri = resolveRedirectUri(req);
  const rawState = crypto.randomBytes(32).toString('hex');
  const stateHash = crypto.createHash('sha256').update(rawState).digest('hex');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

  const scopes = [SCOPE_OPENID, SCOPE_EMAIL, SCOPE_PROFILE];
  if (normTarget === 'both' || normTarget === 'drive') scopes.push(SCOPE_DRIVE);
  if (normTarget === 'both' || normTarget === 'gmail') scopes.push(SCOPE_GMAIL_SEND);

  const now = Date.now();
  const doc = await M.Settings.findOne({ key: STATES_KEY }).lean();
  const existing = Array.isArray(doc && doc.value) ? doc.value : [];
  const pruned = existing.filter(s => s && s.expiresAt && new Date(s.expiresAt).getTime() > now).slice(-(MAX_PENDING_STATES - 1));

  pruned.push({
    stateHash,
    target: normTarget,
    syncSenderEmail: Boolean(syncSenderEmail),
    codeVerifierEnc: encryptSecret(codeVerifier),
    redirectUri,
    clientSource: client.source,
    initiatedBy: String(req.user?._id || ''),
    initiatedByTrackId: String(req.user?.trackId || ''),
    initiatedByName: String(req.user?.name || req.user?.username || 'Sudo Admin').slice(0, 120),
    initiatedByRole: String(req.user?.role || 'admin').slice(0, 32),
    createdAt: new Date(now),
    expiresAt: new Date(now + STATE_TTL_MS)
  });

  await M.Settings.findOneAndUpdate(
    { key: STATES_KEY },
    {
      $set: {
        key: STATES_KEY,
        card: 'Google OAuth Pending States',
        value: pruned,
        updatedBy: 'oauth-flow',
        updatedAt: new Date(now)
      }
    },
    { upsert: true }
  );

  const params = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: scopes.join(' '),
    access_type: 'offline',
    prompt: 'select_account consent',
    include_granted_scopes: 'true',
    state: rawState,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256'
  });

  return {
    authUrl: `${GOOGLE_AUTH_URL}?${params.toString()}`,
    redirectUri,
    target: normTarget
  };
}

/**
 * Atomically consumes a single-use OAuth state entry, exchanges the code with PKCE,
 * verifies granted scopes, fetches userinfo, and stores the encrypted refresh token.
 */
async function completeOAuthCallback({ code, state, oauthError }) {
  if (!state || typeof state !== 'string' || state.length < 20) {
    return { ok: false, reason: 'Invalid or missing OAuth state parameter.' };
  }
  const stateHash = crypto.createHash('sha256').update(state).digest('hex');

  // Atomically pull matching state entry (strict single-use: returns pre-update doc!)
  const prevDoc = await M.Settings.findOneAndUpdate(
    { key: STATES_KEY, 'value.stateHash': stateHash },
    { $pull: { value: { stateHash } }, $set: { updatedAt: new Date() } },
    { returnDocument: 'before' }
  ).lean();

  const entries = (prevDoc && Array.isArray(prevDoc.value)) ? prevDoc.value : [];
  const entry = entries.find(e => e && e.stateHash === stateHash);
  if (!entry) {
    return { ok: false, reason: 'Sign-in session expired or already used. Please try again.' };
  }
  if (!entry.expiresAt || new Date(entry.expiresAt).getTime() < Date.now()) {
    return { ok: false, target: entry.target, reason: 'Sign-in session expired (10 min limit). Please try again.' };
  }
  if (oauthError) {
    return {
      ok: false,
      target: entry.target,
      reason: oauthError === 'access_denied' ? 'Google sign-in was cancelled.' : 'Google sign-in did not complete. Please try again.'
    };
  }
  if (!code || typeof code !== 'string') {
    return { ok: false, target: entry.target, reason: 'Missing authorization code from Google.' };
  }

  const codeVerifier = decryptSecret(entry.codeVerifierEnc);
  const vault = await readVault();
  const client = resolveOAuthClient(vault, entry.target);
  if (!client.clientId || !client.clientSecret) {
    return { ok: false, target: entry.target, reason: 'OAuth Client ID/Secret disappeared before callback completed.' };
  }

  // Exchange authorization code for tokens
  const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: client.clientId,
      client_secret: client.clientSecret,
      redirect_uri: entry.redirectUri,
      grant_type: 'authorization_code',
      ...(codeVerifier ? { code_verifier: codeVerifier } : {})
    }),
    signal: AbortSignal.timeout(15000)
  });
  const tokenData = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenData.access_token) {
    console.warn('[GoogleOAuth] Code exchange failed:', tokenRes.status, tokenData.error || 'unknown');
    return { ok: false, target: entry.target, reason: 'Google rejected the sign-in code. Check Authorized Redirect URI and try again.' };
  }

  const grantedScopes = String(tokenData.scope || '').split(/\s+/).filter(Boolean);
  const needsDrive = entry.target === 'both' || entry.target === 'drive';
  const needsGmail = entry.target === 'both' || entry.target === 'gmail';
  if (needsDrive && !hasRequiredScope(grantedScopes, 'drive')) {
    return { ok: false, target: entry.target, reason: 'Please allow Google Drive permission on the Google consent screen.' };
  }
  if (needsGmail && !hasRequiredScope(grantedScopes, 'gmail')) {
    return { ok: false, target: entry.target, reason: 'Please allow Gmail send permission on the Google consent screen.' };
  }

  // Fetch Google account email & profile
  let email = '';
  let displayName = '';
  let photoLink = '';
  try {
    const uRes = await fetch(GOOGLE_USERINFO_URL, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
      signal: AbortSignal.timeout(10000)
    });
    const uData = await uRes.json().catch(() => ({}));
    if (uRes.ok && uData) {
      email = String(uData.email || '').trim();
      displayName = String(uData.name || '').trim();
      photoLink = String(uData.picture || '').trim();
    }
  } catch (_) { /* best effort */ }

  // Google always returns refresh_token with prompt=consent; fallback only if re-consenting same email
  const existingSlot = entry.target === 'gmail' ? vault.gmail : vault.drive;
  const newRefresh = String(tokenData.refresh_token || '').trim();
  const refreshTokenEnc = newRefresh
    ? encryptSecret(newRefresh)
    : (existingSlot.email && email && existingSlot.email.toLowerCase() === email.toLowerCase() ? existingSlot.refreshTokenEnc : '');

  if (!refreshTokenEnc) {
    return { ok: false, target: entry.target, reason: 'Google did not return a refresh token. Remove Muster from your Google Account permissions and sign in again.' };
  }

  const linkedRecord = {
    refreshTokenEnc,
    email: email || existingSlot.email || '',
    displayName: displayName || existingSlot.displayName || '',
    photoLink: photoLink || existingSlot.photoLink || '',
    scopes: grantedScopes,
    linkedAt: new Date(),
    linkedBy: entry.initiatedByName || 'Sudo Admin',
    disconnected: false
  };

  if (entry.target === 'both') {
    vault.mode = 'same';
    vault.drive = { ...vault.drive, ...linkedRecord };
  } else if (entry.target === 'drive') {
    vault.drive = { ...vault.drive, ...linkedRecord };
  } else if (entry.target === 'gmail') {
    vault.gmail = { ...vault.gmail, ...linkedRecord };
  }

  await writeVault(vault, entry.initiatedByName || 'Sudo Admin');

  // Optionally sync mailer.senderEmail when Gmail is linked
  if (needsGmail && email && entry.syncSenderEmail) {
    try {
      const mailDoc = await M.Settings.findOne({ key: 'mailer' });
      const curMail = (mailDoc && mailDoc.value) ? { ...mailDoc.value } : {};
      curMail.senderEmail = email;
      if (curMail.fromEmail !== undefined) curMail.fromEmail = email;
      await M.Settings.findOneAndUpdate(
        { key: 'mailer' },
        {
          $set: {
            key: 'mailer',
            card: 'Mail Notifications',
            value: curMail,
            updatedBy: String(entry.initiatedByName || 'Sudo Admin').slice(0, 64),
            updatedAt: new Date()
          }
        },
        { upsert: true }
      );
      invalidateSettingsCache('mailer');
    } catch (_) { /* non-fatal */ }
  }

  return {
    ok: true,
    target: entry.target,
    email: email || '',
    displayName,
    initiatedByTrackId: entry.initiatedByTrackId,
    initiatedByName: entry.initiatedByName,
    initiatedByRole: entry.initiatedByRole
  };
}

/**
 * Disconnects Drive, Gmail, or both: best-effort revokes Google token, clears stored secret,
 * and marks disconnected so .env does not silently auto-reconnect.
 */
async function disconnectAccount(target = 'both', updatedBy = 'Sudo Admin') {
  const vault = await readVault();
  const normTarget = (target === 'drive' || target === 'gmail') ? target : 'both';
  const targets = normTarget === 'both' ? ['drive', 'gmail'] : [normTarget];

  for (const svc of targets) {
    const slot = vault[svc];
    const rt = decryptSecret(slot.refreshTokenEnc);
    if (rt) {
      try {
        await fetch(GOOGLE_REVOKE_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: rt }),
          signal: AbortSignal.timeout(6000)
        });
      } catch (_) { /* best-effort revoke */ }
    }
    vault[svc] = {
      ...emptySlot(),
      clientId: slot.clientId,
      clientSecretEnc: slot.clientSecretEnc,
      disconnected: true
    };
  }

  return writeVault(vault, updatedBy);
}

/**
 * Clears DB refresh token & disconnected flag so Muster falls back to .env credentials again.
 */
async function useEnvCredentials(target = 'both', updatedBy = 'Sudo Admin') {
  const vault = await readVault();
  const normTarget = (target === 'drive' || target === 'gmail') ? target : 'both';
  const targets = normTarget === 'both' ? ['drive', 'gmail'] : [normTarget];
  for (const svc of targets) {
    vault[svc] = {
      ...emptySlot(),
      clientId: vault[svc].clientId,
      clientSecretEnc: vault[svc].clientSecretEnc,
      disconnected: false
    };
  }
  return writeVault(vault, updatedBy);
}

/**
 * Updates mailer.senderEmail directly from Drive & Storage Gmail card.
 */
async function updateSenderEmail(email, updatedBy = 'Sudo Admin') {
  const clean = String(email || '').trim().toLowerCase();
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(clean)) {
    throw Object.assign(new Error('Please enter a valid sender email address.'), { status: 400 });
  }
  const doc = await M.Settings.findOne({ key: 'mailer' });
  const cur = (doc && doc.value) ? { ...doc.value } : {};
  cur.senderEmail = clean;
  if (cur.fromEmail !== undefined) cur.fromEmail = clean;
  await M.Settings.findOneAndUpdate(
    { key: 'mailer' },
    {
      $set: {
        key: 'mailer',
        card: 'Mail Notifications',
        value: cur,
        updatedBy: String(updatedBy || 'Sudo Admin').slice(0, 64),
        updatedAt: new Date()
      }
    },
    { upsert: true }
  );
  invalidateSettingsCache('mailer');
  return clean;
}

module.exports = {
  VAULT_KEY,
  STATES_KEY,
  SCOPE_DRIVE,
  SCOPE_GMAIL_SEND,
  DEFAULT_SENDER_PLACEHOLDERS,
  getAccessToken,
  getLinkedEmail,
  invalidateTokenCache,
  resolveRedirectUri,
  getAuthStatus,
  setAccountMode,
  saveOAuthCredentials,
  startOAuthFlow,
  completeOAuthCallback,
  disconnectAccount,
  useEnvCredentials,
  updateSenderEmail
};
