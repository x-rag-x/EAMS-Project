/**
 * services/driveSync.js
 * Google Drive Sync Service for EAMS Archival & Backups (Rule HIS-7).
 * Uploads encrypted archive packages via utils/googleDrive.js and verifies
 * real Drive storage before callers are permitted to prune database records.
 */
'use strict';

const crypto = require('crypto');
const {
  uploadBufferToDrive,
  resolveDriveFolderId,
  getDriveAccessToken
} = require('../utils/googleDrive');
const { getSettings } = require('../utils/settingsCache');

async function upload({ filename, buffer, metadata = {}, mimeType = 'application/octet-stream' }) {
  if (!buffer || (!Buffer.isBuffer(buffer) && typeof buffer !== 'string')) {
    throw new Error('driveSync upload: buffer or string content is required');
  }

  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer, 'utf8');
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const safeName = filename || `archive_${Date.now()}.bin`;

  let driveCfg = {};
  try {
    const settings = (await getSettings(['driveSync'])) || {};
    driveCfg = settings.driveSync || {};
  } catch (_) {}

  if (driveCfg.enabled === false) {
    return {
      ok: false,
      skipped: true,
      disabled: true,
      code: 'DRIVE_SYNC_DISABLED',
      error: 'Google Drive Sync is turned off in Settings › Google Drive Sync; archive upload aborted to preserve logs.'
    };
  }

  const targetFolderId = await resolveDriveFolderId('archive');
  const result = await uploadBufferToDrive(buf, safeName, mimeType, targetFolderId || undefined);

  if (!result || !result.success || !result.fileId) {
    return {
      ok: false,
      error: (result && result.error) || 'Google Drive upload did not return a verified fileId.'
    };
  }

  return {
    ok: true,
    fileId: result.fileId,
    driveUrl: result.driveUrl || `https://drive.google.com/file/d/${result.fileId}/view`,
    filename: safeName,
    sizeBytes: buf.length,
    sha256,
    mimeType,
    metadata,
    uploadVerified: false,
    uploadedAt: new Date().toISOString()
  };
}

async function verifyUpload(fileId, expectedSha256 = null) {
  if (!fileId || typeof fileId !== 'string') {
    return { verified: false, error: 'Missing fileId' };
  }
  // Never accept synthetic/stub IDs
  if (fileId.startsWith('gdrive_')) {
    return { verified: false, error: 'Refusing unverified synthetic fileId' };
  }

  try {
    const token = await getDriveAccessToken();
    if (!token) {
      return { verified: false, error: 'Google Drive OAuth token unavailable for upload verification' };
    }
    const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,size,trashed,sha256Checksum&supportsAllDrives=true`;
    const res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!res.ok) {
      return { verified: false, error: `Drive verification HTTP ${res.status}` };
    }
    const meta = await res.json();
    if (!meta || meta.id !== fileId || meta.trashed === true) {
      return { verified: false, error: 'Drive file missing or trashed' };
    }
    if (expectedSha256 && meta.sha256Checksum && String(meta.sha256Checksum).toLowerCase() !== String(expectedSha256).toLowerCase()) {
      return { verified: false, error: 'Drive SHA-256 checksum mismatch' };
    }
    return {
      verified: true,
      fileId: meta.id,
      sizeBytes: Number(meta.size) || 0,
      status: 'stored'
    };
  } catch (err) {
    return { verified: false, error: err && err.message ? err.message : 'Drive verification failed' };
  }
}

module.exports = {
  upload,
  verifyUpload
};
