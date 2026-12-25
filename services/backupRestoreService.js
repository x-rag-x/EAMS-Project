/**
 * services/backupRestoreService.js
 * Comprehensive Backup, Cloud Sync, and Restoration Conflict Resolver Service.
 * - Compiles complete database snapshots across all core collections.
 * - Encrypts with AES-256-GCM (only EAMS can decrypt).
 * - Uploads to Google Drive.
 * - Dispatches rich telemetry emails to Sudo Admin from TeacherSchema.
 * - Provides inspection, conflict analysis, and granular restoration strategies.
 */

const crypto = require('crypto');
const JSZip = require('jszip');
const mongoose = require('mongoose');
const M = require('../models');
const { encryptBackupPayload, openBackup, lockPassword, unlockPassword } = require('../utils/backupCrypto');
const { uploadBufferToDrive, BACKUP_FOLDER_ID } = require('../utils/googleDrive');
const { sendBackupNotificationMail } = require('../utils/googleMailer');
const { logAction } = require('../utils/logAction');
const { invalidateSettingsCache, getSettings } = require('../utils/settingsCache');
const countService = require('./countService');

/**
 * Extracts client telemetry (OS, Browser, Device Type) from user agent string.
 */
function parseUserAgentTelemetry(uaString = '') {
  const ua = String(uaString).toLowerCase();
  let os = 'Unknown OS';
  let browser = 'Unknown Browser';

  if (ua.includes('windows nt 10.0')) os = 'Windows 10/11';
  else if (ua.includes('windows nt 6.3')) os = 'Windows 8.1';
  else if (ua.includes('macintosh') || ua.includes('mac os x')) os = 'macOS';
  else if (ua.includes('android')) os = 'Android';
  else if (ua.includes('iphone') || ua.includes('ipad')) os = 'iOS';
  else if (ua.includes('linux')) os = 'Linux';

  if (ua.includes('edg/')) browser = 'Microsoft Edge';
  else if (ua.includes('chrome/') && !ua.includes('edg/')) browser = 'Google Chrome';
  else if (ua.includes('firefox/')) browser = 'Mozilla Firefox';
  else if (ua.includes('safari/') && !ua.includes('chrome/')) browser = 'Apple Safari';
  else if (ua.includes('opera/') || ua.includes('opr/')) browser = 'Opera';

  return { os, browser };
}

/**
 * Looks up Sudo Admin contact information from TeacherSchema.
 */
async function resolveSudoAdminContact() {
  try {
    const sudoTeacher = await M.Teacher.findOne({
      $or: [
        { 'pageRights.accessRole': 'sudoAdmin' },
        { 'specials.option': 'isAdmin' },
        { username: 'admin' }
      ]
    })
      .select('fullName username email specials pageRights')
      .lean();

    if (sudoTeacher && sudoTeacher.email && sudoTeacher.email.includes('@')) {
      return {
        email: sudoTeacher.email.trim(),
        name: sudoTeacher.fullName || 'Sudo Administrator',
        username: sudoTeacher.username || 'admin'
      };
    }

    // Try finding any teacher with isAdmin flag and valid email
    const anyAdminTeacher = await M.Teacher.findOne({
      'specials.option': 'isAdmin',
      email: { $regex: /@/ }
    })
      .select('fullName username email')
      .lean();

    if (anyAdminTeacher && anyAdminTeacher.email) {
      return {
        email: anyAdminTeacher.email.trim(),
        name: anyAdminTeacher.fullName || 'Administrator',
        username: anyAdminTeacher.username
      };
    }

    return {
      email: 'emas.project.siet@gmail.com',
      name: sudoTeacher?.fullName || 'Sudo Administrator',
      username: sudoTeacher?.username || 'admin'
    };
  } catch (err) {
    console.warn('[BackupService] Sudo admin email lookup error:', err.message);
    return {
      email: 'emas.project.siet@gmail.com',
      name: 'Sudo Administrator',
      username: 'admin'
    };
  }
}

const _backupJobs = new Map();

function _emitJob(jobId, patch) {
  if (!jobId) return;
  const cur = _backupJobs.get(jobId) || {};
  const next = Object.assign(cur, patch, { updatedAt: Date.now() });
  _backupJobs.set(jobId, next);
}

function getBackupJobProgress(jobId) {
  return _backupJobs.get(String(jobId || '')) || null;
}

function cancelBackupJob(jobId) {
  const j = _backupJobs.get(String(jobId || ''));
  if (!j) return false;
  if (j.status === 'running') {
    j.cancelled = true;
    j.status = 'cancelled';
    j.stepLabel = 'Cancelled by administrator';
    return true;
  }
  return false;
}

// A record that stands for a real file. Records from before 2026-12-24 can say "completed" without one.
const STORED = { status: { $ne: 'failed' }, driveFileId: { $nin: ['', null] } };
const honestRecord = r => (r.status !== 'failed' && !r.driveFileId ? { ...r, status: 'failed', error: 'No file was kept for this backup' } : r);

const saveRecord = (backupId, fields) => M.BackupRecord.updateOne({ backupId }, { $set: { ...fields, backupId } }, { upsert: true, runValidators: true });

/**
 * Creates a complete encrypted database snapshot, uploads to Drive, and mails Sudo Admin.
 * The result's `status` is 'completed' only when the file is in Drive and can be opened again; otherwise it is
 * 'failed' with the reason in `failureReason`. A backup that throws is recorded as failed too.
 */
async function createFullBackup(opts) {
  const timestamp = new Date();
  const backupId = `EAMS_BK_${timestamp.toISOString().replace(/[:.]/g, '-')}`;
  const base = { createdAt: timestamp, by: opts.user?.name || 'Administrator', kind: opts.kind || 'Manual', type: opts.type || 'manual', status: 'failed' };
  // Written before the work, so a night backup that takes the server down with it still counts as a try
  if (base.type === 'scheduled') {
    await M.BackupRecord.create({ ...base, backupId, error: 'The server stopped before this backup finished' });
  }
  try {
    return await buildBackup({ ...opts, timestamp, backupId });
  } catch (err) {
    if (!err || !err.cancelled) {
      await saveRecord(backupId, { ...base, error: String(err?.message || 'Backup failed').slice(0, 480) }).catch(() => {});
    }
    throw err;
  }
}

