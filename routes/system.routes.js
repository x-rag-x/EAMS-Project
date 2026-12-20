const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const crypto = require('crypto');
const mongoose = require('mongoose');
const M = require('../models');
const countService = require('../services/countService');
const { sendNotices } = require('../services/notify/legacy');
const { authMiddleware, requirePage } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/system.schema');
const { logAction } = require('../utils/logAction');
const { _serverStartTime, _serverLogs } = require('../utils/serverState');
const { criticalDeleteLimiter } = require('../utils/rateLimiters');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const { checkModuleGuard, checkControlPortalGuard } = require('../middleware/portalGuard');
const { invalidateSettingsCache, getSetting } = require('../utils/settingsCache');
const { resolveBroadcastCategory, getBroadcastCategoryLabel, resolveBroadcastMeta } = require('../utils/broadcastCategory');
const { broadcastBoardBroadcast } = require('../services/board.socket');

const path = require('path');
const fs = require('fs');
const os = require('os');
const uploadDir = path.join(os.tmpdir(), 'eams-uploads');
if (!fs.existsSync(uploadDir)) {
  try { fs.mkdirSync(uploadDir, { recursive: true }); } catch (e) {}
}
const { uploadFor, inspectUploadedFile } = require('../utils/uploadPolicy');
const diskUpload = uploadFor('backup', { dest: uploadDir, maxMB: 100 });

const { isSudoAdmin, isSuperAdmin, isSubAdmin } = require('../utils/access');
const {
  createFullBackup,
  startBackupJob,
  getBackupJobProgress,
  cancelBackupJob,
  runRestoreTest,
  resolveSudoAdminContact
} = require('../services/backupRestoreService');
const { encryptBackupPayload } = require('../utils/backupCrypto');
const { verifyDestructiveAuth } = require('../utils/deleteAuth');
const { getStartOfInstitutionDaySync, getEndOfInstitutionDaySync } = require('../utils/institutionTime');
const { sendExportPasswordMail } = require('../utils/googleMailer');
const driveManager = require('../services/driveManager');

function requireSudoAdmin(req, res, next) {
  if (req.access?.flags?.isSudo || isSudoAdmin(req.user)) {
    return next();
  }
  return res.status(403).json({ error: 'Access denied: Restore from backup is strictly restricted to Sudo Admin.' });
}

// POST /api/system/backup - Create full database snapshot backup with AES-256-GCM encryption, GDrive upload, and Sudo Admin mail
router.post('/backup', authMiddleware, validate(S['POST /backup']), requirePage('control', 'create', { tab: 'backup' }), criticalDeleteLimiter, checkModuleGuard('modelBackup', 'Database Backup'), asyncHandler(async (req, res, next) => {
  try {
    const type = req.body?.type || 'manual';
    const kind = type === 'scheduled' ? 'Scheduled' : type === 'safety' ? 'Safety' : 'Manual';
    const result = await createFullBackup({
      user: req.user,
      ip: req.ip,
      userAgent: req.headers['user-agent'] || '',
      clientDeviceInfo: req.body?.clientDeviceInfo || {},
      kind,
      type
    });

    res.json(result);
  } catch (err) {
    console.error('[System Backup Route Error]:', err);
    return next(err);
  }
}));

// POST /api/system/backup/run - Start asynchronous backup job with live step progress
router.post('/backup/run', authMiddleware, validate(S['POST /backup/run']), requirePage('control', 'create', { tab: 'backup' }), criticalDeleteLimiter, checkControlPortalGuard, checkModuleGuard('modelBackup', 'Database Backup'), asyncHandler(async (req, res) => {
  const type = req.body?.type || 'manual';
  const kind = type === 'scheduled' ? 'Scheduled' : type === 'safety' ? 'Safety' : 'Manual';
  const jobId = startBackupJob({
    user: req.user,
    ip: req.ip,
    userAgent: req.headers['user-agent'] || '',
    clientDeviceInfo: req.body?.clientDeviceInfo || {},
    kind,
    type
  });
  res.status(202).json({ ok: true, jobId, data: { jobId } });
}));

// GET /api/system/backup/progress/:jobId - Poll backup job progress
router.get('/backup/progress/:jobId', authMiddleware, validate(S['GET /backup/progress/:jobId']), requirePage('control', 'view', { tab: 'backup' }), checkControlPortalGuard, (req, res) => {
  const prog = getBackupJobProgress(req.params.jobId);
  if (!prog) return res.status(404).json({ error: 'Backup job not found' });
  res.json({ ok: true, data: prog, ...prog });
});

// POST /api/system/backup/cancel/:jobId - Cancel running backup job
router.post('/backup/cancel/:jobId', authMiddleware, validate(S['POST /backup/cancel/:jobId']), requirePage('control', 'create', { tab: 'backup' }), checkControlPortalGuard, (req, res) => {
  const cancelled = cancelBackupJob(req.params.jobId);
  res.json({ ok: true, cancelled });
});

// GET /api/system/backup/schedule - Read backup schedule & pre-delete safety configuration
router.get('/backup/schedule', authMiddleware, validate(S['GET /backup/schedule']), requirePage('control', 'view', { tab: 'backup' }), checkControlPortalGuard, asyncHandler(async (req, res) => {
  const cfg = (await getSetting('backup').catch(() => null)) || {
    scheduleEnabled: true,
    time: '02:00',
    keepLast: 14,
    backupBeforeDelete: true,
    emailReport: true
  };
  res.json({ ok: true, data: cfg });
}));

// PUT /api/system/backup/schedule - Update backup schedule & safety configuration
router.put('/backup/schedule', authMiddleware, validate(S['PUT /backup/schedule']), requirePage('control', 'edit', { tab: 'backup' }), checkControlPortalGuard, asyncHandler(async (req, res, next) => {
  try {
    const existing = (await getSetting('backup').catch(() => null)) || {
      scheduleEnabled: true,
      time: '02:00',
      keepLast: 14,
      backupBeforeDelete: true,
      emailReport: true
    };
    const nextCfg = {
      scheduleEnabled: req.body.scheduleEnabled !== undefined ? Boolean(req.body.scheduleEnabled) : existing.scheduleEnabled !== false,
      time: req.body.time || existing.time || '02:00',
      keepLast: req.body.keepLast !== undefined ? Number(req.body.keepLast) : (Number(existing.keepLast) || 14),
      backupBeforeDelete: req.body.backupBeforeDelete !== undefined ? Boolean(req.body.backupBeforeDelete) : existing.backupBeforeDelete !== false,
      emailReport: req.body.emailReport !== undefined ? Boolean(req.body.emailReport) : existing.emailReport !== false
    };
    await M.Settings.findOneAndUpdate(
      { key: 'backup' },
      { $set: { card: 'Data & Safety', value: nextCfg, updatedBy: req.user.name || 'Admin' } },
      { upsert: true }
    );
    invalidateSettingsCache('backup');
    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      req.user.role,
      'Backup Schedule Updated',
      `Daily at ${nextCfg.time} · keep last ${nextCfg.keepLast} · safety backup ${nextCfg.backupBeforeDelete ? 'on' : 'off'}`,
      'system',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'control', subType: 'backup' }
    ).catch(() => {});
    res.json({ ok: true, data: nextCfg });
  } catch (err) { return next(err); }
}));

// GET /api/system/backups/records - Enriched backup history for Data & Safety hub
router.get('/backups/records', authMiddleware, validate(S['GET /backups/records']), requirePage('control', 'view', { tab: 'backup' }), checkControlPortalGuard, asyncHandler(async (req, res, next) => {
  try {
    const typeFilter = String(req.query.type || 'all').toLowerCase();
    const query = {};
    if (typeFilter && typeFilter !== 'all') {
      query.type = typeFilter;
    }
    const records = await M.BackupRecord.find(query).sort({ createdAt: -1 }).limit(30).lean();
    res.json({ ok: true, data: { records } });
  } catch (err) { return next(err); }
}));

// POST /api/system/backups/:backupId/restore-test - Restore into temporary DB, compare counts, drop it
router.post('/backups/:backupId/restore-test', authMiddleware, requireSudoAdmin, validate(S['POST /backups/:backupId/restore-test']), checkControlPortalGuard, checkModuleGuard('modelBackup', 'Database Backup'), asyncHandler(async (req, res, next) => {
  try {
    const outcome = await runRestoreTest({
      backupId: req.params.backupId,
      backupPassword: req.body?.backupPassword || '',
      user: req.user,
      ip: req.ip
    });
    res.json({ ok: true, data: outcome });
  } catch (err) {
    if (err && err.needsKey) {
      return res.status(400).json({ error: 'Backup decryption key required or incorrect for restore test.', needsKey: true });
    }
    return next(err);
  }
}));

