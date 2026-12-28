'use strict';

/**
 * routes/boardMaterials.routes.js
 * Smart Board Classroom Session Materials & Live Cast API:
 * - Teacher's classes for any week (incl. substitute slots), back-to-back periods merged, with board online status
 * - Per-class plan: topic and private notes, for the class's teacher and its substitute only
 * - Reusable Teacher Subject Material Library (SHA-256 deduplicated)
 * - Secure multipart upload (PDF, PPT/PPTX, MKV/MP4/WEBM, JPG/PNG/WEBP) + magic-byte checks
 * - Safe external link attachment (YouTube/Vimeo/Drive/Web with SSRF & XSS protection)
 * - Live WebSocket cast start / wireless remote control / stop bound to room & slot ownership
 * - HTTP 206 Partial Content Range streaming with short-lived HMAC stream tokens
 */

const express = require('express');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const mongoose = require('mongoose');
const router = express.Router();

const M = require('../models');
const asyncHandler = require('../utils/asyncHandler');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const { getTodayIST } = require('../middleware/scope');
const { logAction } = require('../utils/logAction');
const { fileUploadLimiter, fileStreamLimiter, boardPairCodeLimiter, slotPlanLimiter } = require('../utils/rateLimiters');
const { getSetting } = require('../utils/settingsCache');
const { nowParts } = require('../utils/institutionTime');
const TaLogic = require('../public/js/shared/taLogic.shared');
const S = require('../validation/boardMaterials.schema');
const boardCast = require('../services/boardCast.service');
const boardSocket = require('../services/board.socket');
const boardFiles = require('../services/boardMaterials.service');
const ttAccess = require('../services/ttAccess');
const { getTeacherIdentity, resolveTeacherRange, resolveTeacherCurrentSlotAndRoom } = require('../utils/teacherSchedule');
const { hasCollegeAuthority, hasDeptAuthority } = require('../utils/deptAuthority');
const { pipeSafe } = require('../utils/pipeSafe');
const { uploadGate } = require('../utils/uploadGate');
const { findRoomByName, cleanRoomStr } = require('../utils/sessionRoomResolver');
const materialUpload = require('../services/materialUpload.service');

const SLOT_REF_RE = /^tt:(\d{4}-\d{2}-\d{2}):([A-Za-z0-9_-]{1,64}):(\d{1,2})$/;

function makeSlotRef(date, classId, periodNumber) {
  return `tt:${date}:${classId}:${periodNumber}`;
}

function parseSlotRef(raw) {
  const m = SLOT_REF_RE.exec(String(raw || '').trim());
  if (!m) return null;
  return { date: m[1], classId: m[2], periodNumber: parseInt(m[3], 10) };
}

function isValidSlotRefOrId(val) {
  const s = String(val || '').trim();
  return mongoose.isValidObjectId(s) || SLOT_REF_RE.test(s);
}

function mapSlotType(slot) {
  if (!slot) return 'theory';
  if (slot.isLab || String(slot.type || '').toLowerCase() === 'lab') return 'lab';
  const t = String(slot.type || '').toLowerCase();
  if (['theory', 'lab', 'library', 'sports', 'training', 'seminar', 'exam'].includes(t)) return t;
  return 'theory';
}

async function resolveOrCreateSession(user, rawRef) {
  const ref = String(rawRef || '').trim();
  if (!ref) return null;
  if (mongoose.isValidObjectId(ref)) {
    return M.ClassSession.findById(ref).lean();
  }
  const parsed = parseSlotRef(ref);
  if (!parsed) return null;

  const existing = await M.ClassSession.findOne({
    date: parsed.date,
    classId: parsed.classId,
    periodNumber: parsed.periodNumber
  }).lean();
  if (existing) return existing;

  const idn = await getTeacherIdentity(user, null).catch(() => null);
  let matchedSlot = null;
  if (idn) {
    const days = await resolveTeacherRange(idn, parsed.date, parsed.date).catch(() => []);
    for (const day of (days || [])) {
      for (const s of (day.slots || [])) {
        if (String(s.classId) === parsed.classId && Number(s.periodNumber) === parsed.periodNumber) {
          matchedSlot = s;
          break;
        }
      }
      if (matchedSlot) break;
    }
  }
  if (!matchedSlot) return null;
  // Never create a "scheduled" session for a class that is not held: attendance could then be marked on it
  if (['cancelled', 'holiday'].includes(matchedSlot.status)) return null;

  let classDoc = null;
  if (mongoose.isValidObjectId(parsed.classId)) {
    classDoc = await M.Class.findById(parsed.classId).select('name deptCode year section').lean().catch(() => null);
  }
  const tid = String(user.trackId || idn?.trackId || '').trim();
  const tName = String(user.fullName || user.name || idn?.fullName || tid).trim();
  const isSub = matchedSlot.role === 'substitute';
  const doc = await M.ClassSession.findOneAndUpdate(
    { date: parsed.date, classId: parsed.classId, periodNumber: parsed.periodNumber },
    {
      $setOnInsert: {
        date: parsed.date,
        classId: parsed.classId,
        className: matchedSlot.className || classDoc?.name || '',
        deptCode: String(classDoc?.deptCode || matchedSlot.deptCode || user.deptCode || 'GEN').toUpperCase(),
        year: classDoc?.year || 1,
        section: classDoc?.section || 'A',
        periodNumber: parsed.periodNumber,
        span: Math.max(1, Number(matchedSlot.span) || 1),
        start: matchedSlot.start || '08:30',
        end: matchedSlot.end || '09:15',
        slotType: mapSlotType(matchedSlot),
        subjectId: matchedSlot.subjectId ? String(matchedSlot.subjectId) : null,
        subjectName: matchedSlot.subjectName || matchedSlot.subject || '',
        room: matchedSlot.room || '',
        roomId: (matchedSlot.roomId && mongoose.isValidObjectId(matchedSlot.roomId)) ? matchedSlot.roomId : null,
        scheduledTeacher: {
          trackId: isSub ? '' : tid,
          name: isSub ? (matchedSlot.originalTeacher || '') : tName
        },
        actualTeacher: {
          trackId: isSub ? tid : null,
          name: isSub ? tName : null
        },
        source: isSub ? 'substitution' : 'timetable',
        status: 'scheduled',
        slotKey: matchedSlot.key || `${parsed.date}_${parsed.periodNumber}`
      }
    },
    { returnDocument: 'after', upsert: true }
  ).lean();
  return doc;
}

async function resolveOrCreateSessions(user, refs) {
  const unique = [...new Set((Array.isArray(refs) ? refs : []).map(r => String(r || '').trim()).filter(isValidSlotRefOrId))].slice(0, 25);
  const out = [];
  for (const r of unique) {
    const sess = await resolveOrCreateSession(user, r);
    if (sess) out.push(sess);
  }
  return out;
}

