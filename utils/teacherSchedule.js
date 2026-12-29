/**
 * utils/teacherSchedule.js
 * Core timetable resolver service for Teacher Portal:
 * - Aggregates production slots via getTimetable into canonical teacher weekly schedules
 * - Overlays CalendarDay (holidays, half-days per class year)
 * - Overlays TeacherLeaveRequest (approved leaves, FN/AN half-days)
 * - Overlays Override (substitutions, cancellations, room changes)
 * - Overlays ClassAttendance (marked, finalized)
 * - Maintains 60-second in-memory cache for production timetable sections and timing sets
 */

const mongoose = require('mongoose');
const M = require('../models');
const TTBlocks = require('./spanBlocks');
const TTTime = require('../public/js/shared/ttTime.shared');
const timingSetsService = require('../services/timingSets.service');
const { isSudoAdmin } = require('./access');
const {
  getTimetable,
  resolveCommittedMatrixForClass,
  isClassViewRunReady,
  buildCommitNotice,
  gridToSlotsObj
} = require('../services/timetableEffective');
const { areSlotsEqual, normalizeSlot } = require('../services/timetableDiff');
const { nowParts } = require('./institutionTime');
const { resolveSaturdayWeekday } = require('./timetableResolver');
const { calendarForClass } = require('../services/deptHolidays');
const { covers, forenoonPeriods } = require('./staffLeave');

const DAY_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY_ABBR = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const TO_ROMAN = { '1': 'I', '2': 'II', '3': 'III', '4': 'IV' };
const FROM_ROMAN = { 'i': 1, 'ii': 2, 'iii': 3, 'iv': 4 };

function isTsQueryable(model, method = 'find') {
  if (!model || typeof model[method] !== 'function') return false;
  if (mongoose.connection && mongoose.connection.readyState === 1) return true;
  return model[method] !== mongoose.Model[method];
}

async function execTsQuery(q, fallback = []) {
  if (!q) return fallback;
  try {
    if (typeof q.lean === 'function') q = q.lean();
    if (q && typeof q.exec === 'function') return await q.exec();
    return await q;
  } catch (_) {
    return fallback;
  }
}

// ── In-Memory Cache (60s TTL) ──
let _prodCache = { at: 0, docs: null };
let _timingCache = { at: 0, docs: null };

async function getProductionSections(targetDate = null) {
  if (!targetDate && _prodCache.docs && Date.now() - _prodCache.at < 60000) {
    return _prodCache.docs;
  }
  const classes = isTsQueryable(M.Class, 'find') ? (await execTsQuery(M.Class.find({}))) || [] : [];
  const docs = await Promise.all(
    classes.map(async cls => {
      const resolved = await getTimetable(cls._id, targetDate);
      return {
        classId: cls._id,
        className: resolved?.className || cls.name || '',
        deptId: resolved?.deptId || cls.deptId || null,
        deptName: resolved?.deptName || cls.deptName || '',
        slots: resolved?.slots || {},
        headTrackId: resolved?.headTrackId || null,
        headSeq: resolved?.headSeq || 0,
        headVersion: resolved?.headVersion || 0,
        notice: resolved?.notice || null
      };
    })
  );
  if (!targetDate) {
    _prodCache = { at: Date.now(), docs };
  }
  return docs;
}

function invalidateProductionCache() {
  _prodCache = { at: 0, docs: null };
  _timingCache = { at: 0, docs: null };
}

async function getTimingSets() {
  if (_timingCache.docs && Date.now() - _timingCache.at < 60000) {
    return TTTime.applyTimingSets(_timingCache.docs);
  }
  const docs = await timingSetsService.getTimingSets();
  _timingCache = { at: Date.now(), docs };
  return docs;
}

// ── Name & String Normalizers ──