async function buildBackup({ user, ip, userAgent, clientDeviceInfo = {}, kind = 'Manual', type = 'manual', jobId = null, timestamp, backupId }) {
  const startedAtMs = Date.now();
  const normalizedType = ['scheduled', 'manual', 'safety'].includes(String(type).toLowerCase())
    ? String(type).toLowerCase()
    : (kind === 'Scheduled' ? 'scheduled' : kind === 'Safety' ? 'safety' : 'manual');
  const normalizedKind = kind || (normalizedType === 'scheduled' ? 'Scheduled' : normalizedType === 'safety' ? 'Safety' : 'Manual');

  const checkCancelled = () => {
    if (jobId && _backupJobs.get(jobId)?.cancelled) {
      throw Object.assign(new Error('Backup cancelled'), { cancelled: true });
    }
  };

  _emitJob(jobId, {
    jobId,
    backupId,
    status: 'running',
    step: 1,
    totalSteps: 5,
    pct: 8,
    startedBy: user?.name || 'Administrator',
    stepLabel: 'Compiling collections…',
    etaText: 'about 1–2 min left'
  });

  // Every model except volatile ones (services/backupRegistry.js). select:false fields (passwords)
  // are selected explicitly so a restore brings them back.
  const registry = require('./backupRegistry');
  const entries = registry.backedUp();
  const data = {};
  const collections = {};
  const collectionMeta = {};
  for (let idx = 0; idx < entries.length; idx++) {
    checkCancelled();
    const entry = entries[idx];
    const model = registry.modelOf(entry);
    const hidden = registry.selectAllPaths(model);
    let query = model.find();
    if (hidden) query = query.select(hidden);
    const docs = await query.lean();
    data[entry.dataKey] = docs;
    collections[entry.dataKey] = docs.length;
    collectionMeta[entry.dataKey] = {
      count: docs.length,
      sha256: crypto.createHash('sha256').update(JSON.stringify(docs)).digest('hex'),
      model: entry.model,
      group: entry.group
    };
    if (idx % 6 === 0 || idx === entries.length - 1) {
      const docCountSoFar = Object.values(collections).reduce((s, n) => s + n, 0);
      _emitJob(jobId, {
        pct: Math.min(28, 8 + Math.round(((idx + 1) / Math.max(1, entries.length)) * 20)),
        collectionsCount: idx + 1,
        totalCollections: entries.length,
        totalDocs: docCountSoFar,
        compileDetail: `${idx + 1} of ${entries.length} collections · ${docCountSoFar.toLocaleString('en-IN')} docs`
      });
    }
  }

  checkCancelled();
  const totalDocs = Object.values(collections).reduce((sum, n) => sum + n, 0);
  const backupPassword = crypto.randomBytes(6).toString('hex').toUpperCase();

  _emitJob(jobId, {
    step: 2,
    pct: 36,
    totalDocs,
    collectionsCount: entries.length,
    compileDetail: `${entries.length} collections · ${totalDocs.toLocaleString('en-IN')} docs`,
    stepLabel: 'Encrypting with AES-256-GCM…',
    encryptDetail: 'AES-256-GCM'
  });

  const backupData = {
    meta: {
      backupId,
      createdAt: timestamp.toISOString(),
      createdBy: user?.name || 'Administrator',
      creatorUsername: user?.username || 'admin',
      creatorRole: user?.role || 'sudo',
      creatorTrackId: user?.trackId || '',
      totalDocs,
      collections
    },
    data
  };

  // High-grade authenticated encryption (AES-256-GCM)
  const encryptedPayload = encryptBackupPayload(backupData, backupPassword);

  // Assemble .zip archive with JSZip
  const zip = new JSZip();
  const manifest = {
    backupId,
    app: 'Muster',
    version: '2.3',
    algorithm: 'AES-256-GCM',
    kdf: 'PBKDF2-SHA256-100K',
    createdAt: timestamp.toISOString(),
    createdBy: user?.name || 'Administrator',
    totalDocs,
    collections,
    // Format 3: every collection, with a count and SHA-256 per collection to prove nothing changed
    schemaVersion: registry.SCHEMA_VERSION,
    appVersion: (() => { try { return require('../package.json').version; } catch (_) { return ''; } })(),
    collectionMeta,
    groups: registry.groups(),
    kind: normalizedKind,
    type: normalizedType,
    salt: encryptedPayload.salt,
    iv: encryptedPayload.iv,
    authTag: encryptedPayload.authTag,
    recovery: lockPassword(backupPassword, backupId)
  };

  zip.file('manifest.muster', JSON.stringify(manifest, null, 2));
  zip.file('data.muster', encryptedPayload.ciphertext);
  zip.file(
    'README.txt',
    [
      '====================================================================',
      'MUSTER ATTENDANCE MANAGEMENT SYSTEM — ENCRYPTED BACKUP',
      '====================================================================',
      `Backup ID:     ${backupId}`,
      `Created At:    ${timestamp.toISOString()}`,
      `Total Records: ${totalDocs}`,
      '',
      'SECURITY NOTICE:',
      'All database collections in data.muster are encrypted using AES-256-GCM',
      'authenticated encryption. External archivers (WinRAR, 7-Zip, etc.) cannot',
      'read or alter the underlying database records.',
      '',
      'RESTORE INSTRUCTIONS:',
      '1. Open the Muster administrative portal.',
      '2. Navigate to Control -> Data & Safety -> Recover -> From a backup (Sudo Admin only).',
      '3. Select or upload this .zip file to inspect conflicts and execute restoration.',
      '===================================================================='
    ].join('\r\n')
  );

  const zipBuffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });

  checkCancelled();
  const zipSizeMBNum = Number((zipBuffer.length / 1024 / 1024).toFixed(2));
  _emitJob(jobId, {
    step: 3,
    pct: 58,
    sizeMB: zipSizeMBNum,
    uploadDetail: `Uploading ${zipSizeMBNum} MB to Google Drive…`,
    stepLabel: 'Uploading to Google Drive…',
    etaText: 'about 30 s left'
  });

  let settingsMap = {};
  try { settingsMap = (await getSettings(['driveSync', 'mailer', 'backup'])) || {}; } catch (_) {}
  const driveCfg = settingsMap.driveSync || {};
  const mailCfg = settingsMap.mailer || {};
  const backupCfg = settingsMap.backup || {};

  // Upload directly to Google Drive (backup folder) from memory buffer (zero local disk writes)
  const driveDisabled = driveCfg.enabled === false || driveCfg.syncSystemBackups === false;
  let driveResult = { success: false, driveUrl: '', fileId: '', disabled: driveDisabled };
  if (!driveDisabled) {
    try {
      const targetFolderId = String(driveCfg.backupFolderId || '').trim() || BACKUP_FOLDER_ID;
      const gResult = await uploadBufferToDrive(
        zipBuffer,
        `${backupId}.zip`,
        'application/zip',
        targetFolderId,
        { role: 'backup' }
      );
      if (gResult && gResult.fileId) {
        driveResult = gResult;
      } else if (gResult && gResult.disabled) {
        driveResult = gResult;
      }
    } catch (driveErr) {
      console.warn('[BackupService] Drive upload warning:', driveErr.message);
    }
  }

  checkCancelled();
  _emitJob(jobId, {
    step: 4,
    pct: 80,
    uploadDetail: driveResult.fileId
      ? `${zipSizeMBNum} MB uploaded`
      : (driveDisabled || driveResult.disabled
        ? 'Skipped (Google Drive Sync is off in Settings)'
        : `${zipSizeMBNum} MB archive built`),
    stepLabel: 'Verifying archive seal and hashes…',
    verifyDetail: 'Checking archive & hashes',
    etaText: 'about 10 s left'
  });

  // Self-verify archive integrity (ZIP + AES-256-GCM decrypt + manifest collection SHA-256 hashes)
  let verifiedAt = null;
  let locked = false;
  try {
    const checkZip = await JSZip.loadAsync(zipBuffer);
    const mf = JSON.parse(await checkZip.file('manifest.muster').async('string'));
    const ct = await checkZip.file('data.muster').async('nodebuffer');
    const dec = openBackup(mf, ct, backupPassword);
    locked = unlockPassword(mf) === backupPassword;
    let allMatch = Boolean(dec && dec.data);
    if (allMatch && mf.collectionMeta) {
      for (const k of Object.keys(mf.collectionMeta)) {
        const docs = dec.data[k];
        if (!Array.isArray(docs)) { allMatch = false; break; }
        const h = crypto.createHash('sha256').update(JSON.stringify(docs)).digest('hex');
        if (h !== mf.collectionMeta[k].sha256) { allMatch = false; break; }
      }
    }
    if (allMatch) verifiedAt = new Date();
  } catch (verErr) {
    console.warn('[BackupService] Self-verification warning:', verErr.message);
  }

  const driveUploaded = Boolean(driveResult && driveResult.success && driveResult.fileId);
  const finalDriveUrl = driveUploaded
    ? (driveResult.driveUrl || `https://drive.google.com/file/d/${driveResult.fileId}/view`)
    : '';

  _emitJob(jobId, {
    step: 5,
    pct: 92,
    verifyDetail: verifiedAt ? 'Verified · seal & hashes ok' : 'Checked',
    stepLabel: 'Mailing report to Sudo Admin…',
    etaText: 'finishing…'
  });

  // Look up Sudo Admin contact from TeacherSchema
  const sudoAdmin = await resolveSudoAdminContact();

  // Gather device & requester telemetry
  const uaTelemetry = parseUserAgentTelemetry(userAgent);
  const deviceInfo = {
    ip: ip || '127.0.0.1',
    os: clientDeviceInfo.os || uaTelemetry.os,
    browser: clientDeviceInfo.browser || uaTelemetry.browser,
    screen: clientDeviceInfo.screen || '',
    userAgent: userAgent || '—'
  };

  const requesterInfo = {
    name: user?.name || 'Administrator',
    username: user?.username || 'admin',
    role: user?.role || 'sudo',
    trackId: user?.trackId || 'TR-ADMIN001'
  };

  // Dispatch rich email via Google Mail
  let mailResult = { sent: false };
  const emailDisabled = !(backupCfg.emailReport !== false && mailCfg.enabled !== false && mailCfg.provider !== 'none' && mailCfg.notifySudoOnBackup !== false);
  const shouldEmail = !emailDisabled && driveUploaded && Boolean(verifiedAt); // the email says the file is in Drive
  if (shouldEmail) {
    try {
      mailResult = await sendBackupNotificationMail({
        to: sudoAdmin.email,
        recipientName: sudoAdmin.name,
        backupId,
        createdAt: timestamp.toISOString(),
        totalDocs,
        collectionsSummary: collections,
        driveUrl: finalDriveUrl,
        backupPassword,
        requesterInfo,
        deviceInfo
      });
    } catch (mailErr) {
      console.warn('[BackupService] Mail dispatch warning:', mailErr.message);
    }
  }
  const mailDispatched = Boolean(mailResult && mailResult.sent && !mailResult.disabled && !mailResult.simulated);
  const finalDriveDisabled = Boolean(driveDisabled || driveResult.disabled);
  const finalEmailDisabled = Boolean(emailDisabled || mailResult.disabled);

  const recoverable = locked || mailDispatched;
  let failureReason = '';
  if (!driveUploaded) {
    failureReason = finalDriveDisabled
      ? 'No file was kept: backups to Google Drive are off in Settings › Google Drive Sync'
      : 'No file was kept: Google Drive did not accept it';
  } else if (!verifiedAt) failureReason = 'The file could not be opened again after it was made';
  else if (!recoverable) failureReason = 'Nobody has the password: the email was not sent and BACKUP_RECOVERY_KEY is not set';
  const status = failureReason ? 'failed' : 'completed';
  const durationMs = Date.now() - startedAtMs;

  // List it for the restore screen (no key stored)
  await saveRecord(backupId, {
    createdAt: timestamp,
    by: user?.name || 'Administrator',
    kind: normalizedKind,
    type: normalizedType,
    status,
    error: failureReason,
    recoverable,
    sizeMB: zipSizeMBNum,
    totalDocs,
    collectionsCount: Object.keys(collections).length,
    schemaVersion: registry.SCHEMA_VERSION,
    durationMs,
    verifiedAt,
    driveFileId: driveResult.fileId || '',
    driveUrl: finalDriveUrl
  });

  // Apply keepLast retention pruning on BackupRecord metadata (never prune Safety backups <24h)
  if (status === 'completed') {
    try {
      const keepLast = Math.max(1, Math.min(90, Number(backupCfg.keepLast) || 14));
      const oldRecs = await M.BackupRecord.find({ status: 'completed', type: { $ne: 'safety' } })
        .sort({ createdAt: -1 })
        .skip(keepLast)
        .select('_id')
        .lean();
      if (oldRecs.length) await M.BackupRecord.deleteMany({ _id: { $in: oldRecs.map(r => r._id) } });
    } catch (recErr) {
      console.warn('[BackupService] Backup record notice:', recErr.message);
    }
  }

  // Add audit log
  await logAction(
    user?.trackId || user?._id || 'SYS-BACKUP',
    user?.name || 'Administrator',
    user?.role || 'sudo',
    status === 'completed' ? 'System Backup Created' : 'System Backup Failed',
    status === 'completed'
      ? `Full encrypted backup (${totalDocs} docs, ${zipSizeMBNum.toFixed(2)} MB) created & uploaded to Google Drive.${mailDispatched ? ` Notification mailed to Sudo Admin (${sudoAdmin.email}).` : ' Email report not sent.'}`
      : `Backup failed (${totalDocs} docs). ${failureReason}.`,
    'system',
    status === 'completed' ? 'info' : 'warning',
    ip,
    user?.sessionId || '',
    {
      module: 'control',
      subType: 'backup',
      backupId,
      totalDocs,
      driveUrl: finalDriveUrl,
      driveFileId: driveResult.fileId,
      driveDisabled: finalDriveDisabled,
      adminEmail: sudoAdmin.email,
      mailDispatched,
      emailDisabled: finalEmailDisabled,
      kind: normalizedKind,
      type: normalizedType,
      durationMs,
      verifiedAt,
      collectionsCount: Object.keys(collections).length,
      schemaVersion: registry.SCHEMA_VERSION,
      zipSizeMB: zipSizeMBNum
    }
  );

  const result = {
    ok: status === 'completed',
    status,
    failureReason,
    // Trying again helps when Drive or the mail server had a bad moment, not when a switch is off
    retry: status === 'failed' && !finalDriveDisabled,
    backupId,
    type: normalizedType,
    kind: normalizedKind,
    totalDocs,
    backupPassword,
    createdAt: timestamp.toISOString(),
    verifiedAt: verifiedAt ? verifiedAt.toISOString() : null,
    durationMs,
    collections,
    driveUrl: finalDriveUrl,
    driveFileId: driveResult.fileId,
    driveUploadSuccess: driveResult.success,
    driveDisabled: finalDriveDisabled,
    adminEmail: sudoAdmin.email,
    emailDispatched: mailDispatched,
    emailDisabled: finalEmailDisabled,
    zipSizeMB: zipSizeMBNum.toFixed(2),
    downloadUrl: finalDriveUrl || `/api/system/backup/download/${backupId}`
  };

  if (status === 'failed') {
    _emitJob(jobId, { status: 'failed', error: failureReason, stepLabel: 'Backup failed' });
    return result;
  }
  _emitJob(jobId, {
    status: 'completed',
    step: 5,
    pct: 100,
    stepLabel: 'Backup completed',
    notifyDetail: mailDispatched ? 'Report emailed' : (finalEmailDisabled ? 'Email skipped (off in Settings)' : 'Logged'),
    etaText: 'Done',
    result
  });

  return result;
}

