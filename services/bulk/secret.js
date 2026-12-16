/**
 * services/bulk/secret.js
 * AES-256-GCM for the temporary password of a queued login email (eligibleRows[].pendingSecret).
 * Key: BULK_SECRET_KEY (64 hex chars, or any passphrase hashed with SHA-256). No fallback key.
 */
const crypto = require('crypto');
const cfg = require('../../config');

const PREFIX = 'v1';

class MissingKeyError extends Error {
  constructor() {
    super('Login emails cannot be queued: BULK_SECRET_KEY is not set on the server. Ask the system administrator to add it, or turn mail on in Settings.');
    this.name = 'MissingKeyError';
    this.status = 500;
    this.statusCode = 500;
    this.expose = true;
  }
}

function keyBytes() {
  const raw = String(cfg.BULK_SECRET_KEY || process.env.BULK_SECRET_KEY || '').trim();
  if (!raw) throw new MissingKeyError();
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

function hasKey() {
  try { keyBytes(); return true; } catch (_) { return false; }
}

function seal(plain) {
  const key = keyBytes();
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  const tag = c.getAuthTag();
  return [PREFIX, iv.toString('base64'), tag.toString('base64'), enc.toString('base64')].join('.');
}

function open(sealed) {
  const parts = String(sealed || '').split('.');
  if (parts.length !== 4 || parts[0] !== PREFIX) throw new Error('Stored login secret is unreadable');
  const key = keyBytes();
  const ivBuf = Buffer.from(parts[1], 'base64');
  const tagBuf = Buffer.from(parts[2], 'base64');
  if (ivBuf.length !== 12 || tagBuf.length !== 16) throw new Error('Stored login secret is unreadable');
  const d = crypto.createDecipheriv('aes-256-gcm', key, ivBuf, { authTagLength: 16 });
  d.setAuthTag(tagBuf);
  return Buffer.concat([d.update(Buffer.from(parts[3], 'base64')), d.final()]).toString('utf8');
}

module.exports = { seal, open, hasKey, MissingKeyError };