// GET /api/system/data-safety/overview - Unified overview checks, 14-day timeline, summary cards, recent activity
router.get('/data-safety/overview', authMiddleware, validate(S['GET /data-safety/overview']), requirePage('control', 'view'), checkControlPortalGuard, asyncHandler(async (req, res, next) => {
  try {
    const now = new Date();
    const day24Ago = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const fourteenDaysAgo = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);

    const [
      backupCfgRaw,
      allBackups,
      lastRestoreTested,
      binItems,
      lastExportLog,
      recentLogs,
      driveOverview
    ] = await Promise.all([
      getSetting('backup').catch(() => null),
      M.BackupRecord.find({ createdAt: { $gte: fourteenDaysAgo } }).sort({ createdAt: -1 }).lean().catch(() => []),
      M.BackupRecord.findOne({ restoreTestedAt: { $ne: null } }).sort({ restoreTestedAt: -1 }).lean().catch(() => null),
      M.UndoLog.find({
        $or: [{ expiresAt: { $gt: now } }, { expiresAt: null }, { expiresAt: { $exists: false } }]
      }).sort({ expiresAt: 1 }).select('_id label collectionName createdAt expiresAt deletedBy').lean().catch(() => []),
      M.Log.findOne({ module: 'control', subType: 'export' }).sort({ time: -1 }).lean().catch(() => null),
      M.Log.find({
        $or: [
          { module: 'control', subType: { $in: ['backup', 'export', 'recycle-restore', 'recycle-empty', 'recycle-permanent-delete', 'danger', 'restore-test', 'cleanup'] } },
          { action: { $in: ['System Backup Created', 'Data Exported', 'Recycle Bin Record Restored', 'Bulk Delete', 'Entire Database Cleared', 'Attendance Cleared', 'Attendance Cleared (Range)'] } }
        ]
      }).sort({ time: -1 }).limit(8).lean().catch(() => []),
      Promise.race([
        driveManager.getStorageOverview().catch(() => ({ connected: false })),
        new Promise(resolve => setTimeout(() => resolve({ connected: false, timeout: true }), 2500))
      ])
    ]);

    const latestCompleted = await M.BackupRecord.findOne({ status: { $ne: 'failed' } }).sort({ createdAt: -1 }).lean().catch(() => null);
    const totalStoredBackups = await M.BackupRecord.countDocuments({ status: { $ne: 'failed' } }).catch(() => 0);

    const backupCfg = Object.assign({
      scheduleEnabled: true,
      time: '02:00',
      keepLast: 14,
      backupBeforeDelete: true,
      emailReport: true
    }, backupCfgRaw || {});

    const recent24hOk = Boolean(latestCompleted && new Date(latestCompleted.createdAt) >= day24Ago);
    const driveConnected = Boolean(driveOverview && driveOverview.connected);
    const driveDisabled = Boolean(driveOverview && driveOverview.disabled);
    const driveFreeBytes = driveOverview?.quota?.free ?? null;
    const driveFreeGB = driveFreeBytes !== null ? (driveFreeBytes / (1024 * 1024 * 1024)).toFixed(1) : null;

    const checks = [
      {
        key: 'recentBackup',
        ok: recent24hOk,
        title: recent24hOk ? 'Backed up in the last 24 hours' : 'No backup in the last 24 hours',
        detail: latestCompleted
          ? `${new Date(latestCompleted.createdAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · ${latestCompleted.sizeMB || 0} MB${latestCompleted.verifiedAt ? ' · verified' : ''}`
          : 'No backups recorded yet'
      },
      {
        key: 'schedule',
        ok: backupCfg.scheduleEnabled !== false,
        title: backupCfg.scheduleEnabled !== false ? 'Next backup is scheduled' : 'Automatic daily backup is off',
        detail: backupCfg.scheduleEnabled !== false ? `Daily at ${backupCfg.time || '02:00'} (server time)` : 'Turn on in Backups › Schedule'
      },
      {
        key: 'drive',
        ok: driveConnected,
        title: driveConnected
          ? 'Google Drive is connected'
          : (driveDisabled ? 'Google Drive Sync is turned off' : 'Google Drive not connected'),
        detail: driveConnected
          ? `${driveFreeGB !== null ? driveFreeGB + ' GB free' : 'Connected'} in the backup folder`
          : (driveDisabled
            ? 'Enable in Settings › Google Drive Sync'
            : (driveOverview?.error || 'Check Google Drive OAuth credentials'))
      },
      {
        key: 'restoreTest',
        ok: Boolean(lastRestoreTested && lastRestoreTested.restoreTestStatus === 'passed'),
        title: lastRestoreTested && lastRestoreTested.restoreTestStatus === 'passed'
          ? 'Restore test passed'
          : 'Restore has never been tested',
        detail: lastRestoreTested && lastRestoreTested.restoreTestStatus === 'passed'
          ? `${new Date(lastRestoreTested.restoreTestedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} · ${lastRestoreTested.restoreTestDetail || 'verified'}`
          : 'A backup you haven’t restored is a guess',
        cta: 'Run test'
      },
      {
        key: 'safetyBackup',
        ok: backupCfg.backupBeforeDelete !== false,
        title: 'Safety backup before permanent deletes',
        detail: backupCfg.backupBeforeDelete !== false ? 'On' : 'Off'
      }
    ];

    const keyConfigured = Boolean(process.env.BACKUP_ENCRYPTION_KEY || process.env.FIELD_ENCRYPTION_KEY || process.env.JWT_SECRET);

    res.json({
      ok: true,
      data: {
        score: checks.filter(c => c.ok).length,
        totalChecks: checks.length,
        checks,
        encryption: {
          algorithm: 'AES-256-GCM',
          keyConfigured
        },
        drive: {
          connected: driveConnected,
          disabled: driveDisabled,
          freeGB: driveFreeGB,
          accountEmail: driveOverview?.user?.emailAddress || ''
        },
        schedule: backupCfg,
        summary: {
          backups: {
            count: totalStoredBackups,
            lastAt: latestCompleted ? latestCompleted.createdAt : null,
            lastSizeMB: latestCompleted ? latestCompleted.sizeMB : 0
          },
          recover: {
            count: binItems.length,
            nextExpiryAt: binItems.length ? binItems[0].expiresAt : null
          },
          export: {
            lastAt: lastExportLog ? lastExportLog.time : null,
            dataset: lastExportLog?.metadata?.dataset || lastExportLog?.details || '',
            rows: lastExportLog?.metadata?.rows ?? null
          },
          cleanup: {
            dueCount: 0
          }
        },
        timeline: {
          backups: allBackups.map(b => ({
            backupId: b.backupId,
            createdAt: b.createdAt,
            status: b.status || 'completed',
            type: b.type || 'manual',
            sizeMB: b.sizeMB
          })),
          binItems: binItems.map(it => ({
            id: String(it._id),
            label: it.label,
            collectionName: it.collectionName,
            createdAt: it.createdAt,
            expiresAt: it.expiresAt
          }))
        },
        recentActivity: recentLogs.map(l => ({
          action: l.action,
          details: l.details,
          userName: l.userName,
          severity: l.severity,
          subType: l.metadata?.subType || l.subType || 'system',
          time: l.time
        }))
      }
    });
  } catch (err) { return next(err); }
}));

// GET /api/system/backup/download/:backupId - Redirect to Google Drive cloud backup
router.get('/backup/download/:backupId', authMiddleware, requireSudoAdmin, validate(S['GET /backup/download/:backupId']), requirePage('control', 'view', { tab: 'backup' }), checkControlPortalGuard, checkModuleGuard('modelBackup', 'Database Backup'), asyncHandler(async (req, res, next) => {
  try {
    const backupId = sanitizeToString(req.params.backupId);
    if (!backupId || !backupId.startsWith('EAMS_BK_')) {
      return res.status(400).json({ error: 'Invalid backup identifier' });
    }

    const log = await M.Log.findOne({ 'metadata.backupId': backupId }).lean();
    if (log && log.metadata && log.metadata.driveUrl) {
      try {
        const parsedDriveUrl = new URL(String(log.metadata.driveUrl));
        const allowedHosts = ['drive.google.com', 'docs.google.com'];
        if (parsedDriveUrl.protocol !== 'https:' || !allowedHosts.includes(parsedDriveUrl.hostname.toLowerCase())) {
          return res.status(400).json({ error: 'Invalid backup archive URL host' });
        }
        return res.redirect(parsedDriveUrl.toString());
      } catch (_) {
        return res.status(400).json({ error: 'Invalid backup archive URL' });
      }
    }
    return res.status(404).json({ error: 'Backup archive stored in Google Drive. Check notification email or Google Drive backup folder.' });
  } catch (err) {
    return next(err);
  }
}));

