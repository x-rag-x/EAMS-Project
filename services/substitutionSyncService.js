'use strict';

/**
 * services/substitutionSyncService.js
 * 1. Builds the affected timetable periods + pre-ranked free substitute candidates for a faculty leave request.
 * 2. Syncs an approved/accepted substitution into Manage X Matrix (M.MxmDay, M.MxmOp, M.MxmVersion),
 *    live ClassSession, and effective Timetable cache so class & teacher manage matrices auto-update.
 */

const mongoose = require('mongoose');
const M = require('../models');
const { getFreeTeachers } = require('../utils/freeTeachers');
const timetableEffective = require('./timetableEffective');
const mxmService = require('./mxmService');
const { coverCounts, coverText } = require('./coverDuties');
const { covers, forenoonPeriods } = require('../utils/staffLeave');

const PER_DUTY = 12; // score lost for each cover duty above the lowest count

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function safeOid(val) {
  if (!val) return null;
  if (val instanceof mongoose.Types.ObjectId) return val;
  return mongoose.isValidObjectId(val) ? new mongoose.Types.ObjectId(String(val)) : null;
}

function normStr(v) {
  return String(v == null ? '' : v).trim().toLowerCase();
}

function weekdayOfYmd(ymd) {
  const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return WEEKDAYS[dt.getUTCDay()] || '';
}

function enumerateLeaveDates(leaveReq, maxDays = 14) {
  if (Array.isArray(leaveReq.dates) && leaveReq.dates.length > 0) {
    return leaveReq.dates
      .map(d => String(d || '').trim().slice(0, 10))
      .filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .slice(0, maxDays);
  }
  const from = String(leaveReq.fromDate || '').trim().slice(0, 10);
  const to = String(leaveReq.toDate || from).trim().slice(0, 10);
  const m1 = from.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const m2 = to.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m1) return [];
  const start = Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]));
  const end = m2 ? Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3])) : start;
  const out = [];
  for (let ms = start; ms <= end && out.length < maxDays; ms += 86400000) {
    const dt = new Date(ms);
    if (dt.getUTCDay() === 0) continue; // skip Sunday
    out.push(dt.toISOString().slice(0, 10));
  }
  return out;
}

function slotMatchesTeacher(slotObj, leaveReq) {
  if (!slotObj || typeof slotObj !== 'object') return false;
  const tId = leaveReq.teacherId ? String(leaveReq.teacherId) : '';
  const tTrack = normStr(leaveReq.teacherTrackId);
  const tName = normStr(leaveReq.teacherName);

  const checkOne = (entry) => {
    if (!entry || typeof entry !== 'object') return false;
    if (tId && entry.teacherId && String(entry.teacherId) === tId) return true;
    if (tTrack && entry.teacherTrackId && normStr(entry.teacherTrackId) === tTrack) return true;
    const nm = normStr(entry.teacher || entry.teacherName || entry.facultyName);
    if (tName && nm && nm === tName) return true;
    return false;
  };

  if (checkOne(slotObj)) return true;
  if (Array.isArray(slotObj.coTeachers) && slotObj.coTeachers.some(checkOne)) return true;
  return false;
}

function normalizeSlotsContainer(rawSlots) {
  if (!rawSlots) return {};
  if (rawSlots instanceof Map) {
    const out = {};
    for (const [k, v] of rawSlots.entries()) out[k] = v;
    return out;
  }
  return typeof rawSlots === 'object' ? rawSlots : {};
}

function extractDayPeriodSlots(slotsObj, weekday) {
  const results = [];
  if (!slotsObj || typeof slotsObj !== 'object') return results;

  // Format A: { Monday: { "1": {...}, "2": {...} } } or { Monday: [...] }
  const dayVal = slotsObj[weekday] || slotsObj[weekday.toLowerCase()] || slotsObj[weekday.slice(0, 3)];
  if (dayVal) {
    if (Array.isArray(dayVal)) {
      dayVal.forEach((entry, idx) => {
        if (!entry || typeof entry !== 'object') return;
        const p = Number(entry.period || entry.periodNumber || (idx + 1));
        if (p > 0) results.push({ periodNumber: p, entry });
      });
    } else if (typeof dayVal === 'object') {
      Object.entries(dayVal).forEach(([k, entry]) => {
        if (!entry || typeof entry !== 'object') return;
        const p = Number(entry.period || entry.periodNumber || String(k).replace(/^\D+/, ''));
        if (p > 0) results.push({ periodNumber: p, entry });
      });
    }
    if (results.length > 0) return results;
  }

  // Format B: Flat keys like "Monday-1", "Monday_P1", "Mon-1"
  const dayLower = weekday.toLowerCase();
  const dayShort = dayLower.slice(0, 3);
  Object.entries(slotsObj).forEach(([key, entry]) => {
    if (!entry || typeof entry !== 'object') return;
    const m = String(key).match(/^([A-Za-z]+)[-_:\s]+P?(\d+)$/i);
    if (!m) return;
    const kd = m[1].toLowerCase();
    if (kd === dayLower || kd === dayShort) {
      const p = Number(m[2]);
      if (p > 0) results.push({ periodNumber: p, entry });
    }
  });

  return results;
}

