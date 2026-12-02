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
const { isSudoAdmin } = require('./access');
const {
  getTimetable,
  resolveCommittedMatrixForClass,
  isClassViewRunReady,
  buildCommitNotice,
  gridToSlotsObj
} = require('../services/timetableEffective');
const { areSlotsEqual, normalizeSlot } = require('../services/timetableDiff');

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
    return _timingCache.docs;
  }
  let docs = isTsQueryable(M.TimingSet, 'find') ? (await execTsQuery(M.TimingSet.find({}))) || [] : [];
  if (!docs || !docs.length) {
    docs = [
      {
        code: 'SET_1',
        name: 'Timing Set 1 (Years 1-2)',
        lunchAfter: 5,
        isDefault: true,
        periods: [
          { periodNumber: 1, number: 1, start: '08:30', end: '09:15', label: 'Period 1', isBreak: false, breakType: 'None' },
          { periodNumber: 2, number: 2, start: '09:15', end: '10:00', label: 'Period 2', isBreak: false, breakType: 'None' },
          { periodNumber: 0, number: 0, start: '10:00', end: '10:15', label: 'Morning Break', isBreak: true, breakType: 'Interval' },
          { periodNumber: 3, number: 3, start: '10:15', end: '11:00', label: 'Period 3', isBreak: false, breakType: 'None' },
          { periodNumber: 4, number: 4, start: '11:00', end: '11:45', label: 'Period 4', isBreak: false, breakType: 'None' },
          { periodNumber: 5, number: 5, start: '11:45', end: '12:30', label: 'Period 5', isBreak: false, breakType: 'None' },
          { periodNumber: 0, number: 0, start: '12:30', end: '13:15', label: 'Lunch Break', isBreak: true, breakType: 'Lunch' },
          { periodNumber: 6, number: 6, start: '13:15', end: '14:00', label: 'Period 6', isBreak: false, breakType: 'None' },
          { periodNumber: 7, number: 7, start: '14:00', end: '14:45', label: 'Period 7', isBreak: false, breakType: 'None' },
          { periodNumber: 0, number: 0, start: '14:45', end: '15:00', label: 'Tea Break', isBreak: true, breakType: 'Tea' },
          { periodNumber: 8, number: 8, start: '15:00', end: '15:45', label: 'Period 8', isBreak: false, breakType: 'None' },
          { periodNumber: 9, number: 9, start: '15:45', end: '16:30', label: 'Period 9', isBreak: false, breakType: 'None' }
        ]
      },
      {
        code: 'SET_2',
        name: 'Timing Set 2 (Years 3-4)',
        lunchAfter: 6,
        isDefault: false,
        periods: [
          { periodNumber: 1, number: 1, start: '08:30', end: '09:15', label: 'Period 1', isBreak: false, breakType: 'None' },
          { periodNumber: 2, number: 2, start: '09:15', end: '10:00', label: 'Period 2', isBreak: false, breakType: 'None' },
          { periodNumber: 0, number: 0, start: '10:00', end: '10:15', label: 'Morning Break', isBreak: true, breakType: 'Interval' },
          { periodNumber: 3, number: 3, start: '10:15', end: '11:00', label: 'Period 3', isBreak: false, breakType: 'None' },
          { periodNumber: 4, number: 4, start: '11:00', end: '11:45', label: 'Period 4', isBreak: false, breakType: 'None' },
          { periodNumber: 5, number: 5, start: '11:45', end: '12:30', label: 'Period 5', isBreak: false, breakType: 'None' },
          { periodNumber: 6, number: 6, start: '12:30', end: '13:15', label: 'Period 6', isBreak: false, breakType: 'None' },
          { periodNumber: 0, number: 0, start: '13:15', end: '14:00', label: 'Lunch Break', isBreak: true, breakType: 'Lunch' },
          { periodNumber: 7, number: 7, start: '14:00', end: '14:45', label: 'Period 7', isBreak: false, breakType: 'None' },
          { periodNumber: 0, number: 0, start: '14:45', end: '15:00', label: 'Tea Break', isBreak: true, breakType: 'Tea' },
          { periodNumber: 8, number: 8, start: '15:00', end: '15:45', label: 'Period 8', isBreak: false, breakType: 'None' },
          { periodNumber: 9, number: 9, start: '15:45', end: '16:30', label: 'Period 9', isBreak: false, breakType: 'None' }
        ]
      }
    ];
  } else {
    const s1 = docs.find(s => s.code === 'SET_1');
    if (s1 && (s1.lunchAfter === 6 || !s1.periods || !s1.periods.some(p => p.isBreak && p.start === '12:30'))) {
      s1.lunchAfter = 5;
      s1.periods = [
        { periodNumber: 1, number: 1, start: '08:30', end: '09:15', label: 'Period 1', isBreak: false, breakType: 'None' },
        { periodNumber: 2, number: 2, start: '09:15', end: '10:00', label: 'Period 2', isBreak: false, breakType: 'None' },
        { periodNumber: 0, number: 0, start: '10:00', end: '10:15', label: 'Morning Break', isBreak: true, breakType: 'Interval' },
        { periodNumber: 3, number: 3, start: '10:15', end: '11:00', label: 'Period 3', isBreak: false, breakType: 'None' },
        { periodNumber: 4, number: 4, start: '11:00', end: '11:45', label: 'Period 4', isBreak: false, breakType: 'None' },
        { periodNumber: 5, number: 5, start: '11:45', end: '12:30', label: 'Period 5', isBreak: false, breakType: 'None' },
        { periodNumber: 0, number: 0, start: '12:30', end: '13:15', label: 'Lunch Break', isBreak: true, breakType: 'Lunch' },
        { periodNumber: 6, number: 6, start: '13:15', end: '14:00', label: 'Period 6', isBreak: false, breakType: 'None' },
        { periodNumber: 7, number: 7, start: '14:00', end: '14:45', label: 'Period 7', isBreak: false, breakType: 'None' },
        { periodNumber: 0, number: 0, start: '14:45', end: '15:00', label: 'Tea Break', isBreak: true, breakType: 'Tea' },
        { periodNumber: 8, number: 8, start: '15:00', end: '15:45', label: 'Period 8', isBreak: false, breakType: 'None' },
        { periodNumber: 9, number: 9, start: '15:45', end: '16:30', label: 'Period 9', isBreak: false, breakType: 'None' }
      ];
      if (isTsQueryable(M.TimingSet, 'updateOne')) {
        M.TimingSet.updateOne({ code: 'SET_1' }, { $set: { lunchAfter: 5, periods: s1.periods } }).catch(() => {});
      }
    }
  }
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
  const lunchAfter = set?.lunchAfter || 6;
  return Number(p) <= lunchAfter ? 'FN' : 'AN';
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
  const combinedWith = Array.isArray(raw.combinedWith) ? raw.combinedWith.filter(Boolean) : [];
  const isCombined = raw.type === 'Combined' || combinedWith.length > 0;
  const combinedClassIds = [];
  if (Array.isArray(allClasses)) {
    combinedWith.forEach(name => {
      const found = allClasses.find(c => c.name && c.name.toLowerCase().trim() === name.toLowerCase().trim());
      if (found) combinedClassIds.push(String(found._id));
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
    subject: raw.subject || raw.subjectName || '',
    subjectName: raw.subjectName || raw.subject || '',
    subjectId: raw.subjectId ? String(raw.subjectId) : null,
    teacher: raw.teacher || raw.teacherName || '',
    teacherName: raw.teacherName || raw.teacher || '',
    teacherTrackId: raw.teacherTrackId || '',
    room: raw.room || raw.hallNo || '',
    type,
    isLab,
    isCombined,
    combinedWith,
    combinedClassIds,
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
            if (!canonical.subjectName || canonical.subjectName === 'Subject') {
              canonical.subjectName = matchSub.name || canonical.subject;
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
    isTsQueryable(M.Assignment, 'find') ? (await execTsQuery(M.Assignment.find({}))) || [] : [],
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

  // Query attendance in date range
  const classAttendanceRecords = isTsQueryable(M.ClassAttendance, 'find') ? (await execTsQuery(M.ClassAttendance.find({
    date: { $gte: fromDate, $lte: toDate }
  }))) || [] : [];

  const classSessions = isTsQueryable(M.ClassSession, 'find')
    ? (await execTsQuery(M.ClassSession.find({ date: { $in: dateStrings } }))) || []
    : [];

  const daysResult = [];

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

    // Process weekly template slots for this day, replacing committed classes via getTimetable(classId, dateStr) (PUB-15)
    let baseTemplateForDay = weeklyTemplate.slots.filter(s => s.dayFull === dayName);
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
          for (const [k, raw] of Object.entries(secSlots)) {
            if (!raw || raw.isSpanContinuation || Number(raw.spanIndex) > 0) continue;
            if (dayFull(raw.day) !== dayName) continue;
            if (!refMatches(raw, idn)) continue;
            const slotTiming = timingForClass(classDoc, weeklyTemplate.timingSets, secDoc, raw);
            const canonical = normalizeProdSlot(k, raw, secDoc, classDoc, slotTiming, weeklyTemplate.timingSets, classes);
            canonical.commitTrackId = resolved.commitTrackId || null;
            canonical.source = 'committed';
            committedSlotsForDay.push(canonical);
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

      // Check class-specific holiday / half-day in CalendarDay
      if (calDay?.details?.length) {
        const classHol = calDay.details.find(d => {
          if (!['leave', 'holiday', 'vacation', 'exam', 'event'].includes(d.dayType)) return false;
          return !d.year || normalizeYear(d.year) === clsYear;
        });
        if (classHol) {
          slot.status = 'holiday';
          slot.note = classHol.comments || `Academic Calendar: ${classHol.dayType.toUpperCase()}`;
        }

        const halfDay = calDay.details.find(d => d.dayType === 'half-day' && (!d.year || normalizeYear(d.year) === clsYear));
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
        const pSession = sessionOfPeriod(weeklyTemplate.timingSets.find(ts => ts.code === slot.timingSetCode), slot.periodNumber);
        if (leaveSlot === 'Full Day' || leaveSlot === pSession) {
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
            if (!slot.subjectName || slot.subjectName === 'Subject') {
              slot.subjectName = matchSub.name || slot.subject;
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

      // Find original section slot for fallback timings/details if available
      const sectionSlots = TTBlocks.toSlotsObj(sectionDoc?.slots || {});
      const origRaw = Object.values(sectionSlots).find(s => s && s.day === dayName && parsePeriod(s.period) === ov.period);

      const span = Number(origRaw?.span || origRaw?.duration || 1) || 1;
      const periods = Array.from({ length: span }, (_, i) => ov.period + i);

      let start = '08:30';
      let end = '09:15';
      if (clsTiming && Array.isArray(clsTiming.periods)) {
        const pStartObj = clsTiming.periods.find(p => p.periodNumber === ov.period || p.number === ov.period);
        const pEndObj = clsTiming.periods.find(p => p.periodNumber === (ov.period + span - 1) || p.number === (ov.period + span - 1));
        if (pStartObj?.start) start = pStartObj.start;
        if (pEndObj?.end) end = pEndObj.end;
      }

      const isLab = Boolean(origRaw?.isLab || origRaw?.type === 'Lab');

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
        attendance: { marked: false, finalized: false }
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

    // Sort day's slots by period number
    daySlots.sort((a, b) => a.periodNumber - b.periodNumber);

    daysResult.push({
      date: dateStr,
      day: dayAbbr(dayName),
      dayFull: dayName,
      isHoliday,
      holidayReason,
      onLeave,
      leaveSlot,
      slots: daySlots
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
  resolveTeacherRange,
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