router.get('/backup/history', authMiddleware, validate(S['GET /backup/history']), requirePage('control', 'view', { tab: 'backup' }), checkControlPortalGuard, checkModuleGuard('modelBackup', 'Database Backup'), asyncHandler(async (req, res, next) => {
  try {
    const logs = await M.Log.find({ action: 'System Backup Created' }).sort({ time: -1 }).limit(20).lean();
    res.json(logs);
  } catch (err) { return next(err); }
}));

// ── Restore from backup (Bulk imports › Restore, Sudo Admin only): services/restoreSession.js ──
const restore = require('../services/restoreSession');
const { bulkHeavyLimiter } = require('../utils/rateLimiters');

// Restore errors are readable (status + expose); the central error handler shows them as they are.
function restoreError(res, next, err) {
  return next(err);
}

// GET /api/system/backups - backups the restore screen can open (no keys)
router.get('/backups', authMiddleware, requireSudoAdmin, checkControlPortalGuard, checkModuleGuard('modelBackup', 'Database Backup'), validate(S['GET /backups']), asyncHandler(async (req, res, next) => {
  try {
    const backups = await restore.backups();
    res.json({ ok: true, data: { backups }, backups });
  } catch (err) { return restoreError(res, next, err); }
}));

// POST /api/system/restore/inspect - a listed backup (backupId) or an uploaded .zip, plus its key.
// Verifies it, opens a 1-hour restore session and compares every collection with today.
router.post('/restore/inspect', authMiddleware, requireSudoAdmin, checkControlPortalGuard, checkModuleGuard('modelBackup', 'Database Backup'), bulkHeavyLimiter, diskUpload.single('backupFile'), validate(S['POST /restore/inspect']), asyncHandler(async (req, res, next) => {
  let tempFilePath = null;
  try {
    let buffer;
    if (req.file && req.file.path) {
      tempFilePath = req.file.path;
      const backupCheck = inspectUploadedFile(req.file, 'backup');
      if (!backupCheck.ok) return res.status(400).json({ error: backupCheck.error });
      buffer = await fs.promises.readFile(tempFilePath);
    } else if (req.body.backupId) {
      buffer = await restore.bufferForBackup(sanitizeToString(req.body.backupId));
    } else {
      return res.status(400).json({ error: 'Pick a backup, or upload a Muster backup .zip.' });
    }
    const report = await restore.inspect({
      buffer,
      password: sanitizeToString(req.body.backupPassword || ''),
      user: req.user,
      backupId: req.body.backupId ? sanitizeToString(req.body.backupId) : ''
    });
    logAction({
      userId: req.user.trackId || req.user._id, userName: req.user.name || 'Sudo Admin', role: req.user.role || 'sudo',
      action: 'Backup Opened For Restore', details: `${report.meta.backupId || 'uploaded file'} opened for comparison`,
      category: 'system', severity: 'warning', req, module: 'bulk', subType: 'restore'
    }).catch(() => {});
    res.json({ ok: true, data: report, ...report });
  } catch (err) {
    return restoreError(res, next, err);
  } finally {
    if (tempFilePath) fs.promises.unlink(tempFilePath).catch(() => {});
  }
}));

// GET /api/system/restore/history
router.get('/restore/history', authMiddleware, requireSudoAdmin, checkControlPortalGuard, checkModuleGuard('modelBackup', 'Database Backup'), validate(S['GET /restore/history']), asyncHandler(async (req, res, next) => {
  try {
    const history = await restore.history();
    res.json({ ok: true, data: { history }, history });
  } catch (err) { return restoreError(res, next, err); }
}));

// GET /api/system/restore/:sessionId/diff?collection=&page= - records that differ (secret fields hidden)
router.get('/restore/:sessionId/diff', authMiddleware, requireSudoAdmin, validate(S['GET /restore/:sessionId/diff']), asyncHandler(async (req, res, next) => {
  try {
    const out = await restore.diff(req.params.sessionId, req.user, req.query.collection, Number(req.query.page) || 1);
    res.json({ ok: true, data: out, ...out });
  } catch (err) { return restoreError(res, next, err); }
}));

// POST /api/system/restore/:sessionId/plan - dependency checks and a dry run (nothing is written)
router.post('/restore/:sessionId/plan', authMiddleware, requireSudoAdmin, validate(S['POST /restore/:sessionId/plan']), asyncHandler(async (req, res, next) => {
  try {
    const out = await restore.plan(req.params.sessionId, req.user, req.body);
    res.json({ ok: true, data: out, ...out });
  } catch (err) { return restoreError(res, next, err); }
}));

// POST /api/system/restore/:sessionId/execute - safety snapshot first, then the plan; runs in the background
router.post('/restore/:sessionId/execute', authMiddleware, requireSudoAdmin, checkControlPortalGuard, checkModuleGuard('modelBackup', 'Database Backup'), bulkHeavyLimiter, validate(S['POST /restore/:sessionId/execute']), asyncHandler(async (req, res, next) => {
  try {
    const out = await restore.execute(req.params.sessionId, req.user, {
      maintenance: req.body.maintenance !== false,
      notify: req.body.notify !== false,
      typed: req.body.typed || ''
    }, { ip: req.ip });
    res.status(202).json({ ok: true, message: 'Restoring…', data: out, ...out });
  } catch (err) { return restoreError(res, next, err); }
}));

// GET /api/system/restore/:sessionId/progress - polling fallback
router.get('/restore/:sessionId/progress', authMiddleware, requireSudoAdmin, validate(S['GET /restore/:sessionId/progress']), (req, res, next) => {
  try {
    const p = restore.progressOf(req.params.sessionId, req.user);
    res.json({ ok: true, data: p, ...p });
  } catch (err) { return restoreError(res, next, err); }
});

// GET /api/system/restore/:sessionId/events - progress over SSE
router.get('/restore/:sessionId/events', authMiddleware, requireSudoAdmin, validate(S['GET /restore/:sessionId/events']), (req, res, next) => {
  let first;
  try { first = restore.progressOf(req.params.sessionId, req.user); } catch (err) { return restoreError(res, next, err); }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const send = (p) => { try { res.write(`event: progress\ndata: ${JSON.stringify(p || {})}\n\n`); } catch (_) {} };
  send(first);
  const channel = 'restore:' + req.params.sessionId;
  restore.bus.on(channel, send);
  const hb = setInterval(() => { try { res.write(':hb\n\n'); } catch (_) {} }, 15000);
  req.on('close', () => { clearInterval(hb); restore.bus.off(channel, send); });
});

// POST /api/system/restore/:runId/undo - put the safety snapshot back (once, within 24 hours)
router.post('/restore/:runId/undo', authMiddleware, requireSudoAdmin, checkControlPortalGuard, checkModuleGuard('modelBackup', 'Database Backup'), bulkHeavyLimiter, validate(S['POST /restore/:runId/undo']), asyncHandler(async (req, res, next) => {
  try {
    const out = await restore.undo(req.params.runId, req.user, { ip: req.ip });
    res.json({ ok: true, message: 'Undone. Everything the restore changed is back as it was.', data: out, ...out });
  } catch (err) { return restoreError(res, next, err); }
}));

// GET /api/system/export/overview - Dataset counts, filter options, and recent export logs (no contents)
router.get('/export/overview', authMiddleware, validate(S['GET /export/overview']), requirePage('control', 'view'), checkControlPortalGuard, asyncHandler(async (req, res, next) => {
  try {
    const [
      studentCount,
      teacherCount,
      classAttCount,
      stuAttCount,
      depts,
      classes,
      batches,
      designations,
      exportLogs,
      totalBackupDocs
    ] = await Promise.all([
      M.Student.countDocuments(),
      M.Teacher.countDocuments(),
      M.ClassAttendance.countDocuments(),
      M.StudentAttendance.countDocuments(),
      M.Department.find().select('_id name code').sort({ name: 1 }).lean(),
      M.Class.find().select('_id className name department deptCode batch').sort({ className: 1 }).lean(),
      M.Student.distinct('batch'),
      M.Teacher.distinct('designation'),
      M.Log.find({
        $or: [
          { module: 'control', subType: 'export' },
          { action: 'Data Exported' }
        ]
      }).sort({ time: -1 }).limit(12).lean(),
      Promise.all([
        M.Student.estimatedDocumentCount().catch(() => 0),
        M.Teacher.estimatedDocumentCount().catch(() => 0),
        M.Department.estimatedDocumentCount().catch(() => 0),
        M.Class.estimatedDocumentCount().catch(() => 0),
        M.Subject.estimatedDocumentCount().catch(() => 0),
        M.ClassAttendance.estimatedDocumentCount().catch(() => 0),
        M.StudentAttendance.estimatedDocumentCount().catch(() => 0),
        M.Assignment.estimatedDocumentCount().catch(() => 0)
      ]).then(nums => nums.reduce((a, b) => a + b, 0))
    ]);

    res.json({
      ok: true,
      data: {
        counts: {
          students: studentCount,
          teachers: teacherCount,
          attendance: classAttCount + stuAttCount,
          all: totalBackupDocs
        },
        filters: {
          departments: depts.map(d => ({ id: String(d._id), name: d.name, code: d.code || '' })),
          batches: (batches || []).filter(Boolean).sort(),
          designations: (designations || []).filter(Boolean).sort(),
          classes: classes.map(c => ({ id: String(c._id), name: c.className || c.name || '' }))
        },
        recentExports: exportLogs.map(l => ({
          what: l.metadata?.datasetLabel || l.details || 'Export',
          by: l.userName || 'Admin',
          rows: l.metadata?.rows ?? null,
          format: l.metadata?.format || 'json',
          when: l.time,
          status: l.metadata?.mailSent ? 'Password sent' : 'Password ready'
        }))
      }
    });
  } catch (err) { return next(err); }
}));