const ALLOWED_EXT_KIND = {
  '.pdf':  { kind: 'pdf',   mime: 'application/pdf' },
  '.ppt':  { kind: 'ppt',   mime: 'application/vnd.ms-powerpoint' },
  '.pptx': { kind: 'ppt',   mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
  '.mkv':  { kind: 'video', mime: 'video/x-matroska' },
  '.mp4':  { kind: 'video', mime: 'video/mp4' },
  '.webm': { kind: 'video', mime: 'video/webm' },
  '.jpg':  { kind: 'image', mime: 'image/jpeg' },
  '.jpeg': { kind: 'image', mime: 'image/jpeg' },
  '.png':  { kind: 'image', mime: 'image/png' },
  '.webp': { kind: 'image', mime: 'image/webp' }
};

function verifyMagicHeaderBuffer(buf, ext) {
  try {
    if (!Buffer.isBuffer(buf) || buf.length < 4) return false;
    const head = buf.subarray(0, 16);

    if (ext === '.pdf') return head.subarray(0, 4).toString('ascii') === '%PDF';
    if (ext === '.pptx') return head[0] === 0x50 && head[1] === 0x4B; // PK zip
    if (ext === '.ppt') return head[0] === 0xD0 && head[1] === 0xCF && head[2] === 0x11 && head[3] === 0xE0; // OLE2
    if (ext === '.png') return head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4E && head[3] === 0x47;
    if (ext === '.jpg' || ext === '.jpeg') return head[0] === 0xFF && head[1] === 0xD8 && head[2] === 0xFF;
    if (ext === '.webp') return head.length >= 12 && head.subarray(0, 4).toString('ascii') === 'RIFF' && head.subarray(8, 12).toString('ascii') === 'WEBP';
    if (ext === '.mkv' || ext === '.webm') return head[0] === 0x1A && head[1] === 0x45 && head[2] === 0xDF && head[3] === 0xA3; // EBML
    if (ext === '.mp4') return head.length >= 8 && head.subarray(4, 8).toString('ascii') === 'ftyp';
    return false;
  } catch (_) {
    return false;
  }
}

function teacherOnly(req, res, next) {
  if (!req.user || req.user.role === 'student') {
    return res.status(403).json({ error: 'Faculty or administrative access required' });
  }
  return next();
}

/** Sudo Admin, Principal, or the HOD of the department the material belongs to. */
async function canManageMaterial(user, material) {
  if (hasCollegeAuthority(user)) return true;
  const owner = await M.Teacher.findOne({ trackId: material.ownerTeacherTrackId }).select('deptId deptCode department').lean();
  return hasDeptAuthority(user, owner || { deptCode: material.deptCode });
}

const isOwnMaterial = (user, material) => {
  const tid = String((user && user.trackId) || '').trim();
  return Boolean(tid && material.ownerTeacherTrackId === tid);
};

function canControlSession(user, session) {
  if (!user || !session) return false;
  const tid = String(user.trackId || '').trim().toUpperCase();
  if (!tid) return false;
  const schedTid = String(session.scheduledTeacher?.trackId || '').trim().toUpperCase();
  const actTid = String(session.actualTeacher?.trackId || '').trim().toUpperCase();
  return tid === schedTid || tid === actTid;
}

async function canControlSessionAsync(user, session) {
  if (canControlSession(user, session)) return true;
  if (session && await hasDeptAuthority(user, { deptCode: session.deptCode })) return true;
  if (!user || !session || !session.date || !session.classId || !session.periodNumber) return false;
  try {
    const idn = await getTeacherIdentity(user, null);
    if (!idn) return false;
    const days = await resolveTeacherRange(idn, session.date, session.date);
    for (const d of (days || [])) {
      for (const s of (d.slots || [])) {
        if (String(s.classId) === String(session.classId) && Number(s.periodNumber) === Number(session.periodNumber)) {
          return true;
        }
      }
    }
  } catch (_) {}
  return false;
}

/** The teacher's own classes on a date, back-to-back periods of one class merged (same rule as Take Attendance). */
async function ownBlocksOn(user, date) {
  const idn = await getTeacherIdentity(user, null);
  if (!idn) return [];
  const days = await resolveTeacherRange(idn, date, date);
  return TaLogic.mergeBlocks((days[0] && days[0].slots) || []);
}

function findBlock(blocks, classId, periodNumber) {
  return blocks.find(b => b.classId === String(classId) && b.periodNumbers.includes(Number(periodNumber))) || null;
}

/** Named on the session as its teacher or substitute. Unlike canControlSession, no role gets past this. */
function isNamedTeacher(user, session) {
  const tid = String((user && user.trackId) || '').trim().toUpperCase();
  return Boolean(tid && session && [session.scheduledTeacher, session.actualTeacher]
    .some(t => String((t && t.trackId) || '').trim().toUpperCase() === tid));
}

/** Topic and notes lock together with the attendance of the class: same rule, same settings. */
async function planLockChecker() {
  const [att, now] = await Promise.all([getSetting('attendance'), nowParts()]);
  const a = att || {};
  const policy = {
    lockHours: a.autoLockAttendanceHours !== undefined ? Number(a.autoLockAttendanceHours) : 24,
    backdateDays: a.maxAttendanceBackdateDays !== undefined ? Number(a.maxAttendanceBackdateDays) : 3,
    editAllowed: a.allowAttendanceEdit !== false
  };
  const nowMin = TaLogic.toMin(now.hhmm);
  return (block, date) => ['lk', 'old'].includes(
    // who takes the class does not matter here, only its date and whether attendance is saved
    TaLogic.blockState({ ...block, status: 'scheduled' }, { date, today: now.dateStr, nowMin, nowMs: Date.now(), policy }).kind
  );
}

function escapeRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function addDaysIST(ymd, days) {
  const d = new Date(ymd + 'T00:00:00.000Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The cast on a board belongs to this class: same session, or another period of the same block. */
function isCastOfSession(cast, session) {
  return String(cast.sessionId) === String(session._id) || (cast.date === session.date &&
    cast.classId === String(session.classId) && (cast.periodNumbers || []).includes(Number(session.periodNumber)));
}

/** Only the class that is casting, who started it, or its department may change what the board shows. */
async function canChangeCast(user, cast, session) {
  return isCastOfSession(cast, session) || cast.castByTrackId === String(user.trackId || '').trim() || hasDeptAuthority(user, { deptCode: cast.deptCode });
}

/** Where the class shows its file now, or else its room: the name of the board and what runs on it. */
async function boardOf(session) {
  const own = boardCast.castOfClass({ date: session.date, classId: session.classId, periodNumbers: [Number(session.periodNumber)] });
  const roomKey = own ? own.roomKey : await boardFiles.roomKeyOf(session);
  return { roomKey, running: boardCast.getRoomCastState(roomKey) };
}

/** Choose the file that opens by itself when the class starts. There is one per class, so it takes the others off. */
async function setAutoFile(user, link) {
  const { date, classId, periodNumber } = link;
  const block = findBlock(await ownBlocksOn(user, date).catch(() => []), classId, periodNumber);
  const periods = block ? block.periodNumbers : [periodNumber];
  await M.SlotMaterialLink.updateMany({ date, classId, periodNumber: { $in: periods }, _id: { $ne: link._id } }, { $set: { autoDisplay: false } });
  await M.SlotMaterialLink.updateOne({ _id: link._id }, { $set: { autoDisplay: true, autoDoneAt: null } });
}

/** Attach a material to those of the classes that the user takes. Gives how many that were. */
async function attachTo(user, refs, material, { visibility, subjectCode = '', autoDisplay = false }) {
  const isAuto = autoDisplay && !boardFiles.castProblem(material);
  const attached = [];
  for (const sess of await resolveOrCreateSessions(user, refs)) {
    if (!(await canControlSessionAsync(user, sess))) continue;
    const link = await M.SlotMaterialLink.findOneAndUpdate(
      { sessionId: sess._id, materialId: material._id },
      {
        $setOnInsert: {
          sessionId: sess._id,
          date: sess.date,
          periodNumber: sess.periodNumber,
          classId: sess.classId,
          className: sess.className || '',
          room: sess.room || '',
          subjectCode: sess.subjectCode || subjectCode,
          subjectName: sess.subjectName || '',
          materialId: material._id,
          visibility,
          attachedByTrackId: String(user.trackId || '').trim()
        }
      },
      { upsert: true, returnDocument: 'after' }
    ).lean();
    if (isAuto) await setAutoFile(user, link);
    attached.push(sess._id);
  }
  if (attached.length) await boardFiles.filesChanged(attached);
  return attached.length;
}

/** The board belongs to a class from its start to its end. Why it cannot be used now, or '' when it can. */
function boardTimeProblem(session, block, now) {
  if (session.date !== now.dateStr) return 'You can only cast to the board on the day of the class';
  const start = (block && block.start) || session.start;
  const end = TaLogic.toMin((block && block.end) || session.end);
  const at = TaLogic.toMin(now.hhmm);
  if (at < TaLogic.toMin(start)) return `Casting opens at ${TaLogic.fmt12(start)}, when the class starts`;
  if (at >= end) return 'This class is over';
  return '';
}

/** The teacher's own class, but a substitute takes it. */
function isCoveredBlock(block) {
  return Boolean(block) && block.status === 'substituted' && block.role === 'owner';
}

const upload = multer({
  // Files go straight to MongoDB while they arrive, so big videos do not fill the server memory
  storage: materialUpload.gridFsStorage((req, file) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const type = ALLOWED_EXT_KIND[ext];
    return {
      storedFilename: 'mat_' + Date.now() + '_' + crypto.randomBytes(6).toString('hex') + ext,
      metadata: {
        ownerTeacherTrackId: String(req.user.trackId || '').trim(),
        originalFilename: String(file.originalname || '').slice(0, 240),
        mimeType: type.mime,
        kind: type.kind
      },
      isAllowedHead: (head) => verifyMagicHeaderBuffer(head, ext)
    };
  }),
  limits: (req) => ({ fileSize: Math.min(materialUpload.MAX_FILE_BYTES, req._materialBytesLeft) }),
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXT_KIND[ext]) {
      return cb(Object.assign(new Error(ext === '.doc' || ext === '.docx'
        ? 'Boards cannot show Word files. Save it as PDF and upload that.'
        : 'Unsupported file type. Allowed: PDF, PPT, PPTX, MKV, MP4, WEBM, JPG, PNG, WEBP'), { expose: true }));
    }
    return cb(null, true);
  }
});