/**
 * Returns all affected production timetable periods for a faculty leave request,
 * merged with existing substitution subdocs and pre-ranked free substitute candidates.
 */

function isExcludedLeadershipRole(t) {
  if (!t || typeof t !== 'object') return true;
  if (t.isHod === true || t.isPrincipal === true || t.isSudo === true) return true;
  const role = normStr(t.role);
  if (['hod', 'principal', 'sudo'].includes(role)) return true;
  const desig = normStr(t.designation);
  if (/\bhod\b|head of dep|principal|dean/.test(desig)) return true;
  const specials = Array.isArray(t.specials) ? t.specials : [];
  if (specials.some(s => ['isHod', 'isPrincipal', 'isSudo'].includes(typeof s === 'string' ? s : s && s.option))) return true;
  return false;
}

function designationJuniorScore(designation) {
  const d = normStr(designation);
  if (/tutor|teaching fellow|lab instructor|demonstrator|lecturer|instructor/.test(d)) return { score: 35, rankLabel: 'Junior / Lecturer' };
  if (/assistant|asst\.?/.test(d)) return { score: 25, rankLabel: 'Assistant Prof.' };
  if (/associate|assoc\.?/.test(d)) return { score: 12, rankLabel: 'Associate Prof.' };
  if (/professor|\bprof\b/.test(d)) return { score: 4, rankLabel: 'Professor' };
  return { score: 22, rankLabel: designation || 'Faculty' };
}

/**
 * TTC Auto-Suggest ranking algorithm:
 * 1. Hard-excludes HODs, Acting HODs, Principal, Sudo, teachers on leave, and teachers busy in that period.
 * 2. Prioritizes lesser role / junior designation first.
 * 3. Prioritizes lesser weekly & daily workload.
 * 4. Rewards faculty who recently took leave (reciprocity).
 * 5. Applies a +30% score boost to faculty who already teach the affected class.
 * 6. Puts those with the fewest cover duties this semester first.
 */