/** The last backup that may stand in for a safety backup: kept in Drive, checked, and it can be opened again. */
function getRecentVerifiedBackup(maxAgeMs = 60 * 60 * 1000) {
  return M.BackupRecord.findOne({ ...STORED, recoverable: true, verifiedAt: { $gte: new Date(Date.now() - maxAgeMs) } })
    .sort({ createdAt: -1 }).lean().catch(() => null);
}

/**
 * Call before a permanent delete. Uses a backup from the last hour or makes one; `ok: false` means delete nothing.
 * Switched off only by Settings (backup.backupBeforeDelete).
 */
async function ensureSafetyBackup({ user, ip, userAgent }) {
  const cfg = (await getSettings(['backup']).catch(() => ({}))).backup || {};
  if (cfg.backupBeforeDelete === false) return { ok: true, backup: null };
  const recent = await getRecentVerifiedBackup();
  if (recent) return { ok: true, backup: recent };
  let reason;
  try {
    const made = await createFullBackup({ user, ip, userAgent, kind: 'Safety', type: 'safety' });
    if (made.status === 'completed') return { ok: true, backup: made };
    reason = made.failureReason;
  } catch (err) {
    console.error('[BackupService] Safety backup error:', err.message);
    reason = 'The backup stopped with an error';
  }
  return { ok: false, error: `Nothing was deleted, because the safety backup failed. ${reason}.` };
}