// GET /api/board-materials/slots — The teacher's scheduled + substitute classes (?from=YYYY-MM-DD, default today, for
// N days) with their plan, attached materials & board status. Back-to-back periods of one class are one row.
router.get('/slots', authMiddleware, teacherOnly, validate(S['GET /slots']), asyncHandler(async (req, res) => {
  const days = Number(req.query.days) || 7;
  const today = getTodayIST();
  const from = sanitizeToString(req.query.from, '') || today;
  const endDate = addDaysIST(from, days - 1);
  const tid = String(req.user.trackId || '').trim();

  // Pull both materialized ClassSession docs AND live resolved timetable slots (matching Take Attendance)
  const [sessions, idn, isLocked, now] = await Promise.all([
    M.ClassSession.find({
      date: { $gte: from, $lte: endDate },
      status: { $nin: ['cancelled', 'holiday'] },
      $or: [
        { 'scheduledTeacher.trackId': tid },
        { 'actualTeacher.trackId': tid }
      ]
    })
      .select('_id date periodNumber span start end classId className deptCode room subjectId subjectName scheduledTeacher actualTeacher status source attendance.savedAt')
      .sort({ date: 1, periodNumber: 1 })
      .lean(),
    getTeacherIdentity(req.user, null).catch(() => null),
    planLockChecker(),
    nowParts()
  ]);

  const ttDays = idn
    ? await resolveTeacherRange(idn, from, endDate).catch(() => [])
    : [];

  const sessionsByKey = new Map();
  for (const s of sessions) {
    sessionsByKey.set(`${s.date}|${String(s.classId)}|${Number(s.periodNumber)}`, s);
  }

  const slotsByDate = new Map(); // date -> slots to merge into blocks
  const slotByPeriod = new Map(); // date|classId|every period it covers -> slot
  const addSlot = (slot) => {
    if (!slotsByDate.has(slot.date)) slotsByDate.set(slot.date, []);
    slotsByDate.get(slot.date).push(slot);
    slot.periods.forEach(p => slotByPeriod.set(`${slot.date}|${slot.classId}|${p}`, slot));
  };

  // 1) Add all active slots from live timetable resolver (includes upcoming days & unmaterialized slots)
  for (const d of (ttDays || [])) {
    if (d.isHoliday) continue;
    for (const s of (d.slots || [])) {
      if (!s || s.status === 'cancelled' || s.status === 'holiday') continue;
      const classId = String(s.classId || '');
      const periodNumber = Number(s.periodNumber);
      if (!classId || !Number.isFinite(periodNumber)) continue;
      const existing = sessionsByKey.get(`${s.date}|${classId}|${periodNumber}`);
      const realSessionId = (s.sessionId && mongoose.isValidObjectId(s.sessionId))
        ? String(s.sessionId)
        : (existing ? String(existing._id) : null);

      addSlot({
        ...s,
        classId,
        periodNumber,
        periods: Array.isArray(s.periods) && s.periods.length ? s.periods.map(Number) : [periodNumber],
        sessionId: realSessionId || makeSlotRef(s.date, classId, periodNumber),
        sessionIds: realSessionId ? [realSessionId] : [],
        role: (s.role === 'substitute' || Boolean(existing?.actualTeacher?.trackId && existing.actualTeacher.trackId === tid && existing.scheduledTeacher?.trackId !== tid)) ? 'substitute' : 'owner',
        extra: false
      });
    }
  }

  // 2) ClassSession docs: the day-start job writes one per period, so the later periods of a double or a lab belong
  //    to the slot above. What is left are classes outside the weekly timetable (e.g. extra classes).
  for (const s of sessions) {
    const classId = String(s.classId);
    const periodNumber = Number(s.periodNumber);
    const slot = slotByPeriod.get(`${s.date}|${classId}|${periodNumber}`);
    if (slot) {
      if (!slot.sessionIds.includes(String(s._id))) slot.sessionIds.push(String(s._id));
      continue;
    }
    addSlot({
      date: s.date,
      classId,
      className: s.className || '',
      deptCode: s.deptCode || '',
      periodNumber,
      periods: [periodNumber],
      start: s.start || '',
      end: s.end || '',
      room: s.room || '',
      subjectId: s.subjectId || '',
      subjectName: s.subjectName || '',
      status: 'scheduled',
      role: (s.actualTeacher?.trackId && s.actualTeacher.trackId === tid && s.scheduledTeacher?.trackId !== tid) ? 'substitute' : 'owner',
      attendance: s.attendance?.savedAt ? { marked: true, markedAt: s.attendance.savedAt } : { marked: false },
      sessionId: String(s._id),
      sessionIds: [String(s._id)],
      extra: s.source === 'extra'
    });
  }

  const blocks = [];
  for (const [date, slots] of slotsByDate) {
    for (const b of TaLogic.mergeBlocks(slots)) {
      blocks.push({ ...b, date, sessionIds: b.slots.flatMap(x => x.sessionIds) });
    }
  }

  const sessionIds = [...new Set(blocks.flatMap(b => b.sessionIds))].filter(id => mongoose.isValidObjectId(id));
  const [links, plans] = sessionIds.length
    ? await Promise.all([
        M.SlotMaterialLink.find({ sessionId: { $in: sessionIds } })
          .sort({ order: 1, attachedAt: 1 })
          .populate('materialId')
          .lean(),
        M.SlotPlan.find({ sessionId: { $in: sessionIds } }).lean()
      ])
    : [[], []];

  const linksBySession = {};
  for (const l of links) {
    if (!l.materialId) continue;
    const key = String(l.sessionId);
    if (!linksBySession[key]) linksBySession[key] = [];
    linksBySession[key].push({
      linkId: String(l._id),
      order: l.order || 0,
      visibility: l.visibility || 'board_only',
      autoDisplay: l.autoDisplay === true,
      autoDone: Boolean(l.autoDoneAt),
      material: {
        id: String(l.materialId._id),
        trackId: l.materialId.trackId,
        title: l.materialId.title,
        kind: l.materialId.kind,
        originalFilename: l.materialId.originalFilename,
        sizeBytes: l.materialId.sizeBytes,
        externalUrl: l.materialId.externalUrl,
        embedUrl: l.materialId.embedUrl,
        embeddable: l.materialId.embeddable !== false,
        processingStatus: l.materialId.processingStatus || 'ready',
        processingNote: l.materialId.processingNote || ''
      }
    });
  }
  const planBySession = new Map(plans.map(p => [String(p.sessionId), p]));

  const onlineRooms = new Set([...boardSocket.getOnlineBoardRoomNames()].map(cleanRoomStr));
  const nowMin = TaLogic.toMin(now.hhmm);

  const result = blocks
    .sort((a, b) => a.date.localeCompare(b.date) || (a.first - b.first))
    .map(b => {
      const root = b.slots[0];
      const plan = b.sessionIds.map(id => planBySession.get(id)).find(Boolean) || null;

      return {
        sessionId: String(root.sessionId),
        date: b.date,
        periodNumber: b.first,
        periodNumbers: b.periodNumbers,
        span: b.periodNumbers.length,
        start: b.start || '',
        end: b.end || '',
        classId: b.classId,
        className: b.className,
        deptCode: root.deptCode || '',
        room: b.room,
        subjectId: b.subjectId ? String(b.subjectId) : '',
        subjectCode: root.subjectCode || '',
        subjectName: b.subject,
        status: b.status,
        role: b.role,
        isSubstitute: b.role === 'substitute',
        originalTeacher: b.originalTeacher,
        substituteTeacher: b.substituteTeacher,
        attendance: b.attendance,
        extra: b.slots.every(x => x.extra),
        isNow: b.date === today && nowMin >= TaLogic.toMin(b.start) && nowMin < TaLogic.toMin(b.end),
        boardOnline: [b.room, root.roomId].some(r => r && onlineRooms.has(cleanRoomStr(r))),
        activeCast: boardCast.withVideoTime(boardCast.castOfClass(b)),
        plan: { topic: plan?.topic || '', notes: plan?.notes || '', updatedAt: plan?.updatedAt || null },
        planLocked: isLocked(b, b.date),
        materials: b.sessionIds.flatMap(id => linksBySession[id] || [])
      };
    });

  return res.json({ ok: true, today, from, serverTime: new Date().toISOString(), count: result.length, slots: result });
}));