async function autoSuggestSubstitutes({ dateStr, periodNumber, classId = null, deptCode = '', excludeTeacherTrackIds = [], covers = null }) {
  const pNum = Number(periodNumber);
  const weekday = weekdayOfYmd(dateStr) || 'Monday';
  const excludeSet = new Set((excludeTeacherTrackIds || []).map(x => normStr(x)).filter(Boolean));
  const targetClassIdStr = classId ? String(classId) : '';
  const targetDeptNorm = normStr(deptCode);

  const sixtyDaysAgo = new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10);

  const [teachers, timetables, leavesOnDate, recentLeaves, actingHods, duties, coveringNow] = await Promise.all([
    M.Teacher.find({ status: { $ne: 'archived' } })
      .select('_id trackId name fullName role designation deptId deptCode department isHod isPrincipal isSudo specials')
      .lean(),
    M.SectionTimetable.find({}).lean(),
    M.TeacherLeaveRequest.find({
      status: { $in: ['approved', 'Approved', 'pending_principal'] },
      fromDate: { $lte: dateStr },
      toDate: { $gte: dateStr }
    }).select('teacherId teacherTrackId').lean().catch(() => []),
    M.TeacherLeaveRequest.find({
      status: { $in: ['approved', 'Approved'] },
      toDate: { $gte: sixtyDaysAgo, $lt: dateStr }
    }).select('teacherId teacherTrackId').lean().catch(() => []),
    M.ActingRole ? M.ActingRole.find({
      role: 'hod',
      status: { $in: ['active', 'pending'] },
      from: { $lte: dateStr },
      to: { $gte: dateStr }
    }).select('holderTrackId').lean().catch(() => []) : Promise.resolve([]),
    covers || coverCounts(dateStr),
    // Already covering another class at that time
    M.Override.find({ date: new Date(`${dateStr}T00:00:00.000Z`), type: 'substitute', status: 'confirmed', $or: [{ period: pNum }, { periodNumber: pNum }] }).select('substituteTeacher newSlot').lean()
  ]);
  const covering = new Set(coveringNow.map(o => normStr((o.substituteTeacher && o.substituteTeacher.trackId) || (o.newSlot && o.newSlot.teacherTrackId))).filter(Boolean));

  const onLeaveIds = new Set();
  (leavesOnDate || []).forEach(l => {
    if (l.teacherId) onLeaveIds.add(String(l.teacherId));
    if (l.teacherTrackId) onLeaveIds.add(normStr(l.teacherTrackId));
  });

  const recentLeaveCount = new Map();
  (recentLeaves || []).forEach(l => {
    const k = normStr(l.teacherTrackId || l.teacherId);
    if (k) recentLeaveCount.set(k, (recentLeaveCount.get(k) || 0) + 1);
  });

  const actingHodTracks = new Set((actingHods || []).map(a => normStr(a.holderTrackId)).filter(Boolean));

  const busyAtSlot = new Set();
  const todayLoadMap = new Map();
  const weeklyLoadMap = new Map();
  const teachesClassSet = new Set();

  const markKey = (map, key, inc = 1) => {
    if (!key) return;
    map.set(key, (map.get(key) || 0) + inc);
  };

  for (const tt of (timetables || [])) {
    const ttClassId = tt.classId ? String(tt.classId) : '';
    const slotsObj = normalizeSlotsContainer(tt.slots);
    for (const wd of WEEKDAYS.slice(1)) {
      const entries = extractDayPeriodSlots(slotsObj, wd);
      for (const { periodNumber: ep, entry } of entries) {
        const tKeys = [];
        if (entry.teacherId) tKeys.push(String(entry.teacherId));
        if (entry.teacherTrackId) tKeys.push(normStr(entry.teacherTrackId));
        const nm = normStr(entry.teacher || entry.teacherName);
        if (nm) tKeys.push('nm:' + nm);

        for (const k of tKeys) {
          markKey(weeklyLoadMap, k, 1);
          if (wd === weekday) {
            markKey(todayLoadMap, k, 1);
            if (ep === pNum) busyAtSlot.add(k);
          }
          if (targetClassIdStr && ttClassId === targetClassIdStr) {
            teachesClassSet.add(k);
          }
        }
      }
    }
  }

  const scored = [];
  for (const t of (teachers || [])) {
    if (isExcludedLeadershipRole(t)) continue; // Hard rule: NO HOD / Principal / Sudo substitutions
    const idStr = String(t._id || '');
    const trNorm = normStr(t.trackId);
    const nmKey = 'nm:' + normStr(t.fullName || t.name);

    if (trNorm && (excludeSet.has(trNorm) || actingHodTracks.has(trNorm))) continue;
    if (idStr && excludeSet.has(normStr(idStr))) continue;
    if (onLeaveIds.has(idStr) || (trNorm && (onLeaveIds.has(trNorm) || covering.has(trNorm)))) continue;
    if (busyAtSlot.has(idStr) || (trNorm && busyAtSlot.has(trNorm)) || busyAtSlot.has(nmKey)) continue;

    const todayPeriods = Math.max(todayLoadMap.get(idStr) || 0, todayLoadMap.get(trNorm) || 0, todayLoadMap.get(nmKey) || 0);
    const weeklyPeriods = Math.max(weeklyLoadMap.get(idStr) || 0, weeklyLoadMap.get(trNorm) || 0, weeklyLoadMap.get(nmKey) || 0);
    const teachesThisClass = Boolean(
      targetClassIdStr && (teachesClassSet.has(idStr) || (trNorm && teachesClassSet.has(trNorm)) || teachesClassSet.has(nmKey))
    );
    const sameDept = Boolean(targetDeptNorm && (normStr(t.deptCode) === targetDeptNorm || normStr(t.department) === targetDeptNorm));
    const prevLeaveHits = (trNorm ? (recentLeaveCount.get(trNorm) || 0) : 0) + (recentLeaveCount.get(normStr(idStr)) || 0);

    const roleInfo = designationJuniorScore(t.designation);
    const workloadScore = Math.max(0, 35 - weeklyPeriods * 1.2 - todayPeriods * 4);
    const deptScore = sameDept ? 18 : 0;
    const leaveReciprocityScore = prevLeaveHits > 0 ? Math.min(15, 8 + prevLeaveHits * 3) : 0;

    let totalScore = roleInfo.score + workloadScore + deptScore + leaveReciprocityScore;
    if (teachesThisClass) {
      totalScore = Math.round(totalScore * 1.30 * 10) / 10; // Exact +30% preference boost for class faculty
    } else {
      totalScore = Math.round(totalScore * 10) / 10;
    }

    const tags = [];
    if (teachesThisClass) tags.push('Teaches Class (+30%)');
    if (prevLeaveHits > 0) tags.push('Recent Leave Reciprocity');
    if (todayPeriods <= 2) tags.push('Low Load');
    if (sameDept) tags.push(t.deptCode || 'Same Dept');
    tags.push(coverText(duties.get(t.trackId) || 0));

    scored.push({
      _id: t._id,
      trackId: t.trackId || String(t._id),
      teacherTrackId: t.trackId || String(t._id),
      name: t.fullName || t.name || 'Faculty',
      fullName: t.fullName || t.name || 'Faculty',
      designation: t.designation || roleInfo.rankLabel,
      deptCode: t.deptCode || t.department || '',
      todayPeriods,
      weeklyPeriods,
      teachesThisClass,
      recentLeaveCount: prevLeaveHits,
      covers: duties.get(t.trackId) || 0,
      score: totalScore,
      tags
    });
  }

  // Fair cover: two duties more than the colleague with the fewest weigh more than being in the same department
  const fewest = Math.min(...scored.map(t => t.covers));
  scored.forEach(t => { t.score = Math.round((t.score - (t.covers - fewest) * PER_DUTY) * 10) / 10; });
  scored.sort((a, b) =>
    b.score - a.score ||
    a.covers - b.covers ||
    a.todayPeriods - b.todayPeriods ||
    a.weeklyPeriods - b.weeklyPeriods ||
    a.name.localeCompare(b.name)
  );

  return scored.slice(0, 25);
}

