const crypto = require('crypto');
const cfg = require('../config');

const ALGORITHM = 'aes-256-gcm';
const RAW_KEY = process.env.QR_ENCRYPTION_KEY || cfg.QRID_ENCRYPTION_KEY || process.env.QRID_ENCRYPTION_KEY || (cfg.LOG_ENCRYPTION_KEY ? crypto.createHmac('sha256', 'eams-qr-dedicated-key-salt').update(cfg.LOG_ENCRYPTION_KEY).digest() : null);
if (!RAW_KEY) {
  throw new Error('[FATAL] Dedicated QR encryption key (QRID_ENCRYPTION_KEY / QR_ENCRYPTION_KEY) must be configured.');
}
const KEY = crypto.createHash('sha256').update(RAW_KEY).digest();

const DEFAULT_QR_INTERVAL_SEC = 20;
const DEFAULT_GRACE_PERIOD_SEC = 2;

/**
 * Encrypt a text string into a URL-safe format: ivHex.tagHex.encryptedHex
 */
function encryptQrPayload(text) {
  if (!text) return '';
  const str = String(text);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, KEY, iv);
  let encrypted = cipher.update(str, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');
  return `${iv.toString('hex')}.${authTag}.${encrypted}`;
}

/**
 * Decrypt a URL-safe format ivHex.tagHex.encryptedHex back to plain text
 */
function decryptQrPayload(cipherText) {
  if (!cipherText || typeof cipherText !== 'string') return '';
  try {
    const parts = cipherText.split('.');
    if (parts.length === 3) {
      const [ivHex, tagHex, encryptedHex] = parts;
      const ivBuf = Buffer.from(ivHex, 'hex');
      const tagBuf = Buffer.from(tagHex, 'hex');
      if (ivBuf.length !== 12 || tagBuf.length !== 16) return '';
      const decipher = crypto.createDecipheriv(ALGORITHM, KEY, ivBuf, { authTagLength: 16 });
      decipher.setAuthTag(tagBuf);
      let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
      decrypted += decipher.final('utf8');
      return decrypted;
    }
    return '';
  } catch (err) {
    return '';
  }
}

/**
 * Deterministically generates a 16-character QR track ID for a specific session + window index
 */
function generateQrTrackId(qrSecret, windowIndex) {
  if (!qrSecret || typeof qrSecret !== 'string') {
    throw new Error('[FATAL] Valid qrSecret must be provided to generate QR track ID.');
  }
  return 'QR_' + crypto.createHmac('sha256', qrSecret)
    .update(`WIN_${windowIndex}`)
    .digest('hex')
    .substring(0, 12)
    .toUpperCase();
}

/**
 * Get current and previous QR window details based on server epoch time
 */
function getQrWindowInfo(qrSecret, intervalSec = DEFAULT_QR_INTERVAL_SEC, graceSec = DEFAULT_GRACE_PERIOD_SEC, serverTime = Date.now(), epochStartMs = 0) {
  const intervalMs = intervalSec * 1000;
  const base = Number(epochStartMs) > 0 ? Number(epochStartMs) : 0;
  const relativeMs = Math.max(0, serverTime - base);
  const currentWindowIndex = Math.floor(relativeMs / intervalMs);
  const windowElapsedMs = relativeMs % intervalMs;
  const windowElapsedSec = Number((windowElapsedMs / 1000).toFixed(2));
  const expiresInMs = intervalMs - windowElapsedMs;

  const currentQrTrackId = generateQrTrackId(qrSecret, currentWindowIndex);
  const previousWindowIndex = currentWindowIndex - 1;
  const previousQrTrackId = generateQrTrackId(qrSecret, previousWindowIndex);

  return {
    intervalSec,
    graceSec,
    currentWindowIndex,
    currentQrTrackId,
    previousWindowIndex,
    previousQrTrackId,
    windowElapsedSec,
    expiresInMs,
    serverTime,
  };
}

/**
 * Verify a submitted QR track ID against the active window and 5-second grace window
 */