// PUT /api/board-materials/plan — Save the topic and private notes of one class
router.put('/plan', authMiddleware, teacherOnly, slotPlanLimiter, validate(S['PUT /plan']), asyncHandler(async (req, res) => {
  const ref = String(req.body.sessionId);
  let at = parseSlotRef(ref);
  let session = null;
  if (!at) {
    session = await M.ClassSession.findById(ref).lean();
    if (!session) return res.status(404).json({ error: 'Class session not found' });
    at = { date: session.date, classId: String(session.classId), periodNumber: Number(session.periodNumber) };
  }

  // Notes are private: only the teacher of this class, or its substitute. Admins and HoDs are refused as well.
  const block = findBlock(await ownBlocksOn(req.user, at.date), at.classId, at.periodNumber);
  if (!block && !isNamedTeacher(req.user, session)) {
    return res.status(403).json({ error: 'Only the teacher of this class, or its substitute, can edit its plan.' });
  }
  const held = block || {
    start: session.start, end: session.end, role: 'owner', status: session.status,
    attendance: session.attendance?.savedAt ? { marked: true, markedAt: session.attendance.savedAt } : { marked: false }
  };
  if (['cancelled', 'holiday'].includes(held.status)) {
    return res.status(409).json({ error: 'This class is not held, so it has no plan.' });
  }
  if ((await planLockChecker())(held, at.date)) {
    return res.status(403).json({ error: 'Topic and notes are locked, because attendance for this class is locked.', planLocked: true });
  }

  const target = block ? await resolveOrCreateSession(req.user, makeSlotRef(at.date, block.classId, block.first)) : session;
  if (!target) return res.status(404).json({ error: 'Class session not found' });

  // Only the fields that were sent are saved, so an open second tab cannot overwrite the other one
  const before = await M.SlotPlan.findOne({ sessionId: target._id }).lean();
  const changed = ['topic', 'notes'].filter(k => req.body[k] !== undefined && req.body[k] !== (before?.[k] || ''));
  let plan = before;
  if (changed.length) {
    plan = await M.SlotPlan.findOneAndUpdate(
      { sessionId: target._id },
      {
        $set: { ...Object.fromEntries(changed.map(k => [k, req.body[k]])), updatedByTrackId: String(req.user.trackId || '').trim() },
        $setOnInsert: { date: target.date, periodNumber: target.periodNumber, classId: String(target.classId) }
      },
      { returnDocument: 'after', upsert: true, runValidators: true }
    ).lean();
    // What was written stays private: the log only says which field changed
    await logAction({
      req,
      action: 'SLOT_PLAN_SAVE',
      details: `Saved class plan (${changed.join(', ')}) for ${target.className || target.classId}, period ${target.periodNumber}, ${target.date}`,
      category: 'data',
      severity: 'info',
      module: 'teacher'
    });
  }

  return res.json({
    ok: true,
    message: 'Plan saved.',
    data: { sessionId: String(target._id), topic: plan?.topic || '', notes: plan?.notes || '', updatedAt: plan?.updatedAt || null }
  });
}));

// GET /api/board-materials/library — Reusable teacher material library
router.get('/library', authMiddleware, teacherOnly, validate(S['GET /library']), asyncHandler(async (req, res) => {
  const tid = String(req.user.trackId || '').trim();
  const kind = sanitizeToString(req.query.kind, '');
  const search = sanitizeToString(req.query.search, '');
  const subjectCode = sanitizeToString(req.query.subjectCode, '').toUpperCase();

  const q = { ownerTeacherTrackId: tid };
  if (kind && kind !== 'all') q.kind = kind;
  if (subjectCode) q.subjectCode = subjectCode;
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    q.$or = [
      { title: rx },
      { originalFilename: rx },
      { subjectCode: rx }
    ];
  }

  const items = await M.SessionMaterial.find(q).sort({ createdAt: -1 }).limit(150).lean();

  return res.json({
    ok: true,
    count: items.length,
    materials: items.map(it => ({
      id: String(it._id),
      trackId: it.trackId,
      title: it.title,
      kind: it.kind,
      subjectCode: it.subjectCode || '',
      originalFilename: it.originalFilename || '',
      sizeBytes: it.sizeBytes || 0,
      externalUrl: it.externalUrl || '',
      embeddable: it.embeddable !== false,
      processingStatus: it.processingStatus || 'ready',
      processingNote: it.processingNote || '',
      createdAt: it.createdAt
    }))
  });
}));