// POST /api/system/export - Export database collections with password protection & Sudo Admin email
router.post('/export', authMiddleware, validate(S['POST /export']), requirePage('control', 'export', { tab: 'data' }), checkControlPortalGuard, checkModuleGuard('modelExportSheet', 'Export Sheet'), asyncHandler(async (req, res, next) => {
  try {
    if (!isSudoAdmin(req.user) && req.scope?.type !== 'institution') {
      return res.status(403).json({ error: 'Access denied: Institution-wide scope or Sudo Admin required' });
    }
    const body = req.body || {};
    const type = body.type || 'all';
    const format = body.format === 'csv' ? 'csv' : 'json';
    const studentCount = await M.Student.countDocuments();

    const toCsv = (rows) => {
      if (!rows || !rows.length) return '';
      const keys = Array.from(new Set(rows.flatMap(r => Object.keys(r || {})).filter(k => k !== 'password' && k !== '__v')));
      const cell = (v) => {
        const s = v === null || v === undefined ? '' : (typeof v === 'object' ? JSON.stringify(v) : String(v));
        return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      };
      return [keys.join(','), ...rows.map(r => keys.map(k => cell(r[k])).join(','))].join('\n');
    };

    let payload;
    let rowCount = 0;
    let datasetLabel = 'Full export';

    if (type === 'all') {
      const [students, teachers, departments, classes, subjects, classAttendance, studentAttendance, assignments] = await Promise.all([
        M.Student.find({}, '-password').lean(), M.Teacher.find({}, '-password').lean(),
        M.Department.find().lean(), M.Class.find().lean(), M.Subject.find().lean(),
        M.ClassAttendance.find().lean(), M.StudentAttendance.find().lean(), M.Assignment.find().lean(),
      ]);
      rowCount = students.length + teachers.length + departments.length + classes.length + subjects.length + classAttendance.length + studentAttendance.length + assignments.length;
      datasetLabel = `Full export (${format.toUpperCase()})`;
      payload = format === 'csv'
        ? {
            meta: { exportedAt: new Date().toISOString(), exportedBy: req.user.name, type, format, rowCount },
            csvSections: {
              students: toCsv(students),
              teachers: toCsv(teachers),
              departments: toCsv(departments),
              classes: toCsv(classes),
              subjects: toCsv(subjects)
            }
          }
        : {
            meta: { exportedAt: new Date().toISOString(), exportedBy: req.user.name, type, totalStudents: studentCount, rowCount },
            students, teachers, departments, classes, subjects, classAttendance, studentAttendance, assignments
          };
    } else if (type === 'students') {
      const q = {};
      if (body.dept) q.$or = [{ department: body.dept }, { deptCode: body.dept }];
      if (body.batch) q.batch = body.batch;
      const data = await M.Student.find(q, '-password').lean();
      rowCount = data.length;
      datasetLabel = `Students (${format.toUpperCase()})`;
      payload = format === 'csv'
        ? { meta: { exportedAt: new Date().toISOString(), exportedBy: req.user.name, type, format, rowCount }, csv: toCsv(data) }
        : { meta: { exportedAt: new Date().toISOString(), exportedBy: req.user.name, type, totalStudents: studentCount, rowCount }, data };
    } else if (type === 'teachers') {
      const q = {};
      if (body.dept) q.$or = [{ department: body.dept }, { deptCode: body.dept }];
      if (body.designation) q.designation = body.designation;
      const data = await M.Teacher.find(q, '-password').lean();
      rowCount = data.length;
      datasetLabel = `Teachers (${format.toUpperCase()})`;
      payload = format === 'csv'
        ? { meta: { exportedAt: new Date().toISOString(), exportedBy: req.user.name, type, format, rowCount }, csv: toCsv(data) }
        : { meta: { exportedAt: new Date().toISOString(), exportedBy: req.user.name, type, totalStudents: studentCount, rowCount }, data };
    } else if (type === 'attendance' || type === 'studentAttendance') {
      const q = {};
      if (body.classId && mongoose.isValidObjectId(body.classId)) q.classId = body.classId;
      if (body.from || body.to) {
        q.date = {};
        if (body.from) q.date.$gte = getStartOfInstitutionDaySync(body.from);
        if (body.to) q.date.$lte = getEndOfInstitutionDaySync(body.to);
      }
      const model = type === 'studentAttendance' ? M.StudentAttendance : M.ClassAttendance;
      const data = await model.find(q).lean();
      rowCount = data.length;
      datasetLabel = `Attendance (${format.toUpperCase()})`;
      payload = format === 'csv'
        ? { meta: { exportedAt: new Date().toISOString(), exportedBy: req.user.name, type, format, rowCount }, csv: toCsv(data) }
        : { meta: { exportedAt: new Date().toISOString(), exportedBy: req.user.name, type, totalStudents: studentCount, rowCount }, data };
    } else {
      payload = { meta: { exportedAt: new Date().toISOString(), exportedBy: req.user.name, type, totalStudents: studentCount }, data: [] };
    }

    const exportPassword = crypto.randomBytes(12).toString('hex').toUpperCase();
    const enc = encryptBackupPayload(payload, exportPassword);
    const encryptedPayload = {
      encrypted: true,
      algorithm: 'AES-256-GCM',
      format,
      dataset: type,
      rowCount,
      salt: enc.salt,
      iv: enc.iv,
      authTag: enc.authTag,
      ciphertext: enc.ciphertext.toString('base64')
    };

    let mailSent = false;
    let mailDisabled = false;
    try {
      const sudoAdmin = await resolveSudoAdminContact();
      const mailRes = await sendExportPasswordMail({
        to: sudoAdmin.email,
        recipientName: sudoAdmin.name,
        dataset: type,
        format,
        rowCount,
        exportPassword,
        requestedBy: req.user.name
      });
      mailDisabled = Boolean(mailRes && mailRes.disabled);
      mailSent = Boolean(mailRes && mailRes.sent && !mailRes.disabled && !mailRes.simulated);
    } catch (_) {}

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      req.user.role,
      'Data Exported',
      `${datasetLabel} · ${rowCount.toLocaleString('en-IN')} rows`,
      'system',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'control', subType: 'export', trackId: req.user.trackId, dataset: type, datasetLabel, format, rows: rowCount, mailSent, mailDisabled }
    );
    res.json({ ok: true, payload: encryptedPayload, exportPassword, totalStudents: studentCount, rowCount, format, mailSent, mailDisabled });
  } catch (err) { return next(err); }
}));

// GET /api/system/dbstats - Return database storage and collection statistics
router.get('/dbstats', authMiddleware, validate(S['GET /dbstats']), requirePage('control', 'view', { tab: 'overview' }), asyncHandler(async (req, res, next) => {
  try {
    const db = mongoose.connection.db;
    const stats = await db.command({ dbStats: 1, scale: 1024 * 1024 });
    const collList = await db.listCollections().toArray();
    const collStats = await Promise.all(collList.map(async c => ({ name: c.name, count: await db.collection(c.name).countDocuments() })));
    res.json({ dbName: stats.db, collections: stats.collections, totalDocs: stats.objects, dataSize: stats.dataSize.toFixed(2), storageSize: stats.storageSize.toFixed(2), indexSize: stats.indexSize ? stats.indexSize.toFixed(2) : '0.00', fsTotalSize: stats.fsTotalSize ? (stats.fsTotalSize / 1024 / 1024).toFixed(0) : null, fsUsedSize: stats.fsUsedSize ? (stats.fsUsedSize / 1024 / 1024).toFixed(0) : null, collStats });
  } catch (err) { return next(err); }
}));