async function getLeaveAffectedSlotsWithCandidates({ leaveReq }) {
  const dates = enumerateLeaveDates(leaveReq, 14);
  const existingSubs = Array.isArray(leaveReq.substitutions) ? leaveReq.substitutions : [];

  const [timetables, classes] = await Promise.all([
    M.SectionTimetable.find({}).lean(),
    M.Class.find({ status: { $ne: 'archived' } }).select('_id name code deptId deptCode deptName year section').lean()
  ]);

  const classMap = new Map();
  classes.forEach(c => classMap.set(String(c._id), c));

  const slotMap = new Map(); // key: `${date}|${periodNumber}|${classId||className}`
  const forenoon = await forenoonPeriods();

  for (const dateStr of dates) {
    const weekday = weekdayOfYmd(dateStr);
    if (!weekday || weekday === 'Sunday') continue;

    for (const tt of timetables) {
      const slotsObj = normalizeSlotsContainer(tt.slots);
      const dayEntries = extractDayPeriodSlots(slotsObj, weekday);
      const clsDoc = classMap.get(String(tt.classId)) || null;
      const className = tt.className || (clsDoc && clsDoc.name) || 'Class';

      for (const { periodNumber, entry } of dayEntries) {
        if (!(Number(periodNumber) > 0) || !covers(leaveReq, Number(periodNumber), forenoon)) continue;
        if (!slotMatchesTeacher(entry, leaveReq)) continue;

        const key = `${dateStr}|${periodNumber}|${String(tt.classId || className)}`;
        if (slotMap.has(key)) continue;
        slotMap.set(key, {
          slotId: null,
          date: dateStr,
          day: weekday,
          periodNumber,
          classId: tt.classId ? String(tt.classId) : null,
          className,
          deptCode: (clsDoc && clsDoc.deptCode) || leaveReq.deptCode || '',
          subjectName: entry.subject || entry.subjectName || entry.courseName || 'Class',
          subjectCode: entry.subjectCode || entry.code || '',
          hallNo: entry.hall || entry.hallNo || entry.room || entry.roomNo || '',
          status: 'unassigned',
          substituteTeacherTrackId: '',
          substituteTeacherName: '',
          assignedBy: '',
          rejectionReason: ''
        });
      }
    }
  }

  // Merge existing substitution records on the leave request
  for (const sub of existingSubs) {
    const dateStr = String(sub.date || '').trim().slice(0, 10);
    const pNum = Number(sub.periodNumber);
    const clsKey = String(sub.classId || sub.className || '');
    let matched = null;
    for (const [k, item] of slotMap.entries()) {
      if (item.date === dateStr && item.periodNumber === pNum && (!clsKey || String(item.classId || item.className) === clsKey)) {
        matched = item;
        break;
      }
    }
    if (matched) {
      matched.slotId = sub._id ? String(sub._id) : null;
      matched.status = sub.status || 'pending';
      matched.substituteTeacherTrackId = sub.substituteTeacherTrackId || '';
      matched.substituteTeacherName = sub.substituteTeacherName || '';
      matched.assignedBy = sub.assignedBy || '';
      matched.rejectionReason = sub.rejectionReason || '';
    } else if (dateStr && pNum > 0) {
      const key = `${dateStr}|${pNum}|${clsKey || String(sub._id || '')}`;
      slotMap.set(key, {
        slotId: sub._id ? String(sub._id) : null,
        date: dateStr,
        day: sub.day || weekdayOfYmd(dateStr) || 'Monday',
        periodNumber: pNum,
        classId: sub.classId ? String(sub.classId) : null,
        className: sub.className || 'Class',
        deptCode: leaveReq.deptCode || '',
        subjectName: sub.subjectName || 'Class',
        subjectCode: sub.subjectCode || '',
        hallNo: sub.hallNo || '',
        status: sub.status || 'pending',
        substituteTeacherTrackId: sub.substituteTeacherTrackId || '',
        substituteTeacherName: sub.substituteTeacherName || '',
        assignedBy: sub.assignedBy || '',
        rejectionReason: sub.rejectionReason || ''
      });
    }
  }

  const slots = Array.from(slotMap.values()).sort((a, b) =>
    a.date.localeCompare(b.date) || a.periodNumber - b.periodNumber
  );

  // Attach ranked free teacher candidates per (date, period, deptCode)
  const candCache = new Map();
  const duties = new Map(); // date -> cover counts, asked once per day
  for (const sl of slots) {
    const cacheKey = `${sl.date}|${sl.periodNumber}|${sl.deptCode || ''}|${sl.classId || ''}|${sl.subjectCode || ''}`;
    let candidates = candCache.get(cacheKey);
    if (!candidates) {
      try {
        if (!duties.has(sl.date)) duties.set(sl.date, await coverCounts(sl.date));
        candidates = await autoSuggestSubstitutes({
          covers: duties.get(sl.date),
          dateStr: sl.date,
          periodNumber: sl.periodNumber,
          deptCode: sl.deptCode || leaveReq.deptCode || '',
          classId: sl.classId || null,
          excludeTeacherTrackIds: leaveReq.teacherTrackId ? [leaveReq.teacherTrackId] : []
        });
        if (!candidates || !candidates.length) {
          candidates = await getFreeTeachers({
            dateStr: sl.date,
            periodNumber: sl.periodNumber,
            deptCode: sl.deptCode || leaveReq.deptCode || undefined,
            classId: sl.classId || undefined,
            subjectCode: sl.subjectCode || undefined,
            excludeTeacherTrackIds: leaveReq.teacherTrackId ? [leaveReq.teacherTrackId] : []
          });
        }
      } catch (_) {
        candidates = [];
      }
      candCache.set(cacheKey, Array.isArray(candidates) ? candidates : []);
      candidates = candCache.get(cacheKey);
    }
    sl.candidates = candidates.slice(0, 25);
  }

  return slots;
}