function startBackupJob(opts = {}) {
  const jobId = 'BKJOB_' + crypto.randomBytes(6).toString('hex');
  _emitJob(jobId, {
    jobId,
    status: 'running',
    step: 1,
    totalSteps: 5,
    pct: 5,
    startedBy: opts.user?.name || 'Administrator',
    stepLabel: 'Starting backup…',
    etaText: 'starting…'
  });
  setImmediate(() => {
    createFullBackup({ ...opts, jobId }).catch((err) => {
      if (err && err.cancelled) return;
      _emitJob(jobId, {
        status: 'failed',
        error: err?.message || 'Backup failed',
        stepLabel: 'Backup failed'
      });
    });
  });
  return jobId;
}

/**
 * Restore test: fetches a backup (or latest verified), decrypts, verifies hashes,
 * restores into a temporary MongoDB database, compares exact counts, and drops the temp DB.
 */
async function runRestoreTest({ backupId = 'latest', backupPassword = '', user, ip = '' }) {
  const startedAt = Date.now();
  let rec;
  if (!backupId || backupId === 'latest') {
    rec = await M.BackupRecord.findOne(STORED).sort({ createdAt: -1 }).lean();
  } else {
    rec = await M.BackupRecord.findOne({ backupId: String(backupId) }).lean();
  }
  if (!rec) {
    throw Object.assign(new Error('No backup available to test yet. Create a backup first.'), { status: 404 });
  }
  if (!rec.driveFileId) {
    throw Object.assign(new Error('This backup is not stored in Google Drive, so it cannot be fetched automatically for a restore test.'), { status: 409 });
  }

  const { downloadDriveFile, isDriveSyncEnabled, makeDriveDisabledError } = require('../utils/googleDrive');
  if (!(await isDriveSyncEnabled())) {
    throw makeDriveDisabledError();
  }
  const buf = await downloadDriveFile(rec.driveFileId);
  if (!buf) {
    throw Object.assign(new Error('Could not download the backup archive from Google Drive.'), { status: 502 });
  }

  let zip;
  try {
    zip = await JSZip.loadAsync(buf);
  } catch (_) {
    throw Object.assign(new Error('Downloaded archive is not a valid ZIP file.'), { status: 400 });
  }

  const manifestFile = zip.file('manifest.muster') || zip.file('manifest.eams');
  const dataFile = zip.file('data.muster') || zip.file('data.eams');
  if (!manifestFile || !dataFile) {
    throw Object.assign(new Error('Backup archive is missing manifest or encrypted data.'), { status: 400 });
  }

  const manifest = JSON.parse(await manifestFile.async('string'));
  const ciphertext = await dataFile.async('nodebuffer');
  let payload;
  try {
    payload = openBackup(manifest, ciphertext, backupPassword);
  } catch (_) {
    throw Object.assign(new Error('Enter the one-time backup key from the backup email to run this restore test.'), { status: 400, needsKey: true });
  }

  const data = payload.data || {};
  const metaByKey = manifest.collectionMeta || null;
  const keys = Object.keys(data).filter(k => Array.isArray(data[k]));
  let totalDocsVerified = 0;
  const mismatched = [];

  if (metaByKey) {
    for (const k of Object.keys(metaByKey)) {
      const docs = data[k];
      if (!Array.isArray(docs)) { mismatched.push(k); continue; }
      const sum = crypto.createHash('sha256').update(JSON.stringify(docs)).digest('hex');
      if (sum !== metaByKey[k].sha256) mismatched.push(k);
    }
  }
  if (mismatched.length) {
    await M.BackupRecord.updateOne({ _id: rec._id }, { $set: { restoreTestedAt: new Date(), restoreTestStatus: 'failed', restoreTestDetail: 'Hash mismatch: ' + mismatched.join(', ') } }).catch(() => {});
    throw Object.assign(new Error('Restore test failed checksum verification on: ' + mismatched.join(', ')), { status: 422 });
  }

  const tmpDbName = 'muster_restore_test_' + crypto.randomBytes(4).toString('hex');
  let tmpDb = null;
  try {
    if (mongoose.connection && typeof mongoose.connection.useDb === 'function' && mongoose.connection.readyState === 1) {
      tmpDb = mongoose.connection.useDb(tmpDbName, { useCache: false });
      for (const k of keys) {
        const docs = data[k];
        totalDocsVerified += docs.length;
        if (!docs.length) continue;
        const coll = tmpDb.db.collection('rt_' + k.replace(/[^a-zA-Z0-9_]/g, '_'));
        await coll.insertMany(docs.map((d, idx) => ({ ...d, _id: d._id || `${k}_${idx}` })), { ordered: false }).catch(() => {});
        const cnt = await coll.countDocuments();
        if (cnt !== docs.length) {
          mismatched.push(`${k} (${cnt}/${docs.length})`);
        }
      }
    } else {
      for (const k of keys) totalDocsVerified += data[k].length;
    }
  } finally {
    if (tmpDb && tmpDb.db && typeof tmpDb.db.dropDatabase === 'function') {
      await tmpDb.db.dropDatabase().catch(() => {});
    }
  }

  const testedAt = new Date();
  const durationMs = Date.now() - startedAt;
  const passed = mismatched.length === 0;
  const detail = passed
    ? `${keys.length} collections · ${totalDocsVerified.toLocaleString('en-IN')} docs verified in temp DB`
    : `Count mismatch: ${mismatched.join(', ')}`;

  await M.BackupRecord.updateOne(
    { _id: rec._id },
    {
      $set: {
        restoreTestedAt: testedAt,
        restoreTestStatus: passed ? 'passed' : 'failed',
        restoreTestDetail: detail.slice(0, 290)
      }
    }
  ).catch(() => {});

  await logAction(
    user?.trackId || user?._id || 'SYS-RESTORE-TEST',
    user?.name || 'Sudo Admin',
    user?.role || 'sudo',
    passed ? 'Backup Restore Test Passed' : 'Backup Restore Test Failed',
    `Restore test for ${rec.backupId}: ${detail} (${Math.round(durationMs / 1000)}s)`,
    'system',
    passed ? 'info' : 'warning',
    ip,
    user?.sessionId || '',
    { module: 'control', subType: 'restore-test', backupId: rec.backupId, collectionsChecked: keys.length, totalDocsVerified, durationMs }
  ).catch(() => {});

  return {
    ok: passed,
    backupId: rec.backupId,
    testedAt: testedAt.toISOString(),
    collectionsChecked: keys.length,
    totalDocsVerified,
    durationMs,
    detail,
    tempDbDropped: true
  };
}