router.get('/serverlogs', authMiddleware, requireSudoAdmin, validate(S['GET /serverlogs']), requirePage('control', 'view'), (req, res) => {
  const sinceStr = sanitizeToString(req.query.since);
  const since = sinceStr ? new Date(sinceStr) : null;
  const logs = since ? _serverLogs.filter(l => new Date(l.time) > since) : _serverLogs.slice(-100);
  res.json({
    logs,
    uptime: Math.floor((Date.now() - _serverStartTime) / 1000),
    startTime: _serverStartTime.toISOString(),
    nodeVersion: process.version,
    env: process.env.NODE_ENV || 'production',
    memMB: Math.round(process.memoryUsage().rss / 1024 / 1024),
  });
});

// GET /api/system/health - Return system runtime health and overview metrics
router.get('/health', authMiddleware, validate(S['GET /health']), requirePage('control', 'view', { tab: 'overview' }), asyncHandler(async (req, res, next) => {
  try {
    const dbState = mongoose.connection.readyState;
    const dbStateMap = { 0: 'Disconnected', 1: 'Connected', 2: 'Connecting', 3: 'Disconnecting' };
    const activeTeachersCount = await M.User.countDocuments({ role: 'teacher', status: 'active' });
    const activeStudentsCount = await M.User.countDocuments({ role: 'student', status: 'active' });
    const adminTeachers = await M.Teacher.find({ 'specials.option': 'isAdmin' }).select('trackId').lean();
    const adminTrackIds = adminTeachers.map(t => t.trackId).filter(Boolean);
    const activeAdminsCount = await M.User.countDocuments({ trackId: { $in: adminTrackIds }, status: 'active' });
    
    const [errorCount, warnCount] = await Promise.all([
      M.Log.countDocuments({ severity: { $in: ['critical', 'error'] } }),
      M.Log.countDocuments({ severity: 'warning' }),
    ]);
    const totalUsers = await M.User.countDocuments({ status: 'active' });
    const activeTeachers = activeTeachersCount;
    const adv = await getSetting('advanced');
    const configuredErrCount = Math.min(100, Math.max(1, Number(adv?.errorsCount) || 20));
    const errFilter = { severity: { $in: ['critical', 'error', 'warning'] } };
    const errLimitParam = sanitizeToString(req.query.errLimit);
    const parsedErrLimit = parseInt(errLimitParam, 10);
    const errLimit = errLimitParam && Number.isFinite(parsedErrLimit)
      ? Math.min(100, Math.max(1, parsedErrLimit))
      : configuredErrCount;
    const errMode = sanitizeToString(req.query.errMode);
    if (errMode === 'week') {
      errFilter.time = { $gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) };
    }
    const recentErrors = await M.Log.find(errFilter)
      .sort({ time: -1 }).limit(errMode === 'week' ? 100 : errLimit).lean();
    res.json({
      dbStatus: dbStateMap[dbState] || 'Unknown',
      dbConnected: dbState === 1,
      serverUptime: Math.floor(process.uptime()),
      errorCount, warnCount, totalUsers, activeTeachers, recentErrors,
      errorsCount: configuredErrCount,
      memoryMB: (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(1),
      nodeVersion: process.version,
    });
  } catch (err) { return next(err); }
}));

// POST /api/system/delete-adder - Bulk wipe selected core collections and shadow accounts
const ADDER_MODELS = {
  departments: M.Department,
  classes:     M.Class,
  subjects:    M.Subject,
  students:    M.Student,
  teachers:    M.Teacher,
};

router.post('/delete-adder', authMiddleware, validate(S['POST /delete-adder']), requirePage('control', 'delete', { tab: 'data' }), criticalDeleteLimiter, asyncHandler(async (req, res, next) => {
  try {
    if (!isSudoAdmin(req.user) && req.scope?.type !== 'institution') {
      return res.status(403).json({ success: false, error: 'Access denied: Institution-wide scope or Sudo Admin required' });
    }

    const authCheck = await verifyDestructiveAuth(req);
    if (!authCheck.ok) {
      return res.status(403).json({ success: false, error: authCheck.error });
    }

    const { collections } = req.body;
    if (!Array.isArray(collections) || collections.length === 0) {
      return res.status(400).json({ success: false, error: 'No collections specified' });
    }
    const invalid = collections.filter((c) => !ADDER_MODELS[c]);
    if (invalid.length) {
      return res.status(400).json({ success: false, error: 'Unknown collection(s): ' + invalid.join(', ') });
    }

    // Always preserve per-collection UndoLog snapshots (10-day retention) so Delete by Type is reversible in Recover
    for (const name of collections) {
      const docs = await ADDER_MODELS[name].find().select('-password').lean();
      for (const doc of docs) {
        if (name === 'teachers' && isSudoAdmin(doc)) continue;
        await M.UndoLog.create({
          collectionName: name,
          action: 'delete',
          label: `Deleted (${name}): ${doc.fullName || doc.className || doc.name || doc.username || doc._id}`,
          snapshot: doc,
          deletedBy: req.user?.username || 'admin',
          expiresAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000)
        }).catch(() => {});
      }
    }

    // Take a safety backup before destructive wipe when configured
    try {
      const bkCfg = (await getSetting('backup').catch(() => null)) || {};
      if (bkCfg.backupBeforeDelete !== false) {
        await createFullBackup({
          user: req.user,
          ip: req.ip,
          userAgent: req.headers['user-agent'] || '',
          kind: 'Safety',
          type: 'safety'
        });
      }
    } catch (_) {}

    let deleted = 0;
    for (const name of collections) {
      if (name === 'teachers') {
        // Preserve Sudo Admin accounts and their shadow User rows
        const allTeachers = await M.Teacher.find().select('_id trackId username specials pageRights').lean();
        const sudoTeachers = allTeachers.filter(isSudoAdmin);
        const sudoIds = sudoTeachers.map(t => t._id);
        const sudoTrackIds = sudoTeachers.map(t => t.trackId).filter(Boolean);
        const sudoUsernames = sudoTeachers.map(t => t.username).filter(Boolean);

        const teacherFilter = sudoIds.length ? { _id: { $nin: sudoIds } } : {};
        const result = await M.Teacher.deleteMany(teacherFilter);
        deleted += result.deletedCount || 0;

        const userFilter = { role: 'teacher' };
        if (sudoTrackIds.length || sudoUsernames.length) {
          userFilter.$and = [
            ...(sudoTrackIds.length ? [{ trackId: { $nin: sudoTrackIds } }] : []),
            ...(sudoUsernames.length ? [{ username: { $nin: sudoUsernames } }] : [])
          ];
        }
        const shadow = await M.User.deleteMany(userFilter);
        deleted += shadow.deletedCount || 0;
      } else {
        const result = await ADDER_MODELS[name].deleteMany({});
        deleted += result.deletedCount || 0;
        if (name === 'students') {
          const shadow = await M.User.deleteMany({ role: 'student' });
          deleted += shadow.deletedCount || 0;
        }
      }
    }

    // Sync aggregated collection counts after bulk wipe
    for (const name of collections) {
      if (name === 'teachers') {
        const remainingTeachers = await M.Teacher.countDocuments({}).catch(() => 0);
        const remainingActiveTeachers = await M.User.countDocuments({ role: 'teacher', status: 'active' }).catch(() => 0);
        await Promise.resolve(countService.setCount && countService.setCount('teachers', remainingTeachers)).catch(() => {});
        await Promise.resolve(countService.setCount && countService.setCount('activeTeachers', remainingActiveTeachers)).catch(() => {});
      } else {
        await Promise.resolve(countService.setCount && countService.setCount(name, 0)).catch(() => {});
      }
    }

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      req.user.role,
      'Bulk Delete',
      'Deleted collections: ' + collections.join(', '),
      'system',
      'critical',
      req.ip,
      req.user.sessionId,
      { module: 'control', subType: 'danger', trackId: req.user.trackId }
    );
    res.json({ success: true, deleted, collections });
  } catch (err) { return next(err); }
}));

// Helper: find latest verified backup within window (default 1 hour)
async function getRecentVerifiedBackup(maxAgeMs = 60 * 60 * 1000) {
  const cutoff = new Date(Date.now() - maxAgeMs);
  return M.BackupRecord.findOne({
    status: { $ne: 'failed' },
    verifiedAt: { $gte: cutoff }
  }).sort({ createdAt: -1 }).lean().catch(() => null);
}