/** The Production month-timetable day of a class. A day nobody has opened yet is created from the timetable first. */
async function loadProductionDay(classDoc, date, actor) {
  const who = actor ? { _id: actor._id, name: actor.fullName || actor.name || '' } : null;
  try {
    return await mxmService.ensurePersistedDay(classDoc, date, 'production', who);
  } catch (err) {
    if (err && err.code === 11000) { // created by another request at the same moment
      const day = await M.MxmDay.findOne({ classId: classDoc._id, date, env: 'production' });
      if (day) return day;
    }
    throw err;
  }
}

/** Save a changed day together with its operation entry and version, like an edit made in Manage x Matrix. */
async function saveDayWithHistory(dayDoc, { classDoc, period, action, summary, diffText, actor, actorName }) {
  dayDoc.rev = Number(dayDoc.rev || 1) + 1;
  dayDoc.updatedBy = actorName;
  dayDoc.updatedAt = new Date();
  dayDoc.markModified('slots');
  await dayDoc.save();

  const key = { classId: classDoc._id, date: dayDoc.date, env: 'production' };
  try {
    const lastVer = await M.MxmVersion.findOne(key).sort({ versionNumber: -1 }).lean();
    await Promise.all([
      M.MxmOp.create({
        ...key,
        trackId: await mxmService.makeTrackId('MXO'),
        dayId: dayDoc._id,
        className: classDoc.name || '',
        period,
        action,
        summary: summary.slice(0, 300),
        after: dayDoc.slots,
        who: actorName,
        whoRole: 'Teacher',
        whoId: safeOid(actor && actor._id)
      }),
      M.MxmVersion.create({
        ...key,
        trackId: await mxmService.makeTrackId('MXV'),
        dayId: dayDoc._id,
        versionNumber: ((lastVer && lastVer.versionNumber) || 0) + 1,
        trigger: 'edit',
        summary: summary.slice(0, 300),
        diffText: diffText.slice(0, 500),
        authorName: actorName,
        authorRole: 'Teacher',
        snapshot: { dayType: dayDoc.dayType, source: dayDoc.source, slots: dayDoc.slots, rev: dayDoc.rev }
      })
    ]);
  } catch (err) {
    console.warn('[Substitution] Day saved, but its history entry was not:', err.message);
  }
}

