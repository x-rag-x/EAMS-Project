'use strict';

const express = require('express');
const mongoose = require('mongoose');
const multer = require('multer');
const router = express.Router();
const asyncHandler = require('../utils/asyncHandler');
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);

const M = require('../models');
const { authMiddleware } = require('../middleware/auth');
const { scopeMiddleware } = require('../middleware/scope');
const { controllerAuth } = require('../middleware/hodAuth');
const { requireCan } = require('../middleware/controllerCapabilities');
const { validate } = require('../middleware/validate');
const S = require('../validation/events.schema');
const { logAction } = require('../utils/logAction');
const { eventCreateLimiter, eventCheckinLimiter, eventRegisterLimiter, fileUploadLimiter } = require('../utils/rateLimiters');
const { detectFileMagic, sanitizeUploadFilename } = require('../utils/uploadPolicy');
const { pipeSafe } = require('../utils/pipeSafe');
const { getTeacherIdentity, resolveTeacherRange } = require('../utils/teacherSchedule');
const { forenoonPeriods, staffAwayOn } = require('../utils/staffLeave');
const { periodsForCoverage } = require('../services/odEntitlements');

const access = require('../services/events/access');
const lists = require('../services/events/lists');
const store = require('../services/events/store');
const { getSetting } = require('../utils/settingsCache');
const { planEvent, chunkDates, parseYearNum } = require('../services/events/plan');
const approval = require('../services/events/approval');
const slotsSvc = require('../services/events/slots');
const applySvc = require('../services/events/apply');
const checkinSvc = require('../services/events/checkin');
const regSvc = require('../services/events/registration');
const lifeSvc = require('../services/events/lifecycle');

router.use(authMiddleware);

// Feature flag & Control tri-state guard (enabled / disabled / hidden)
router.use(asyncHandler(async (req, res, next) => {
  const [settings, pages] = await Promise.all([
    access.getEventsSettings(),
    getSetting('pages').catch(() => null)
  ]);
  const pageState = String((pages && pages.pageEvents) || 'enabled').toLowerCase();
  if (pageState === 'hidden') {
    return res.status(404).json({ error: 'Events page is currently hidden' });
  }
  if (pageState === 'disabled' || !settings.enabled) {
    return res.status(503).json({ error: 'Events module is currently disabled' });
  }
  next();
}));

const handleErr = (res, next, err) => {
  if (err && err.status && err.status < 500) {
    const body = { error: err.publicMessage || 'Request could not be completed' };
    if (err.details) body.details = err.details;
    return res.status(err.status).json(body);
  }
  return next(err);
};

const MAX_POSTER_BYTES = 2 * 1024 * 1024;
const posterUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_POSTER_BYTES, files: 1, fields: 10 }
});

function detectPosterMime(buf) {
  const magic = detectFileMagic(buf);
  if (magic === 'png') return { mime: 'image/png', ext: '.png' };
  if (magic === 'jpg') return { mime: 'image/jpeg', ext: '.jpg' };
  if (Buffer.isBuffer(buf) && buf.length >= 12 &&
      buf.toString('ascii', 0, 4) === 'RIFF' &&
      buf.toString('ascii', 8, 12) === 'WEBP') {
    return { mime: 'image/webp', ext: '.webp' };
  }
  return null;
}

function posterBucket() {
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'eventPosters' });
}

// ── Poster image upload (< 2 MB, PNG/JPEG/WebP verified by magic bytes) ──
router.post('/poster', fileUploadLimiter, (req, res, next) => {
  posterUpload.single('file')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'Image must be smaller than 2 MB' });
    }
    return res.status(400).json({ error: 'Invalid image upload' });
  });
}, validate(S['POST /poster']), asyncHandler(async (req, res, next) => {
  try {
    if (!access.isStaff(req.user)) return res.status(403).json({ error: 'Staff access required' });
    if (!req.file || !req.file.buffer) return res.status(400).json({ error: 'No image file provided' });
    if (req.file.size >= MAX_POSTER_BYTES) {
      return res.status(400).json({ error: 'Image must be smaller than 2 MB' });
    }
    const detected = detectPosterMime(req.file.buffer);
    if (!detected) {
      return res.status(400).json({ error: 'Only PNG, JPEG, or WebP images are allowed' });
    }
    const bucket = posterBucket();
    const filename = sanitizeUploadFilename(req.file.originalname || ('poster' + detected.ext));
    const uploadStream = bucket.openUploadStream(filename, {
      contentType: detected.mime,
      metadata: {
        uploadedBy: req.user.trackId || String(req.user._id || ''),
        size: req.file.size
      }
    });
    const fileId = await new Promise((resolve, reject) => {
      uploadStream.on('error', reject);
      uploadStream.on('finish', () => resolve(String(uploadStream.id)));
      uploadStream.end(req.file.buffer);
    });
    return res.status(201).json({
      ok: true,
      message: 'Poster uploaded',
      data: {
        fileId,
        mimeType: detected.mime,
        size: req.file.size,
        url: '/api/events/poster/' + fileId
      }
    });
  } catch (err) { return handleErr(res, next, err); }
}));