// GET /api/system/cleanup/impact - Return live impact counts before running a Clean up action
router.get('/cleanup/impact', authMiddleware, validate(S['GET /cleanup/impact']), requirePage('control', 'view'), checkControlPortalGuard, asyncHandler(async (req, res, next) => {
  try {
    const action = req.query.action;
    const scope = req.query.scope || '';
    const safetyBackup = await getRecentVerifiedBackup(60 * 60 * 1000);
    const backupCfg = (await getSetting('backup').catch(() => null)) || { backupBeforeDelete: true };

    if (action === 'attendance') {
      const filter = {};
      if (scope === 'custom' && req.query.from && req.query.to) {
        filter.date = {
          $gte: getStartOfInstitutionDaySync(req.query.from),
          $lte: getEndOfInstitutionDaySync(req.query.to)
        };
      } else if (scope === 'semester') {
        const sixMonthsAgo = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000);
        filter.date = { $gte: sixMonthsAgo };
      }
      const [classAttCount, stuAttCount, classIds, studentIds] = await Promise.all([
        M.ClassAttendance.countDocuments(filter),
        M.StudentAttendance.countDocuments(filter),
        M.ClassAttendance.distinct('classId', filter),
        M.StudentAttendance.distinct('studentTrackId', filter)
      ]);
      const total = classAttCount + stuAttCount;
      return res.json({
        ok: true,
        data: {
          action,
          total,
          classSessions: classAttCount,
          studentRecords: stuAttCount,
          classesCount: classIds.length,
          studentsCount: studentIds.length,
          summary: `${total.toLocaleString('en-IN')} records in ${classIds.length} classes, for ${studentIds.length} students. Their attendance percentage will reset to “no data”.`,
          safetyBackup,
          requiresSafetyBackup: backupCfg.backupBeforeDelete !== false
        }
      });
    }

    if (action === 'logs') {
      const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      const sessFilter = scope === 'all' ? {} : { createdAt: { $lt: cutoff } };
      const sessionCount = M.LoginSession ? await M.LoginSession.countDocuments(sessFilter).catch(() => 0) : 0;
      return res.json({
        ok: true,
        data: {
          action,
          total: sessionCount,
          summary: `${sessionCount.toLocaleString('en-IN')} login session records${scope === 'all' ? ' (all time)' : ' older than 30 days'}. Tamper-resistant system audit logs (N23) remain intact.`,
          safetyBackup,
          requiresSafetyBackup: backupCfg.backupBeforeDelete !== false
        }
      });
    }

    if (action === 'deleteByType') {
      const cols = String(req.query.collections || 'departments,students,teachers,classes,subjects')
        .split(',').map(s => s.trim()).filter(c => ADDER_MODELS[c]);
      const breakdown = {};
      let total = 0;
      for (const c of cols) {
        let cnt = await ADDER_MODELS[c].countDocuments().catch(() => 0);
        if (c === 'teachers') {
          const allT = await M.Teacher.find().select('specials pageRights username').lean();
          cnt = allT.filter(t => !isSudoAdmin(t)).length;
        }
        breakdown[c] = cnt;
        total += cnt;
      }
      return res.json({
        ok: true,
        data: {
          action,
          total,
          breakdown,
          summary: `${total.toLocaleString('en-IN')} records will move to the Recycle Bin for 10 days.`,
          safetyBackup,
          requiresSafetyBackup: false
        }
      });
    }

    if (action === 'clearall') {
      const [students, teachers, depts, classes, subjects, classAtt, stuAtt, assignments, timetables] = await Promise.all([
        M.Student.countDocuments(),
        M.Teacher.countDocuments(),
        M.Department.countDocuments(),
        M.Class.countDocuments(),
        M.Subject.countDocuments(),
        M.ClassAttendance.countDocuments(),
        M.StudentAttendance.countDocuments(),
        M.Assignment.countDocuments(),
        M.Timetable ? M.Timetable.countDocuments() : 0
      ]);
      const total = students + teachers + depts + classes + subjects + classAtt + stuAtt + assignments + timetables;
      return res.json({
        ok: true,
        data: {
          action,
          total,
          summary: `${total.toLocaleString('en-IN')} documents across all collections (${students} students, ${teachers} teachers, ${classes} classes, ${classAtt + stuAtt} attendance). Sudo Admin accounts are preserved.`,
          safetyBackup,
          requiresRecentBackup: true
        }
      });
    }

    return res.status(400).json({ error: 'Unknown clean up action' });
  } catch (err) { return next(err); }
}));

// POST /api/system/cleanup/safety-backup - Create and verify a Safety backup before permanent clean up
router.post('/cleanup/safety-backup', authMiddleware, validate(S['POST /cleanup/safety-backup']), requirePage('control', 'create', { tab: 'data' }), criticalDeleteLimiter, checkControlPortalGuard, asyncHandler(async (req, res, next) => {
  try {
    const result = await createFullBackup({
      user: req.user,
      ip: req.ip,
      userAgent: req.headers['user-agent'] || '',
      clientDeviceInfo: req.body?.clientDeviceInfo || {},
      kind: 'Safety',
      type: 'safety'
    });
    res.json({ ok: true, data: result });
  } catch (err) { return next(err); }
}));

// POST /api/system/cleanup/execute - Execute permanent clean up with password, typed phrase & verified safety backup gate
router.post('/cleanup/execute', authMiddleware, validate(S['POST /cleanup/execute']), requirePage('control', 'delete', { tab: 'data' }), criticalDeleteLimiter, checkControlPortalGuard, asyncHandler(async (req, res, next) => {
  try {
    if (!isSudoAdmin(req.user) && req.scope?.type !== 'institution') {
      return res.status(403).json({ error: 'Access denied: Institution-wide scope or Sudo Admin required' });
    }
    const authCheck = await verifyDestructiveAuth(req);
    if (!authCheck.ok) {
      return res.status(403).json({ error: authCheck.error });
    }

    const { action, scope, from, to, typedPhrase } = req.body;
    const expectedPhrases = {
      attendance: 'CLEAR ATTENDANCE',
      logs: 'CLEAR LOGS',
      clearall: 'CLEAR DATABASE'
    };
    const expected = expectedPhrases[action];
    if (expected && String(typedPhrase || '').trim().toUpperCase() !== expected) {
      return res.status(400).json({ error: `Type "${expected}" exactly to continue.` });
    }

    const backupCfg = (await getSetting('backup').catch(() => null)) || { backupBeforeDelete: true };
    let safetyBackup = await getRecentVerifiedBackup(60 * 60 * 1000);
    if (action === 'clearall' && !safetyBackup) {
      return res.status(409).json({
        error: 'Clear entire database requires a verified backup taken within the last hour. Run a safety backup first.'
      });
    }
    if ((action === 'attendance' || action === 'logs') && backupCfg.backupBeforeDelete !== false && !safetyBackup) {
      const created = await createFullBackup({
        user: req.user,
        ip: req.ip,
        userAgent: req.headers['user-agent'] || '',
        kind: 'Safety',
        type: 'safety'
      });
      if (!created || !created.verifiedAt) {
        return res.status(409).json({ error: 'Safety backup could not be verified. Permanent delete was cancelled.' });
      }
      safetyBackup = created;
    }

    let deleted = 0;
    if (action === 'attendance') {
      const filter = {};
      if (scope === 'custom') {
        if (!from || !to) return res.status(400).json({ error: 'From and To dates are required for custom range' });
        filter.date = {
          $gte: getStartOfInstitutionDaySync(from),
          $lte: getEndOfInstitutionDaySync(to)
        };
      } else if (scope === 'semester') {
        filter.date = { $gte: new Date(Date.now() - 180 * 24 * 60 * 60 * 1000) };
      }
      const r1 = await M.ClassAttendance.deleteMany(filter);
      const r2 = await M.StudentAttendance.deleteMany(filter);
      deleted = (r1.deletedCount || 0) + (r2.deletedCount || 0);
      if (scope === 'all' || !Object.keys(filter).length) {
        await countService.setCount('attendanceRecords', 0).catch(() => {});
      } else if (r1.deletedCount > 0) {
        await countService.modifyCount('attendanceRecords', -r1.deletedCount).catch(() => {});
      }
      await logAction(req.user.trackId || req.user._id, req.user.name, req.user.role, 'Attendance Cleared', `Cleared ${deleted} attendance records (${scope || 'all'})`, 'attendance', 'warning', req.ip, req.user.sessionId, { module: 'control', subType: 'cleanup' });
      return res.json({ ok: true, deleted, safetyBackupId: safetyBackup?.backupId || null });
    }

    if (action === 'logs') {
      const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      const sessFilter = scope === 'all' ? { sessionId: { $ne: req.user.sessionId } } : { createdAt: { $lt: cutoff }, sessionId: { $ne: req.user.sessionId } };
      if (M.LoginSession) {
        const r = await M.LoginSession.deleteMany(sessFilter);
        deleted = r.deletedCount || 0;
      }
      await logAction(req.user.trackId || req.user._id, req.user.name, req.user.role, 'Session Logs Cleared', `Cleared ${deleted} login session entries (${scope || 'recent30'}); audit log preserved (N23).`, 'system', 'warning', req.ip, req.user.sessionId, { module: 'control', subType: 'cleanup' });
      return res.json({ ok: true, deleted, preservedAuditTrail: true, safetyBackupId: safetyBackup?.backupId || null });
    }

    if (action === 'clearall') {
      if (!isSudoAdmin(req.user)) {
        return res.status(403).json({ error: 'Only Sudo Admin can clear the entire database.' });
      }
      const allTeachers = await M.Teacher.find().select('_id trackId username specials pageRights').lean();
      const sudoTeachers = allTeachers.filter(isSudoAdmin);
      const sudoIds = sudoTeachers.map(t => t._id);
      const sudoTrackIds = sudoTeachers.map(t => t.trackId).filter(Boolean);
      const sudoUsernames = sudoTeachers.map(t => t.username).filter(Boolean);

      const results = await Promise.all([
        M.Student.deleteMany({}),
        M.Teacher.deleteMany(sudoIds.length ? { _id: { $nin: sudoIds } } : {}),
        M.User.deleteMany(sudoTrackIds.length || sudoUsernames.length ? { $and: [...(sudoTrackIds.length ? [{ trackId: { $nin: sudoTrackIds } }] : []), ...(sudoUsernames.length ? [{ username: { $nin: sudoUsernames } }] : [])] } : {}),
        M.Department.deleteMany({}),
        M.Class.deleteMany({}),
        M.Subject.deleteMany({}),
        M.Assignment.deleteMany({}),
        M.ClassAttendance.deleteMany({}),
        M.StudentAttendance.deleteMany({}),
        M.Timetable ? M.Timetable.deleteMany({}) : { deletedCount: 0 },
        M.Exam ? M.Exam.deleteMany({}) : { deletedCount: 0 },
        M.Notification ? M.Notification.deleteMany({}) : { deletedCount: 0 }
      ]);
      deleted = results.reduce((s, r) => s + (r?.deletedCount || 0), 0);
      if (countService.recountAll) {
        await Promise.resolve(countService.recountAll(req.user.trackId || 'clearall')).catch(() => {});
      }
      await logAction(req.user.trackId || req.user._id, req.user.name, req.user.role, 'Entire Database Cleared', `Wiped ${deleted} documents (safety backup: ${safetyBackup.backupId})`, 'system', 'critical', req.ip, req.user.sessionId, { module: 'control', subType: 'cleanup', safetyBackupId: safetyBackup.backupId });
      return res.json({ ok: true, deleted, safetyBackupId: safetyBackup.backupId });
    }

    return res.status(400).json({ error: 'Unsupported clean up action' });
  } catch (err) { return next(err); }
}));