// POST /api/board-materials/upload — Multipart upload + SHA-256 dedup + optional multi-slot attach
router.post('/upload', authMiddleware, teacherOnly, fileUploadLimiter, uploadGate({ perUser: 2, total: 8 }), asyncHandler(async (req, res, next) => {
  req._materialBytesLeft = materialUpload.QUOTA_BYTES - await materialUpload.usedBytes(String(req.user.trackId || '').trim());
  if (req._materialBytesLeft <= 0) {
    return res.status(400).json({ error: 'Your material library is full (2 GB). Delete materials you no longer need.' });
  }
  return next();
}), (req, res, next) => {
  // A stored file that did not become a material (refused form, error, closed connection) is removed again
  res.on('close', () => {
    if (req.file && req.file.gridFsId && !req._materialKept) boardCast.removeMaterialFile(req.file.gridFsId);
  });
  upload.single('file')(req, res, (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE'
        ? (req._materialBytesLeft < materialUpload.MAX_FILE_BYTES
            ? 'This file does not fit in your material library (2 GB). Delete materials you no longer need.'
            : 'File exceeds the 250 MB upload limit.')
        : (err.expose === true ? err.message : 'Upload failed. Please check the file type and size.');
      return res.status(400).json({ error: msg });
    }
    return next();
  });
}, validate(S['POST /upload']), asyncHandler(async (req, res) => {
  if (!req.file || !req.file.gridFsId) return res.status(400).json({ error: 'No file uploaded' });

  const ext = path.extname(req.file.originalname || '').toLowerCase();
  const meta = ALLOWED_EXT_KIND[ext];

  const tid = String(req.user.trackId || '').trim();
  const title = (sanitizeToString(req.body.title, '') || path.basename(req.file.originalname, ext) || 'Session Material').slice(0, 180);
  const subjectCode = sanitizeToString(req.body.subjectCode, '').toUpperCase().slice(0, 64);
  const visibility = req.body.visibility === 'class_students' ? 'class_students' : 'board_only';

  let sessionIds = [];
  if (req.body.sessionIds) {
    try {
      const parsed = typeof req.body.sessionIds === 'string' ? JSON.parse(req.body.sessionIds) : req.body.sessionIds;
      if (Array.isArray(parsed)) sessionIds = parsed.filter(isValidSlotRefOrId).slice(0, 25);
    } catch (_) {}
  } else if (req.body.sessionId && isValidSlotRefOrId(req.body.sessionId)) {
    sessionIds = [req.body.sessionId];
  }

  let deduplicated = false;
  let material = await M.SessionMaterial.findOne({ ownerTeacherTrackId: tid, sha256: req.file.sha256 });

  if (material) {
    deduplicated = true; // the copy that was just stored is removed when the response closes
  } else {
    const needsNorm = (meta.kind === 'ppt') || (meta.kind === 'video' && ext === '.mkv');
    const { nextTrackId } = require('../utils/requestIds');
    material = await M.SessionMaterial.create({
      trackId: await nextTrackId('MAT'),
      ownerTeacherTrackId: tid,
      ownerTeacherName: req.user.fullName || req.user.name || tid,
      deptCode: String(req.user.deptCode || '').toUpperCase(),
      subjectCode,
      title,
      kind: meta.kind,
      originalFilename: String(req.file.originalname || '').slice(0, 240),
      storedFilename: req.file.storedFilename,
      gridFsId: req.file.gridFsId,
      mimeType: meta.mime,
      sizeBytes: req.file.size || 0,
      sha256: req.file.sha256,
      processingStatus: needsNorm ? 'processing' : 'ready',
      processingNote: needsNorm ? 'Preparing optimized Smart Board stream…' : ''
    });
    req._materialKept = true;
    if (needsNorm) boardCast.scheduleMediaNormalization(material, M.SessionMaterial);
  }

  const attachedCount = await attachTo(req.user, sessionIds, material, { visibility, subjectCode, autoDisplay: req.body.autoDisplay === 'true' });

  await logAction({
    req,
    action: 'UPLOAD_BOARD_MATERIAL',
    details: `Uploaded board material "${material.title}" (${material.kind}, ${material.trackId}, ${material.sizeBytes || 0} bytes, attached to ${attachedCount} slot(s)${deduplicated ? ', deduplicated' : ''})`,
    category: 'data',
    severity: 'info',
    module: 'teacher'
  });

  return res.status(201).json({
    ok: true,
    deduplicated,
    attachedCount,
    material: {
      id: String(material._id),
      trackId: material.trackId,
      title: material.title,
      kind: material.kind,
      processingStatus: material.processingStatus
    }
  });
}));

// POST /api/board-materials/link — Add safe external link (YouTube, Drive, Web)
router.post('/link', authMiddleware, teacherOnly, validate(S['POST /link']), asyncHandler(async (req, res) => {
  const parsed = boardCast.parseSafeExternalLink(req.body.url);
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });

  const tid = String(req.user.trackId || '').trim();
  const title = sanitizeToString(req.body.title, '');
  const subjectCode = sanitizeToString(req.body.subjectCode, '').toUpperCase().slice(0, 64);
  const visibility = req.body.visibility === 'class_students' ? 'class_students' : 'board_only';
  const sessionIds = Array.isArray(req.body.sessionIds) ? req.body.sessionIds.filter(isValidSlotRefOrId) : [];

  const { nextTrackId } = require('../utils/requestIds');
  const material = await M.SessionMaterial.create({
    trackId: await nextTrackId('MAT'),
    ownerTeacherTrackId: tid,
    ownerTeacherName: req.user.fullName || req.user.name || tid,
    deptCode: String(req.user.deptCode || '').toUpperCase(),
    subjectCode,
    title,
    kind: 'link',
    externalUrl: parsed.externalUrl,
    embedUrl: parsed.embedUrl,
    embeddable: parsed.embeddable,
    processingStatus: 'ready',
    processingNote: parsed.embeddable ? 'Opens on the board' : 'The board shows a QR code for this link'
  });

  const attachedCount = await attachTo(req.user, sessionIds, material, { visibility, subjectCode, autoDisplay: req.body.autoDisplay });

  return res.status(201).json({
    ok: true,
    attachedCount,
    material: {
      id: String(material._id),
      trackId: material.trackId,
      title: material.title,
      kind: 'link',
      embeddable: material.embeddable
    }
  });
}));

// POST /api/board-materials/attach — Reuse existing library material on one or more scheduled slots
router.post('/attach', authMiddleware, teacherOnly, validate(S['POST /attach']), asyncHandler(async (req, res) => {
  const material = await M.SessionMaterial.findById(req.body.materialId).lean();
  if (!material) return res.status(404).json({ error: 'Material not found' });
  if (!isOwnMaterial(req.user, material) && !(await canManageMaterial(req.user, material))) {
    return res.status(403).json({ error: 'You can only attach your own library materials' });
  }

  const attachedCount = await attachTo(req.user, req.body.sessionIds, material, {
    visibility: req.body.visibility === 'class_students' ? 'class_students' : 'board_only',
    subjectCode: material.subjectCode,
    autoDisplay: req.body.autoDisplay
  });
  if (attachedCount === 0) {
    return res.status(403).json({ error: 'You are not assigned to the selected classroom session.' });
  }

  return res.json({ ok: true, attachedCount });
}));

/** Who attached it, or the HOD of the class it is attached to. */
async function canChangeLink(user, link) {
  if (link.attachedByTrackId === String(user.trackId || '').trim()) return true;
  if (hasCollegeAuthority(user)) return true;
  const session = await M.ClassSession.findById(link.sessionId).select('deptCode').lean();
  return Boolean(session) && hasDeptAuthority(user, { deptCode: session.deptCode });
}