/**
 * Syncs an approved/accepted substitution across:
 * - Manage X Matrix (M.MxmDay, M.MxmOp, M.MxmVersion) for the affected class + date
 *   (which automatically updates the Department Board, Class Manage Matrix,
 *    absent Teacher Manage Matrix, and substitute Teacher Manage Matrix)
 * - Live ClassSession (if already generated for that class/date/period)
 * - Effective Timetable cache (timetableEffective.invalidateEffectiveCache)
 */
async function syncAcceptedSubstitutionToMatrices({ leaveReq, slot, actor = null }) {
  const result = {
    mxmUpdated: false,
    sessionUpdated: false,
    cacheInvalidated: false,
    classId: null,
    date: slot && slot.date ? String(slot.date).slice(0, 10) : '',
    periodNumber: Number(slot && slot.periodNumber) || 0
  };

  if (!slot || !result.date || !result.periodNumber) return result;

  const weekday = slot.day || weekdayOfYmd(result.date) || 'Monday';
  const actorName = (actor && (actor.fullName || actor.name || actor.username)) || slot.substituteTeacherName || 'Substitute';

  // 1. Resolve classDoc
  let classDoc = null;
  if (slot.classId && mongoose.isValidObjectId(slot.classId)) {
    classDoc = await M.Class.findById(slot.classId).lean();
  }
  if (!classDoc && slot.className) {
    classDoc = await M.Class.findOne({ name: slot.className }).lean();
  }
  if (!classDoc) {
    // Fallback: locate via SectionTimetable matching teacher + weekday + period
    const allTT = await M.SectionTimetable.find({}).lean();
    for (const tt of allTT) {
      const entries = extractDayPeriodSlots(normalizeSlotsContainer(tt.slots), weekday);
      const hit = entries.find(e => e.periodNumber === result.periodNumber && slotMatchesTeacher(e.entry, leaveReq));
      if (hit && tt.classId) {
        classDoc = await M.Class.findById(tt.classId).lean();
        if (classDoc) break;
      }
    }
  }

  // Resolve absent & substitute teacher docs
  const [fromTeacher, toTeacher] = await Promise.all([
    leaveReq.teacherId && mongoose.isValidObjectId(leaveReq.teacherId)
      ? M.Teacher.findById(leaveReq.teacherId).select('_id trackId name fullName').lean()
      : (leaveReq.teacherTrackId ? M.Teacher.findOne({ trackId: leaveReq.teacherTrackId }).select('_id trackId name fullName').lean() : null),
    slot.substituteTeacherId && mongoose.isValidObjectId(slot.substituteTeacherId)
      ? M.Teacher.findById(slot.substituteTeacherId).select('_id trackId name fullName').lean()
      : (slot.substituteTeacherTrackId ? M.Teacher.findOne({ trackId: slot.substituteTeacherTrackId }).select('_id trackId name fullName').lean() : null)
  ]);

  const fromName = (fromTeacher && (fromTeacher.fullName || fromTeacher.name)) || leaveReq.teacherName || 'Faculty';
  const fromTrackId = (fromTeacher && fromTeacher.trackId) || leaveReq.teacherTrackId || '';
  const fromId = safeOid((fromTeacher && fromTeacher._id) || leaveReq.teacherId);

  const toName = (toTeacher && (toTeacher.fullName || toTeacher.name)) || slot.substituteTeacherName || 'Substitute';
  const toTrackId = (toTeacher && toTeacher.trackId) || slot.substituteTeacherTrackId || '';
  const toId = safeOid((toTeacher && toTeacher._id) || slot.substituteTeacherId);

  if (classDoc && M.MxmDay) {
    result.classId = String(classDoc._id);

    // Load or initialize M.MxmDay for production
    const mxmDoc = await loadProductionDay(classDoc, result.date, actor);

    let sl = (mxmDoc.slots || []).find(s => Number(s.period) === result.periodNumber);
    if (!sl) {
      sl = {
        period: result.periodNumber,
        kind: 'single',
        span: 1,
        base: {
          subject: slot.subjectName || '',
          subjectCode: slot.subjectCode || '',
          teacher: fromName,
          teacherId: fromId,
          teacherTrackId: fromTrackId,
          hall: slot.hallNo || ''
        },
        now: {
          subject: slot.subjectName || '',
          subjectCode: slot.subjectCode || '',
          teacher: fromName,
          teacherId: fromId,
          teacherTrackId: fromTrackId,
          hall: slot.hallNo || ''
        },
        state: 'same',
        sub: {}
      };
      mxmDoc.slots.push(sl);
      sl = mxmDoc.slots[mxmDoc.slots.length - 1];
    }

    // Exam periods are edited only in the Exam tab (Rule M5), and a holiday has no class to cover
    if (sl.state === 'exam' || mxmDoc.dayType === 'leave') return result;

    const prevNow = sl.now && typeof sl.now.toObject === 'function' ? sl.now.toObject() : (sl.now || {});
    sl.sub = {
      fromName,
      fromTrackId,
      fromId,
      toName,
      toTrackId,
      toId,
      periodOnly: Boolean(leaveReq.substitutions), // a leave asks for each period of a double or lab; a swap hands over the block
      status: 'approved',
      reason: String(slot.notes || leaveReq.reason || 'Approved faculty leave substitution').trim()
    };
    sl.now = {
      ...prevNow,
      subject: prevNow.subject || slot.subjectName || '',
      subjectCode: prevNow.subjectCode || slot.subjectCode || '',
      hall: prevNow.hall || slot.hallNo || '',
      teacher: toName,
      teacherId: toId,
      teacherTrackId: toTrackId
    };
    sl.state = 'sub';
    sl.updatedAt = new Date();
    sl.updatedBy = actorName;

    result.mxmUpdated = true;
    await saveDayWithHistory(mxmDoc, {
      classDoc,
      period: result.periodNumber,
      action: 'substitute',
      summary: `Approved substitution: ${toName} covers ${fromName} on P${result.periodNumber} ${sl.now.subject || ''}`.trim(),
      diffText: `P${result.periodNumber} ${sl.now.subject || ''} teacher ${fromName} -> ${toName}`,
      actor,
      actorName
    });

    // 2. Sync any existing live ClassSession for this class + date + period
    try {
      if (M.ClassSession) {
        const upd = await M.ClassSession.updateMany(
          {
            classId: classDoc._id,
            date: result.date,
            periodNumber: result.periodNumber
          },
          {
            $set: {
              isSubstitute: true,
              substituteTeacherId: toId,
              substituteTeacherTrackId: toTrackId,
              substituteTeacherName: toName,
              teacherId: toId,
              teacherTrackId: toTrackId,
              teacherName: toName
            }
          }
        );
        result.sessionUpdated = Boolean(upd && (upd.modifiedCount > 0 || upd.nModified > 0));
      }
    } catch (_) {}
  }

  // 3. Invalidate effective timetable cache so live Timetable & Manage Matrix views refresh immediately
  try {
    if (timetableEffective && typeof timetableEffective.invalidateEffectiveCache === 'function') {
      timetableEffective.invalidateEffectiveCache();
      result.cacheInvalidated = true;
    }
  } catch (_) {}

  // 4. Push real-time substitution banner to the classroom Smart Board
  try {
    const { emitBoardLiveBanner } = require('./board.socket');
    emitBoardLiveBanner({
      classId: classDoc ? classDoc._id : (slot.classId || null),
      hallNo: slot.hallNo || '',
      kind: 'substitution',
      title: 'Substitution Active',
      message: `P${result.periodNumber} ${slot.subjectName || 'Class'}: Covered by ${toName} (Sub for ${fromName})`,
      periodNumber: result.periodNumber,
      date: result.date
    });
  } catch (_) {}

  return result;
}