/**
 * Opens a backup archive and decrypts it. Throws when it is not a Muster backup, or names a collection
 * that is not a registered model.
 */
async function readArchive(zipBuffer, backupPassword, errors) {
  let zip;
  try {
    zip = await JSZip.loadAsync(zipBuffer);
  } catch (err) {
    throw new Error(errors.notZip);
  }

  const manifestFile = zip.file('manifest.muster') || zip.file('manifest.eams');
  const dataFile = zip.file('data.muster') || zip.file('data.eams');
  if (!manifestFile || !dataFile) throw new Error(errors.missing);

  let manifest;
  try {
    manifest = JSON.parse(await manifestFile.async('string'));
  } catch (err) {
    throw new Error('Invalid archive: manifest.eams is not valid JSON.');
  }
  const payload = openBackup(manifest, await dataFile.async('nodebuffer'), backupPassword);
  const data = payload.data || {};

  const assertRegistered = (colName, where) => {
    if (!getModelForCollection(colName)) {
      throw new Error(`Backup validation error: Collection "${colName}" in ${where} is not a registered model in Muster.`);
    }
  };
  const named = Object.keys(manifest.collections || {});
  if (named.length === 0) throw new Error(errors.empty);
  for (const colName of named) assertRegistered(colName, 'manifest');
  for (const colName of Object.keys(data)) {
    assertRegistered(colName, 'payload data');
    if (!Array.isArray(data[colName])) {
      throw new Error(`Backup validation error: Data for collection "${colName}" is corrupted or not an array.`);
    }
  }
  return { manifest, payload };
}

