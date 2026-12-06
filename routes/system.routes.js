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

const { isSudoAdmin } = require('../utils/access');
const { createFullBackup } = require('../services/backupRestoreService');
const { encryptBackupPayload } = require('../utils/backupCrypto');
const { verifyDestructiveAuth } = require('../utils/deleteAuth');

function requireSudoAdmin(req, res, next) {
  if (req.access?.flags?.isSudo || isSudoAdmin(req.user)) {
    return next();
  }
  return res.status(403).json({ error: 'Access denied: Restore from backup is strictly restricted to Sudo Admin.' });
}

// POST /api/system/backup - Create full database snapshot backup with AES-256-GCM encryption, GDrive upload, and Sudo Admin mail
router.post('/backup', authMiddleware, validate(S['POST /backup']), requirePage('control', 'create', { tab: 'backup' }), criticalDeleteLimiter, checkModuleGuard('modelBackup', 'Database Backup'), asyncHandler(async (req, res, next) => {
  try {
    const result = await createFullBackup({
      user: req.user,
      ip: req.ip,
      userAgent: req.headers['user-agent'] || '',
      clientDeviceInfo: req.body.clientDeviceInfo || {}
    });

    res.json(result);
  } catch (err) {
    console.error('[System Backup Route Error]:', err);
    return next(err);
  }
}));

// GET /api/system/backup/download/:backupId - Redirect to Google Drive cloud backup
router.get('/backup/download/:backupId', authMiddleware, validate(S['GET /backup/download/:backupId']), requirePage('control', 'view', { tab: 'backup' }), checkControlPortalGuard, checkModuleGuard('modelBackup', 'Database Backup'), asyncHandler(async (req, res, next) => {
  try {
    const backupId = sanitizeToString(req.params.backupId);
    if (!backupId || !backupId.startsWith('EAMS_BK_')) {
      return res.status(400).json({ error: 'Invalid backup identifier' });
    }

    const log = await M.Log.findOne({ 'metadata.backupId': backupId }).lean();
    if (log && log.metadata && log.metadata.driveUrl) {
      return res.redirect(log.metadata.driveUrl);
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

// POST /api/system/export - Export database collections with password protection
router.post('/export', authMiddleware, validate(S['POST /export']), requirePage('control', 'export', { tab: 'data' }), checkControlPortalGuard, checkModuleGuard('modelExportSheet', 'Export Sheet'), asyncHandler(async (req, res, next) => {
  try {
    if (!isSudoAdmin(req.user) && req.scope?.type !== 'institution') {
      return res.status(403).json({ error: 'Access denied: Institution-wide scope or Sudo Admin required' });
    }
    const type = req.body.type || 'all';
    const studentCount = await M.Student.countDocuments();
    let payload;
    if (type === 'all') {
      const [students, teachers, departments, classes, subjects, classAttendance, studentAttendance, assignments] = await Promise.all([
        M.Student.find({}, '-password').lean(), M.Teacher.find({}, '-password').lean(),
        M.Department.find().lean(), M.Class.find().lean(), M.Subject.find().lean(),
        M.ClassAttendance.find().lean(), M.StudentAttendance.find().lean(), M.Assignment.find().lean(),
      ]);
      payload = {
        meta: {
          exportedAt: new Date().toISOString(), exportedBy: req.user.name,
          type, totalStudents: studentCount
        }, students, teachers, departments, classes, subjects, classAttendance, studentAttendance, assignments
      };
    } else {
      const dataMap = {
        students: () => M.Student.find({}, '-password').lean(),
        teachers: () => M.Teacher.find({}, '-password').lean(),
        attendance: () => M.ClassAttendance.find().lean(),
        studentAttendance: () => M.StudentAttendance.find().lean(),
      };
      const data = dataMap[type] ? await dataMap[type]() : [];
      payload = {
        meta: {
          exportedAt: new Date().toISOString(), exportedBy: req.user.name,
          type, totalStudents: studentCount
        }, data
      };
    }
    const exportPassword = crypto.randomBytes(12).toString('hex').toUpperCase();
    const enc = encryptBackupPayload(payload, exportPassword);
    const encryptedPayload = {
      encrypted: true,
      algorithm: 'AES-256-GCM',
      salt: enc.salt,
      iv: enc.iv,
      authTag: enc.authTag,
      ciphertext: enc.ciphertext.toString('base64')
    };
    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      req.user.role,
      'Data Exported',
      `Type: ${type} (AES-256-GCM encrypted export)`,
      'system',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'control', subType: 'export', trackId: req.user.trackId }
    );
    res.json({ ok: true, payload: encryptedPayload, exportPassword, totalStudents: studentCount });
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

router.get('/serverlogs', authMiddleware, validate(S['GET /serverlogs']), requirePage('control', 'view'), (req, res) => {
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

    // Take a safety backup before destructive wipe
    try {
      await createFullBackup({
        user: req.user,
        ip: req.ip,
        userAgent: req.headers['user-agent'] || ''
      });
    } catch (bkErr) {
      // Fallback: store per-collection UndoLog snapshots if cloud backup is unavailable
      for (const name of collections) {
        const docs = await ADDER_MODELS[name].find().select('-password').lean();
        for (const doc of docs) {
          if (name === 'teachers' && isSudoAdmin(doc)) continue;
          await M.UndoLog.create({
            collectionName: name,
            action: 'delete',
            label: `Pre-wipe backup (${name}): ${doc.fullName || doc.name || doc.username || doc._id}`,
            snapshot: doc,
            deletedBy: req.user?.username || 'admin',
            expiresAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000)
          }).catch(() => {});
        }
      }
    }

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