// PATCH /api/board-materials/links/:linkId — Visibility, order, and whether the file opens on the board by itself
router.patch('/links/:linkId', authMiddleware, teacherOnly, validate(S['PATCH /links/:linkId']), asyncHandler(async (req, res) => {
  const link = await M.SlotMaterialLink.findById(req.params.linkId);
  if (!link) return res.status(404).json({ error: 'Attachment not found' });
  if (!(await canChangeLink(req.user, link))) {
    return res.status(403).json({ error: 'Access denied' });
  }
  const { visibility, order, autoDisplay } = req.body;
  const material = autoDisplay ? await M.SessionMaterial.findById(link.materialId).lean() : null;
  const problem = autoDisplay && (material ? boardFiles.castProblem(material) : 'This file was deleted');
  if (problem) return res.status(400).json({ error: problem });
  if (visibility) link.visibility = visibility;
  if (order != null) link.order = order;
  if (autoDisplay === false) link.autoDisplay = false;
  await link.save();
  if (autoDisplay) await setAutoFile(req.user, link);
  if (autoDisplay !== undefined) await boardFiles.filesChanged([link.sessionId]);
  return res.json({ ok: true, link: { id: String(link._id), visibility: link.visibility, order: link.order, autoDisplay: autoDisplay || link.autoDisplay } });
}));

// DELETE /api/board-materials/links/:linkId — Detach material from slot
router.delete('/links/:linkId', authMiddleware, teacherOnly, validate(S['DELETE /links/:linkId']), asyncHandler(async (req, res) => {
  const link = await M.SlotMaterialLink.findById(req.params.linkId);
  if (!link) return res.status(404).json({ error: 'Attachment not found' });
  if (!(await canChangeLink(req.user, link))) {
    return res.status(403).json({ error: 'Access denied' });
  }
  await link.deleteOne();
  await boardFiles.filesChanged([link.sessionId]);
  return res.json({ ok: true });
}));

// DELETE /api/board-materials/library/:materialId — Delete material & physical files
router.delete('/library/:materialId', authMiddleware, teacherOnly, validate(S['DELETE /library/:materialId']), asyncHandler(async (req, res) => {
  const mat = await M.SessionMaterial.findById(req.params.materialId);
  if (!mat) return res.status(404).json({ error: 'Material not found' });
  if (!isOwnMaterial(req.user, mat) && !(await canManageMaterial(req.user, mat))) {
    return res.status(403).json({ error: 'Access denied' });
  }
  boardCast.runningCasts().filter(c => c.materialId === String(mat._id)).forEach(c => boardFiles.takeOffBoard(c.roomKey, c.sessionId));
  // The recycle bin can bring the material back with its classes, so the file stays until that time is over
  const [links, owner] = await Promise.all([
    M.SlotMaterialLink.find({ materialId: mat._id }).lean(),
    M.Teacher.findOne({ trackId: mat.ownerTeacherTrackId }).select('deptId').lean()
  ]);
  await M.UndoLog.create({
    collectionName: 'sessionmaterials',
    label: `Class material: ${mat.title}`.slice(0, 120),
    snapshot: { ...mat.toObject(), deptId: (owner && owner.deptId) || null, links },
    deletedBy: req.user.fullName || req.user.name || req.user.trackId || 'teacher'
  });
  await materialUpload.markFilesDeleted(mat);
  await M.SlotMaterialLink.deleteMany({ materialId: mat._id });
  await mat.deleteOne();
  await boardFiles.filesChanged(links.map(l => l.sessionId));
  await logAction({
    req,
    action: 'DELETE_BOARD_MATERIAL',
    details: `Deleted class material "${mat.title}" (${mat.kind}, ${mat.trackId}) of ${mat.ownerTeacherName || mat.ownerTeacherTrackId}, attached to ${links.length} class(es)`,
    category: 'data',
    severity: isOwnMaterial(req.user, mat) ? 'info' : 'warning',
    module: 'teacher'
  });
  return res.json({ ok: true });
}));

// POST /api/board-materials/cast/start — Push material live to the session's Smart Board
router.post('/cast/start', authMiddleware, teacherOnly, validate(S['POST /cast/start']), asyncHandler(async (req, res) => {
  const [session, material] = await Promise.all([
    resolveOrCreateSession(req.user, req.body.sessionId),
    M.SessionMaterial.findById(req.body.materialId).lean()
  ]);
  if (!session) return res.status(404).json({ error: 'Class session not found' });
  if (!material) return res.status(404).json({ error: 'Material not found' });
  if (!(await canControlSessionAsync(req.user, session))) {
    return res.status(403).json({ error: 'You are not assigned to this classroom session' });
  }
  const tid = String(req.user.trackId || '').trim();
  const isOwner = Boolean(tid && material.ownerTeacherTrackId === tid);
  if (!isOwner && !(await canManageMaterial(req.user, material))) {
    const linked = await M.SlotMaterialLink.exists({ sessionId: session._id, materialId: material._id });
    if (!linked) {
      return res.status(403).json({ error: 'You can only cast materials you own or that are linked to this session' });
    }
  }
  const roomKey = await boardFiles.roomKeyOf(session);
  if (!roomKey) return res.status(400).json({ error: 'This session has no classroom assigned' });
  const problem = boardFiles.castProblem(material);
  if (problem) return res.status(400).json({ error: problem });

  // A double, a lab or back-to-back periods are one cast: the board keeps it until the last of them ends
  const block = findBlock(await ownBlocksOn(req.user, session.date).catch(() => []), session.classId, session.periodNumber);
  if (isCoveredBlock(block)) {
    return res.status(403).json({ error: `This class is taken by ${block.substituteTeacher || 'a substitute'}` });
  }
  const timeProblem = boardTimeProblem(session, block, await nowParts());
  if (timeProblem) return res.status(400).json({ error: timeProblem });

  const running = boardCast.getRoomCastState(roomKey);
  if (running && !(await canChangeCast(req.user, running, session))) {
    return res.status(409).json({ error: 'Another class is casting on this room board' });
  }
  const periodNumbers = block ? block.periodNumbers : [Number(session.periodNumber)];
  const cast = await boardFiles.castStateOf({
    material,
    session,
    roomKey,
    periodNumbers,
    endTime: (block && block.end) || session.end || '',
    page: Number(req.body.page) || 1,
    teacherName: req.user.fullName || req.user.name || req.user.trackId,
    castByTrackId: req.user.trackId || ''
  });
  // The class moved to another room: its file does not stay behind there
  const before = boardCast.castOfClass({ date: session.date, classId: session.classId, periodNumbers });
  if (before && before.roomKey !== roomKey) boardFiles.takeOffBoard(before.roomKey, session._id);
  const { state, delivered } = boardFiles.putOnBoard(roomKey, cast);
  await boardFiles.markAutoDone({ date: session.date, classId: session.classId, periodNumbers }, material._id);

  await logAction({
    req,
    action: 'BOARD_CAST_START',
    details: `Started Smart Board cast on ${roomKey}: "${material.title}" (${material.kind}, delivered to ${delivered} board(s))`,
    category: 'data',
    severity: 'info',
    module: 'teacher'
  });

  return res.json({ ok: true, delivered, state });
}));

