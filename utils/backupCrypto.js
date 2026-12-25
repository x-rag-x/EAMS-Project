/**
 * utils/backupCrypto.js
 * Enterprise-grade authenticated encryption for Muster backup archives.
 * Uses AES-256-GCM with PBKDF2 key derivation and random salts/IVs.
 * Only the Muster website/server can decrypt and unpack these archives.
 */

const crypto = require('crypto');

function getMasterKey() {
  const backupKey = process.env.BACKUP_ENCRYPTION_KEY;
  if (backupKey && typeof backupKey === 'string' && backupKey.trim()) {
    return backupKey.trim();
  }

  const fallback = process.env.FIELD_ENCRYPTION_KEY || process.env.JWT_SECRET;
  if (!fallback || typeof fallback !== 'string' || !fallback.trim()) {
    throw new Error(
      'Backup encryption key is not configured. BACKUP_ENCRYPTION_KEY must be set in the environment. Hardcoded key fallback is disabled.'
    );
  }

  // Domain-separate backup encryption key when deriving from JWT_SECRET / FIELD_ENCRYPTION_KEY (L3)
  return crypto.createHmac('sha256', fallback.trim())
    .update('eams:backup-encryption-key-v1')
    .digest('hex');
}

/**
 * Encrypts arbitrary JSON-serializable data using AES-256-GCM.
 * @param {Object} dataObj - The raw data payload to encrypt
 * @param {string} [backupPassword=''] - Optional supplementary password
 * @returns {{ salt: string, iv: string, authTag: string, ciphertext: Buffer }}
 */
function encryptBackupPayload(dataObj, backupPassword = '') {
  const masterKey = getMasterKey();
  const salt = crypto.randomBytes(16);
  // Derive 32-byte (256-bit) encryption key using 100,000 PBKDF2 iterations
  const key = crypto.pbkdf2Sync(
    masterKey + (backupPassword ? String(backupPassword).trim() : ''),
    salt,
    100000,
    32,
    'sha256'
  );

  const iv = crypto.randomBytes(12); // Standard 96-bit IV for GCM
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);

  const jsonBuffer = Buffer.from(JSON.stringify(dataObj), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(jsonBuffer), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    salt: salt.toString('hex'),
    iv: iv.toString('hex'),
    authTag: authTag.toString('hex'),
    ciphertext
  };
}

/**
 * Decrypts and authenticates AES-256-GCM backup payload.
 * @param {Object} encObj
 * @param {string} encObj.salt - Hex string
 * @param {string} encObj.iv - Hex string
 * @param {string} encObj.authTag - Hex string
 * @param {Buffer|string} encObj.ciphertext - Buffer or hex string
 * @param {string} [backupPassword=''] - Optional supplementary password
 * @returns {Object} - Decrypted JavaScript object
 */
function decryptBackupPayload({ salt, iv, authTag, ciphertext }, backupPassword = '') {
  if (!salt || !iv || !authTag || !ciphertext) {
    throw new Error('Incomplete encryption envelope: missing salt, iv, authTag, or ciphertext');
  }

  const masterKey = getMasterKey();
  const saltBuf = Buffer.from(salt, 'hex');
  const ivBuf = Buffer.from(iv, 'hex');
  const authTagBuf = Buffer.from(authTag, 'hex');
  const cipherBuf = Buffer.isBuffer(ciphertext) ? ciphertext : Buffer.from(ciphertext, 'hex');

  // Attempt decryption with supplied password
  const attemptDecrypt = (pwd) => {
    const key = crypto.pbkdf2Sync(
      masterKey + (pwd ? String(pwd).trim() : ''),
      saltBuf,
      100000,
      32,
      'sha256'
    );
    if (ivBuf.length !== 12 || authTagBuf.length !== 16) throw new Error('Invalid GCM IV or authentication tag length');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, ivBuf, { authTagLength: 16 });
    decipher.setAuthTag(authTagBuf);
    const decrypted = Buffer.concat([decipher.update(cipherBuf), decipher.final()]);
    return JSON.parse(decrypted.toString('utf8'));
  };

  try {
    return attemptDecrypt(backupPassword);
  } catch (err) {
    throw new Error('Decryption failed: Invalid password, tampered backup file, or unauthorized archive.');
  }
}

// ── Recovery: the one-time password travels inside the backup, locked with BACKUP_RECOVERY_KEY ──
// So a backup opens when its email never arrived. The key is kept in the environment and on paper, never in the database.
const recoveryKey = () => String(process.env.BACKUP_RECOVERY_KEY || '').trim();
const lockKey = salt => crypto.pbkdf2Sync(`muster:backup-recovery-v1:${recoveryKey()}`, salt, 100000, 32, 'sha256');

/** The locked password for a backup's manifest, or null when no recovery key is set. */
function lockPassword(password, backupId) {
  if (!recoveryKey()) return null;
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', lockKey(salt), iv);
  cipher.setAAD(Buffer.from(String(backupId)));
  const data = Buffer.concat([cipher.update(String(password), 'utf8'), cipher.final()]);
  return { v: 1, salt: salt.toString('hex'), iv: iv.toString('hex'), authTag: cipher.getAuthTag().toString('hex'), data: data.toString('hex') };
}

/** The password from a manifest, or '' when it has none or this server's recovery key is not the one that locked it. */
function unlockPassword(manifest) {
  const r = manifest && manifest.recovery;
  if (!r || !recoveryKey()) return '';
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', lockKey(Buffer.from(r.salt, 'hex')), Buffer.from(r.iv, 'hex'), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(String(manifest.backupId)));
    decipher.setAuthTag(Buffer.from(r.authTag, 'hex'));
    return Buffer.concat([decipher.update(Buffer.from(r.data, 'hex')), decipher.final()]).toString('utf8');
  } catch (_) {
    return '';
  }
}

/** Opens an archive with the typed password, or with the locked one when nothing was typed. */
function openBackup(manifest, ciphertext, typedPassword = '') {
  return decryptBackupPayload(
    { salt: manifest.salt, iv: manifest.iv, authTag: manifest.authTag, ciphertext },
    typedPassword || unlockPassword(manifest)
  );
}

module.exports = {
  encryptBackupPayload,
  decryptBackupPayload,
  lockPassword,
  unlockPassword,
  openBackup
};
