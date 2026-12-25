'use strict';

/**
 * routes/links.routes.js
 * Readable record slugs for page addresses (URL plan Task 5).
 *
 *   POST /api/links        { kind, ref }  -> { ok, data: { code } }            same kind+ref -> same slug
 *   GET  /api/links/:code                 -> { ok, data: { kind, ref, code } } or 404
 *
 * Slugs use normal readable words derived from the record (e.g. "cse" for Computer Science Engineering,
 * "26-30-cse-a" for a class, "25css301-dsa" for a subject) and never expose database ObjectIds or PII
 * (names, emails, or register numbers of students/teachers/users). Old random 7-char codes keep resolving
 * via legacyCodes and are upgraded in place to readable slugs when requested again.
 *
 * A code is an address, not a permission: it only names a record. Opening the record still goes through
 * that record's own endpoint and its access checks. Students may only use the kinds the student portal
 * links to; every other kind looks like an unknown code to them.
 */

const express = require('express');
const mongoose = require('mongoose');
const M = require('../models');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/links.schema');
const { linkCodeLimiter } = require('../utils/rateLimiters');
const MusterRoute = require('../public/js/shared/route.shared');

const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);

const KINDS = new Set(MusterRoute.recordKinds());
// Kinds the student portal's popups need (route.shared.js, portal 'student').
const STUDENT_KINDS = new Set(Object.values(MusterRoute.PORTALS.student.pops).map(p => p.kind).filter(Boolean));
const REF_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const OBJECT_ID_RE = /^[0-9a-f]{24}$/i;

const KIND_PREFIX = {
  department: 'dept',
  class: 'class',
  subject: 'subject',
  student: 'student',
  teacher: 'teacher',
  user: 'user',
  block: 'block',
  room: 'room',
  board: 'board',
  batch: 'batch',
  subjectset: 'subject-set',
  day: 'day',
  exam: 'exam',
  activity: 'activity',
  od: 'od',
  leave: 'leave',
  dispute: 'dispute',
  case: 'case',
  device: 'device',
  request: 'request',
  chat: 'import',
  log: 'log',
  session: 'session',
  slot: 'slot',
  record: 'record'
};

// Map each record kind to a safe, non-PII lookup returning a human-readable slug candidate.
const MODEL_LOOKUPS = {
  department: [['Department', 'threeLetterCode code trackId name', d => d.threeLetterCode || d.code || d.trackId || d.name]],
  class:      [['Class', 'name trackId', d => d.name || d.trackId]],
  subject:    [['Subject', 'subjectCode shortForm courseCode trackId name', d => d.subjectCode || d.shortForm || d.courseCode || d.trackId || d.name]],
  block:      [['Block', 'code name', d => d.code || d.name], ['HostelBlock', 'code name', d => d.code || d.name]],
  room:       [['Room', 'name', d => d.name], ['HostelRoom', 'name code', d => d.name || d.code]],
  board:      [['SmartBoard', 'boardName', d => d.boardName]],
  subjectset: [['SemesterSubjectSet', 'trackId batch year', d => d.trackId || (d.batch && d.year ? `${d.batch}-${d.year}` : '')]],
  day:        [['CalendarDay', 'date', d => d.date]],
  exam:       [['Exam', 'title batch year', d => d.title || (d.batch && d.year ? `${d.batch}-${d.year}` : '')]],
  activity:   [['SpecialActivity', 'shortLabel trackId name', d => d.shortLabel || d.trackId || d.name]],
  od:         [['ODRequest', 'trackId', d => d.trackId]],
  leave:      [
    ['StudentLeaveRequest', 'requestId', d => d.requestId],
    ['TeacherLeaveRequest', 'requestId trackId', d => d.requestId || d.trackId],
    ['LeaveRequest', 'requestId', d => d.requestId]
  ],
  dispute:    [['TrustDispute', 'disputeTrackId', d => d.disputeTrackId]],
  case:       [['DeviceShareCase', 'caseId', d => d.caseId]],
  device:     [['StudentDevice', 'deviceTrackId', d => d.deviceTrackId]],
  request:    [['AccessRequest', 'requestId', d => d.requestId]],
  chat:       [['BulkImportBatch', 'batchTrackId title', d => d.batchTrackId || d.title]],
  log:        [['Log', 'logTrackId trackId', d => d.logTrackId || d.trackId]],
  session:    [['ClassSession', 'timetableTrackId date room', d => d.timetableTrackId || (d.date && d.room ? `${d.date}-${d.room}` : d.date)]],
  // Privacy: never put student/teacher/user names, emails, or register numbers in URLs.
  student:    [['Student', 'trackId', d => d.trackId]],
  teacher:    [['Teacher', 'trackId', d => d.trackId]],
  user:       [['User', 'trackId', d => d.trackId]]
};