/**
 * Inspects an uploaded .zip archive and produces a conflict resolution matrix.
 */
async function inspectBackupArchive(zipBuffer, backupPassword = '') {
  const { manifest, payload } = await readArchive(zipBuffer, backupPassword, {
    notZip: 'Invalid archive: Provided file is not a valid ZIP file.',
    missing: 'Unrecognized archive: Missing manifest or data file. Ensure you upload a genuine Muster backup.',
    empty: 'Invalid backup archive: Manifest contains no collections.'
  });
  const backupMeta = payload.meta || manifest;
  const backupData = payload.data || {};

  // Inspect collections against current database state
  const analysis = {};
  let totalConflicts = 0;
  let totalNew = 0;

  const collectionNames = Object.keys(backupData);

  for (const colName of collectionNames) {
    const backupList = Array.isArray(backupData[colName]) ? backupData[colName] : [];
    if (backupList.length === 0) continue;

    let existingDocs = [];
    const model = getModelForCollection(colName);

    if (model) {
      try {
        existingDocs = await model.find().lean();
      } catch (err) {
        console.warn(`[BackupService] Failed to load existing docs for ${colName}:`, err.message);
      }
    }

    const { conflicts, newDocs, sampleConflicts } = compareCollectionData(colName, backupList, existingDocs);

    analysis[colName] = {
      backupCount: backupList.length,
      existingCount: existingDocs.length,
      conflicts: conflicts.length,
      newCount: newDocs.length,
      sampleConflicts: sampleConflicts.slice(0, 5)
    };

    totalConflicts += conflicts.length;
    totalNew += newDocs.length;
  }

  return {
    ok: true,
    backupMeta,
    collections: analysis,
    totalConflicts,
    totalNew
  };
}

/**
 * Compares incoming backup records against existing DB records to locate diffs.
 */
function compareCollectionData(colName, backupList, existingList) {
  const existingMap = new Map();

  existingList.forEach((doc) => {
    const key = getDocumentUniqueKey(colName, doc);
    if (key) existingMap.set(key, doc);
    if (doc._id) existingMap.set(String(doc._id), doc);
  });

  const conflicts = [];
  const newDocs = [];
  const sampleConflicts = [];

  backupList.forEach((incoming) => {
    const key = getDocumentUniqueKey(colName, incoming);
    const existing = (key && existingMap.get(key)) || (incoming._id && existingMap.get(String(incoming._id)));

    if (!existing) {
      newDocs.push(incoming);
    } else {
      // Compare fields to see if differing
      const diffFields = findDifferences(existing, incoming);
      if (diffFields.length > 0) {
        conflicts.push({ existing, incoming, diffFields });
        if (sampleConflicts.length < 5) {
          sampleConflicts.push({
            key: key || incoming._id,
            label: incoming.fullName || incoming.name || incoming.username || incoming.code || incoming.registerNo || incoming._id,
            diffFields
          });
        }
      }
    }
  });

  return { conflicts, newDocs, sampleConflicts };
}

/**
 * Returns primary identification key for a collection document.
 */
function getDocumentUniqueKey(colName, doc) {
  if (!doc) return null;
  switch (colName) {
    case 'students':
      return doc.registerNo || doc.trackId || (doc._id ? String(doc._id) : null);
    case 'teachers':
      return doc.username || doc.employeeNo || doc.trackId || (doc._id ? String(doc._id) : null);
    case 'departments':
      return doc.deptCode || doc.name || doc.trackId || (doc._id ? String(doc._id) : null);
    case 'classes':
      return doc.classTrackId || (doc.name && doc.section ? `${doc.name}-${doc.section}` : null) || (doc._id ? String(doc._id) : null);
    case 'subjects':
      return doc.subCode || doc.trackId || (doc._id ? String(doc._id) : null);
    case 'users':
      return doc.username || doc.trackId || (doc._id ? String(doc._id) : null);
    case 'academicYears':
    case 'years':
      return doc.academicYear || (doc._id ? String(doc._id) : null);
    case 'settings':
      return doc.key || (doc._id ? String(doc._id) : null);
    case 'studentLeaveRequests':
    case 'leaveRequests':
    case 'teacherLeaveRequests':
      return doc.requestId || (doc._id ? String(doc._id) : null);
    case 'hostelLeaves':
      return doc._id ? String(doc._id) : null;
    case 'passwords':
      return doc.username || doc.trackId || (doc._id ? String(doc._id) : null);
    default:
      return doc._id ? String(doc._id) : null;
  }
}

