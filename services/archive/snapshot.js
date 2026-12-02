'use strict';

/**
 * The safety snapshot (Archive §5 step 1): every document a run will remove or change, encrypted
 * with the backup key and kept 7 days so Undo can put it back.
 */
const { encryptBackupPayload, decryptBackupPayload } = require('../../utils/backupCrypto');
const { pack, unpack } = require('./content');

function requireKey() {
  // The backup key must be set on its own: no falling back to another secret (A-S3).
  if (!String(process.env.BACKUP_ENCRYPTION_KEY || '').trim()) throw new Error('Archive is not configured: BACKUP_ENCRYPTION_KEY');
}

function seal(value) {
  requireKey();
  const { salt, iv, authTag, ciphertext } = encryptBackupPayload({ data: pack(value).toString('base64') });
  return Buffer.concat([Buffer.from(JSON.stringify({ salt, iv, authTag }) + '\n'), ciphertext]);
}

function open(buffer) {
  requireKey();
  const split = buffer.indexOf(10);
  if (split < 0) throw new Error('Not a snapshot file');
  const meta = JSON.parse(buffer.subarray(0, split).toString('utf8'));
  const payload = decryptBackupPayload(Object.assign({}, meta, { ciphertext: buffer.subarray(split + 1) }));
  return unpack(Buffer.from(payload.data, 'base64'));
}

module.exports = { seal, open, requireKey };