/**
 * Give the classes of a leave back to their own teacher in the month timetable, when the leave is rejected, cancelled or
 * withdrawn, or when the substitute declines after accepting. Only a substitution made for this leave is undone.
 * Never throws: the decision on the leave stands even when the month timetable cannot be updated.
 */
async function releaseSubstitutionsFromMatrices({ leaveReq, slots = null, actor = null }) {
  let released = 0;
  const actorName = (actor && (actor.fullName || actor.name || actor.username)) || 'Automatic';
  for (const sub of (slots || leaveReq.substitutions || [])) {
    try {
      const date = String(sub.date || '').slice(0, 10);
      const period = Number(sub.periodNumber);
      if (!date || !period || !sub.substituteTeacherTrackId) continue;
      const classDoc = sub.classId
        ? await M.Class.findById(sub.classId).lean()
        : (sub.className ? await M.Class.findOne({ name: sub.className }).lean() : null);
      const day = classDoc && await M.MxmDay.findOne({ classId: classDoc._id, date, env: 'production' });
      const sl = day && day.slots.find(s => Number(s.period) === period);
      if (!sl || sl.state !== 'sub' || sl.sub.toTrackId !== sub.substituteTeacherTrackId) continue;
      if (leaveReq.teacherTrackId && sl.sub.fromTrackId !== leaveReq.teacherTrackId) continue;

      const { fromName, fromId, fromTrackId, toName } = sl.sub;
      const now = sl.now.toObject();
      const base = sl.base.toObject();
      const untouched = (now.subject || '') === (base.subject || '') && (now.hall || '') === (base.hall || '');
      sl.now = untouched ? base : { ...now, teacher: fromName, teacherId: fromId, teacherTrackId: fromTrackId };
      sl.state = untouched ? 'same' : 'edited';
      sl.sub = {};
      sl.updatedAt = new Date();
      sl.updatedBy = actorName;
      await saveDayWithHistory(day, {
        classDoc,
        period,
        action: 'reset_slot',
        summary: `Substitution ended: ${fromName} takes P${period} ${now.subject || ''} again`,
        diffText: `P${period} ${now.subject || ''} teacher ${toName} -> ${fromName}`,
        actor,
        actorName
      });
      released++;
    } catch (err) {
      console.warn('[Substitution] Could not undo a substitution in the month timetable:', err.message);
    }
  }
  if (released) timetableEffective.invalidateEffectiveCache();
  return released;
}