router.get('/poster/:fileId', validate(S['GET /poster/:fileId']), asyncHandler(async (req, res, next) => {
  try {
    const rawId = String(req.params.fileId || '').trim();
    if (!mongoose.isValidObjectId(rawId)) return res.status(404).json({ error: 'Poster not found' });
    const oid = new mongoose.Types.ObjectId(rawId);
    const bucket = posterBucket();
    const files = await bucket.find({ _id: oid }).limit(1).toArray();
    if (!files.length) return res.status(404).json({ error: 'Poster not found' });
    const file = files[0];
    res.setHeader('Content-Type', file.contentType || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    const stream = bucket.openDownloadStream(oid);
    pipeSafe(stream, res, () => {
      if (!res.headersSent) res.status(404).json({ error: 'Poster not found' });
    });
  } catch (err) { return handleErr(res, next, err); }
}));

// ── Live DB options for Event Builder (departments, active years, periodsPerDay) ──
router.get('/options', validate(S['GET /options']), asyncHandler(async (req, res, next) => {
  try {
    if (!access.isStaff(req.user)) return res.status(403).json({ error: 'Staff access required' });
    const [deptDocs, classDocs, academic] = await Promise.all([
      M.Department.find({}).select('name code threeLetterCode').sort({ code: 1 }).lean(),
      M.Class.find({ status: { $ne: 'archived' } }).select('year').lean(),
      getSetting('academic').catch(() => null)
    ]);
    const deptSeen = new Set();
    const departments = [];
    for (const d of (deptDocs || [])) {
      const code = String(d.threeLetterCode || d.code || '').trim().toUpperCase();
      if (!code || deptSeen.has(code)) continue;
      deptSeen.add(code);
      departments.push({ code, label: code, name: String(d.name || code).trim() });
    }
    const yearSet = new Set();
    for (const c of (classDocs || [])) {
      const y = parseYearNum(c.year);
      if (Number.isInteger(y) && y >= 1 && y <= 6) yearSet.add(y);
    }
    const years = [...yearSet].sort((a, b) => a - b);
    const periodsPerDay = Math.max(1, Math.min(9, Number(academic?.periodsPerDay) || 9));
    return res.json({ ok: true, message: 'OK', data: { departments, years, periodsPerDay } });
  } catch (err) { return handleErr(res, next, err); }
}));

// ── Lists (type, category, subCategory, level, role) ──
router.get('/lists', validate(S['GET /lists']), asyncHandler(async (req, res, next) => {
  try {
    if (!access.isStaff(req.user)) return res.status(403).json({ error: 'Staff access required' });
    const items = await lists.listItems({
      kind: req.query.kind || null,
      includeHidden: req.query.includeHidden === '1' || req.query.includeHidden === 'true',
      parentId: req.query.parentId
    });
    return res.json({ ok: true, message: 'OK', data: items });
  } catch (err) { return handleErr(res, next, err); }
}));

router.post('/lists', validate(S['POST /lists']), asyncHandler(async (req, res, next) => {
  try {
    if (!access.isStaff(req.user)) return res.status(403).json({ error: 'Staff access required' });
    const item = await lists.addItem(req.body, req.user);
    return res.status(201).json({ ok: true, message: 'List item added', data: item });
  } catch (err) { return handleErr(res, next, err); }
}));

router.put('/lists/:id', validate(S['PUT /lists/:id']), asyncHandler(async (req, res, next) => {
  try {
    if (!access.canManageEventLists(req.user)) return res.status(403).json({ error: 'Manage access required' });
    const result = await lists.updateItem(req.params.id, req.body);
    return res.json({ ok: true, message: 'List item updated', data: result });
  } catch (err) { return handleErr(res, next, err); }
}));

// ── Teacher availability (for picker) ──
router.get('/teachers/availability', validate(S['GET /teachers/availability']), asyncHandler(async (req, res, next) => {
  try {
    if (!access.isStaff(req.user)) return res.status(403).json({ error: 'Staff access required' });
    const dates = [...new Set(String(req.query.dates || '').split(',').map(s => s.trim()).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort();
    const q = String(req.query.q || '').trim().toLowerCase();
    const fn = await forenoonPeriods();
    const rawPeriods = req.query.periods ? String(req.query.periods).split(',').map(Number).filter(Number.isFinite) : [];
    const targetPeriods = periodsForCoverage(req.query.coverage || 'full_day', rawPeriods, fn);

    const tFilter = { status: { $ne: 'archived' } };
    const teachers = await M.Teacher.find(tFilter).select('_id trackId fullName name deptId deptCode role').limit(300).lean();
    const depts = await M.Department.find({}).select('_id code shortCode').lean();
    const deptMap = new Map(depts.map(d => [String(d._id), String(d.code || d.shortCode || '').toUpperCase()]));

    const filtered = q ? teachers.filter(t => String(t.fullName || t.name || '').toLowerCase().includes(q) || String(t.trackId || '').toLowerCase().includes(q)) : teachers;
    const chunks = chunkDates(dates, 14);
    const awayMaps = await Promise.all(dates.map(d => staffAwayOn(d).catch(() => null)));

    const out = [];
    for (const t of filtered.slice(0, 60)) {
      let missedClasses = 0;
      let onLeave = false;
      const ident = await getTeacherIdentity({ trackId: t.trackId }).catch(() => null);
      if (ident) {
        for (const [s, e] of chunks) {
          const days = await resolveTeacherRange(ident, s, e).catch(() => []);
          for (const day of (days || [])) {
            if (!dates.includes(day.date)) continue;
            for (const slot of (day.slots || [])) {
              if (slot.status === 'cancelled' || slot.status === 'holiday') continue;
              const p = Number(slot.periodNumber || slot.period);
              if (!targetPeriods.length || targetPeriods.includes(p)) missedClasses++;
            }
          }
        }
      }
      for (let i = 0; i < dates.length; i++) {
        const away = awayMaps[i];
        if (!away) continue;
        const ps = targetPeriods.length ? targetPeriods : [1, 2, 3, 4, 5, 6, 7];
        if (ps.some(p => away(t.trackId, p))) { onLeave = true; break; }
      }
      out.push({
        trackId: t.trackId,
        name: t.fullName || t.name || '',
        deptCode: String(t.deptCode || deptMap.get(String(t.deptId)) || '').toUpperCase(),
        missedClasses,
        onLeave,
        label: onLeave ? 'On leave' : (missedClasses > 0 ? `Misses ${missedClasses} class${missedClasses === 1 ? '' : 'es'}` : 'Free')
      });
    }
    return res.json({ ok: true, message: 'OK', data: out });
  } catch (err) { return handleErr(res, next, err); }
}));

// ── Student QR/Code check-in scan (before /:id routes) ──
router.post('/checkin/scan', eventCheckinLimiter, validate(S['POST /checkin/scan']), asyncHandler(async (req, res, next) => {
  try {
    if (!access.isStudent(req.user)) return res.status(403).json({ error: 'Student check-in only' });
    const result = await checkinSvc.scanCheckin(req.body, req.user);
    return res.json({ ok: true, message: 'Checked in', data: result });
  } catch (err) { return handleErr(res, next, err); }
}));

// ── List events ──
router.get('/', validate(S['GET /']), asyncHandler(async (req, res, next) => {
  try {
    if (access.isStudent(req.user) || req.query.scope === 'student') {
      const items = await regSvc.listOpenEventsForStudent(req.user);
      return res.json({ ok: true, message: 'OK', data: items });
    }
    const items = await store.listEvents(req.user, {
      scope: req.query.scope || 'mine',
      status: req.query.status || ''
    });
    return res.json({ ok: true, message: 'OK', data: items });
  } catch (err) { return handleErr(res, next, err); }
}));

// ── Create event ──
router.post('/', eventCreateLimiter, validate(S['POST /']), asyncHandler(async (req, res, next) => {
  try {
    if (!access.isStaff(req.user)) return res.status(403).json({ error: 'Only teachers and staff can create events' });
    const event = await store.createEvent(req.body, req.user);
    await logAction(req.user.trackId, req.user.fullName || '', req.user.role, 'Event Created', `${event.trackId}: ${event.name}`, 'data', 'info', req.ip, req.user.sessionId || '', { module: 'events', subType: 'create' }).catch(() => null);
    return res.status(201).json({ ok: true, message: 'Event created', data: event });
  } catch (err) { return handleErr(res, next, err); }
}));

// ── Read single event (404, not 403, when invisible) ──
router.get('/:id', validate(S['GET /:id']), asyncHandler(async (req, res, next) => {
  try {
    const event = await store.findEventByIdOrTrackId(req.params.id);
    if (!event) return res.status(404).json({ error: 'Event not found' });
    const vis = await access.canSeeEvent(req.user, event);
    if (!vis.visible) return res.status(404).json({ error: 'Event not found' });

    if (vis.short) {
      return res.json({
        ok: true,
        message: 'OK',
        data: {
          trackId: event.trackId,
          name: event.name,
          description: event.description,
          venue: event.venue,
          status: event.status,
          firstDate: event.firstDate,
          lastDate: event.lastDate,
          blocks: (event.blocks || []).map(b => ({ key: b.key, name: b.name, dates: b.dates, coverage: b.coverage, venue: b.venue })),
          form: event.form
        }
      });
    }

    const [members, slots] = await Promise.all([
      M.CampusEventMember.find({ eventTrackId: event.trackId, status: { $ne: 'removed' } }).lean(),
      M.CampusEventSlot.find({ eventTrackId: event.trackId }).lean()
    ]);
    const clean = event.toObject();
    delete clean.checkinSecret;
    if (clean.checkinCode) delete clean.checkinCode.value;
    return res.json({ ok: true, message: 'OK', data: { ...clean, members, slots } });
  } catch (err) { return handleErr(res, next, err); }
}));

// ── Update event (revision check -> 409) ──
router.put('/:id', eventCreateLimiter, validate(S['PUT /:id']), asyncHandler(async (req, res, next) => {
  try {
    if (!access.isStaff(req.user)) return res.status(403).json({ error: 'Only teachers and staff can edit events' });
    const event = await store.updateEvent(req.params.id, req.body, req.user);
    return res.json({ ok: true, message: 'Event updated', data: event });
  } catch (err) { return handleErr(res, next, err); }
}));

// ── Members ──
router.post('/:id/members/resolve', validate(S['POST /:id/members/resolve']), asyncHandler(async (req, res, next) => {
  try {
    const event = await store.findEventByIdOrTrackId(req.params.id);
    if (!event || !access.isOwner(req.user, event)) return res.status(404).json({ error: 'Event not found' });
    const out = await store.resolveMembersByRegNo(req.body.regNos);
    return res.json({ ok: true, message: 'OK', data: out });
  } catch (err) { return handleErr(res, next, err); }
}));

router.post('/:id/members', validate(S['POST /:id/members']), asyncHandler(async (req, res, next) => {
  try {
    const out = await store.addMembers(req.params.id, req.body, req.user);
    return res.status(201).json({ ok: true, message: `Added ${out.added.length} member(s)`, data: out });
  } catch (err) { return handleErr(res, next, err); }
}));

router.delete('/:id/members/:memberId', validate(S['DELETE /:id/members/:memberId']), asyncHandler(async (req, res, next) => {
  try {
    const member = await store.removeMember(req.params.id, req.params.memberId, req.user);
    return res.json({ ok: true, message: 'Member removed', data: member });
  } catch (err) { return handleErr(res, next, err); }
}));

// ── Preview (pure, zero writes) ──
router.post('/:id/preview', validate(S['POST /:id/preview']), asyncHandler(async (req, res, next) => {
  try {
    const event = await store.findEventByIdOrTrackId(req.params.id);
    if (!event) return res.status(404).json({ error: 'Event not found' });
    const canView = access.isOwner(req.user, event) || await access.isDeciderForEvent(req.user, event);
    if (!canView) return res.status(404).json({ error: 'Event not found' });
    const plan = await planEvent(event.toObject());
    return res.json({ ok: true, message: 'OK', data: plan });
  } catch (err) { return handleErr(res, next, err); }
}));

// ── Lifecycle: submit, withdraw, cancel, decide, retry apply ──
router.post('/:id/submit', validate(S['POST /:id/submit']), asyncHandler(async (req, res, next) => {
  try {
    const out = await approval.submitEvent(req.params.id, req.user);
    await logAction(req.user.trackId, req.user.fullName || '', req.user.role, 'Event Submitted', out.event.trackId, 'data', 'info', req.ip, req.user.sessionId || '', { module: 'events', subType: 'submit' }).catch(() => null);
    return res.json({ ok: true, message: 'Event submitted for approval', data: out });
  } catch (err) { return handleErr(res, next, err); }
}));

router.post('/:id/withdraw', validate(S['POST /:id/withdraw']), asyncHandler(async (req, res, next) => {
  try {
    const event = await approval.withdrawEvent(req.params.id, req.user);
    return res.json({ ok: true, message: 'Event withdrawn', data: event });
  } catch (err) { return handleErr(res, next, err); }
}));

router.post('/:id/cancel', validate(S['POST /:id/cancel']), asyncHandler(async (req, res, next) => {
  try {
    const event = await approval.cancelEvent(req.params.id, req.user, req.body?.note || '');
    await logAction(req.user.trackId, req.user.fullName || '', req.user.role, 'Event Cancelled', event.trackId, 'data', 'info', req.ip, req.user.sessionId || '', { module: 'events', subType: 'cancel' }).catch(() => null);
    return res.json({ ok: true, message: 'Event cancelled', data: event });
  } catch (err) { return handleErr(res, next, err); }
}));

router.post('/:id/decide', validate(S['POST /:id/decide']), scopeMiddleware, controllerAuth, requireCan('decideEvents'), asyncHandler(async (req, res, next) => {
  try {
    const out = await approval.decideEvent(req.params.id, req.body, req.user, req.scope);
    await logAction(req.user.trackId, req.user.fullName || '', req.user.role, `Event ${req.body.decision}`, `${out.event.trackId}`, 'data', 'info', req.ip, req.user.sessionId || '', { module: 'events', subType: 'decide' }).catch(() => null);
    return res.json({ ok: true, message: `Event ${req.body.decision} saved`, data: out });
  } catch (err) { return handleErr(res, next, err); }
}));

router.post('/:id/retry-apply', validate(S['POST /:id/retry-apply']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const event = await store.findEventByIdOrTrackId(req.params.id);
    if (!event) return res.status(404).json({ error: 'Event not found' });
    if (!(await access.isDeciderForEvent(req.user, event, req.scope))) return res.status(404).json({ error: 'Event not found' });
    const out = await applySvc.applyDepartments(event, event.apply?.deptCodes || [], req.user);
    return res.json({ ok: true, message: 'Apply retried', data: out });
  } catch (err) { return handleErr(res, next, err); }
}));

// ── Slots: candidates, update, refuse ──
router.get('/:id/slots/:slotId/candidates', validate(S['GET /:id/slots/:slotId/candidates']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const event = await store.findEventByIdOrTrackId(req.params.id);
    if (!event) return res.status(404).json({ error: 'Event not found' });
    if (!(await access.isDeciderForEvent(req.user, event, req.scope))) return res.status(404).json({ error: 'Event not found' });
    const slot = await M.CampusEventSlot.findOne({ _id: req.params.slotId, eventTrackId: event.trackId }).lean();
    if (!slot) return res.status(404).json({ error: 'Slot not found' });
    const candidates = await slotsSvc.candidatesForSlot(slot);
    return res.json({ ok: true, message: 'OK', data: candidates });
  } catch (err) { return handleErr(res, next, err); }
}));

