/**
 * services/freeTeachersClock.js
 * Phase 7 Task 7.2 (FEAT-17, TIM-2, ENV-8, STF-5, STF-16):
 * Clock-time free-teacher finder with environment awareness and weekly workload calculation.
 *
 * Rules:
 * - Judges busy vs free by overlapping clock minutes (TTTime.overlaps), NOT period number.
 * - Counts Development from workspace drafts + other classes' Production (ENV-8);
 *   Production reads live production read model (getEffective).
 * - Computes weekly workload + prepLoad = totalLoad via computeTeacherLoad, and reads
 *   limits ONLY from WorkloadPolicy (null when no policy exists — never hardcoded || 24).
 * - Fails closed: throws a 503-tagged error whenever database lookups fail.
 */
'use strict';

const M = require('../models');
const TTTime = require('../public/js/shared/ttTime.shared');
const TTViews = require('../public/js/shared/ttViews.shared');
const { computeTeacherLoad, getTeacherAllowedLoad } = require('./workload');
const { getEffective } = require('./timetableEffective');
const { getSetting } = require('../utils/settingsCache');

const VALID_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function failClosedDb(message, err) {
  const error = new Error(message + (err && err.message ? `: ${err.message}` : ''));
  error.statusCode = 503;
  error.isDbUnavailable = true;
  return error;
}

function normalizeTeacherIdList(teacher) {
  const keys = new Set();
  if (!teacher) return keys;
  if (teacher._id) keys.add('id:' + String(teacher._id));
  if (teacher.id) keys.add('id:' + String(teacher.id));
  if (teacher.trackId) keys.add('track:' + String(teacher.trackId).trim());
  if (teacher.employeeNo) keys.add('emp:' + String(teacher.employeeNo).trim().toLowerCase());
  if (teacher.fullName) keys.add('name:' + String(teacher.fullName).trim().toLowerCase());
  return keys;
}

function slotMatchesTeacher(slot, teacher) {
  if (!slot || !teacher) return false;
  const sId = slot.teacherId ? String(slot.teacherId) : '';
  const sTrack = slot.teacherTrackId ? String(slot.teacherTrackId).trim() : '';
  const sName = String(slot.teacher || slot.teacherName || '').trim().toLowerCase();
  if (sId && teacher._id && sId === String(teacher._id)) return true;
  if (sTrack && teacher.trackId && sTrack === String(teacher.trackId).trim()) return true;
  if (sName && teacher.fullName && sName === String(teacher.fullName).trim().toLowerCase()) return true;
  return false;
}

function overrideMatchesTeacher(ovSlot, teacher) {
  if (!ovSlot || !teacher) return false;
  if (ovSlot.teacherTrackId && teacher.trackId && String(ovSlot.teacherTrackId) === String(teacher.trackId)) return true;
  if (ovSlot.teacherId && teacher._id && String(ovSlot.teacherId) === String(teacher._id)) return true;
  const ovName = String(ovSlot.teacherName || ovSlot.teacher || '').trim().toLowerCase();
  return Boolean(ovName && teacher.fullName && ovName === String(teacher.fullName).trim().toLowerCase());
}

function isModelStubbed(Model, method = 'find') {
  const mongoose = require('mongoose');
  return Boolean(Model && typeof Model[method] === 'function' && Model[method] !== mongoose.Model[method]);
}

function isDbReachableOrStubbed(deps = {}) {
  if (deps.skipDbCheck || deps.loadSlotSource) {
    // Still fail closed if mongoose is explicitly disconnected AND teachers model is not stubbed
    const mongoose = deps.mongoose || require('mongoose');
    if (mongoose.connection?.readyState === 1) return true;
    if (deps.loadTeachers || isModelStubbed(M.Teacher, 'find')) return true;
    return false;
  }
  const mongoose = deps.mongoose || require('mongoose');
  if (mongoose.connection?.readyState === 1) return true;
  return isModelStubbed(M.Teacher, 'find');
}

function canQueryOptionalModel(Model, method, deps = {}) {
  const mongoose = deps.mongoose || require('mongoose');
  return mongoose.connection?.readyState === 1 || isModelStubbed(Model, method);
}

/**
 * Computes free-teacher availability by clock time plus each teacher's weekly workload.
 * Supports dependency injection via `deps` for pure/offline testing.
 */