async function cancelDayInMatrices({ classId, date, period, reason, eventTrackId }) {
  if (!classId || !date || !period) return false;
  const classDoc = await M.Class.findById(classId).select('_id name deptId').lean().catch(() => null);
  if (!classDoc) return false;
  const day = await loadProductionDay(classDoc, date, null).catch(() => null);
  if (!day || !Array.isArray(day.slots)) return false;
  const slot = day.slots.find(s => Number(s.period) === Number(period));
  if (!slot || slot.state === 'exam') return false;
  slot.state = 'cancelled';
  slot.note = reason || `Event: ${eventTrackId}`;
  await saveDayWithHistory(day, { classDoc, period, action: 'cancel', summary: slot.note, diffText: `Cancelled for ${slot.note}`, actor: null, actorName: 'Muster Events' }).catch(() => null);
  return true;
}

async function restoreDayInMatrices({ classId, date, period }) {
  if (!classId || !date || !period) return false;
  const day = await M.MxmDay.findOne({ classId, date, env: 'production' });
  if (!day || !Array.isArray(day.slots)) return false;
  const slot = day.slots.find(s => Number(s.period) === Number(period));
  if (!slot || slot.state !== 'cancelled') return false;
  slot.state = 'normal';
  slot.note = '';
  await day.save();
  return true;
}

module.exports = {
  releaseSubstitutionsFromMatrices,
  autoSuggestSubstitutes,
  getLeaveAffectedSlotsWithCandidates,
  syncAcceptedSubstitutionToMatrices,
  enumerateLeaveDates,
  weekdayOfYmd,
  cancelDayInMatrices,
  restoreDayInMatrices
};