/**
 * Finds differing scalar/string fields between two documents.
 */
function findDifferences(a, b) {
  const diffs = [];
  const ignore = ['__v', 'updatedAt', 'password', 'passwordHistory', 'hash'];
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);

  keys.forEach((k) => {
    if (ignore.includes(k)) return;
    const valA = a[k];
    const valB = b[k];
    if (typeof valA === 'object' || typeof valB === 'object') return; // Skip deep object trees in preview
    if (String(valA ?? '') !== String(valB ?? '')) {
      diffs.push({ field: k, dbVal: valA ?? '—', backupVal: valB ?? '—' });
    }
  });

  return diffs;
}

/**
 * Maps collection name to registered Mongoose model.
 * Fails lookup if collection name is not a recognized EAMS model.
 */
const COLLECTION_MODEL_MAP = {
  students: M.Student,
  teachers: M.Teacher,
  departments: M.Department,
  classes: M.Class,
  subjects: M.Subject,
  classAttendance: M.ClassAttendance,
  studentAttendance: M.StudentAttendance,
  timetables: M.Timetable,
  layoutPresets: M.LayoutPreset,
  timetableVersions: M.TimetableVersion,
  assignments: M.Assignment,
  settings: M.Settings,
  academicYears: M.Year,
  years: M.Year,
  exams: M.Exam,
  hostels: M.Hostel,
  deviceBindings: M.DeviceBinding,
  accessRequests: M.AccessRequest,
  roleAssignments: M.RoleAssignment,
  odRequests: M.ODRequest,
  studentLeaveRequests: M.LeaveRequest,
  leaveRequests: M.LeaveRequest,
  teacherLeaveRequests: M.TeacherLeaveRequest,
  hostelLeaves: M.HostelLeave,
  calendars: M.CalendarDay,
  users: M.User,
  passwords: M.Password
};

function getModelForCollection(colName) {
  if (COLLECTION_MODEL_MAP[colName]) return COLLECTION_MODEL_MAP[colName];
  // Format 3 backups hold every model (services/backupRegistry.js)
  const entry = require('./backupRegistry').resolve(colName);
  return entry && !entry.volatile ? mongoose.model(entry.model) : null;
}

/**
 * Safely swaps a temporary collection into the live target collection.
 * Uses atomic collection rename with dropTarget, with rollback backup fallback.
 */
async function swapCollection(tempCollName, targetCollName, model) {
  const db = mongoose.connection.db;
  const tempColl = db.collection(tempCollName);

  try {
    // Native MongoDB atomic rename: replaces targetCollName with tempCollName
    await tempColl.rename(targetCollName, { dropTarget: true });
  } catch (renameErr) {
    console.warn(`[RestoreService] Native rename failed for ${targetCollName}: ${renameErr.message}. Attempting safe backup swap.`);
    const backupCollName = `_restore_bak_${targetCollName}_${Date.now()}`;
    const targetColl = db.collection(targetCollName);
    let targetRenamed = false;

    try {
      await targetColl.rename(backupCollName);
      targetRenamed = true;
    } catch (targetErr) {
      // Target might not exist yet if fresh database
    }

    try {
      await tempColl.rename(targetCollName);
      if (targetRenamed) {
        await db.collection(backupCollName).drop().catch(() => {});
      }
    } catch (swapErr) {
      if (targetRenamed) {
        await db.collection(backupCollName).rename(targetCollName).catch(() => {});
      }
      throw swapErr;
    }
  }

  // Re-sync indexes on the live collection
  try {
    if (typeof model.createIndexes === 'function') {
      await model.createIndexes();
    }
  } catch (idxErr) {
    console.warn(`[RestoreService] Notice: index sync for ${targetCollName}:`, idxErr.message);
  }
}

/**
 * Executes restoration using the chosen conflict resolution strategy.
 * Strategies:
 * - 'overwrite': Upserts conflicting records, inserts new records.
 * - 'skip': Preserves existing DB records, inserts only new records.
 * - 'clean': Wipes selected collections safely: validates entire archive upfront,
 *            restores into temporary collections, and swaps atomically.
 */
