const crypto = require('crypto');
const cfg = require('../config');

const ALGORITHM = 'aes-256-gcm';
// Derive a 32-byte key strictly from LOG_ENCRYPTION_KEY (no fallback)
const KEY = cfg.LOG_ENCRYPTION_KEY ? crypto.createHash('sha256').update(cfg.LOG_ENCRYPTION_KEY).digest() : null;

/**
 * Encrypt a string or JSON object using AES-256-GCM.
 * Output format: ivHex:authTagHex:encryptedHex
 */
function encryptLog(data) {
  if (data === null || data === undefined || data === '') return '';
  if (!KEY) {
    throw new Error('[logCrypto] Encryption failed: LOG_ENCRYPTION_KEY environment variable is not defined.');
  }
  const str = typeof data === 'string' ? data : JSON.stringify(data);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, KEY, iv);
  let encrypted = cipher.update(str, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');
  return `${iv.toString('hex')}:${authTag}:${encrypted}`;
}

/**
 * Decrypt an AES-256-GCM encrypted string.
 * Automatically parses JSON if valid, else returns string.
 */
function decryptLog(cipherText) {
  if (!cipherText || typeof cipherText !== 'string' || !cipherText.includes(':') || !KEY) {
    return cipherText;
  }
  try {
    const parts = cipherText.split(':');
    if (parts.length !== 3) return cipherText;
    const [ivHex, tagHex, encryptedHex] = parts;
    const ivBuf = Buffer.from(ivHex, 'hex');
    const tagBuf = Buffer.from(tagHex, 'hex');
    if (ivBuf.length !== 12 || tagBuf.length !== 16) return cipherText;
    const decipher = crypto.createDecipheriv(ALGORITHM, KEY, ivBuf, { authTagLength: 16 });
    decipher.setAuthTag(tagBuf);
    let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    try {
      return JSON.parse(decrypted);
    } catch {
      return decrypted;
    }
  } catch (err) {
    return cipherText;
  }
}

module.exports = { encryptLog, decryptLog };
