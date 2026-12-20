/**
 * jobs/actionLogArchive.js
 * Yearly Action-Log Archival Pipeline (Rule HIS-7 / Task 7.6):
 * - Archives audit logs (M.Log) older than retention cutoff (default: 1 year) per department.
 * - Formats logs as JSONLines, compresses via gzip/zip, encrypts using AES-256-GCM.
 * - Uploads the encrypted archive package via Google Drive sync (driveSync).
 * - Verifies upload integrity before deleting archived rows from MongoDB.
 * - Critical Invariant: TimetableVersion, SectionTimetable, and Production history are NEVER deleted.
 */
'use strict';

const zlib = require('zlib');
const crypto = require('crypto');
const M = require('../models');
const mongoose = require('mongoose');
const driveSyncDefault = require('../services/driveSync');
const { getSettings } = require('../utils/settingsCache');

const ALGORITHM = 'aes-256-gcm';
const DEFAULT_RETENTION_DAYS = 365;
let archiveTimer = null;

function escapeRegexLocal(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function deriveArchiveKey(rawKey) {
  const keySource = rawKey || process.env.ARCHIVE_KEY || process.env.ENCRYPTION_KEY || process.env.JWT_SECRET;
  if (!keySource || !String(keySource).trim()) {
    throw new Error('[FATAL] Missing ARCHIVE_KEY / ENCRYPTION_KEY / JWT_SECRET for action log archiving.');
  }
  return crypto.createHash('sha256').update(String(keySource), 'utf8').digest();
}

function encryptArchiveBuffer(plainBuffer, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plainBuffer), cipher.final()]);
  const authTag = cipher.getAuthTag();

  // Format: [12-byte IV][16-byte AuthTag][Encrypted Data]
  return Buffer.concat([iv, authTag, encrypted]);
}