// POST /api/system/broadcast/send - Dispatch broadcast banner and notifications
router.post('/broadcast/send', authMiddleware, validate(S['POST /broadcast/send']), requirePage('control', 'create', { tab: 'broadcasts' }), asyncHandler(async (req, res, next) => {
  try {
    const {
      message,
      category,
      level = 'info',
      emergency = false,
      statusTier,
      endsAt = null,
      targetRoles = ['all'],
      isForcedAll = false,
      popupDurationSec = 10,
      showBanner = true,
      sendInbox = true,
      sendBoards = true
    } = req.body;
    if (!message || !message.trim()) {
      return res.status(400).json({ error: 'Broadcast message content is required' });
    }

    const existingBroadcast = await getSetting('broadcast');
    const callerIsElevated = Boolean(
      isSudoAdmin(req.user) ||
      isSuperAdmin(req.user) ||
      isSubAdmin(req.user) ||
      req.user?.isAdmin === true ||
      req.user?.isPrincipal === true ||
      req.access?.flags?.isPrincipal === true ||
      req.user?.isHod === true ||
      req.access?.flags?.isHod === true ||
      ['admin', 'sudo', 'principal', 'hod'].includes(String(req.user?.role || '').toLowerCase())
    );
    if (!callerIsElevated && existingBroadcast?.allowTeacherBroadcasts !== true) {
      return res.status(403).json({
        error: 'Teacher broadcasts are currently disabled by administrator.',
        code: 'TEACHER_BROADCASTS_DISABLED'
      });
    }
    const rawDuration = popupDurationSec !== undefined ? popupDurationSec : (existingBroadcast?.defaultPopupDurationSec ?? 10);
    const duration = Math.min(120, Math.max(3, parseInt(rawDuration, 10) || 10));
    const validLevel = ['info', 'warning', 'urgent', 'success', 'message'].includes(level) ? level : 'info';
    const meta = resolveBroadcastMeta({ category, level: validLevel, emergency: !!emergency, statusTier, endsAt });
    const callerIsPrincipalOrSudo = Boolean(
      isSudoAdmin(req.user) ||
      req.user?.isPrincipal === true ||
      req.access?.flags?.isPrincipal === true ||
      req.user?.role === 'principal'
    );
    if (meta.emergency && !callerIsPrincipalOrSudo) {
      return res.status(403).json({
        error: 'Emergency broadcasts require Principal or Sudo Admin privileges.',
        code: 'FORBIDDEN'
      });
    }

    const validCategory = meta.category;
    const categoryLabel = meta.label;
    const effectiveLevel = meta.emergency ? 'urgent' : (validLevel === 'info' && meta.category === 'alert' ? 'warning' : validLevel);
    const effectiveRoles = isForcedAll ? ['all'] : (Array.isArray(targetRoles) && targetRoles.length ? targetRoles : ['all']);
    const supportsBanner = meta.surfaces.portalBanner || meta.surfaces.loginBanner;
    const activateBanner = supportsBanner && !(validLevel === 'message' && showBanner === false) && showBanner !== false;

    // Update active broadcast in settings when banner delivery is enabled without wiping autoExpireHours / defaults
    if (activateBanner) {
      await M.Settings.findOneAndUpdate(
        { key: 'broadcast' },
        {
          $set: {
            card: 'System Broadcasts',
            'value.systemBannerActive': true,
            'value.systemBannerMessage': message.trim(),
            'value.systemBannerCategory': validCategory,
            'value.systemBannerEmergency': meta.emergency,
            'value.systemBannerStatus': meta.statusTier,
            'value.systemBannerEndsAt': meta.endsAt,
            'value.systemBannerExpiresAt': meta.expiresAt,
            'value.systemBannerLevel': effectiveLevel,
            'value.defaultPopupDurationSec': duration,
            'value.targetRoles': effectiveRoles,
            'value.isForcedAll': !!isForcedAll || meta.emergency,
            'value.updatedAt': new Date(),
            updatedBy: req.user.name || 'Admin',
          }
        },
        { upsert: true }
      );
      invalidateSettingsCache('broadcast');
    }

    // Fetch targeted active recipients
    const sentUserIds = [];
    const seenRecipientKeys = new Set();
    const failedDetails = [];
    let students = [];
    let teachers = [];

    const includeStudents = isForcedAll || meta.emergency || effectiveRoles.includes('all') || effectiveRoles.includes('student');
    const includeAllTeachers = isForcedAll || meta.emergency || effectiveRoles.includes('all') || effectiveRoles.includes('teacher');
    const specificStaffFilters = [];
    if (!includeAllTeachers) {
      if (effectiveRoles.includes('hod')) {
        specificStaffFilters.push({ 'specials.option': { $in: ['isHod', 'isHOD'] } }, { isHod: true }, { role: 'hod' });
      }
      if (effectiveRoles.includes('principal')) {
        specificStaffFilters.push({ 'specials.option': 'isPrincipal' }, { isPrincipal: true });
      }
      if (effectiveRoles.includes('admin')) {
        specificStaffFilters.push(
          { 'specials.option': 'isAdmin' },
          { isAdmin: true },
          { isSudoAdmin: true },
          { adminFlag: { $in: ['sudo', 'super', 'sub', 'admin'] } },
          { role: { $in: ['admin', 'sudo'] } }
        );
      }
    }

    if (includeStudents) {
      try {
        students = await M.Student.find({ active: { $ne: false } }, '_id registerNo fullName trackId').lean();
        students.forEach(s => {
          const uid = s.registerNo || s.trackId || String(s._id);
          if (!seenRecipientKeys.has('stu:' + uid)) {
            seenRecipientKeys.add('stu:' + uid);
            sentUserIds.push(uid);
          }
        });
      } catch (err) {
        failedDetails.push({ userId: 'students_group', error: err.message });
      }
    }

    if (includeAllTeachers || specificStaffFilters.length > 0) {
      try {
        const tQuery = includeAllTeachers
          ? { active: { $ne: false } }
          : { active: { $ne: false }, $or: specificStaffFilters };
        teachers = await M.Teacher.find(tQuery, '_id username fullName trackId').lean();
        teachers.forEach(t => {
          const uid = t.username || t.trackId || String(t._id);
          if (!seenRecipientKeys.has('tch:' + uid)) {
            seenRecipientKeys.add('tch:' + uid);
            sentUserIds.push(uid);
          }
        });
      } catch (err) {
        failedDetails.push({ userId: 'teachers_group', error: err.message });
      }
    }

    // Push Inbox notices (all 5 types + emergency route to ann.* in inbox)
    if (meta.surfaces.inbox && sendInbox !== false) {
      const notifDocs = [];
      students.forEach(s => {
        notifDocs.push({
          type: 'info',
          from: req.user.name || 'Admin Broadcast',
          fromRole: req.user.role || 'admin',
          toStudentId: s._id,
          toStudentName: s.fullName || '',
          toStudentTrackId: s.trackId || '',
          message: message.trim(),
          priority: meta.notifPriority,
          broadcastCategory: meta.category,
          broadcastStatus: meta.statusTier,
          broadcastEmergency: meta.emergency,
          status: 'Delivered',
          time: new Date()
        });
      });
      teachers.forEach(t => {
        notifDocs.push({
          type: 'info',
          from: req.user.name || 'Admin Broadcast',
          fromRole: req.user.role || 'admin',
          toTeacherId: t._id,
          toTeacherName: t.fullName || '',
          toTeacherTrackId: t.trackId || '',
          message: message.trim(),
          priority: meta.notifPriority,
          broadcastCategory: meta.category,
          broadcastStatus: meta.statusTier,
          broadcastEmergency: meta.emergency,
          status: 'Delivered',
          time: new Date()
        });
      });
      if (notifDocs.length > 0) {
        await sendNotices(meta.inboxType, notifDocs, {
          params: { title: `${categoryLabel} [${meta.statusTier.toUpperCase()}]`, message: message.trim() },
          reason: meta.emergency ? 'emergency' : 'broadcast'
        }).catch(err => {
          console.error('[Broadcast Notification Push Error]:', err.message);
        });
      }
    }

    // Push to connected Smart Boards for alert, emergency, and announcement
    let boardPushResult = { targetedCount: 0, sentCount: 0 };
    if (meta.surfaces.smartBoard && sendBoards !== false) {
      try {
        boardPushResult = broadcastBoardBroadcast({
          category: meta.category,
          emergency: meta.emergency,
          statusTier: meta.statusTier,
          label: meta.label,
          message: message.trim(),
          endsAt: meta.endsAt,
          expiresAt: meta.expiresAt,
          senderName: req.user.name || 'Admin',
          senderRole: req.user.role || 'admin'
        });
      } catch (_) {}
    }

    // Save to BroadcastHistory
    const broadcastRecord = await M.BroadcastHistory.create({
      message: message.trim(),
      category: validCategory,
      emergency: meta.emergency,
      statusTier: meta.statusTier,
      pushPriority: meta.pushPriority,
      level: effectiveLevel,
      tag: callerIsPrincipalOrSudo && (req.user?.isPrincipal || req.user?.role === 'principal') ? 'principal' : 'admin',
      targetRoles: effectiveRoles,
      isForcedAll: !!isForcedAll || meta.emergency,
      popupDurationSec: duration,
      source: 'control',
      active: true,
      endsAt: meta.endsAt,
      expiresAt: meta.expiresAt,
      sentCount: sentUserIds.length,
      sentUserIds,
      failedCount: failedDetails.length,
      failedDetails,
      dispatchedBy: {
        role: req.user.role,
        username: req.user.username,
        name: req.user.name || 'Admin',
        trackId: req.user.trackId || '',
        ip: req.ip || '',
      },
      dispatchedAt: new Date()
    });

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      req.user.role,
      meta.emergency ? 'Emergency Broadcast Sent' : 'Broadcast Sent',
      `Category: ${categoryLabel} (${meta.pushPriority}/${meta.statusTier}) | Level: ${effectiveLevel} | Boards: ${boardPushResult.sentCount} | Sent to ${sentUserIds.length} users | Msg: "${message.slice(0, 50)}"`,
      'system',
      meta.emergency ? 'warn' : 'info',
      req.ip,
      req.user.sessionId,
      { module: 'control', subType: 'broadcast', category: validCategory, emergency: meta.emergency, trackId: req.user.trackId }
    );

    res.json({
      success: true,
      broadcastId: broadcastRecord._id,
      category: validCategory,
      emergency: meta.emergency,
      statusTier: meta.statusTier,
      pushPriority: meta.pushPriority,
      sentCount: sentUserIds.length,
      sentUserIds,
      boardsNotified: boardPushResult.sentCount,
      failedCount: failedDetails.length,
      failedDetails,
      popupDurationSec: duration
    });
  } catch (err) {
    return next(err);
  }
}));