async function executeBackupRestore({
  zipBuffer,
  backupPassword = '',
  strategy = 'overwrite',
  selectedCollections = [],
  user,
  ip
}) {
  const validStrategies = ['overwrite', 'skip', 'clean'];
  const activeStrategy = validStrategies.includes(strategy) ? strategy : 'overwrite';

  // Decrypt and validate the entire archive first
  const { payload } = await readArchive(zipBuffer, backupPassword, {
    notZip: 'Invalid archive: Uploaded file is not a valid ZIP file.',
    missing: 'Unrecognized archive: Missing Muster envelope files (manifest.muster or data.muster).',
    empty: 'Backup validation error: Manifest contains no collections.'
  });
  const backupData = payload.data || {};

  // Validate target collections
  const availableCollections = Object.keys(backupData);
  let targetCollections = [];
  if (Array.isArray(selectedCollections) && selectedCollections.length > 0) {
    for (const col of selectedCollections) {
      const model = getModelForCollection(col);
      if (!model) {
        throw new Error(`Restore error: Selected collection "${col}" is not a registered model in Muster.`);
      }
    }
    targetCollections = selectedCollections.filter((c) => availableCollections.includes(c));
  } else {
    targetCollections = availableCollections;
  }

  if (targetCollections.length === 0) {
    throw new Error('Restore error: No matching collections found in archive to restore.');
  }

  // Validate structure of incoming documents
  for (const colName of targetCollections) {
    const list = backupData[colName];
    for (let i = 0; i < list.length; i++) {
      if (!list[i] || typeof list[i] !== 'object') {
        throw new Error(`Restore error: Malformed record at index ${i} in collection "${colName}".`);
      }
    }
  }

  const executionReport = {};
  let totalProcessed = 0;
  let totalInserted = 0;
  let totalUpdated = 0;
  let totalSkipped = 0;

  if (activeStrategy === 'clean') {
    // CLEAN STRATEGY:
    // Safe multi-collection restore:
    // Insert records into temporary collections first.
    // If any error occurs during insertion or validation across any collection,
    //    abort immediately and drop all temporary collections.
    // The live database collections are NEVER emptied beforehand!
    // Once all temporary collections are staged successfully, swap each collection into place.
    const tempCollectionsCreated = [];

    try {

      for (const colName of targetCollections) {
        const incomingList = Array.isArray(backupData[colName]) ? backupData[colName] : [];
        const model = getModelForCollection(colName);
        if (!model) {
          throw new Error(`Collection "${colName}" is not a registered model.`);
        }

        const targetCollName = model.collection.name;
        const tempCollName = `_restore_tmp_${targetCollName}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

        // Ensure collection exists in MongoDB even if incomingList is empty
        await mongoose.connection.db.createCollection(tempCollName);

        const TempModel = mongoose.model(tempCollName, model.schema, tempCollName);
        tempCollectionsCreated.push({
          colName,
          tempCollName,
          targetCollName,
          TempModel,
          model,
          count: incomingList.length
        });

        if (incomingList.length > 0) {
          await TempModel.insertMany(incomingList, { ordered: false });
        }
      }


      // Now swap each collection into place safely.
      for (const item of tempCollectionsCreated) {
        await swapCollection(item.tempCollName, item.targetCollName, item.model);
        try {
          mongoose.deleteModel(item.tempCollName);
        } catch (delErr) {}

        executionReport[item.colName] = {
          total: item.count,
          inserted: item.count,
          updated: 0,
          skipped: 0
        };

        totalProcessed += item.count;
        totalInserted += item.count;
      }
    } catch (cleanErr) {
      console.error('[RestoreService] Clean restore staging failed, aborting swap:', cleanErr);
      // Abort: drop all temporary collections created during staging
      for (const item of tempCollectionsCreated) {
        try {
          await mongoose.connection.db.collection(item.tempCollName).drop();
        } catch (dropErr) {}
        try {
          mongoose.deleteModel(item.tempCollName);
        } catch (delErr) {}
      }
      throw new Error(`Clean restore aborted: ${cleanErr.message}. Live database was left completely intact.`);
    }
  } else {
    // Overwrite or Skip strategies
    for (const colName of targetCollections) {
      const incomingList = Array.isArray(backupData[colName]) ? backupData[colName] : [];
      if (incomingList.length === 0) continue;

      const model = getModelForCollection(colName);
      if (!model) {
        throw new Error(`Collection "${colName}" is not a registered model.`);
      }

      let colInserted = 0;
      let colUpdated = 0;
      let colSkipped = 0;

      const existingDocs = await model.find().lean();
      const existingMap = new Map();
      existingDocs.forEach((doc) => {
        const key = getDocumentUniqueKey(colName, doc);
        if (key) existingMap.set(key, doc);
        if (doc._id) existingMap.set(String(doc._id), doc);
      });

      for (const item of incomingList) {
        const key = getDocumentUniqueKey(colName, item);
        const existing = (key && existingMap.get(key)) || (item._id && existingMap.get(String(item._id)));

        if (!existing) {
          try {
            await model.create(item);
            colInserted++;
          } catch (err) {
            colSkipped++;
          }
        } else if (activeStrategy === 'overwrite') {
          try {
            await model.updateOne({ _id: existing._id }, { $set: item });
            colUpdated++;
          } catch (err) {
            colSkipped++;
          }
        } else {
          // Skip strategy
          colSkipped++;
        }
      }

      executionReport[colName] = {
        total: incomingList.length,
        inserted: colInserted,
        updated: colUpdated,
        skipped: colSkipped
      };

      totalProcessed += incomingList.length;
      totalInserted += colInserted;
      totalUpdated += colUpdated;
      totalSkipped += colSkipped;
    }
  }

  // Invalidate settings caches if settings or broadcasts were touched
  if (targetCollections.includes('settings')) {
    invalidateSettingsCache();
  }

  // Reconcile aggregated collection counts after restore
  if (countService.recountAll) {
    await Promise.resolve(countService.recountAll(user?.trackId || user?.name || 'backup_restore')).catch(() => {});
  }
  if (countService.invalidateCountCache) countService.invalidateCountCache();

  // Audit logging
  await logAction(
    user?.trackId || user?._id || 'SYS-RESTORE',
    user?.name || 'Administrator',
    user?.role || 'sudo',
    'System Restored From Backup',
    `Restored ${totalProcessed} records across ${targetCollections.length} collections (Strategy: ${activeStrategy}). Inserted: ${totalInserted}, Updated: ${totalUpdated}, Skipped: ${totalSkipped}.`,
    'system',
    'critical',
    ip,
    user?.sessionId || '',
    {
      module: 'bulk',
      subType: 'restore',
      strategy: activeStrategy,
      collectionsRestored: targetCollections,
      totalInserted,
      totalUpdated,
      totalSkipped
    }
  );

  return {
    ok: true,
    strategy: activeStrategy,
    totalProcessed,
    totalInserted,
    totalUpdated,
    totalSkipped,
    collections: executionReport
  };
}

module.exports = {
  STORED,
  honestRecord,
  getRecentVerifiedBackup,
  ensureSafetyBackup,
  compareCollectionData,
  getDocumentUniqueKey,
  findDifferences,
  swapCollection,
  createFullBackup,
  startBackupJob,
  getBackupJobProgress,
  cancelBackupJob,
  runRestoreTest,
  inspectBackupArchive,
  executeBackupRestore,
  resolveSudoAdminContact
};