// POST /api/board-materials/cast/control — Wireless remote control for active Smart Board cast
router.post('/cast/control', authMiddleware, teacherOnly, validate(S['POST /cast/control']), asyncHandler(async (req, res) => {
  const session = await resolveOrCreateSession(req.user, req.body.sessionId);
  if (!session) return res.status(404).json({ error: 'Class session not found' });
  if (!(await canControlSessionAsync(req.user, session))) {
    return res.status(403).json({ error: 'You are not assigned to this classroom session' });
  }
  const { roomKey, running } = await boardOf(session);
  if (running && !(await canChangeCast(req.user, running, session))) {
    return res.status(409).json({ error: 'Another session is currently casting on this room board' });
  }
  // Read after the last wait: a quick second command builds on the first one, and a cast that was just stopped stays stopped
  const current = { ...boardCast.withVideoTime(boardCast.getRoomCastState(roomKey)) };
  if (!current.sessionId) return res.status(404).json({ error: 'No active cast on this room board' });

  const action = req.body.action;
  const val = req.body.value;
  if (['next', 'prev', 'goto'].includes(action)) current.panY = 0; // a new page starts at its top
  if (action === 'next') current.page = (current.page || 1) + 1;
  else if (action === 'prev') current.page = Math.max(1, (current.page || 1) - 1);
  else if (action === 'goto') current.page = Math.max(1, Number(val) || 1);
  else if (action === 'play') current.isPlaying = true;
  else if (action === 'pause') current.isPlaying = false;
  else if (action === 'seek') current.videoTime = Math.max(0, current.videoTime + (Number(val) || 0));
  else if (action === 'mute') current.isMuted = true;
  else if (action === 'unmute') current.isMuted = false;
  else if (action === 'zoom') current.zoom = Math.max(0.5, Math.min(3, Number(val) || 1));
  else if (action === 'pan') current.panY = Math.max(0, Math.min(1, (current.panY || 0) + (Number(val) < 0 ? -0.25 : 0.25)));
  else if (action === 'rotate') current.rotate = ((current.rotate || 0) + 90) % 360;
  else if (action === 'blank') current.isBlanked = true;
  else if (action === 'unblank') current.isBlanked = false;

  const updated = boardCast.setRoomCastState(roomKey, current);
  const delivered = boardSocket.broadcastBoardMaterial(roomKey, 'material_control', { action, value: val, state: updated });

  return res.json({ ok: true, delivered, state: updated });
}));

// POST /api/board-materials/cast/stop — Clear Smart Board cast and restore Muster schedule view
router.post('/cast/stop', authMiddleware, teacherOnly, validate(S['POST /cast/stop']), asyncHandler(async (req, res) => {
  const session = await resolveOrCreateSession(req.user, req.body.sessionId);
  if (!session) return res.status(404).json({ error: 'Class session not found' });
  if (!(await canControlSessionAsync(req.user, session))) {
    return res.status(403).json({ error: 'You are not assigned to this classroom session' });
  }
  const { roomKey, running } = await boardOf(session);
  if (running && !(await canChangeCast(req.user, running, session))) {
    return res.status(409).json({ error: 'Another class is casting on this room board' });
  }
  // Mark auto-display done before clearing the board so a concurrent bell tick cannot re-open it right after material_stop
  const block = findBlock(await ownBlocksOn(req.user, session.date).catch(() => []), session.classId, session.periodNumber);
  await boardFiles.markAutoDone({ date: session.date, classId: session.classId, periodNumbers: block ? block.periodNumbers : [session.periodNumber] });
  if (running) await boardFiles.markAutoDone(running);
  const delivered = boardFiles.takeOffBoard(roomKey, session._id);
  return res.json({ ok: true, delivered });
}));

// POST /api/board-materials/board-view — Ticket for the live view of the board in the room of the teacher's running class
router.post('/board-view', authMiddleware, teacherOnly, slotPlanLimiter, validate(S['POST /board-view']), asyncHandler(async (req, res) => {
  const session = await resolveOrCreateSession(req.user, req.body.sessionId);
  if (!session) return res.status(404).json({ error: 'Class session not found' });

  // The board can show the attendance code of the class, so only who takes the class may watch it. No role gets past this.
  const block = findBlock(await ownBlocksOn(req.user, session.date), session.classId, session.periodNumber);
  if (isCoveredBlock(block) || (!block && !isNamedTeacher(req.user, session))) {
    return res.status(403).json({ error: 'Only the teacher taking this class can watch its board' });
  }
  const timeProblem = boardTimeProblem(session, block, await nowParts());
  if (timeProblem) return res.status(409).json({ error: 'The board can only be watched during the class' });

  const room = (session.roomId && await M.Room.findById(session.roomId).select('hallNo name').lean()) || await findRoomByName(session.room);
  if (!room) return res.status(404).json({ error: 'This room has no smart board' });
  const ticket = boardSocket.issueViewerTicket({
    room,
    trackId: req.user.trackId,
    loginSessionId: req.user.sessionId,
    endsAt: boardCast.classEndMs(session.date, (block && block.end) || session.end)
  });
  return res.json({ ok: true, data: { ticket } });
}));

// GET /api/board-materials/stream/:materialId — Secure HTTP 206 Range streaming for Smart Board & Portals
router.get('/stream/:materialId', validate(S['GET /stream/:materialId']), (req, res, next) => {
  const matId = sanitizeToString(req.params.materialId, '');
  if (!mongoose.isValidObjectId(matId)) return res.status(400).json({ error: 'Invalid material ID' });
  const castToken = req.query.st && boardCast.verifyStreamToken(String(req.query.st), matId);
  if (castToken) {
    req._streamTokenAuthorized = true;
    req.streamRoom = castToken.rk;
    return next();
  }
  return authMiddleware(req, res, next);
}, fileStreamLimiter, asyncHandler(async (req, res) => {
  const matId = sanitizeToString(req.params.materialId, '');
  const mat = await M.SessionMaterial.findById(matId).lean();
  if (!mat || (!mat.gridFsId && !mat.previewGridFsId)) {
    return res.status(404).json({ error: 'Material file not found in database storage' });
  }

  if (!req._streamTokenAuthorized) {
    const user = req.user;
    if (!user) return res.status(401).json({ error: 'Stream authorization required' });
    if (!isOwnMaterial(user, mat) && !(await canManageMaterial(user, mat))) {
      if (user.role === 'student') {
        const classId = String(user.classId || '').trim();
        const shared = classId
          ? await M.SlotMaterialLink.exists({ materialId: mat._id, classId, visibility: 'class_students' })
          : false;
        if (!shared) return res.status(403).json({ error: 'You do not have access to this material' });
      } else {
        return res.status(403).json({ error: 'You do not have access to this material' });
      }
    }
  }

  const targetGridFsId = mat.previewGridFsId || mat.gridFsId;
  const fileInfo = await boardCast.getMaterialFileInfo(targetGridFsId);
  if (!fileInfo) return res.status(404).json({ error: 'Material file missing from storage' });

  const totalSize = Number(fileInfo.length || mat.sizeBytes || 0);
  const chosenName = path.basename(fileInfo.filename || mat.previewFilename || mat.storedFilename || 'file');
  const ext = path.extname(chosenName).toLowerCase();
  const mime = (ALLOWED_EXT_KIND[ext] && ALLOWED_EXT_KIND[ext].mime) || mat.mimeType || 'application/octet-stream';

  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', mime);
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(String(range));
    if (!match || (match[1] === '' && match[2] === '')) return res.status(416).end();
    let start;
    let end;
    if (match[1] === '') {
      // Suffix byte range: bytes=-N (last N bytes)
      const suffix = parseInt(match[2], 10);
      if (!Number.isFinite(suffix) || suffix <= 0 || totalSize === 0) return res.status(416).end();
      start = Math.max(0, totalSize - suffix);
      end = totalSize - 1;
    } else {
      start = parseInt(match[1], 10);
      end = match[2] ? Math.min(parseInt(match[2], 10), totalSize - 1) : totalSize - 1;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= totalSize) {
      return res.status(416).end();
    }
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
    res.setHeader('Content-Length', end - start + 1);
    // GridFS end offset is exclusive, whereas HTTP Range end offset is inclusive
    return pipeSafe(boardCast.openMaterialStream(targetGridFsId, { start, end: end + 1 }), res);
  }

  res.setHeader('Content-Length', totalSize);
  return pipeSafe(boardCast.openMaterialStream(targetGridFsId), res);
}));