function verifyQrToken(submittedQrTrackId, qrSecret, intervalSec = DEFAULT_QR_INTERVAL_SEC, graceSec = DEFAULT_GRACE_PERIOD_SEC, serverTime = Date.now(), epochStartMs = 0) {
  if (!qrSecret || typeof qrSecret !== 'string') {
    return {
      valid: false,
      type: 'invalid',
      inGracePeriod: false,
      reason: 'Session QR secret is missing or invalid',
      intervalSec,
      graceSec,
      currentWindowIndex: 0,
      currentQrTrackId: '',
      previousWindowIndex: 0,
      previousQrTrackId: '',
      windowElapsedSec: 0,
      expiresInMs: 0,
      serverTime,
    };
  }
  const info = getQrWindowInfo(qrSecret, intervalSec, graceSec, serverTime, epochStartMs);

  if (!submittedQrTrackId || typeof submittedQrTrackId !== 'string') {
    return {
      valid: false,
      type: 'invalid',
      reason: 'Missing QR track token',
      ...info
    };
  }

  const safeEq = (a, b) => {
    const ba = Buffer.from(String(a || ''), 'utf8');
    const bb = Buffer.from(String(b || ''), 'utf8');
    return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
  };

  // Check against active current window
  if (safeEq(submittedQrTrackId, info.currentQrTrackId)) {
    return {
      valid: true,
      type: 'current',
      inGracePeriod: false,
      matchedWindowIndex: info.currentWindowIndex,
      reason: 'Valid active QR token',
      ...info
    };
  }

  // Check against last old window within grace period
  if (safeEq(submittedQrTrackId, info.previousQrTrackId)) {
    if (info.windowElapsedSec <= graceSec) {
      return {
        valid: true,
        type: 'grace',
        inGracePeriod: true,
        matchedWindowIndex: info.previousWindowIndex,
        reason: `Valid within ${info.windowElapsedSec}s grace period`,
        ...info
      };
    } else {
      return {
        valid: false,
        type: 'expired',
        inGracePeriod: false,
        matchedWindowIndex: info.previousWindowIndex,
        reason: `QR token expired (${info.windowElapsedSec}s elapsed into next rotation, grace limit: ${graceSec}s)`,
        ...info
      };
    }
  }

  return {
    valid: false,
    type: 'invalid',
    inGracePeriod: false,
    reason: 'QR token does not match active session rotation schedule',
    ...info
  };
}

function getSidKey() {
  const rawKey = cfg.SID_ENCRYPTION_KEY || process.env.SID_ENCRYPTION_KEY;
  if (!rawKey) throw new Error('[FATAL] SID_ENCRYPTION_KEY environment variable must be set.');
  return crypto.createHash('sha256').update(rawKey).digest();
}

function getQidKey() {
  const rawKey = cfg.QRID_ENCRYPTION_KEY || process.env.QRID_ENCRYPTION_KEY;
  if (!rawKey) throw new Error('[FATAL] QRID_ENCRYPTION_KEY environment variable must be set.');
  return crypto.createHash('sha256').update(rawKey).digest();
}

function encryptWithAesGcm(text, keyBuffer) {
  if (!text) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuffer, iv);
  let encrypted = cipher.update(String(text), 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const tag = cipher.getAuthTag().toString('hex');
  return `gcm.${iv.toString('hex')}.${tag}.${encrypted}`;
}

function decryptWithAes(cipherText, keyBuffer) {
  if (!cipherText || typeof cipherText !== 'string') return '';
  try {
    const parts = cipherText.split('.');
    if (parts.length === 4 && parts[0] === 'gcm') {
      const [, ivHex, tagHex, encHex] = parts;
      const ivBuf = Buffer.from(ivHex, 'hex');
      const tagBuf = Buffer.from(tagHex, 'hex');
      if (ivBuf.length !== 12 || tagBuf.length !== 16) return '';
      const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuffer, ivBuf, { authTagLength: 16 });
      decipher.setAuthTag(tagBuf);
      let decrypted = decipher.update(encHex, 'hex', 'utf8');
      decrypted += decipher.final('utf8');
      return decrypted;
    }
    // Legacy unauthenticated CBC decryption removed for cryptographic integrity
    return '';
  } catch (err) {
    return '';
  }
}

function encryptSid(sessionTrackId) {
  return encryptWithAesGcm(sessionTrackId, getSidKey());
}

function decryptSid(encrypted) {
  return decryptWithAes(encrypted, getSidKey());
}

function encryptQid(qrTrackId) {
  return encryptWithAesGcm(qrTrackId, getQidKey());
}

function decryptQid(encrypted) {
  return decryptWithAes(encrypted, getQidKey());
}

function encryptTime(timestamp) {
  return encryptWithAesGcm(String(timestamp), getSidKey());
}

function decryptTime(encrypted) {
  if (!encrypted) return null;
  const dec = decryptWithAes(encrypted, getSidKey());
  if (dec && !isNaN(Number(dec))) return dec;
  return null;
}

module.exports = {
  encryptQrPayload,
  decryptQrPayload,
  generateQrTrackId,
  getQrWindowInfo,
  verifyQrToken,
  DEFAULT_QR_INTERVAL_SEC,
  DEFAULT_GRACE_PERIOD_SEC,
  encryptSid,
  decryptSid,
  encryptQid,
  decryptQid,
  encryptTime,
  decryptTime,
};