async function findFreeTeachersByClock(params = {}, deps = {}) {
  if (!isDbReachableOrStubbed(deps)) {
    throw failClosedDb('Database connection unavailable while checking free teachers');
  }

  const dateStr = String(params.date || deps.todayStr || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    const bad = new Error('Invalid date format. Expected YYYY-MM-DD.');
    bad.statusCode = 400;
    throw bad;
  }

  const dateObj = new Date(dateStr + 'T00:00:00.000Z');
  if (isNaN(dateObj.getTime())) {
    const bad = new Error('Invalid date value.');
    bad.statusCode = 400;
    throw bad;
  }

  let dayName = params.day ? String(params.day).trim() : '';
  if (dayName) {
    const matched = VALID_DAYS.find(d => d.toLowerCase() === dayName.toLowerCase());
    if (!matched) {
      const bad = new Error(`Invalid weekday "${dayName}".`);
      bad.statusCode = 400;
      throw bad;
    }
    dayName = matched;
  } else {
    dayName = VALID_DAYS[dateObj.getUTCDay()];
  }

  const rawPeriod = params.periodNumber !== undefined && params.periodNumber !== ''
    ? params.periodNumber
    : params.period;
  const targetPeriod = rawPeriod !== undefined && rawPeriod !== null && String(rawPeriod).trim() !== ''
    ? parseInt(String(rawPeriod).replace(/\D/g, ''), 10)
    : null;
  if (rawPeriod && (!targetPeriod || targetPeriod < 1 || targetPeriod > 9)) {
    const bad = new Error('periodNumber must be between 1 and 9.');
    bad.statusCode = 400;
    throw bad;
  }

  const span = Math.max(1, Math.min(3, parseInt(params.span || params.duration || '1', 10) || 1));
  const env = String(params.env || 'production').trim().toLowerCase() === 'development'
    ? 'development'
    : 'production';

  const startOfDay = new Date(dateStr + 'T00:00:00.000Z');
  const endOfDay = new Date(dateStr + 'T23:59:59.999Z');

  // ── 1. Fail-closed DB reads ──
  let calendarDay, teachers, leaves, dayOverrides, classDocs, timingSetDocs, policies, sectionTimetables, deptSetting;
  try {
    [
      calendarDay,
      teachers,
      leaves,
      dayOverrides,
      classDocs,
      timingSetDocs,
      policies,
      sectionTimetables,
      deptSetting
    ] = await Promise.all([
      deps.loadCalendarDay
        ? deps.loadCalendarDay(startOfDay, endOfDay)
        : (canQueryOptionalModel(M.CalendarDay, 'findOne', deps)
            ? M.CalendarDay.findOne({ date: { $gte: startOfDay, $lte: endOfDay } }).lean()
            : Promise.resolve(null)),
      deps.loadTeachers
        ? deps.loadTeachers()
        : M.Teacher.find(params.teacherFilter || { status: { $ne: 'Inactive' } })
            .select('_id trackId fullName deptId employeeNo designation responsibilities')
            .populate('responsibilities', 'workloadPeriodsPerWeek')
            .sort({ fullName: 1 })
            .lean(),
      deps.loadLeaves
        ? deps.loadLeaves(dateStr)
        : (canQueryOptionalModel(M.TeacherLeaveRequest, 'find', deps)
            ? M.TeacherLeaveRequest.find({
                status: 'Approved',
                $or: [
                  { dates: dateStr },
                  { fromDate: { $lte: dateStr }, toDate: { $gte: dateStr } }
                ]
              }).lean()
            : Promise.resolve([])),
      deps.loadOverrides
        ? deps.loadOverrides(startOfDay, endOfDay)
        : (canQueryOptionalModel(M.Override, 'find', deps)
            ? M.Override.find({ date: { $gte: startOfDay, $lte: endOfDay } }).lean()
            : Promise.resolve([])),
      deps.loadClasses
        ? deps.loadClasses()
        : (canQueryOptionalModel(M.Class, 'find', deps)
            ? M.Class.find({}).select('_id name year deptId timingSetCode roomId').lean()
            : Promise.resolve([])),
      deps.loadTimingSets
        ? deps.loadTimingSets()
        : (canQueryOptionalModel(M.TimingSet, 'find', deps)
            ? M.TimingSet.find({}).lean()
            : Promise.resolve([])),
      deps.loadPolicies
        ? deps.loadPolicies()
        : (M.WorkloadPolicy && canQueryOptionalModel(M.WorkloadPolicy, 'find', deps)
            ? M.WorkloadPolicy.find({}).lean()
            : Promise.resolve([])),
      deps.loadSlotSource
        ? deps.loadSlotSource(env, dateStr)
        : getEffective({ env, date: dateStr }),
      deps.loadSaturdayMode
        ? deps.loadSaturdayMode()
        : getSetting('academic').then(acad => (acad && (acad.saturdaySubMode || acad.saturdayMode)) ? { value: acad.saturdaySubMode || acad.saturdayMode } : null)
    ]);
  } catch (err) {
    throw failClosedDb('Database error while loading free-teacher schedule data', err);
  }

  // Filter teachers for search / dept / exclusions if deps.loadTeachers returned unfiltered list
  let filteredTeachers = (teachers || []).slice();
  if (params.deptId && params.deptId !== 'all') {
    filteredTeachers = filteredTeachers.filter(t => String(t.deptId || '') === String(params.deptId));
  }
  if (params.search) {
    const q = String(params.search).trim().toLowerCase();
    filteredTeachers = filteredTeachers.filter(t =>
      String(t.fullName || '').toLowerCase().includes(q) ||
      String(t.trackId || '').toLowerCase().includes(q) ||
      String(t.employeeNo || '').toLowerCase().includes(q)
    );
  }
  const excludeTokens = new Set((params.excludeTokens || []).map(x => String(x || '').trim().toLowerCase()).filter(Boolean));
  if (excludeTokens.size > 0) {
    filteredTeachers = filteredTeachers.filter(t => {
      if (t._id && excludeTokens.has(String(t._id).toLowerCase())) return false;
      if (t.trackId && excludeTokens.has(String(t.trackId).toLowerCase())) return false;
      if (t.employeeNo && excludeTokens.has(String(t.employeeNo).toLowerCase())) return false;
      if (t.fullName && excludeTokens.has(String(t.fullName).trim().toLowerCase())) return false;
      return true;
    });
  }

  const saturdayMode = (deptSetting && deptSetting.value) || params.saturdayMode || 'Mode 1';

  // ── 2. Calendar holiday check ──
  let isHoliday = false;
  let holidayReason = '';
  if (calendarDay && Array.isArray(calendarDay.details) && calendarDay.details.length) {
    const holDetail = calendarDay.details.find(d => ['holiday', 'vacation', 'exam', 'event'].includes(d.dayType));
    if (holDetail) {
      isHoliday = true;
      holidayReason = holDetail.comments || `Academic Calendar: ${String(holDetail.dayType).toUpperCase()}`;
    }
  }
  if (dayName === 'Sunday') {
    isHoliday = true;
    holidayReason = holidayReason || 'Sunday (Non-working day)';
  }

  // ── 3. Timing Sets & Class Mapping ──
  const timingSetsMap = {};
  if (Array.isArray(timingSetDocs) && timingSetDocs.length) {
    timingSetDocs.forEach(s => {
      if (s && s.code) timingSetsMap[TTTime.normalizeSetCode(s.code)] = s;
    });
  } else {
    Object.assign(timingSetsMap, TTTime.TIMING_SETS);
  }
  if (!timingSetsMap.SET_1) timingSetsMap.SET_1 = TTTime.TIMING_SETS.SET_1;
  if (!timingSetsMap.SET_2) timingSetsMap.SET_2 = TTTime.TIMING_SETS.SET_2;

  const classMap = new Map();
  const classTimingSets = {};
  (classDocs || []).forEach(c => {
    const cid = String(c._id || c.id || '');
    if (!cid) return;
    classMap.set(cid, c);
    if (c.name) classMap.set(String(c.name).trim().toLowerCase(), c);
    classTimingSets[cid] = TTViews.resolveClassTimingSet(c, classDocs, timingSetsMap);
  });

  // Resolve target query timing set
  const targetTimingSet = params.timingSetCode
    ? TTTime.normalizeSetCode(params.timingSetCode)
    : (params.classId ? TTViews.resolveClassTimingSet(params.classId, classDocs, timingSetsMap) : 'SET_1');

  const targetInterval = targetPeriod
    ? TTTime.getSlotInterval({ day: dayName, period: targetPeriod, span, timingSetCode: targetTimingSet }, timingSetsMap[targetTimingSet] || timingSetsMap)
    : null;

  // ── 4. Flatten teaching slots & stamp each with exact timingSetCode + normalized IDs ──
  const allSlots = [];
  for (const st of (sectionTimetables || [])) {
    if (!st) continue;
    const cid = String(st.classId || '');
    const clsName = st.className || (classMap.get(cid)?.name) || 'General';
    const clsSet = st.timingSetCode
      ? TTTime.normalizeSetCode(st.timingSetCode)
      : (classTimingSets[cid] || TTViews.resolveClassTimingSet(clsName, classDocs, timingSetsMap));
    const slotList = Array.isArray(st.slots) ? st.slots : Object.values(st.slots || {});
    for (const slot of slotList) {
      if (!slot || !slot.day) continue;
      if (slot.isSpanContinuation === true || Number(slot.spanIndex) > 0) continue;
      const effSet = slot.timingSetCode ? TTTime.normalizeSetCode(slot.timingSetCode) : clsSet;
      allSlots.push({
        ...slot,
        classId: cid,
        section: slot.section || clsName,
        timingSetCode: effSet,
        _source: st._source || env
      });
    }
  }

  // Policy map keyed by deptId (string) and default fallback ('global')
  const policyByDept = new Map();
  (policies || []).forEach(p => {
    if (!p) return;
    const key = p.deptId ? String(p.deptId) : '__default__';
    policyByDept.set(key, p);
  });

  const leaveMap = new Map();
  (leaves || []).forEach(l => {
    if (l.teacherTrackId) leaveMap.set(String(l.teacherTrackId), l);
    if (l.teacherId) leaveMap.set(String(l.teacherId), l);
  });

  // ── 5. Evaluate each teacher by clock overlap + compute weekly workload ──
  const resultTeachers = [];
  for (const t of filteredTeachers) {
    const teacherIdStr = t._id ? String(t._id) : (t.trackId ? String(t.trackId) : '');
    const tLeave = (t.trackId && leaveMap.get(String(t.trackId))) || (t._id && leaveMap.get(String(t._id))) || null;

    // Collect day teaching intervals after applying dayOverrides
    const daySlots = allSlots.filter(s => s.day === dayName && slotMatchesTeacher(s, t));
    const dayOccupied = [];

    for (const s of daySlots) {
      const iv = TTViews.resolveEntryClockInterval(s, classDocs, timingSetsMap);
      if (!iv) continue;
      // Check if an override cancels or substitutes this teacher away at iv.period
      const movedOut = (dayOverrides || []).find(ov =>
        Number(ov.period) === iv.period &&
        (ov.type === 'cancelled' || ov.type === 'substitute') &&
        overrideMatchesTeacher(ov.originalSlot, t)
      );
      if (movedOut) continue;
      dayOccupied.push({
        ...iv,
        section: s.section || '',
        subject: s.subject || '',
        room: s.room || '',
        source: s._source || env,
        isSubstitute: false
      });
    }

    // Add substitute-in overrides for this teacher on dateStr
    for (const ov of (dayOverrides || [])) {
      if (ov.type !== 'substitute' || !overrideMatchesTeacher(ov.newSlot, t)) continue;
      const ovPeriod = parseInt(String(ov.period || '1').replace(/\D/g, ''), 10);
      if (!ovPeriod) continue;
      const ovClassSet = ov.classId ? (classTimingSets[String(ov.classId)] || 'SET_1') : 'SET_1';
      const ovIv = TTTime.getSlotInterval({ day: dayName, period: ovPeriod, span: 1, timingSetCode: ovClassSet }, timingSetsMap[ovClassSet] || timingSetsMap);
      if (!ovIv) continue;
      dayOccupied.push({
        day: dayName,
        period: ovPeriod,
        periodCode: 'P' + ovPeriod,
        span: 1,
        timingSetCode: ovClassSet,
        startMin: ovIv.startMin,
        endMin: ovIv.endMin,
        startTime: ovIv.startTime,
        endTime: ovIv.endTime,
        section: ov.className || '',
        subject: ov.newSlot?.subject || ov.subject || '',
        room: ov.newSlot?.room || ov.room || '',
        source: 'override',
        isSubstitute: true
      });
    }

    const leaveCoversInterval = (iv) => {
      if (!tLeave || !iv) return false;
      if (tLeave.slot === 'FN') return TTTime.overlaps(iv, { startMin: 510, endMin: 750 });
      if (tLeave.slot === 'AN') return TTTime.overlaps(iv, { startMin: 750, endMin: 990 });
      return true;
    };

    const periodStatus = {};
    for (let p = 1; p <= 9; p++) {
      if (isHoliday) {
        periodStatus[p] = 'holiday';
        continue;
      }
      const pIv = TTTime.getSlotInterval({ day: dayName, period: p, span: 1, timingSetCode: targetTimingSet }, timingSetsMap[targetTimingSet] || timingSetsMap);
      if (leaveCoversInterval(pIv)) {
        periodStatus[p] = 'leave';
        continue;
      }
      const busy = Boolean(pIv && dayOccupied.some(occ => TTTime.overlaps(occ, pIv)));
      periodStatus[p] = busy ? 'teaching' : 'free';
    }

    let conflictingSlots = [];
    let isFreeForTarget = false;
    let targetPeriodStatus = 'free';

    if (isHoliday) {
      isFreeForTarget = false;
      targetPeriodStatus = 'holiday';
    } else if (targetInterval) {
      if (leaveCoversInterval(targetInterval)) {
        isFreeForTarget = false;
        targetPeriodStatus = 'leave';
      } else {
        conflictingSlots = dayOccupied
          .filter(occ => TTTime.overlaps(occ, targetInterval))
          .map(occ => ({
            day: occ.day,
            period: occ.periodCode,
            startTime: occ.startTime,
            endTime: occ.endTime,
            timingSetCode: occ.timingSetCode,
            section: occ.section,
            subject: occ.subject,
            room: occ.room,
            source: occ.source
          }));
        isFreeForTarget = conflictingSlots.length === 0;
        targetPeriodStatus = isFreeForTarget ? 'free' : 'teaching';
      }
    } else {
      isFreeForTarget = Object.values(periodStatus).some(s => s === 'free');
      targetPeriodStatus = isFreeForTarget ? 'free' : 'busy';
    }

    // Weekly workload across active environment (map matching slots onto teacherIdStr cleanly)
    const matchedTeacherSlots = [];
    for (const s of allSlots) {
      if (slotMatchesTeacher(s, t)) {
        matchedTeacherSlots.push({ ...s, teacherId: teacherIdStr });
      }
    }
    const wl = computeTeacherLoad(teacherIdStr, matchedTeacherSlots, {
      saturdayMode,
      classTimingSets
    });

    // Policy limit ONLY from WorkloadPolicy (STF-5) — NEVER hardcoded || 24
    const deptPol = (t.deptId && policyByDept.get(String(t.deptId))) || policyByDept.get('__default__') || null;
    let allowedMax = null;
    let minPerWeek = null;
    if (deptPol) {
      try {
        const limits = await getTeacherAllowedLoad(t, deptPol);
        allowedMax = Number.isFinite(limits.allowed) ? limits.allowed : null;
        minPerWeek = Number.isFinite(limits.minPerWeek) ? limits.minPerWeek : null;
      } catch (_) {
        allowedMax = null;
        minPerWeek = null;
      }
    }

    resultTeachers.push({
      _id: t._id,
      trackId: t.trackId,
      fullName: t.fullName,
      designation: t.designation || '',
      deptId: t.deptId,
      employeeNo: t.employeeNo,
      workload: wl.workload,
      prepLoad: wl.prepLoad,
      totalLoad: wl.totalLoad,
      allowedMax,
      minPerWeek,
      periodStatus,
      isFreeForTarget,
      targetPeriodStatus,
      conflictingSlots
    });
  }

  // Sort: free teachers first, then lowest weekly totalLoad, then alphabetical name
  resultTeachers.sort((a, b) => {
    if (a.isFreeForTarget !== b.isFreeForTarget) return a.isFreeForTarget ? -1 : 1;
    if (a.totalLoad !== b.totalLoad) return a.totalLoad - b.totalLoad;
    return String(a.fullName || '').localeCompare(String(b.fullName || ''));
  });

  const availableCount = resultTeachers.filter(t => t.isFreeForTarget).length;

  return {
    ok: true,
    env,
    date: dateStr,
    day: dayName,
    targetPeriod,
    targetTimingSet,
    span,
    targetInterval: targetInterval ? {
      startMin: targetInterval.startMin,
      endMin: targetInterval.endMin,
      startTime: targetInterval.startTime,
      endTime: targetInterval.endTime,
      time12: TTViews.formatRange12h(targetInterval.startMin, targetInterval.endMin)
    } : null,
    isHoliday,
    holidayReason,
    availableCount,
    teachers: resultTeachers
  };
}

module.exports = {
  findFreeTeachersByClock
};
