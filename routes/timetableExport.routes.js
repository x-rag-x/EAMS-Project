'use strict';

const express = require('express');
const M = require('../models');
const asyncHandler = require('../utils/asyncHandler');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/timetableExport.schema');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const { escapeRegex } = require('../utils/search');
const { getClientIp } = require('../utils/clientIp');
const { logAction } = require('../utils/logAction');

const PREFIX = 'TR-EPTT';
const TRACK_ID_RE = /^TR-EPTT-\d+$/i;

function canViewAll(user) {
  if (!user) return false;
  if (
    user.isAdmin || user.isSudoAdmin || user.isSuperAdmin || user.isSubAdmin ||
    user.isPrincipal || user.isHod || user.isSecondaryHod ||
    user.isTimeTableCoordinator || user.isSecondaryTimeTableCoordinator
  ) {
    return true;
  }
  const roleStr = `${user.role || ''} ${user.accessRole || ''}`;
  return /admin|principal|hod|coordinator/i.test(roleStr);
}

function resolveUserId(user) {
  return String((user && (user._id || user.id || user.trackId)) || '').trim();
}

function resolveUserRole(user) {
  if (!user) return '';
  if (user.isSudoAdmin) return 'sudo';
  if (user.isAdmin) return 'admin';
  if (user.isPrincipal) return 'principal';
  if (user.isHod || user.isSecondaryHod) return 'hod';
  if (user.isTimeTableCoordinator || user.isSecondaryTimeTableCoordinator) return 'coordinator';
  return String(user.role || '');
}

async function nextTrackId(CounterModel = M.ExportCounter) {
  const counter = await CounterModel.findOneAndUpdate(
    { _id: PREFIX },
    { $inc: { seq: 1 } },
    { new: true, upsert: true }
  );
  return `${PREFIX}-${String(counter.seq).padStart(4, '0')}`;
}

function pickFields(obj, keys) {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  keys.forEach((k) => {
    if (obj[k] !== undefined && obj[k] !== null) out[k] = obj[k];
  });
  return out;
}

function createTimetableExportRouter(opts = {}) {
  const router = express.Router();
  const auth = opts.auth === undefined ? authMiddleware : opts.auth;
  const ExportModel = opts.ExportModel || M.TimetableExport;
  const CounterModel = opts.CounterModel || M.ExportCounter;
  const logFn = opts.logAction || logAction;

  router.use(express.json({ limit: '100kb' }));
  if (auth) router.use(auth);

  // Students do not have timetable export access
  router.use((req, res, next) => {
    if (req.user && (req.user.role === 'student' || req.user.kind === 'student')) {
      return res.status(403).json({ error: 'Students do not have timetable export access.' });
    }
    return next();
  });

  // POST /api/timetable/exports — reserve TR-EPTT-XXXX and record export
  router.post('/', validate(S['POST /']), asyncHandler(async (req, res) => {
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const u = req.user || {};

    const payload = pickFields(b, [
      'kind', 'classId', 'section', 'title', 'copy', 'format',
      'status', 'draftRef', 'effectiveDate', 'slotCount',
    ]);
    if (payload.slotCount !== undefined) {
      const n = Number(payload.slotCount);
      if (!Number.isFinite(n) || n < 0) {
        return res.status(400).json({ error: 'Invalid export request', details: ['slotCount'] });
      }
      payload.slotCount = Math.round(n);
    }

    const doc = new ExportModel(Object.assign({}, payload, {
      trackId: 'pending',
      exportedBy: {
        id: resolveUserId(u),
        trackId: String(u.trackId || '').trim(),
        name: String(u.fullName || u.name || u.username || '').trim(),
        role: resolveUserRole(u),
      },
    }));

    try {
      await doc.validate();
    } catch (err) {
      return res.status(400).json({
        error: 'Invalid export request',
        details: Object.keys((err && err.errors) || {}),
      });
    }

    doc.trackId = await nextTrackId(CounterModel);
    await doc.save();

    if (typeof logFn === 'function') {
      logFn(
        resolveUserId(u) || 'system',
        String(u.fullName || u.name || u.username || 'User'),
        String(u.role || 'teacher'),
        'TIMETABLE_EXPORT',
        `Exported ${doc.kind} timetable (${doc.copy}/${doc.format}) ${doc.title || doc.section || ''} [${doc.trackId}]`,
        'Timetable',
        'low',
        getClientIp ? getClientIp(req) : req.ip,
        u.sessionId || null,
        { module: 'timetable', subType: 'export', trackId: doc.trackId }
      ).catch(() => {});
    }

    return res.status(201).json({
      ok: true,
      message: `Export recorded (${doc.trackId})`,
      trackId: doc.trackId,
      exportedAt: doc.exportedAt,
      data: {
        trackId: doc.trackId,
        exportedAt: doc.exportedAt,
      },
    });
  }));

  // GET /api/timetable/exports — list export history (newest first)
  router.get('/', validate(S['GET /']), asyncHandler(async (req, res) => {
    const p = req.query || {};
    const q = {};
    ['classId', 'section', 'copy', 'format', 'kind', 'status'].forEach((k) => {
      if (p[k]) {
        const val = sanitizeToString(p[k]);
        if (val) q[k] = val;
      }
    });

    if (p.from || p.to) {
      const range = {};
      if (p.from) {
        const dFrom = new Date(String(p.from));
        if (!isNaN(dFrom.getTime())) range.$gte = dFrom;
      }
      if (p.to) {
        const dTo = new Date(String(p.to));
        if (!isNaN(dTo.getTime())) range.$lte = dTo;
      }
      if (Object.keys(range).length) q.exportedAt = range;
    }

    if (p.search) {
      const needle = sanitizeToString(p.search);
      if (needle) {
        const rx = new RegExp(escapeRegex(needle), 'i');
        q.$or = [
          { trackId: rx },
          { title: rx },
          { section: rx },
          { 'exportedBy.name': rx },
        ];
      }
    }

    if (!canViewAll(req.user)) {
      q['exportedBy.id'] = resolveUserId(req.user);
    }

    const limit = Math.min(200, Math.max(1, parseInt(p.limit, 10) || 50));
    const page = Math.max(1, parseInt(p.page, 10) || 1);

    const [items, total] = await Promise.all([
      ExportModel.find(q).sort({ exportedAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      ExportModel.countDocuments(q),
    ]);

    return res.json({
      ok: true,
      data: { total, page, limit, items },
      total,
      page,
      limit,
      items,
    });
  }));

  // GET /api/timetable/exports/:trackId — fetch one TR-EPTT-* record
  // Non-TR-EPTT params (e.g. workload, rooms, all) fall through to routes/timetable.routes.js GET /exports/:type
  router.get('/:trackId', (req, res, next) => {
    const rawId = String(req.params.trackId || '').trim();
    if (!TRACK_ID_RE.test(rawId)) return next('route');
    return next();
  }, validate(S['GET /:trackId']), asyncHandler(async (req, res, next) => {
    const rawId = String(req.params.trackId || '').trim();

    const doc = await ExportModel.findOne({ trackId: rawId.toUpperCase() }).lean();
    if (!doc) return res.status(404).json({ error: 'Unknown track id' });
    if (!canViewAll(req.user) && String(doc.exportedBy?.id || '') !== resolveUserId(req.user)) {
      return res.status(403).json({ error: 'Not allowed' });
    }

    return res.json(Object.assign({ ok: true, data: doc }, doc));
  }));

  return router;
}

const router = createTimetableExportRouter();
router.createTimetableExportRouter = createTimetableExportRouter;
router.canViewAll = canViewAll;
router.nextTrackId = nextTrackId;

module.exports = router;