function decryptArchiveBuffer(encryptedPackage, key) {
  if (encryptedPackage.length < 28) {
    throw new Error('Invalid archive package: buffer too small for IV and AuthTag');
  }
  const iv = encryptedPackage.subarray(0, 12);
  const authTag = encryptedPackage.subarray(12, 28);
  const data = encryptedPackage.subarray(28);

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

/**
 * Archives action logs for a specific department.
 * @param {Object} options
 * @param {string|ObjectId} options.deptId - Department ID or name
 * @param {Date|string} [options.cutoffDate] - Date before which logs should be archived (default: 1 year ago)
 * @param {Object} [options.driveSync] - Custom drive sync client / stub
 * @param {string} [options.encryptionKey] - Custom encryption key
 * @returns {Promise<Object>}
 */
async function archiveDepartmentActionLogs(options = {}) {
  const ttRulebook = require('../services/ttRulebook');
  if (!(await ttRulebook.isRuleEnabled('HIS-7'))) {
    return { archivedCount: 0, skipped: true, skippedByRule: 'HIS-7' };
  }
  const {
    deptId = 'general',
    cutoffDate = new Date(Date.now() - DEFAULT_RETENTION_DAYS * 24 * 60 * 60 * 1000),
    driveSync = driveSyncDefault,
    encryptionKey = null
  } = options;

  const cutoff = new Date(cutoffDate);
  const deptStr = String(deptId);

  // Build query: match department in module, subType, details, or metadata
  const query = {
    time: { $lt: cutoff }
  };
  if (deptStr && deptStr !== 'all') {
    query.$or = [
      { module: deptStr },
      { 'details': { $regex: escapeRegexLocal(deptStr), $options: 'i' } },
      { 'changes.deptId': deptStr }
    ];
  }

  // 1. Fetch eligible logs
  const logs = await M.Log.find(query).sort({ time: 1 }).lean();
  if (!logs || logs.length === 0) {
    return {
      ok: true,
      count: 0,
      deptId: deptStr,
      cutoffDate: cutoff.toISOString(),
      message: 'No logs found to archive for department'
    };
  }

  const logIds = logs.map(l => l._id);

  // 2. Format as JSONLines
  const jsonLines = logs.map(l => JSON.stringify(l)).join('\n');
  const rawBuffer = Buffer.from(jsonLines, 'utf8');

  // 3. Compress using gzip
  const compressed = zlib.gzipSync(rawBuffer);

  // 4. Encrypt using AES-256-GCM
  const derivedKey = deriveArchiveKey(encryptionKey);
  const encrypted = encryptArchiveBuffer(compressed, derivedKey);

  // 5. Upload via Google Drive sync service (never prune logs unless upload & verification succeed)
  const year = cutoff.getFullYear();
  const filename = `action_logs_${deptStr}_${year}_${Date.now()}.enc.gz`;
  const uploadResult = await driveSync.upload({
    filename,
    buffer: encrypted,
    metadata: {
      deptId: deptStr,
      year,
      logCount: logs.length,
      cutoffDate: cutoff.toISOString(),
      sha256: crypto.createHash('sha256').update(encrypted).digest('hex')
    }
  });

  if (uploadResult && uploadResult.skipped) {
    return {
      ok: false,
      skipped: true,
      deptId: deptStr,
      count: 0,
      message: uploadResult.error || 'Drive sync disabled; logs retained in database.'
    };
  }

  if (!uploadResult || !uploadResult.ok || !uploadResult.fileId) {
    throw new Error(`Archival failed (HIS-7): ${(uploadResult && uploadResult.error) || 'driveSync upload returned failure'} for ${deptStr}`);
  }

  // 6. Verify upload integrity before deleting archived rows
  const verification = await driveSync.verifyUpload(uploadResult.fileId, uploadResult.sha256);
  if (!verification || !verification.verified) {
    throw new Error(`Archival failed (HIS-7): ${(verification && verification.error) || 'driveSync upload verification failed'} for ${uploadResult.fileId}`);
  }

  // 7. Delete archived rows only after verified upload
  const deleteResult = await M.Log.deleteMany({ _id: { $in: logIds } });

  return {
    ok: true,
    deptId: deptStr,
    count: deleteResult.deletedCount || logs.length,
    fileId: uploadResult.fileId,
    filename: uploadResult.filename,
    archiveSize: encrypted.length,
    cutoffDate: cutoff.toISOString(),
    verified: true
  };
}

/**
 * Orchestrates yearly action-log archiving across all active departments.
 */
async function runActionLogArchiveJob(options = {}) {
  let configuredDays = DEFAULT_RETENTION_DAYS;
  if (!options.cutoffDate) {
    try {
      const s = await getSettings(['security']);
      const rawDays = Number(s?.security?.logRetentionDays);
      if (Number.isFinite(rawDays)) {
        if (options.respectKeepForever && rawDays <= 0) {
          return { ok: true, skipped: true, reason: 'retention_disabled', totalArchived: 0, departments: [] };
        }
        if (rawDays > 0) configuredDays = rawDays;
      }
    } catch (_) {}
  }
  const cutoffDate = options.cutoffDate || new Date(Date.now() - configuredDays * 24 * 60 * 60 * 1000);
  const driveSync = options.driveSync || driveSyncDefault;

  let depts = [];
  try {
    if (M.Department && typeof M.Department.find === 'function') {
      depts = await M.Department.find({}).lean();
    }
  } catch (_) {}

  const results = [];
  if (depts.length > 0) {
    for (const d of depts) {
      try {
        const res = await archiveDepartmentActionLogs({
          deptId: d._id || d.name,
          cutoffDate,
          driveSync,
          encryptionKey: options.encryptionKey
        });
        results.push(res);
      } catch (err) {
        results.push({ ok: false, deptId: String(d._id || d.name), error: err.message });
      }
    }
  } else {
    // Single general pass
    const res = await archiveDepartmentActionLogs({
      deptId: 'general',
      cutoffDate,
      driveSync,
      encryptionKey: options.encryptionKey
    });
    results.push(res);
  }

  return {
    ok: results.every(r => r.ok),
    totalArchived: results.reduce((acc, r) => acc + (r.count || 0), 0),
    departments: results
  };
}

function startJob(intervalMs = 24 * 60 * 60 * 1000) {
  if (archiveTimer) return;
  archiveTimer = setInterval(() => {
    if (mongoose.connection && mongoose.connection.readyState === 1) {
      runActionLogArchiveJob({ respectKeepForever: true }).catch(err => {
        console.warn('[ActionLogArchive Periodic Error]:', err.message);
      });
    }
  }, intervalMs);
  if (archiveTimer.unref) archiveTimer.unref();
}

function stopJob() {
  if (archiveTimer) {
    clearInterval(archiveTimer);
    archiveTimer = null;
  }
}

module.exports = {
  archiveDepartmentActionLogs,
  runActionLogArchiveJob,
  startJob,
  stopJob,
  encryptArchiveBuffer,
  decryptArchiveBuffer
};