function cleanSlug(value) {
  const s = MusterRoute.slugify(value);
  if (!s || !MusterRoute.isRecordCode(s)) return '';
  return s;
}

async function resolveBaseSlug(kind, ref) {
  // If ref is already a short non-ObjectId identifier (e.g. "OD-1", "TR-STU-0001", "CSE"), use it directly.
  if (!OBJECT_ID_RE.test(ref)) {
    const direct = cleanSlug(ref);
    if (direct && !MusterRoute.isLegacyRecordCode(direct)) return direct;
  }

  const lookups = MODEL_LOOKUPS[kind] || [];
  const isOid = mongoose.Types.ObjectId.isValid(ref) && OBJECT_ID_RE.test(ref);
  for (const [modelName, select, pick] of lookups) {
    const model = M[modelName];
    if (!model || typeof model.findOne !== 'function') continue;
    try {
      let doc = null;
      if (isOid && typeof model.findById === 'function') {
        const q = model.findById(ref);
        doc = q && typeof q.select === 'function' ? await q.select(select).lean() : await q;
      }
      if (!doc) {
        const conds = [];
        if (model.schema && model.schema.path('trackId')) conds.push({ trackId: ref });
        if (model.schema && model.schema.path('requestId')) conds.push({ requestId: ref });
        if (model.schema && model.schema.path('caseId')) conds.push({ caseId: ref });
        if (model.schema && model.schema.path('disputeTrackId')) conds.push({ disputeTrackId: ref });
        if (model.schema && model.schema.path('deviceTrackId')) conds.push({ deviceTrackId: ref });
        if (model.schema && model.schema.path('batchTrackId')) conds.push({ batchTrackId: ref });
        if (model.schema && model.schema.path('logTrackId')) conds.push({ logTrackId: ref });
        if (model.schema && model.schema.path('code')) conds.push({ code: ref });
        if (conds.length) {
          const q = model.findOne(conds.length === 1 ? conds[0] : { $or: conds });
          doc = q && typeof q.select === 'function' ? await q.select(select).lean() : await q;
        }
      }
      if (doc) {
        const candidate = cleanSlug(pick(doc));
        if (candidate && !MusterRoute.isLegacyRecordCode(candidate)) return candidate;
      }
    } catch (_) {
      // Fall through to next lookup or readable kind fallback
    }
  }
  return '';
}

function makeCandidate(base, suffix) {
  if (!suffix) return base;
  const maxBase = Math.max(1, 64 - suffix.length);
  return base.slice(0, maxBase).replace(/-+$/, '') + suffix;
}

function candidateSlugs(kind, baseSlug) {
  const prefix = KIND_PREFIX[kind] || 'item';
  const out = [];
  if (baseSlug) {
    out.push(baseSlug);
    if (!baseSlug.startsWith(prefix + '-')) {
      const prefixed = cleanSlug(`${prefix}-${baseSlug}`);
      if (prefixed && prefixed !== baseSlug) out.push(prefixed);
    }
    for (let n = 2; n <= 50; n++) out.push(makeCandidate(baseSlug, `-${n}`));
  } else {
    for (let n = 1; n <= 200; n++) out.push(makeCandidate(prefix, `-${n}`));
  }
  return out.filter(c => MusterRoute.isRecordCode(c) && !MusterRoute.isLegacyRecordCode(c));
}

async function findFreeSlug(kind, baseSlug) {
  const list = candidateSlugs(kind, baseSlug);
  for (const code of list) {
    const taken = await M.LinkCode.findOne({ code }).lean();
    if (!taken) return code;
  }
  // Last-resort readable numbered slug if all candidates are taken
  const prefix = KIND_PREFIX[kind] || 'item';
  for (let n = 1; n <= 500; n++) {
    const code = makeCandidate(`${prefix}-ref`, `-${n}`);
    const taken = await M.LinkCode.findOne({ code }).lean();
    if (!taken) return code;
  }
  return null;
}