// GET /api/board-materials/boards — List Smart Boards with Hall No, Device ID, online status & teacher room affinity (never exposes API keys)
router.get('/boards', authMiddleware, teacherOnly, validate(S['GET /boards']), asyncHandler(async (req, res) => {
  const today = getTodayIST();
  const endDate = addDaysIST(today, 6);

  const [boards, idn] = await Promise.all([
    M.SmartBoard.find({ status: { $ne: 'Disabled' } })
      .select('_id boardName deviceId buildingId roomId status')
      .populate('buildingId', 'name code')
      .populate('roomId', 'hallNo name buildingName')
      .sort({ boardName: 1 })
      .lean(),
    getTeacherIdentity(req.user, null).catch(() => null)
  ]);

  const myRooms = new Set();
  if (idn) {
    const ttDays = await resolveTeacherRange(idn, today, endDate).catch(() => []);
    for (const d of (ttDays || [])) {
      for (const s of (d.slots || [])) {
        if (s && s.room) myRooms.add(boardCast.normalizeRoomKey(s.room));
      }
    }
  }

  const onlineRooms = typeof boardSocket.getOnlineBoardRoomNames === 'function'
    ? boardSocket.getOnlineBoardRoomNames()
    : new Set();

  const items = boards.map(b => {
    const room = b.roomId && typeof b.roomId === 'object' ? b.roomId : null;
    const bldg = b.buildingId && typeof b.buildingId === 'object' ? b.buildingId : null;
    const hallNo = String(room?.hallNo || '').trim();
    const roomName = String(room?.name || '').trim();
    const roomIdStr = room?._id ? String(room._id) : (b.roomId ? String(b.roomId) : '');
    const hallKey = boardCast.normalizeRoomKey(hallNo);
    const nameKey = boardCast.normalizeRoomKey(roomName);
    const online = Boolean(
      (hallKey && onlineRooms.has(hallKey)) ||
      (nameKey && onlineRooms.has(nameKey)) ||
      (roomIdStr && onlineRooms.has(roomIdStr.toUpperCase()))
    );
    const isMyRoom = Boolean((hallKey && myRooms.has(hallKey)) || (nameKey && myRooms.has(nameKey)));

    return {
      id: String(b._id),
      boardName: String(b.boardName || b.deviceId || 'Smart Board'),
      deviceId: String(b.deviceId || '').toUpperCase(),
      hallNo,
      roomName,
      buildingName: String(bldg?.name || room?.buildingName || '').trim(),
      status: String(b.status || 'Active'),
      online,
      isMyRoom
    };
  }).sort((a, b) => {
    if (a.isMyRoom !== b.isMyRoom) return a.isMyRoom ? -1 : 1;
    return (a.hallNo || a.boardName).localeCompare(b.hallNo || b.boardName);
  });

  return res.json({ ok: true, count: items.length, boards: items });
}));

/**
 * The code signs in as the board, so only who runs the room may have it: a teacher with a class there today, or the
 * coordinator or HOD of the department the room belongs to.
 */
async function canGetBoardCode(user, room) {
  if (hasCollegeAuthority(user)) return true;
  if (!room) return false;
  if (room.deptId) {
    if (await hasDeptAuthority(user, { deptId: room.deptId, deptName: room.deptName })) return true;
    const caller = await ttAccess.resolveCallerContext({ user });
    if (await ttAccess.isCoordinatorForDept(room.deptId, user, caller)) return true;
  }
  const roomKeys = [room.hallNo, room.name].map(boardCast.normalizeRoomKey).filter(Boolean);
  const today = await ownBlocksOn(user, getTodayIST()).catch(() => []);
  if (today.some(b => ['scheduled', 'substituted'].includes(b.status) && b.role !== 'substituted' &&
    roomKeys.includes(boardCast.normalizeRoomKey(b.room)))) return true;
  // The class now, matched to its room the way the board itself does (home rooms, spelling of the hall number)
  const current = await resolveTeacherCurrentSlotAndRoom(user).catch(() => null);
  return Boolean(current && current.ok && current.room && String(current.room._id) === String(room._id));
}

// POST /api/board-materials/boards/:boardId/temp-code — Issue a single-use 10-minute 6-digit login code for a Smart Board
router.post('/boards/:boardId/temp-code', authMiddleware, teacherOnly, boardPairCodeLimiter, validate(S['POST /boards/:boardId/temp-code']), asyncHandler(async (req, res) => {
  const boardId = sanitizeToString(req.params.boardId, '');
  if (!mongoose.isValidObjectId(boardId)) {
    return res.status(400).json({ error: 'Invalid Smart Board ID' });
  }
  const board = await M.SmartBoard.findById(boardId).populate('roomId', 'hallNo name deptId deptName').lean();
  if (!board) return res.status(404).json({ error: 'Smart Board not found' });
  if (!(await canGetBoardCode(req.user, board.roomId))) {
    return res.status(403).json({ error: 'You can only get a login code for the board of a room you teach in today' });
  }
  if (board.status !== 'Active') {
    return res.status(400).json({
      error: board.status === 'Awaiting'
        ? 'This Smart Board is waiting for approval'
        : `Smart Board is currently ${board.status}`
    });
  }
  const issued = boardSocket.issueTempBoardCode(board._id, 10 * 60 * 1000);
  if (!issued) {
    return res.status(500).json({ error: 'Could not generate login code' });
  }
  const hallNo = String((board.roomId && board.roomId.hallNo) || '').trim();
  await logAction({
    req,
    action: 'BOARD_TEMP_CODE_ISSUED',
    details: `Issued 10-minute 6-digit login code for Smart Board ${board.deviceId}${hallNo ? ` (Room ${hallNo})` : ''}`,
    category: 'security',
    severity: 'info',
    module: 'teacher'
  });

  return res.json({
    ok: true,
    data: {
      boardId: String(board._id),
      deviceId: String(board.deviceId || '').toUpperCase(),
      boardName: String(board.boardName || ''),
      hallNo,
      code: issued.code,
      expiresAt: issued.expiresAt,
      ttlSec: issued.ttlSec
    }
  });
}));

// GET /api/board-materials/student/today — Today's class-shared materials for Student Portal
router.get('/student/today', authMiddleware, validate(S['GET /student/today']), asyncHandler(async (req, res) => {
  const today = getTodayIST();
  const classId = String(req.user.classId || '').trim();
  if (!classId) return res.json({ ok: true, materials: [] });

  const links = await M.SlotMaterialLink.find({
    date: today,
    classId,
    visibility: 'class_students'
  }).sort({ periodNumber: 1, order: 1 }).populate('materialId').lean();

  const items = links.filter(l => l.materialId).map(l => ({
    periodNumber: l.periodNumber,
    subjectName: l.subjectName || l.subjectCode || '',
    title: l.materialId.title,
    kind: l.materialId.kind,
    url: l.materialId.kind === 'link'
      ? l.materialId.externalUrl
      : `/api/board-materials/stream/${l.materialId._id}?st=${encodeURIComponent(boardCast.signStreamToken({ materialId: l.materialId._id, roomKey: classId }))}`
  }));

  return res.json({ ok: true, date: today, count: items.length, materials: items });
}));

module.exports = router;