router.get('/broadcast/audience', authMiddleware, validate(S['GET /broadcast/audience']), requirePage('control', 'view', { tab: 'broadcasts' }), asyncHandler(async (req, res, next) => {
  try {
    const [student, teacher, hod, principal, admin] = await Promise.all([
      M.Student.countDocuments({ active: { $ne: false } }),
      M.Teacher.countDocuments({ active: { $ne: false } }),
      M.Teacher.countDocuments({
        active: { $ne: false },
        $or: [{ 'specials.option': { $in: ['isHod', 'isHOD'] } }, { isHod: true }, { role: 'hod' }]
      }),
      M.Teacher.countDocuments({
        active: { $ne: false },
        $or: [{ 'specials.option': 'isPrincipal' }, { isPrincipal: true }]
      }),
      M.Teacher.countDocuments({
        active: { $ne: false },
        $or: [
          { 'specials.option': 'isAdmin' },
          { isAdmin: true },
          { isSudoAdmin: true },
          { adminFlag: { $in: ['sudo', 'super', 'sub', 'admin'] } },
          { role: { $in: ['admin', 'sudo'] } }
        ]
      })
    ]);
    const canSendEmergency = Boolean(
      isSudoAdmin(req.user) ||
      req.user?.isPrincipal === true ||
      req.access?.flags?.isPrincipal === true ||
      req.user?.role === 'principal'
    );
    res.json({
      ok: true,
      counts: {
        all: student + teacher,
        student,
        teacher,
        hod,
        principal,
        admin
      },
      canSendEmergency
    });
  } catch (err) {
    return next(err);
  }
}));

router.get('/broadcast/history', authMiddleware, validate(S['GET /broadcast/history']), requirePage('control', 'view', { tab: 'broadcasts' }), asyncHandler(async (req, res, next) => {
  try {
    const filter = {};
    if (req.query.category) {
      filter.category = resolveBroadcastCategory(req.query.category);
    }
    const history = await M.BroadcastHistory.find(filter)
      .sort({ dispatchedAt: -1 })
      .limit(100)
      .lean();
    res.json(history);
  } catch (err) {
    return next(err);
  }
}));

router.get('/broadcast/circulars', authMiddleware, validate(S['GET /broadcast/circulars']), requirePage('control', 'view', { tab: 'broadcasts' }), asyncHandler(async (req, res, next) => {
  try {
    const circulars = await M.BroadcastHistory.find({ category: 'circular', active: { $ne: false } })
      .sort({ dispatchedAt: -1 })
      .limit(200)
      .lean();
    res.json({ ok: true, data: circulars });
  } catch (err) {
    return next(err);
  }
}));

router.post('/broadcast/clear', authMiddleware, validate(S['POST /broadcast/clear']), requirePage('control', 'delete', { tab: 'broadcasts' }), asyncHandler(async (req, res, next) => {
  try {
    const targetId = req.body?.id || null;
    if (targetId && typeof M.BroadcastHistory.findByIdAndUpdate === 'function') {
      await M.BroadcastHistory.findByIdAndUpdate(targetId, { $set: { active: false, retractedAt: new Date() } }).catch(() => null);
    } else if (typeof M.BroadcastHistory.updateMany === 'function') {
      await M.BroadcastHistory.updateMany(
        { active: true, $or: [{ emergency: true }, { source: 'control' }] },
        { $set: { active: false, retractedAt: new Date() } }
      ).catch(() => null);
    }

    if (!targetId) {
      await M.Settings.findOneAndUpdate(
        { key: 'broadcast' },
        {
          $set: {
            'value.systemBannerActive': false,
            'value.systemBannerEmergency': false,
            'value.updatedAt': new Date()
          }
        }
      );
      invalidateSettingsCache('broadcast');
      try {
        broadcastBoardBroadcast({ active: false });
      } catch (_) {}
    }

    await logAction(req.user._id, req.user.name, req.user.role, 'Broadcast Cleared', targetId ? `Broadcast ${targetId} retracted` : 'Active banner & emergency retracted', 'system', 'info', req.ip);
    res.json({ success: true, message: targetId ? 'Broadcast retracted' : 'Broadcast banner deactivated' });
  } catch (err) {
    return next(err);
  }
}));

router.use('/maintenance', require('./maintenance.routes'));

module.exports = router;