async function upgradeLegacyCode(existing, kind, ref) {
  if (!existing || !MusterRoute.isLegacyRecordCode(existing.code)) return existing.code;
  if (typeof M.LinkCode.updateOne !== 'function') return existing.code;
  const baseSlug = await resolveBaseSlug(kind, ref);
  if (!baseSlug) return existing.code;
  const nextCode = await findFreeSlug(kind, baseSlug);
  if (!nextCode || nextCode === existing.code) return existing.code;
  try {
    await M.LinkCode.updateOne(
      { _id: existing._id },
      { $set: { code: nextCode }, $addToSet: { legacyCodes: existing.code } }
    );
    return nextCode;
  } catch (err) {
    if (err && err.code === 11000) {
      const again = await M.LinkCode.findOne({ kind, ref }).lean();
      return (again && again.code) || existing.code;
    }
    return existing.code;
  }
}

function isStudent(req) {
  return Boolean(req.user && req.user.role === 'student');
}

function mayUseKind(req, kind) {
  return !isStudent(req) || STUDENT_KINDS.has(kind);
}

router.use(authMiddleware, linkCodeLimiter);

router.post('/', validate(S['POST /']), async (req, res) => {
  try {
    const kind = req.body && req.body.kind;
    const ref = req.body && req.body.ref;
    if (typeof kind !== 'string' || !KINDS.has(kind)) return res.status(400).json({ error: 'Unknown link kind' });
    if (typeof ref !== 'string' || !REF_RE.test(ref)) return res.status(400).json({ error: 'Invalid record reference' });
    if (!mayUseKind(req, kind)) return res.status(403).json({ error: 'Not allowed to link this kind of record' });

    const existing = await M.LinkCode.findOne({ kind, ref }).lean();
    if (existing) {
      const code = await upgradeLegacyCode(existing, kind, ref);
      return res.json({ ok: true, message: 'Link code', data: { code } });
    }

    const baseSlug = await resolveBaseSlug(kind, ref);
    const candidates = candidateSlugs(kind, baseSlug);
    for (let attempt = 0; attempt < Math.min(candidates.length, 25); attempt++) {
      const code = candidates[attempt];
      try {
        const row = await M.LinkCode.create({ code, kind, ref, createdBy: String(req.user.trackId || '') });
        return res.json({ ok: true, message: 'Link code', data: { code: row.code } });
      } catch (err) {
        if (!err || err.code !== 11000) throw err;
        // Another request made this kind+ref first, or the slug was taken: check existing, then try next slug.
        const again = await M.LinkCode.findOne({ kind, ref }).lean();
        if (again) return res.json({ ok: true, message: 'Link code', data: { code: again.code } });
      }
    }
    const fallback = await findFreeSlug(kind, '');
    if (fallback) {
      try {
        const row = await M.LinkCode.create({ code: fallback, kind, ref, createdBy: String(req.user.trackId || '') });
        return res.json({ ok: true, message: 'Link code', data: { code: row.code } });
      } catch (err) {
        if (err && err.code === 11000) {
          const again = await M.LinkCode.findOne({ kind, ref }).lean();
          if (again) return res.json({ ok: true, message: 'Link code', data: { code: again.code } });
        } else {
          throw err;
        }
      }
    }
    return res.status(500).json({ error: 'Could not make a link code' });
  } catch (err) {
    console.error('[links] create failed:', err && err.message);
    return res.status(500).json({ error: 'Could not make a link code' });
  }
});

router.get('/:code', validate(S['GET /:code']), async (req, res) => {
  try {
    const code = req.params.code;
    if (!MusterRoute.isRecordCode(code)) return res.status(400).json({ error: 'Invalid link code' });
    let row = await M.LinkCode.findOne({ code }).lean();
    if (!row && MusterRoute.isLegacyRecordCode(code)) {
      row = await M.LinkCode.findOne({ legacyCodes: code }).lean();
    }
    if (!row || !mayUseKind(req, row.kind)) return res.status(404).json({ error: 'Link not found' });
    const canonicalCode = await upgradeLegacyCode(row, row.kind, row.ref);
    return res.json({ ok: true, message: 'Link', data: { kind: row.kind, ref: row.ref, code: canonicalCode } });
  } catch (err) {
    console.error('[links] resolve failed:', err && err.message);
    return res.status(500).json({ error: 'Could not read the link' });
  }
});

module.exports = router;
