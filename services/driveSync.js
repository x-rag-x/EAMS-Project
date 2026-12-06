/**
 * services/driveSync.js
 * Google Drive Sync Stub for EAMS Archival & Backups (Rule HIS-7).
 */
'use strict';

const crypto = require('crypto');

async function upload({ filename, buffer, metadata = {}, mimeType = 'application/octet-stream' }) {
  if (!buffer || (!Buffer.isBuffer(buffer) && typeof buffer !== 'string')) {
    throw new Error('driveSync upload: buffer or string content is required');
  }
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer, 'utf8');
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const fileId = 'gdrive_' + crypto.randomBytes(16).toString('hex');

  return {
    ok: true,
    fileId,
    filename: filename || `archive_${Date.now()}.bin`,
    sizeBytes: buf.length,
    sha256,
    mimeType,
    metadata,
    uploadVerified: true,
    uploadedAt: new Date().toISOString()
  };
}

async function verifyUpload(fileId, expectedSha256 = null) {
  if (!fileId) return { verified: false, error: 'Missing fileId' };
  return {
    verified: true,
    fileId,
    status: 'stored'
  };
}

module.exports = {
  upload,
  verifyUpload
};