router.put('/:id/slots/:slotId', validate(S['PUT /:id/slots/:slotId']), scopeMiddleware, controllerAuth, requireCan('decideEvents'), asyncHandler(async (req, res, next) => {
  try {
    const event = await store.findEventByIdOrTrackId(req.params.id);
    if (!event) return res.status(404).json({ error: 'Event not found' });
    if (!(await access.isDeciderForEvent(req.user, event, req.scope))) return res.status(404).json({ error: 'Event not found' });
    const hodDepts = (req.scope?.deptCodes || []).map(c => String(c).toUpperCase());
    const conflicts = await slotsSvc.verifyAndSaveSlotChoices(event, [{
      slotId: req.params.slotId,
      action: req.body.action,
      substituteTrackId: req.body.substituteTrackId
    }], hodDepts, req.user.isPrincipal);
    if (conflicts.length) return res.status(409).json({ error: 'Substitute is no longer free', details: { conflicts } });
    const slot = await M.CampusEventSlot.findById(req.params.slotId).lean();
    return res.json({ ok: true, message: 'Slot updated', data: slot });
  } catch (err) { return handleErr(res, next, err); }
}));

router.post('/:id/slots/:slotId/refuse', validate(S['POST /:id/slots/:slotId/refuse']), asyncHandler(async (req, res, next) => {
  try {
    const event = await store.findEventByIdOrTrackId(req.params.id);
    if (!event) return res.status(404).json({ error: 'Event not found' });
    const slot = await slotsSvc.refuseSlot(event, req.params.slotId, req.body.reason, req.user);
    return res.json({ ok: true, message: 'Refusal noted. The class remains assigned until the HOD picks someone else.', data: slot });
  } catch (err) { return handleErr(res, next, err); }
}));