function normName(s) {
  if (!s || typeof s !== 'string') return '';
  return s
    .toLowerCase()
    .replace(/\b(dr|mr|mrs|ms|prof|er)\b\.?/gi, '')
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parsePeriod(v, keySuffix) {
  if (typeof v === 'number' && !isNaN(v)) return v;
  if (typeof v === 'string') {
    const m = v.match(/\d+/);
    if (m) return parseInt(m[0], 10);
  }
  if (keySuffix) {
    const m = String(keySuffix).match(/\d+/);
    if (m) return parseInt(m[0], 10);
  }
  return 1;
}

const DAY_MAP = {
  sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday',
  sunday: 'Sunday', monday: 'Monday', tuesday: 'Tuesday', wednesday: 'Wednesday', thursday: 'Thursday', friday: 'Friday', saturday: 'Saturday'
};
const DAY_ABBR_MAP = {
  sunday: 'Sun', monday: 'Mon', tuesday: 'Tue', wednesday: 'Wed', thursday: 'Thu', friday: 'Fri', saturday: 'Sat'
};

function dayFull(d) {
  if (!d) return 'Monday';
  return DAY_MAP[String(d).trim().toLowerCase()] || 'Monday';
}

function dayAbbr(d) {
  if (!d) return 'Mon';
  const full = dayFull(d).toLowerCase();
  return DAY_ABBR_MAP[full] || 'Mon';
}

function normalizeYear(yr) {
  if (!yr) return '';
  const s = String(yr).trim();
  if (TO_ROMAN[s]) return TO_ROMAN[s];
  return s.toUpperCase();
}

function timingForClass(cls, sets = [], section = null, rawSlot = null) {
  if (!sets || !sets.length) return null;

  // Explicit timingSetCode on slot, section, or class
  const explicitCode = rawSlot?.timingSetCode || section?.timingSetCode || cls?.timingSetCode;
  if (explicitCode) {
    const direct = sets.find(ts => ts.code === explicitCode);
    if (direct) return direct;
  }

  // Class year field
  const yrCandidate = cls?.year || '';
  if (yrCandidate) {
    const yrStr = String(yrCandidate).trim();
    const yrRoman = normalizeYear(yrStr);
    const yrNum = FROM_ROMAN[yrStr.toLowerCase()] || yrStr;
    const match = sets.find(ts => {
      const app = (ts.applicableYears || []).map(y => String(y).trim());
      return app.includes(yrStr) || app.includes(yrRoman) || app.includes(String(yrNum));
    });
    if (match) return match;
  }

  // Class name / Section name heuristics
  const nameCandidate = String(section?.className || cls?.name || '').toUpperCase();
  if (/\b(II|III|2ND|3RD|Y2|Y3|YEAR\s*[23]|SEM\s*[3456]|25-29|24-28)\b/i.test(nameCandidate)) {
    const s2 = sets.find(ts => ts.code === 'SET_2');
    if (s2) return s2;
  }
  if (/\b(I|IV|1ST|4TH|Y1|Y4|YEAR\s*[14]|SEM\s*[1278]|26-30|23-27)\b/i.test(nameCandidate)) {
    const s1 = sets.find(ts => ts.code === 'SET_1');
    if (s1) return s1;
  }

  return sets.find(ts => ts.isDefault) || sets[0] || null;
}

function sessionOfPeriod(set, p) {
  let lunchAfter = set?.lunchAfter;
  if (!lunchAfter && Array.isArray(set?.periods)) {
    const lunchIdx = set.periods.findIndex(per =>
      per.isBreak && /lunch/i.test(String(per.breakType || per.label || ''))
    );
    if (lunchIdx > 0) {
      for (let i = lunchIdx - 1; i >= 0; i--) {
        if (!set.periods[i].isBreak && Number(set.periods[i].periodNumber)) {
          lunchAfter = Number(set.periods[i].periodNumber);
          break;
        }
      }
    }
  }
  return Number(p) <= (lunchAfter || 6) ? 'FN' : 'AN';
}

function readOverrideSlot(s = {}) {
  if (!s) return {};
  const teacher = s.teacher || s.teacherName || '';
  const teacherName = teacher;
  const teacherTrackId = s.teacherTrackId || s.trackId || '';
  const teacherId = s.teacherId ? String(s.teacherId) : '';
  const subject = s.subject || s.subjectName || '';
  const subjectName = subject;
  const room = s.room || s.hallNo || '';
  const hallNo = room;
  return {
    teacher,
    teacherName,
    teacherTrackId,
    teacherId,
    subject,
    subjectName,
    room,
    hallNo
  };
}

function buildOverrideSlot(s = {}) {
  if (!s) return {};
  const teacher = s.teacher || s.teacherName || '';
  const teacherTrackId = s.teacherTrackId || s.trackId || '';
  const teacherId = s.teacherId ? String(s.teacherId) : '';
  const subject = s.subject || s.subjectName || '';
  const room = s.room || s.hallNo || '';
  return {
    teacher,
    teacherName: teacher,
    teacherTrackId,
    teacherId,
    subject,
    subjectName: subject,
    room,
    hallNo: room
  };
}

// ── Teacher Identity Resolution ──

async function getTeacherIdentity(user, trackIdOverride) {
  let teacherDoc = null;
  if (trackIdOverride && user && isSudoAdmin(user)) {
    teacherDoc = await M.Teacher.findOne({ trackId: trackIdOverride }).lean();
  } else if (user) {
    if (user.trackId) {
      teacherDoc = await M.Teacher.findOne({ trackId: user.trackId }).lean();
    }
    if (!teacherDoc && user._id) {
      teacherDoc = await M.Teacher.findById(user._id).lean();
    }
  }

  if (!teacherDoc) {
    return null;
  }

  const rawNames = [
    teacherDoc.fullName,
    teacherDoc.name,
    `${teacherDoc.firstName || ''} ${teacherDoc.lastName || ''}`.trim(),
    teacherDoc.username
  ].filter(Boolean);

  const normNames = [...new Set(rawNames.map(normName).filter(Boolean))];

  return {
    _id: teacherDoc._id,
    trackId: teacherDoc.trackId,
    fullName: teacherDoc.fullName || teacherDoc.name || 'Faculty',
    deptId: teacherDoc.deptId,
    deptCode: teacherDoc.deptCode,
    rawNames: [...new Set(rawNames)],
    normNames
  };
}

function refMatches(slot, idn) {
  if (!slot || !idn) return false;
  const trackId = slot.teacherTrackId || slot.trackId;
  if (trackId && String(trackId).trim() === String(idn.trackId).trim()) return true;

  const tId = slot.teacherId;
  if (tId && idn._id && String(tId).trim() === String(idn._id).trim()) return true;

  const rawName = slot.teacher || slot.teacherName;
  if (rawName) {
    const n = normName(rawName);
    if (n && Array.isArray(idn.normNames) && idn.normNames.includes(n)) return true;
  }

  return false;
}

// ── Canonical Slot Builder ──

function normalizeProdSlot(key, raw, section, classDoc, timingSet, timingSets = [], allClasses = []) {
  const isCont = Boolean(raw.isSpanContinuation);
  const pNum = parsePeriod(raw.period, key);
  const span = Number(raw.span || raw.duration || 1) || 1;
  const periods = isCont ? [pNum] : Array.from({ length: span }, (_, i) => pNum + i);

  let effectiveTimingSet = timingSet;
  const directCode = raw.timingSetCode || section?.timingSetCode;
  if (directCode && Array.isArray(timingSets) && timingSets.length) {
    const found = timingSets.find(ts => ts.code === directCode);
    if (found) effectiveTimingSet = found;
  }

  // Resolve start/end timings from timing set
  let start = '08:30';
  let end = '09:15';
  if (effectiveTimingSet && Array.isArray(effectiveTimingSet.periods)) {
    const endPeriodNum = isCont ? pNum : (pNum + span - 1);
    const pStartObj = effectiveTimingSet.periods.find(p => p.periodNumber === pNum || p.number === pNum);
    const pEndObj = effectiveTimingSet.periods.find(p => p.periodNumber === endPeriodNum || p.number === endPeriodNum);
    if (pStartObj?.start) start = pStartObj.start;
    if (pEndObj?.end) end = pEndObj.end;
  }

  const dFull = dayFull(raw.day);
  const isLab = Boolean(raw.isLab || raw.type === 'Lab');
  const combinedWith = Array.isArray(raw.combinedWith) ? raw.combinedWith.filter(Boolean).map(String) : [];
  const combinedGroupId = raw.combinedGroupId ? String(raw.combinedGroupId) : '';
  const combinedSessionId = raw.combinedSessionId ? String(raw.combinedSessionId) : '';
  const primaryClassId = raw.primaryClassId ? String(raw.primaryClassId) : '';
  const primaryClassName = raw.primaryClassName ? String(raw.primaryClassName) : '';
  const isCombined = raw.type === 'Combined' || raw.kind === 'combined' || combinedWith.length > 0 || Boolean(combinedGroupId) || Boolean(combinedSessionId);
  const combinedClassIds = [];
  const combinedNames = [];
  if (Array.isArray(allClasses)) {
    combinedWith.forEach(ref => {
      const needle = ref.toLowerCase().trim();
      const found = allClasses.find(c =>
        (c._id && String(c._id).toLowerCase() === needle) ||
        (c.trackId && String(c.trackId).toLowerCase().trim() === needle) ||
        (c.classTrackId && String(c.classTrackId).toLowerCase().trim() === needle) ||
        (c.name && c.name.toLowerCase().trim() === needle)
      );
      if (found) {
        const fid = String(found._id);
        if (!combinedClassIds.includes(fid)) combinedClassIds.push(fid);
        if (found.name && !combinedNames.includes(found.name)) combinedNames.push(found.name);
      } else if (ref && !/^[0-9a-f]{24}$/i.test(needle) && !combinedNames.includes(ref)) {
        combinedNames.push(ref);
      }
    });
  }
  const type = (raw.activityId || raw.activityLabel) ? 'Activity' : (isLab ? 'Lab' : (isCombined ? 'Combined' : 'Theory'));

  return {
    key: `${dFull}_${pNum}`,
    day: dayAbbr(dFull),
    dayFull: dFull,
    classId: section.classId ? String(section.classId) : '',
    classTrackId: classDoc?.trackId || section?.classTrackId || section?.trackId || classDoc?.name || '',
    className: section.className || classDoc?.name || 'Class',
    deptName: section.deptName || classDoc?.deptName || '',
    periodNumber: pNum,
    span: isCont ? 1 : span,
    isSpanContinuation: isCont,
    spanIndex: Number(raw.spanIndex) || 0,
    spanRootPeriod: Number(raw.spanRootPeriod) || pNum,
    periods,
    start,
    end,
    timingSetCode: effectiveTimingSet?.code || 'SET_1',
    timingSetName: effectiveTimingSet?.name || '',
    subject: raw.subject || raw.subjectName || '',
    subjectName: raw.subjectName || raw.subject || '',
    subjectCode: raw.subjectCode || '',
    subjectId: raw.subjectId ? String(raw.subjectId) : null,
    teacher: raw.teacher || raw.teacherName || '',
    teacherName: raw.teacherName || raw.teacher || '',
    teacherTrackId: raw.teacherTrackId || '',
    room: raw.room || raw.hallNo || '',
    roomId: raw.roomId ? String(raw.roomId) : '',
    type,
    isLab,
    isCombined,
    combinedWith: combinedNames.length ? combinedNames : combinedWith,
    combinedClassIds,
    combinedGroupId,
    combinedSessionId,
    primaryClassId,
    primaryClassName,
    role: 'owner',
    status: 'scheduled',
    originalTeacher: null,
    substituteTeacher: null,
    overrideId: null,
    leaveRequestId: null,
    note: raw.state || raw.comment || '',
    attendance: { marked: false, finalized: false }
  };
}

function matchSubjectDoc(rawSubject, subjectsList = []) {
  if (!rawSubject || !Array.isArray(subjectsList)) return null;
  const raw = String(rawSubject).trim().toLowerCase();
  return subjectsList.find(s => {
    const sId = String(s._id);
    const code = (s.code || s.subjectCode || '').trim().toLowerCase();
    const name = (s.name || '').trim().toLowerCase();
    const sName = (s.shortName || '').trim().toLowerCase();
    if (sId === raw) return true;
    if (code && raw.includes(code)) return true;
    if (name && (raw === name || raw.includes(name))) return true;
    if (sName && (raw === sName || raw.endsWith(' ' + sName))) return true;
    return false;
  }) || null;
}

// ── Weekly Template Builder ──

async function buildWeeklyTemplate(idn) {
  const [sections, timingSets, classes, subjects] = await Promise.all([
    getProductionSections(),
    getTimingSets(),
    isTsQueryable(M.Class, 'find') ? (await execTsQuery(M.Class.find({}))) || [] : [],
    isTsQueryable(M.Subject, 'find') ? (await execTsQuery(M.Subject.find({}))) || [] : []
  ]);

  const classesMap = new Map();
  classes.forEach(c => classesMap.set(String(c._id), c));

  const slots = [];
  const dayOrder = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  sections.forEach(section => {
    const classDoc = classesMap.get(String(section.classId));
    const sectionSlots = TTBlocks.toSlotsObj(section.slots || {});

    Object.entries(sectionSlots).forEach(([key, raw]) => {
      if (!raw) return;
      // Skip continuation slots so multi-period slots appear as a single combined slot (no doubles)
      if (raw.isSpanContinuation || Number(raw.spanIndex) > 0) return;
      if (refMatches(raw, idn)) {
        const slotTiming = timingForClass(classDoc, timingSets, section, raw);
        const canonical = normalizeProdSlot(key, raw, section, classDoc, slotTiming, timingSets, classes);
        if (!canonical.subjectId && canonical.subject) {
          const matchSub = matchSubjectDoc(canonical.subject, subjects);
          if (matchSub) {
            canonical.subjectId = String(matchSub._id);
            canonical.subjectCode = matchSub.code || matchSub.subjectCode || matchSub.shortForm || canonical.subjectCode || '';
            if (matchSub.name) {
              canonical.subjectName = matchSub.name;
            }
          }
        }
        slots.push(canonical);
      }
    });
  });

  // Sort by day and period
  slots.sort((a, b) => {
    const dComp = dayOrder.indexOf(a.dayFull) - dayOrder.indexOf(b.dayFull);
    if (dComp !== 0) return dComp;
    return a.periodNumber - b.periodNumber;
  });

  const notices = await getTeacherActiveNotices(idn, sections, classesMap);
  return { timingSets, slots, notices };
}

// ── Working Saturdays (Rules SAT-1, SAT-2, SAT-7) ──

/** True when a class timetable has its own Saturday column, so it does not follow a weekday. */
function hasOwnSaturday(slots) {
  return Object.values(TTBlocks.toSlotsObj(slots || {})).some(raw =>
    raw && dayFull(raw.day) === 'Saturday' && (raw.subject || raw.subjectName || raw.subjectId || raw.activityId));
}

/** A weekday slot shown on the working Saturday that follows that weekday. */
function asSaturdaySlot(slot, followedDay) {
  return { ...slot, key: `Saturday_${slot.periodNumber}`, day: 'Sat', dayFull: 'Saturday', followsDay: followedDay };
}

// ── Multi-Day Schedule Resolver (from..to, max 14 days) ──

async function resolveTeacherRange(idn, fromISO, toISO) {
  const from = String(fromISO || '').trim().slice(0, 10);
  const to = String(toISO || '').trim().slice(0, 10);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    throw new Error('Invalid date format. Expected YYYY-MM-DD.');
  }

  const fromDate = new Date(from + 'T00:00:00.000Z');
  const toDate = new Date(to + 'T23:59:59.999Z');
  if (isNaN(fromDate.getTime()) || isNaN(toDate.getTime()) || fromDate > toDate) {
    throw new Error('Invalid date range. "from" must be before or equal to "to".');
  }

  const daysDiff = Math.round((toDate.getTime() - fromDate.getTime()) / (24 * 60 * 60 * 1000));
  if (daysDiff > 14) {
    throw new Error('Date range exceeds maximum allowed limit of 14 days.');
  }

  // Generate date list
  const dateStrings = [];
  const cur = new Date(fromDate);
  while (cur <= toDate) {
    dateStrings.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }

  const [weeklyTemplate, calendarDays, leaves, assignments, classes, sections, subjects] = await Promise.all([
    buildWeeklyTemplate(idn),
    isTsQueryable(M.CalendarDay, 'find') ? (await execTsQuery(M.CalendarDay.find({ date: { $gte: fromDate, $lte: toDate } }))) || [] : [],
    isTsQueryable(M.TeacherLeaveRequest, 'find') ? (await execTsQuery(M.TeacherLeaveRequest.find({
      status: 'Approved',
      $and: [
        {
          $or: [
            { teacherTrackId: idn.trackId },
            { teacherId: idn._id }
          ]
        },
        {
          $or: [
            { dates: { $in: dateStrings } },
            { fromDate: { $lte: to }, toDate: { $gte: from } }
          ]
        }
      ]
    }))) || [] : [],
    isTsQueryable(M.Assignment, 'find') ? (await execTsQuery(M.Assignment.find({ endedAt: null }))) || [] : [],
    isTsQueryable(M.Class, 'find') ? (await execTsQuery(M.Class.find({}))) || [] : [],
    getProductionSections(),
    isTsQueryable(M.Subject, 'find') ? (await execTsQuery(M.Subject.find({}))) || [] : []
  ]);

  const classesMap = new Map();
  classes.forEach(c => classesMap.set(String(c._id), c));

  const sectionsMap = new Map();
  sections.forEach(s => sectionsMap.set(String(s.classId), s));

  // Pre-load committed pushes so future dates in visibility window resolve via getTimetable(classId, dateStr) (PUB-15)
  let committedPushClassIds = new Set();
  if (isTsQueryable(M.TimetableCommit, 'find')) {
    try {
      const committedDocs = await execTsQuery(M.TimetableCommit.find({ status: 'committed' }));
      for (const c of (committedDocs || [])) {
        for (const cid of (c.classIds || [])) {
          if (cid) committedPushClassIds.add(String(cid));
        }
      }
    } catch (_) {}
  }

  const templateClassIds = [...new Set(weeklyTemplate.slots.map(s => s.classId).filter(Boolean))];

  // Query overrides in date range relevant to this teacher or teacher's classes
  const nameRegexes = idn.rawNames.map(n => new RegExp('^' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i'));
  const overrides = isTsQueryable(M.Override, 'find') ? (await execTsQuery(M.Override.find({
    date: { $gte: fromDate, $lte: toDate },
    $or: [
      { classId: { $in: templateClassIds.map(id => id.match(/^[0-9a-fA-F]{24}$/) ? id : null).filter(Boolean) } },
      { 'newSlot.teacherTrackId': idn.trackId },
      { 'newSlot.teacherId': idn._id },
      { 'newSlot.teacher': { $in: nameRegexes } },
      { 'newSlot.teacherName': { $in: nameRegexes } },
      { 'originalSlot.teacherTrackId': idn.trackId },
      { 'originalSlot.teacherId': idn._id },
      { 'originalSlot.teacher': { $in: nameRegexes } },
      { 'originalSlot.teacherName': { $in: nameRegexes } }
    ]
  }))) || [] : [];

  // Also load active leave requests where this teacher accepted a substitution (BUG-055: show accepted + confirmed per period)
  const acceptedLeaveSubs = (isTsQueryable(M.TeacherLeaveRequest, 'find') ? (await execTsQuery(M.TeacherLeaveRequest.find({
    status: { $nin: ['draft', 'rejected', 'withdrawn', 'cancelled', 'returned', 'Rejected', 'Cancelled', 'Returned'] },
    substitutions: {
      $elemMatch: {
        date: { $in: dateStrings },
        status: { $in: ['accepted', 'confirmed'] },
        $or: [
          { substituteTeacherTrackId: idn.trackId },
          ...(idn._id ? [{ substituteTeacherId: idn._id }] : [])
        ]
      }
    }
  }))) || [] : []);

  // Query attendance in date range
  const classAttendanceRecords = isTsQueryable(M.ClassAttendance, 'find') ? (await execTsQuery(M.ClassAttendance.find({
    date: { $gte: fromDate, $lte: toDate }
  }))) || [] : [];

  const classSessions = isTsQueryable(M.ClassSession, 'find')
    ? (await execTsQuery(M.ClassSession.find({ date: { $in: dateStrings } }))) || []
    : [];

  const daysResult = [];
  const forenoon = leaves.length ? await forenoonPeriods() : 0;

  for (const dateStr of dateStrings) {
    const dObj = new Date(dateStr + 'T00:00:00.000Z');
    const dayName = DAY_FULL[dObj.getUTCDay()];
    const isSunday = dayName === 'Sunday';

    // Calendar check for dateStr
    const startOfCurDay = new Date(dateStr + 'T00:00:00.000Z');
    const endOfCurDay = new Date(dateStr + 'T23:59:59.999Z');
    const calDay = calendarDays.find(cd => {
      const cdTime = new Date(cd.date).getTime();
      return cdTime >= startOfCurDay.getTime() && cdTime <= endOfCurDay.getTime();
    });

    let isHoliday = isSunday;
    let holidayReason = isSunday ? 'Sunday' : '';

    if (calDay?.details?.length) {
      // Global holiday detail has no year, or all years
      const globalHol = calDay.details.find(d => !d.year && ['leave', 'holiday', 'vacation', 'exam', 'event'].includes(d.dayType));
      if (globalHol) {
        isHoliday = true;
        holidayReason = globalHol.comments || `Academic Calendar: ${globalHol.dayType.toUpperCase()}`;
      }
    }

    // Teacher leave check for dateStr
    const activeLeave = leaves.find(l => {
      if (Array.isArray(l.dates) && l.dates.includes(dateStr)) return true;
      if (l.fromDate && l.toDate && l.fromDate <= dateStr && l.toDate >= dateStr) return true;
      return false;
    });

    const onLeave = Boolean(activeLeave);
    const leaveSlot = activeLeave?.slot || (onLeave ? 'Full Day' : null);

    // Overrides for this day
    const dayOverrides = overrides.filter(ov => {
      const ovTime = new Date(ov.date).getTime();
      return ovTime >= startOfCurDay.getTime() && ovTime <= endOfCurDay.getTime();
    });

    // Attendance for this day
    const dayAttendance = classAttendanceRecords.filter(att => {
      const attTime = new Date(att.date).getTime();
      return attTime >= startOfCurDay.getTime() && attTime <= endOfCurDay.getTime();
    });

    const daySlots = [];

    // A working Saturday runs one weekday's timetable, unless the class has its own Saturday column (SAT-1, SAT-2).
    // The week view (services/mxmService.js) follows the same rule.
    let followedDay = '';
    if (dayName === 'Saturday' && !isHoliday) {
      followedDay = dayFull((await resolveSaturdayWeekday(dateStr, calDay || null).catch(() => null)) || '') || '';
    }
    const templateDayFor = (classId, slots) => {
      if (!followedDay || hasOwnSaturday(slots)) return dayName;
      const yr = normalizeYear(classesMap.get(String(classId))?.year);
      const classOff = (calDay?.details || []).some(d =>
        ['leave', 'holiday', 'vacation'].includes(d.dayType) && (!d.year || normalizeYear(d.year) === yr));
      return classOff ? dayName : followedDay;
    };

    // Process weekly template slots for this day, replacing committed classes via getTimetable(classId, dateStr) (PUB-15)
    let baseTemplateForDay = weeklyTemplate.slots
      .filter(s => s.dayFull === (followedDay ? templateDayFor(s.classId, sectionsMap.get(String(s.classId))?.slots) : dayName))
      .map(s => (s.dayFull === dayName ? s : asSaturdaySlot(s, followedDay)));
    if (committedPushClassIds.size > 0 && !isSunday) {
      const committedSlotsForDay = [];
      const overriddenClassIds = new Set();
      for (const cIdStr of committedPushClassIds) {
        const classDoc = classesMap.get(cIdStr);
        const resolved = await getTimetable(classDoc ? classDoc._id : cIdStr, dateStr);
        if (resolved && resolved.source === 'committed') {
          overriddenClassIds.add(cIdStr);
          const secDoc = sectionsMap.get(cIdStr) || { classId: cIdStr, className: resolved.className, deptName: resolved.deptName };
          const secSlots = TTBlocks.toSlotsObj(resolved.slots || {});
          const slotDay = templateDayFor(cIdStr, resolved.slots);
          for (const [k, raw] of Object.entries(secSlots)) {
            if (!raw || raw.isSpanContinuation || Number(raw.spanIndex) > 0) continue;
            if (dayFull(raw.day) !== slotDay) continue;
            if (!refMatches(raw, idn)) continue;
            const slotTiming = timingForClass(classDoc, weeklyTemplate.timingSets, secDoc, raw);
            const canonical = normalizeProdSlot(k, raw, secDoc, classDoc, slotTiming, weeklyTemplate.timingSets, classes);
            canonical.commitTrackId = resolved.commitTrackId || null;
            canonical.source = 'committed';
            committedSlotsForDay.push(slotDay === dayName ? canonical : asSaturdaySlot(canonical, slotDay));
          }
        }
      }
      if (overriddenClassIds.size > 0) {
        baseTemplateForDay = baseTemplateForDay
          .filter(s => !overriddenClassIds.has(String(s.classId)))
          .concat(committedSlotsForDay);
      }
    }
    const templateSlotsForDay = baseTemplateForDay;

    for (const baseSlot of templateSlotsForDay) {
      const slot = {
        ...baseSlot,
        date: dateStr,
        attendance: { marked: false, finalized: false }
      };

      const classDoc = classesMap.get(slot.classId);
      if (classDoc && classDoc.trackId) {
        slot.classTrackId = classDoc.trackId;
      }
      const clsYear = classDoc ? normalizeYear(classDoc.year) : '';

      // Check class-specific holiday / half-day in the college calendar and the department holidays
      const classDay = await calendarForClass(calDay, classDoc, dateStr);
      if (classDay?.details?.length) {
        const clsDeptId = classDoc?.deptId ? String(classDoc.deptId) : '';
        const clsDeptCode = classDoc?.deptCode ? String(classDoc.deptCode).trim().toUpperCase() : '';
        const classHol = classDay.details.find(d => {
          if (!['leave', 'holiday', 'vacation', 'exam', 'event'].includes(d.dayType)) return false;
          // BUG-074: Dept-scoped exam/event entries only block that department
          if (d.deptId && clsDeptId && String(d.deptId) !== clsDeptId) return false;
          if (d.deptCode && clsDeptCode && String(d.deptCode).trim().toUpperCase() !== clsDeptCode) return false;
          return !d.year || normalizeYear(d.year) === clsYear;
        });
        if (classHol) {
          slot.status = 'holiday';
          slot.note = classHol.comments || `Academic Calendar: ${classHol.dayType.toUpperCase()}`;
        }

        const halfDay = classDay.details.find(d => d.dayType === 'half-day' && (!d.year || normalizeYear(d.year) === clsYear));
        if (halfDay && halfDay.timing?.end) {
          if (slot.start >= halfDay.timing.end) {
            slot.status = 'cancelled';
            slot.note = 'Half-day schedule: afternoon classes cancelled';
          }
        }
      }

      if (isSunday) {
        slot.status = 'holiday';
        slot.note = 'Sunday';
      }

      // Check teacher leave
      if (onLeave && slot.status === 'scheduled') {
        if (leaveSlot === 'Full Day' || (['FN', 'AN'].includes(leaveSlot) && covers(activeLeave, Number(slot.periodNumber), forenoon))) {
          slot.status = 'leave';
          slot.leaveRequestId = activeLeave._id;
          slot.note = `On Approved Leave (${leaveSlot})`;
        }
      }

      // Check Day Overrides for this class & period (confirmed only per LD9)
      const classOv = dayOverrides.find(ov =>
        String(ov.classId) === String(slot.classId) &&
        ov.period === slot.periodNumber &&
        (!ov.status || ov.status === 'confirmed')
      );

      if (classOv) {
        slot.overrideId = classOv._id;
        if (classOv.type === 'cancelled') {
          slot.status = 'cancelled';
          slot.note = classOv.reason || 'Period cancelled';
        } else if (classOv.type === 'substitute') {
          slot.status = 'substituted';
          const subInfo = readOverrideSlot(classOv.newSlot);
          slot.substituteTeacher = subInfo.teacher || 'Substitute Faculty';
          slot.note = classOv.reason || `Substitute assigned: ${slot.substituteTeacher}`;
        } else if (classOv.type === 'room_change') {
          const roomInfo = readOverrideSlot(classOv.newSlot);
          slot.room = roomInfo.room || slot.room;
          slot.note = classOv.reason || 'Room relocated';
        }
      }

      // Check Attendance status
      const attDoc = dayAttendance.find(att => String(att.classId) === String(slot.classId));
      if (attDoc && Array.isArray(attDoc.periods)) {
        const matchPeriod = attDoc.periods.find(p => (p.periodNumbers || []).includes(slot.periodNumber));
        if (matchPeriod && slot) {
          slot.attendance = {
            marked: true,
            finalized: Boolean(matchPeriod.isFinal),
            present: (matchPeriod.records || []).filter(r => r.status === 'P').length,
            total: (matchPeriod.records || []).length,
            markedAt: matchPeriod.markedAt || null,
            method: (matchPeriod.source && matchPeriod.source.method) || ''
          };
        }
      }

      // Resolve subjectId from Assignment or Subject if missing
      if (!slot.subjectId) {
        const assign = assignments.find(a =>
          String(a.classId) === String(slot.classId) &&
          (normName(a.subjectName) === normName(slot.subject) ||
           (slot.subject && a.subjectName && slot.subject.toLowerCase().includes(a.subjectName.toLowerCase())))
        );
        if (assign?.subjectId) {
          slot.subjectId = String(assign.subjectId);
        } else {
          const matchSub = matchSubjectDoc(slot.subject, subjects);
          if (matchSub) {
            slot.subjectId = String(matchSub._id);
            slot.subjectCode = matchSub.code || matchSub.subjectCode || matchSub.shortForm || slot.subjectCode || '';
            if (matchSub.name) {
              slot.subjectName = matchSub.name;
            }
          }
        }
      }

      const sSess = classSessions.find(cs =>
        cs.date === dateStr &&
        String(cs.classId) === String(slot.classId) &&
        Number(cs.periodNumber) === Number(slot.periodNumber)
      );

      const secDoc = sectionsMap.get(String(slot.classId));
      slot.headTrackId = secDoc?.headTrackId || '';
      slot.sessionId = sSess ? String(sSess._id) : null;
      if (!slot.attendance && sSess?.attendance?.savedAt) {
        slot.attendance = { marked: true, finalized: true };
      }
      slot.attendanceState = (slot.attendance && slot.attendance.marked) || Boolean(sSess?.attendance?.savedAt)
        ? 'marked'
        : (slot.status === 'cancelled'
            ? 'cancelled'
            : (slot.status === 'substituted'
                ? 'substituted'
                : (sSess?.status === 'cancelled' ? 'cancelled' : 'pending')));
      slot.markAttendanceUrl = slot.sessionId
        ? `/teacher/attendance?sessionId=${slot.sessionId}&classId=${slot.classId}&period=${slot.periodNumber}&date=${dateStr}`
        : `/teacher/attendance?classId=${slot.classId}&period=${slot.periodNumber}&date=${dateStr}`;

      daySlots.push(slot);
    }

    // Process Substitute-In Overrides (where this teacher is substituting for another class, confirmed only per LD9)
    const subInOverrides = dayOverrides.filter(ov =>
      ov.type === 'substitute' &&
      (!ov.status || ov.status === 'confirmed') &&
      refMatches(ov.newSlot, idn) &&
      !daySlots.some(s => s.overrideId && String(s.overrideId) === String(ov._id))
    );

    for (const ov of subInOverrides) {
      const classDoc = classesMap.get(String(ov.classId));
      const sectionDoc = sectionsMap.get(String(ov.classId));
      const clsTiming = timingForClass(classDoc, weeklyTemplate.timingSets);
      const subInfo = readOverrideSlot(ov.newSlot);
      const origInfo = readOverrideSlot(ov.originalSlot);

      // Find original section slot for fallback timings/details if available (per-period cover: BUG-055)
      const sectionSlots = TTBlocks.toSlotsObj(sectionDoc?.slots || {});
      const origRaw = Object.values(sectionSlots).find(s => {
        if (!s || s.day !== dayName) return false;
        const startP = parsePeriod(s.period);
        const sSpan = Number(s.span || s.duration || 1) || 1;
        return ov.period >= startP && ov.period < startP + sSpan;
      });

      // BUG-055: Each confirmed substitution override covers EXACTLY its own period (never expand to whole lab block)
      const span = 1;
      const periods = [ov.period];

      let start = '08:30';
      let end = '09:15';
      if (clsTiming && Array.isArray(clsTiming.periods)) {
        const pStartObj = clsTiming.periods.find(p => p.periodNumber === ov.period || p.number === ov.period);
        const pEndObj = clsTiming.periods.find(p => p.periodNumber === (ov.period + span - 1) || p.number === (ov.period + span - 1));
        if (pStartObj?.start) start = pStartObj.start;
        if (pEndObj?.end) end = pEndObj.end;
      }

      const isLab = Boolean(origRaw?.isLab || origRaw?.type === 'Lab');
      const origStartP = origRaw ? parsePeriod(origRaw.period) : null;
      const origBlockSpan = origRaw ? (Number(origRaw.span || origRaw.duration || 1) || 1) : 1;
      const subBlockKey = (origStartP !== null && origBlockSpan > 1) ? `${String(ov.classId || '')}_${origStartP}_${origBlockSpan}` : null;

      const subSlot = {
        key: `${dayName}_${ov.period}`,
        date: dateStr,
        day: dayAbbr(dayName),
        dayFull: dayName,
        classId: ov.classId ? String(ov.classId) : '',
        classTrackId: classDoc?.trackId || sectionDoc?.classTrackId || sectionDoc?.trackId || classDoc?.name || '',
        className: sectionDoc?.className || classDoc?.name || 'Class',
        deptName: sectionDoc?.deptName || classDoc?.deptName || '',
        periodNumber: ov.period,
        span,
        periods,
        start,
        end,
        timingSetCode: clsTiming?.code || 'SET_1',
        subject: subInfo.subject || origInfo.subject || origRaw?.subject || 'Subject',
        subjectName: subInfo.subjectName || origInfo.subjectName || origRaw?.subjectName || 'Subject',
        subjectId: (function() {
          if (origRaw?.subjectId) return String(origRaw.subjectId);
          const rawSub = subInfo.subject || origInfo.subject || origRaw?.subject;
          const mSub = matchSubjectDoc(rawSub, subjects);
          return mSub ? String(mSub._id) : null;
        })(),
        teacher: subInfo.teacher || idn.fullName,
        teacherName: subInfo.teacherName || idn.fullName,
        teacherTrackId: idn.trackId,
        room: subInfo.room || origInfo.room || origRaw?.room || '',
        roomId: subInfo.roomId || origInfo.roomId || origRaw?.roomId || '',
        type: isLab ? 'Lab' : 'Theory',
        isLab,
        combinedWith: [],
        combinedClassIds: [],
        role: 'substitute',
        status: 'scheduled',
        originalTeacher: origInfo.teacher || 'Original Faculty',
        substituteTeacher: null,
        overrideId: ov._id,
        leaveRequestId: null,
        note: ov.reason || `Substitute for ${origInfo.teacher || 'colleague'}`,
        attendance: { marked: false, finalized: false },
        _subBlockKey: subBlockKey
      };

      // Check Attendance for substitute slot
      const attDoc = dayAttendance.find(att => String(att.classId) === String(subSlot.classId));
      if (attDoc && Array.isArray(attDoc.periods)) {
        const matchPeriod = attDoc.periods.find(p => (p.periodNumbers || []).includes(subSlot.periodNumber));
        if (matchPeriod && subSlot) {
          subSlot.attendance = {
            marked: true,
            finalized: Boolean(matchPeriod.isFinal),
            present: (matchPeriod.records || []).filter(r => r.status === 'P').length,
            total: (matchPeriod.records || []).length,
            markedAt: matchPeriod.markedAt || null,
            method: (matchPeriod.source && matchPeriod.source.method) || ''
          };
        }
      }

      const subSess = classSessions.find(cs =>
        cs.date === dateStr &&
        String(cs.classId) === String(subSlot.classId) &&
        Number(cs.periodNumber) === Number(subSlot.periodNumber)
      );

      subSlot.headTrackId = sectionDoc?.headTrackId || '';
      subSlot.sessionId = subSess ? String(subSess._id) : null;
      if (!subSlot.attendance?.marked && subSess?.attendance?.savedAt) {
        subSlot.attendance = { marked: true, finalized: true };
      }
      subSlot.attendanceState = (subSlot.attendance && subSlot.attendance.marked) || Boolean(subSess?.attendance?.savedAt)
        ? 'marked'
        : (subSlot.status === 'cancelled'
            ? 'cancelled'
            : (subSess?.status === 'cancelled' ? 'cancelled' : 'pending'));
      subSlot.markAttendanceUrl = subSlot.sessionId
        ? `/teacher/attendance?sessionId=${subSlot.sessionId}&classId=${subSlot.classId}&period=${subSlot.periodNumber}&date=${dateStr}`
        : `/teacher/attendance?classId=${subSlot.classId}&period=${subSlot.periodNumber}&date=${dateStr}`;

      daySlots.push(subSlot);
    }

    // BUG-055: Also include accepted (not yet confirmed-override) substitute duties per period
    for (const lReq of acceptedLeaveSubs) {
      for (const s of (lReq.substitutions || [])) {
        if (s.date !== dateStr || !['accepted', 'confirmed'].includes(s.status)) continue;
        const isMe = (idn.trackId && s.substituteTeacherTrackId === idn.trackId) || (idn._id && s.substituteTeacherId && String(s.substituteTeacherId) === String(idn._id));
        if (!isMe) continue;
        const pNum = Number(s.periodNumber);
        const cIdStr = s.classId ? String(s.classId) : '';
        if (daySlots.some(ds => ds.role === 'substitute' && String(ds.classId || '') === cIdStr && Number(ds.periodNumber) === pNum)) continue;
        const classDoc = classesMap.get(cIdStr);
        const sectionDoc = sectionsMap.get(cIdStr);
        const clsTiming = timingForClass(classDoc, weeklyTemplate.timingSets);
        const sectionSlots = TTBlocks.toSlotsObj(sectionDoc?.slots || {});
        const origRaw = Object.values(sectionSlots).find(rs => {
          if (!rs || rs.day !== dayName) return false;
          const sp = parsePeriod(rs.period);
          const sSpan = Number(rs.span || rs.duration || 1) || 1;
          return pNum >= sp && pNum < sp + sSpan;
        });
        let start = '08:30';
        let end = '09:15';
        if (clsTiming && Array.isArray(clsTiming.periods)) {
          const pObj = clsTiming.periods.find(p => p.periodNumber === pNum || p.number === pNum);
          if (pObj?.start) start = pObj.start;
          if (pObj?.end) end = pObj.end;
        }
        const isLab = Boolean(origRaw?.isLab || origRaw?.type === 'Lab');
        daySlots.push({
          key: `${dayName}_${pNum}`,
          date: dateStr,
          day: dayAbbr(dayName),
          dayFull: dayName,
          classId: cIdStr,
          classTrackId: classDoc?.trackId || sectionDoc?.classTrackId || sectionDoc?.trackId || classDoc?.name || '',
          className: s.className || sectionDoc?.className || classDoc?.name || 'Class',
          deptName: sectionDoc?.deptName || classDoc?.deptName || '',
          periodNumber: pNum,
          span: 1,
          periods: [pNum],
          start,
          end,
          timingSetCode: clsTiming?.code || 'SET_1',
          subject: s.subjectName || origRaw?.subject || 'Subject',
          subjectName: s.subjectName || origRaw?.subjectName || 'Subject',
          subjectCode: s.subjectCode || origRaw?.subjectCode || '',
          teacher: idn.fullName,
          teacherName: idn.fullName,
          teacherTrackId: idn.trackId,
          room: s.hallNo || origRaw?.room || '',
          type: isLab ? 'Lab' : 'Theory',
          isLab,
          combinedWith: [],
          combinedClassIds: [],
          role: 'substitute',
          status: 'scheduled',
          substituteStatus: s.status,
          originalTeacher: lReq.teacherName || 'Original Faculty',
          substituteTeacher: null,
          overrideId: null,
          leaveRequestId: lReq._id,
          note: s.status === 'accepted'
            ? `Accepted cover for ${lReq.teacherName || 'colleague'} (awaiting final approval)`
            : `Substitute for ${lReq.teacherName || 'colleague'}`,
          attendance: { marked: false, finalized: false },
          attendanceState: 'pending',
          markAttendanceUrl: `/teacher/attendance?classId=${cIdStr}&period=${pNum}&date=${dateStr}`,
          _subBlockKey: (origRaw && (Number(origRaw.span || origRaw.duration || 1) || 1) > 1)
            ? `${cIdStr}_${parsePeriod(origRaw.period)}_${Number(origRaw.span || origRaw.duration || 1) || 1}`
            : null
        });
      }
    }

    // Sort day's slots by period number
    daySlots.sort((a, b) => a.periodNumber - b.periodNumber);

    // Collapse adjacent substitute periods that belong to the same underlying multi-period block (double/lab)
    // while leaving separate single periods and partial lab covers untouched.
    const mergedDaySlots = [];
    for (const sl of daySlots) {
      const prev = mergedDaySlots.length ? mergedDaySlots[mergedDaySlots.length - 1] : null;
      const sameBlock = Boolean(
        prev &&
        prev.role === 'substitute' &&
        sl.role === 'substitute' &&
        prev._subBlockKey &&
        prev._subBlockKey === sl._subBlockKey &&
        prev.originalTeacher === sl.originalTeacher &&
        prev.subject === sl.subject &&
        prev.room === sl.room &&
        (prev.substituteStatus || '') === (sl.substituteStatus || '') &&
        Number(sl.periodNumber) === Number(prev.periodNumber) + Number(prev.span || 1)
      );
      if (sameBlock) {
        const nextPeriods = Array.from(new Set([...(prev.periods || [prev.periodNumber]), ...(sl.periods || [sl.periodNumber])])).sort((a, b) => a - b);
        prev.periods = nextPeriods;
        prev.span = nextPeriods.length;
        prev.end = sl.end;
      } else {
        mergedDaySlots.push(sl);
      }
    }
    for (const sl of mergedDaySlots) {
      if (sl && '_subBlockKey' in sl) delete sl._subBlockKey;
    }

    daysResult.push({
      date: dateStr,
      day: dayAbbr(dayName),
      dayFull: dayName,
      isHoliday,
      holidayReason,
      saturdayFollows: followedDay,
      onLeave,
      leaveSlot,
      slots: mergedDaySlots
    });
  }

  return daysResult;
}

/**
 * Returns active PUB-19 "New timetable from <date>" notices for a teacher across
 * any class they teach in Production or in a visible committed push.
 */
async function getTeacherActiveNotices(idn, prodSections = null, classesMap = null, now = new Date()) {
  if (!idn || !isTsQueryable(M.TimetableCommit, 'find')) return [];
  const commits = await execTsQuery(
    M.TimetableCommit.find({ status: { $in: ['committed', 'deployed', 'deployed_with_warnings'] } })
  );
  if (!Array.isArray(commits) || !commits.length) return [];

  const sectionsList = Array.isArray(prodSections)
    ? prodSections
    : (await getProductionSections(now)) || [];
  const secByClass = new Map(sectionsList.map(s => [String(s.classId), s]));

  const notices = [];
  for (const commit of commits) {
    if (!commit || !Array.isArray(commit.classIds)) continue;
    for (let i = 0; i < commit.classIds.length; i++) {
      const cid = commit.classIds[i];
      if (!cid) continue;
      const cidStr = String(cid);
      const notice = buildCommitNotice(commit, cid, now);
      if (!notice) continue;

      const sec = secByClass.get(cidStr);
      const cls = classesMap ? classesMap.get(cidStr) : null;
      const className = sec?.className || cls?.name || (commit.classNames || [])[i] || '';
      const prodSlots = sec?.slots || {};
      const teachesInProd = Object.values(TTBlocks.toSlotsObj(prodSlots)).some(s => s && !s.isSpanContinuation && refMatches(s, idn));
      let teachesInCommit = false;
      if (!teachesInProd && commit.status === 'committed') {
        const resolved = await resolveCommittedMatrixForClass(commit, cid, className, prodSlots);
        teachesInCommit = Object.values(resolved.slots || {}).some(s => s && !s.isSpanContinuation && refMatches(s, idn));
      }
      if (teachesInProd || teachesInCommit) {
        notices.push({ ...notice, classId: cidStr, className });
      }
    }
  }
  return notices;
}

/**
 * Phase 10 Task 10.5 (Rule FEAT-11): "What changed for me".
 * From the view run, returns each teacher's own week before and after for active committed pushes,
 * with changed/moved slots marked cleanly (pairing moves within a class+subject).
 */
async function getTeacherCommitChanges(idn, options = {}) {
  const now = options?.now ? new Date(options.now) : new Date();
  const empty = { hasChanges: false, commitTrackIds: [], effectiveDateKeys: [], beforeWeek: [], afterWeek: [], changes: [] };
  if (!idn || !isTsQueryable(M.TimetableCommit, 'find')) return empty;

  const commits = await execTsQuery(M.TimetableCommit.find({ status: 'committed' }));
  if (!Array.isArray(commits) || !commits.length) return empty;

  const [sections, timingSets, classes] = await Promise.all([
    getProductionSections(),
    getTimingSets(),
    isTsQueryable(M.Class, 'find') ? (execTsQuery(M.Class.find({})) || []) : []
  ]);
  const secByClass = new Map((sections || []).map(s => [String(s.classId), s]));
  const classesMap = new Map((classes || []).map(c => [String(c._id), c]));
  const dayOrder = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  const beforeWeek = [];
  const afterWeek = [];
  const changes = [];
  const commitTrackIds = new Set();
  const effectiveDateKeys = new Set();

  for (const commit of commits) {
    if (!commit || !Array.isArray(commit.classIds)) continue;
    for (let i = 0; i < commit.classIds.length; i++) {
      const cid = commit.classIds[i];
      if (!cid || !isClassViewRunReady(commit, cid, now)) continue;
      const cidStr = String(cid);
      const sec = secByClass.get(cidStr) || { classId: cid, className: (commit.classNames || [])[i] || '' };
      const cls = classesMap.get(cidStr) || null;
      const className = sec.className || cls?.name || (commit.classNames || [])[i] || 'Class';
      const prodSlots = sec.slots || {};
      const committed = await resolveCommittedMatrixForClass(commit, cid, className, prodSlots);

      const extractMine = (slotsObj, sourceKind) => {
        const out = [];
        for (const [k, raw] of Object.entries(TTBlocks.toSlotsObj(slotsObj || {}))) {
          if (!raw || raw.isSpanContinuation || Number(raw.spanIndex) > 0) continue;
          if (!refMatches(raw, idn)) continue;
          const slotTiming = timingForClass(cls, timingSets, sec, raw);
          const item = normalizeProdSlot(k, raw, { ...sec, className }, cls, slotTiming, timingSets, classes);
          item.sourceKind = sourceKind;
          item.commitTrackId = commit.trackId;
          item.effectiveDateKey = commit.effectiveDateKey || '';
          out.push(item);
        }
        return out;
      };

      const mineBefore = extractMine(prodSlots, 'before');
      const mineAfter = extractMine(committed.slots || {}, 'after');
      if (!mineBefore.length && !mineAfter.length) continue;

      const afterByKey = new Map(mineAfter.map(s => [`${s.dayFull}_${s.periodNumber}`, s]));
      const beforeByKey = new Map(mineBefore.map(s => [`${s.dayFull}_${s.periodNumber}`, s]));

      const removedList = [];
      const addedList = [];

      for (const b of mineBefore) {
        const key = `${b.dayFull}_${b.periodNumber}`;
        const a = afterByKey.get(key);
        if (a && areSlotsEqual(normalizeSlot(b), normalizeSlot(a))) {
          beforeWeek.push({ ...b, changeState: 'unchanged' });
        } else if (a) {
          beforeWeek.push({ ...b, changeState: 'modified' });
          afterWeek.push({ ...a, changeState: 'modified' });
          changes.push({
            kind: 'modified',
            commitTrackId: commit.trackId,
            effectiveDateKey: commit.effectiveDateKey || '',
            classId: cidStr,
            className,
            subject: a.subject || b.subject,
            before: b,
            after: a
          });
        } else {
          removedList.push(b);
        }
      }

      for (const a of mineAfter) {
        const key = `${a.dayFull}_${a.periodNumber}`;
        if (!beforeByKey.has(key)) {
          addedList.push(a);
        } else {
          const b = beforeByKey.get(key);
          if (areSlotsEqual(normalizeSlot(b), normalizeSlot(a))) {
            afterWeek.push({ ...a, changeState: 'unchanged' });
          }
        }
      }

      // Pair removed + added with matching subject (within class) as a 'moved' change
      const usedAdded = new Set();
      for (const rem of removedList) {
        const matchIdx = addedList.findIndex((add, idx) =>
          !usedAdded.has(idx) &&
          normName(add.subject) &&
          normName(add.subject) === normName(rem.subject)
        );
        if (matchIdx >= 0) {
          usedAdded.add(matchIdx);
          const add = addedList[matchIdx];
          beforeWeek.push({ ...rem, changeState: 'moved_out', movedTo: { day: add.day, dayFull: add.dayFull, periodNumber: add.periodNumber, room: add.room } });
          afterWeek.push({ ...add, changeState: 'moved_in', movedFrom: { day: rem.day, dayFull: rem.dayFull, periodNumber: rem.periodNumber, room: rem.room } });
          changes.push({
            kind: 'moved',
            commitTrackId: commit.trackId,
            effectiveDateKey: commit.effectiveDateKey || '',
            classId: cidStr,
            className,
            subject: add.subject || rem.subject,
            before: rem,
            after: add
          });
        } else {
          beforeWeek.push({ ...rem, changeState: 'removed' });
          changes.push({
            kind: 'removed',
            commitTrackId: commit.trackId,
            effectiveDateKey: commit.effectiveDateKey || '',
            classId: cidStr,
            className,
            subject: rem.subject,
            before: rem,
            after: null
          });
        }
      }

      addedList.forEach((add, idx) => {
        if (usedAdded.has(idx)) return;
        afterWeek.push({ ...add, changeState: 'added' });
        changes.push({
          kind: 'added',
          commitTrackId: commit.trackId,
          effectiveDateKey: commit.effectiveDateKey || '',
          classId: cidStr,
          className,
          subject: add.subject,
          before: null,
          after: add
        });
      });

      if (changes.some(ch => ch.commitTrackId === commit.trackId && ch.classId === cidStr)) {
        commitTrackIds.add(commit.trackId);
        if (commit.effectiveDateKey) effectiveDateKeys.add(commit.effectiveDateKey);
      }
    }
  }

  const sortWeek = (arr) => arr.sort((a, b) => {
    const dc = dayOrder.indexOf(a.dayFull) - dayOrder.indexOf(b.dayFull);
    return dc !== 0 ? dc : Number(a.periodNumber || 0) - Number(b.periodNumber || 0);
  });
  sortWeek(beforeWeek);
  sortWeek(afterWeek);

  return {
    hasChanges: changes.length > 0,
    commitTrackIds: Array.from(commitTrackIds),
    effectiveDateKeys: Array.from(effectiveDateKeys),
    beforeWeek,
    afterWeek,
    changes
  };
}

/**
 * Resolve a teacher's currently active slot and target Room document.
 * Used by both POST /boards/pair-by-code and POST /boards/wake-up.
 */
async function resolveTeacherCurrentSlotAndRoom(user, customTime = null) {
  const idn = await getTeacherIdentity(user);
  if (!idn) {
    return { ok: false, reason: 'NO_TEACHER_PROFILE', slot: null, room: null, classDoc: null };
  }

  const { dateStr, hhmm } = await nowParts(customTime || new Date());
  const days = await resolveTeacherRange(idn, dateStr, dateStr);
  const today = (days && days[0]) || { slots: [] };
  const slots = Array.isArray(today.slots) ? today.slots : [];

  const toMin = (t) => {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
    return m ? (+m[1]) * 60 + (+m[2]) : NaN;
  };
  const nowMin = toMin(hhmm);

  const activeSlots = slots.filter(s => {
    if (!s || s.status === 'cancelled') return false;
    if (s.status === 'substituted' && s.role === 'owner') return false;
    const st = toMin(s.start);
    const en = toMin(s.end);
    return !isNaN(st) && !isNaN(en) && nowMin >= st && nowMin <= en;
  });

  const slot = activeSlots.find(s => !s.isSpanContinuation) || activeSlots[0] || null;
  if (!slot) {
    return { ok: false, reason: 'NO_CURRENT_SLOT', slot: null, room: null, classDoc: null, dateStr, hhmm };
  }

  let classDoc = null;
  if (slot.classId && mongoose.isValidObjectId(slot.classId)) {
    classDoc = await M.Class.findById(slot.classId).lean();
  }

  let room = null;
  if (slot.roomId && mongoose.isValidObjectId(slot.roomId)) {
    room = await M.Room.findById(slot.roomId).lean();
  }
  const cleanRoomName = str => String(str || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  const targetRoomName = String(slot.room || '').trim();
  if (!room && targetRoomName) {
    const allRooms = await M.Room.find({ status: { $ne: 'Inactive' } }).lean();
    room = (allRooms || []).find(r =>
      (r.hallNo && String(r.hallNo).trim().toLowerCase() === targetRoomName.toLowerCase()) ||
      (r.hallNo && cleanRoomName(r.hallNo) === cleanRoomName(targetRoomName)) ||
      (r.name && cleanRoomName(r.name) === cleanRoomName(targetRoomName))
    ) || null;
  }
  if (!room && classDoc) {
    if (classDoc.roomId && mongoose.isValidObjectId(classDoc.roomId)) {
      room = await M.Room.findById(classDoc.roomId).lean();
    }
    if (!room && classDoc.hallNo) {
      const allRooms = await M.Room.find({ status: { $ne: 'Inactive' } }).lean();
      room = (allRooms || []).find(r =>
        (r.hallNo && String(r.hallNo).trim().toLowerCase() === String(classDoc.hallNo).trim().toLowerCase()) ||
        (r.hallNo && cleanRoomName(r.hallNo) === cleanRoomName(classDoc.hallNo))
      ) || null;
    }
  }

  if (!room) {
    return { ok: false, reason: 'NO_ROOM_FOR_SLOT', slot, room: null, classDoc, dateStr, hhmm };
  }

  return { ok: true, reason: null, slot, room, classDoc, dateStr, hhmm };
}

module.exports = {
  normalizeProdSlot,
  readOverrideSlot,
  buildOverrideSlot,
  getTeacherIdentity,
  refMatches,
  getTimingSets,
  timingForClass,
  sessionOfPeriod,
  buildWeeklyTemplate,
  hasOwnSaturday,
  resolveTeacherRange,
  resolveTeacherCurrentSlotAndRoom,
  getTeacherActiveNotices,
  getTeacherCommitChanges,
  getProductionSections,
  invalidateProductionCache,
  normName,
  parsePeriod,
  dayFull,
  dayAbbr,
  normalizeYear
};