// ── Check-in (Phase 4) ──
router.get('/:id/checkin/roster', validate(S['GET /:id/checkin/roster']), asyncHandler(async (req, res, next) => {
  try {
    const data = await checkinSvc.getCheckinRoster(req.params.id, req.query.blockKey, req.query.date, req.user);
    return res.json({ ok: true, message: 'OK', data });
  } catch (err) { return handleErr(res, next, err); }
}));

router.get('/:id/checkin/qr', validate(S['GET /:id/checkin/qr']), asyncHandler(async (req, res, next) => {
  try {
    const data = await checkinSvc.generateCheckinQr(req.params.id, { blockKey: req.query.blockKey, date: req.query.date }, req.user);
    return res.json({ ok: true, message: 'OK', data });
  } catch (err) { return handleErr(res, next, err); }
}));

router.post('/:id/checkin', eventCheckinLimiter, validate(S['POST /:id/checkin']), asyncHandler(async (req, res, next) => {
  try {
    const data = await checkinSvc.markCheckin(req.params.id, req.body, req.user);
    await logAction(req.user.trackId, req.user.fullName || '', req.user.role, 'Event Check-in', `${req.params.id} ${req.body.studentTrackId} -> ${req.body.state}`, 'data', 'info', req.ip, req.user.sessionId || '', { module: 'events', subType: 'checkin' }).catch(() => null);
    return res.json({ ok: true, message: 'Check-in saved', data });
  } catch (err) { return handleErr(res, next, err); }
}));

// ── Registration form (Phase 5) ──
router.put('/:id/form', validate(S['PUT /:id/form']), asyncHandler(async (req, res, next) => {
  try {
    const event = await regSvc.saveForm(req.params.id, req.body, req.user);
    return res.json({ ok: true, message: 'Registration form saved', data: event });
  } catch (err) { return handleErr(res, next, err); }
}));

router.post('/:id/register', eventRegisterLimiter, validate(S['POST /:id/register']), asyncHandler(async (req, res, next) => {
  try {
    const data = await regSvc.registerStudent(req.params.id, req.body, req.user);
    return res.status(201).json({ ok: true, message: data.registration.status === 'confirmed' ? 'Registered' : 'Added to waiting list', data });
  } catch (err) { return handleErr(res, next, err); }
}));

router.delete('/:id/register', validate(S['DELETE /:id/register']), asyncHandler(async (req, res, next) => {
  try {
    const data = await regSvc.cancelRegistration(req.params.id, req.user);
    return res.json({ ok: true, message: 'Registration cancelled', data });
  } catch (err) { return handleErr(res, next, err); }
}));

router.get('/:id/registrations', validate(S['GET /:id/registrations']), asyncHandler(async (req, res, next) => {
  try {
    const data = await regSvc.listRegistrations(req.params.id, req.user, { format: req.query.format || 'json' });
    if (req.query.format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="event-${req.params.id}-registrations.csv"`);
      return res.send(data.csv);
    }
    return res.json({ ok: true, message: 'OK', data });
  } catch (err) { return handleErr(res, next, err); }
}));

// ── Post-event: copy, outcomes, report (Phase 6) ──
router.post('/:id/copy', validate(S['POST /:id/copy']), asyncHandler(async (req, res, next) => {
  try {
    const event = await store.copyEvent(req.params.id, req.body, req.user);
    return res.status(201).json({ ok: true, message: 'Event copied', data: event });
  } catch (err) { return handleErr(res, next, err); }
}));

router.post('/:id/outcomes', validate(S['POST /:id/outcomes']), asyncHandler(async (req, res, next) => {
  try {
    const event = await lifeSvc.recordOutcome(req.params.id, req.body, req.user);
    return res.json({ ok: true, message: 'Outcome recorded', data: event });
  } catch (err) { return handleErr(res, next, err); }
}));

router.get('/:id/report', validate(S['GET /:id/report']), asyncHandler(async (req, res, next) => {
  try {
    const report = await lifeSvc.getEventReport(req.params.id, req.user);
    return res.json({ ok: true, message: 'OK', data: report });
  } catch (err) { return handleErr(res, next, err); }
}));

module.exports = router;
