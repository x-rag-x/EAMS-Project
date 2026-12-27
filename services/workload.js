/**
 * services/workload.js
 *
 * Unified Workload Service (Rules STF-5, STF-7, STF-8, STF-9, STF-11, STF-13, STF-14, STF-16, SAT-8).
 * Single authoritative place for calculating teacher workload, allowed load, and seniority.
 */

'use strict';

const mongoose = require('mongoose');
const M = require('../models');
const ttRulebook = require('./ttRulebook');
const TTTime = require('../public/js/shared/ttTime.shared');

// Live Clock table proxy reading dynamically from TTTime.TIMING_SETS (TIM-1, TIM-2)
const CLOCK = new Proxy({}, {
  get(_target, prop) {
    const set = TTTime.TIMING_SETS && TTTime.TIMING_SETS[prop];
    if (!set || !Array.isArray(set.periods)) return undefined;
    const out = {};
    for (const p of set.periods) {
      if (!p.isBreak && p.periodNumber > 0) {
        out[p.periodNumber] = [p.startMin, p.endMin];
      }
    }
    return out;
  },
  ownKeys() {
    return Object.keys(TTTime.TIMING_SETS || {});
  },
  getOwnPropertyDescriptor(_target, prop) {
    if (TTTime.TIMING_SETS && TTTime.TIMING_SETS[prop]) {
      return { enumerable: true, configurable: true };
    }
    return undefined;
  }
});

function clockOf(setCode, firstPeriod, span) {
  const iv = TTTime.getSlotInterval({ period: firstPeriod, span: Math.max(1, Number(span) || 1) }, setCode);
  return iv ? [iv.startMin, iv.endMin] : null;
}

// Designation hierarchy rank mapping for Rule STF-11 (used when the department's workload policy
// does not give its own rank for a designation)
const DESIGNATION_RANKS = {
  'dean': 50,
  'director': 50,
  'principal': 50,
  'professor & head': 45,
  'hod': 45,
  'professor': 40,
  'associate professor': 30,
  'assistant professor (sl.g)': 25,
  'assistant professor (sr.g)': 22,
  'assistant professor': 20,
  'lecturer': 15,
  'teaching fellow': 10,
  'adjunct faculty': 10,
  'guest lecturer': 8,
};

/**
 * Seniority score (STF-11): by designation first, then joining date. Designation always outranks
 * service: the rank is scaled so that no number of years of service lifts a lower designation above
 * a higher one. Within one designation the earlier joining date ranks higher.
 *
 * @param {Date|string} joiningDate
 * @param {string} [designation]
 * @param {Array} [policyRules] the department's WorkloadPolicy designationRules; a rule's `rank`
 *                              (when set) is the department's own ranking of that designation
 * @returns {number} higher = more senior
 */
function computeSeniorityScore(joiningDate, designation = '', policyRules = null, enabledRules = null) {
  if (!ttRulebook.isEnabledInMap(enabledRules, 'STF-11')) {
    return 0;
  }
  const desigKey = String(designation || '').trim().toLowerCase();

  let rank = null;
  if (Array.isArray(policyRules)) {
    const rule = policyRules.find(r => r && r.designation && String(r.designation).trim().toLowerCase() === desigKey);
    if (rule && Number.isFinite(Number(rule.rank)) && rule.rank !== null && rule.rank !== '') rank = Number(rule.rank);
  }
  if (rank === null) rank = DESIGNATION_RANKS[desigKey] || 15;

  // Days of service: far below the rank step below, so the rank always decides first.
  let days = 0;
  if (joiningDate) {
    const joined = new Date(joiningDate).getTime();
    if (!isNaN(joined)) days = Math.max(0, Math.floor((Date.now() - joined) / 86400000));
  }
  return Math.round(rank * 1000000 + Math.min(days, 999999));
}

/**
 * A small additive bonus for the staff allocator, which adds it to its other placement points
 * (advisor, same-subject reuse, ...). Not for ordering: use computeSeniorityScore for that. Task 6.3
 * rebuilds the allocator's choice order on computeSeniorityScore (STF-11).
 */
function computeSeniorityBonus(joiningDate) {
  // The allocator's original scale, unchanged: 5 points, +3 per year of service, at most 35.
  if (!joiningDate) return 5;
  const joinYear = new Date(joiningDate).getFullYear();
  if (isNaN(joinYear)) return 5;
  const years = Math.max(0, new Date().getFullYear() - joinYear);
  return Math.min(35, 5 + (years * 3));
}

/**
 * Calculates teacher's allowed weekly load considering WorkloadPolicy and responsibilities (STF-5, STF-9).
 * Limits come ONLY from the department's WorkloadPolicy for the teacher's designation (no hardcoded 20/10).
 *
 * @param {Object} teacher - Teacher document or object
 * @param {Object|Array} policy - WorkloadPolicy document or designationRules array
 * @returns {Promise<Object>} Allowed load parameters
 */
async function getTeacherAllowedLoad(teacher, policy, options = {}) {
  if (!teacher) throw new Error('Teacher is required to calculate allowed load');
  const enabledRules = (options && options.enabledRules) || await ttRulebook.getEnabledRulesMap();
  const useStf9 = ttRulebook.isEnabledInMap(enabledRules, 'STF-9');

  const designation = (teacher.designation || '').trim().toLowerCase();
  const rules = Array.isArray(policy)
    ? policy
    : (policy?.designationRules || []);

  const rule = rules.find(r => r.designation && r.designation.trim().toLowerCase() === designation);
  const ov = teacher.workloadOverride && typeof teacher.workloadOverride === 'object' ? teacher.workloadOverride : null;
  const hasCustomMax = Boolean(ov && ov.maxPerWeek !== null && ov.maxPerWeek !== undefined && Number(ov.maxPerWeek) > 0);

  if (hasCustomMax) {
    const baseMax = Number(ov.maxPerWeek);
    const floorLoad = (ov.floorLoad !== null && ov.floorLoad !== undefined && Number.isFinite(Number(ov.floorLoad)))
      ? Number(ov.floorLoad)
      : (rule ? Number(rule.floorLoad) : 0);
    const minPerWeek = (ov.minPerWeek !== null && ov.minPerWeek !== undefined && Number.isFinite(Number(ov.minPerWeek)))
      ? Number(ov.minPerWeek)
      : (rule ? Number(rule.minPerWeek) : Math.min(baseMax, 12));
    const maxPerDay = (ov.maxPerDay !== null && ov.maxPerDay !== undefined && Number.isFinite(Number(ov.maxPerDay)))
      ? Number(ov.maxPerDay)
      : (rule ? Number(rule.maxPerDay) : 6);
    const maxInRow = (ov.maxInRow !== null && ov.maxInRow !== undefined && Number.isFinite(Number(ov.maxInRow)))
      ? Number(ov.maxInRow)
      : (rule ? Number(rule.maxInRow) : 3);
    return {
      baseMax,
      floorLoad,
      minPerWeek,
      maxPerDay,
      maxInRow,
      totalDeduction: 0,
      allowed: baseMax,
      isCustomOverride: true
    };
  }

  if (!rule) {
    throw new Error(`No WorkloadPolicy designation rule found for teacher designation "${teacher.designation || 'Unspecified'}"`);
  }

  const baseMax = Number(rule.maxPerWeek);
  const floorLoad = Number(rule.floorLoad);
  const minPerWeek = Number(rule.minPerWeek);
  const maxPerDay = Number(rule.maxPerDay);
  const maxInRow = Number(rule.maxInRow);

  // Calculate responsibility deductions using r.workloadPeriodsPerWeek (STF-9 when enabled)
  let totalDeduction = 0;
  if (useStf9 && Array.isArray(teacher.responsibilities) && teacher.responsibilities.length > 0) {
    // If responsibilities are ObjectIds and DB is connected
    const needsFetch = teacher.responsibilities.some(r => typeof r === 'string' || r instanceof mongoose.Types.ObjectId);
    if (needsFetch && mongoose.connection?.readyState === 1 && M.Responsibility) {
      try {
        const respDocs = await M.Responsibility.find({ _id: { $in: teacher.responsibilities } }).lean();
        respDocs.forEach(r => {
          totalDeduction += (Number(r.workloadPeriodsPerWeek) || 0);
        });
      } catch (_) {}
    } else {
      teacher.responsibilities.forEach(r => {
        if (typeof r === 'object' && r !== null) {
          totalDeduction += (Number(r.workloadPeriodsPerWeek) || 0);
        }
      });
    }
  }

  // Allowed load never drops below floorLoad (STF-9)
  const allowed = Math.max(floorLoad, baseMax - totalDeduction);

  return {
    baseMax,
    floorLoad,
    minPerWeek,
    maxPerDay,
    maxInRow,
    totalDeduction,
    allowed
  };
}

/**
 * Computes teacher workload, prep load, and schedule health checks (STF-5, STF-7, STF-8, STF-13, STF-14, STF-16, SAT-8).
 *
 * @param {string|mongoose.Types.ObjectId} teacherId
 * @param {Array<Object>} slots - Array of timetable slots (blocks, one per session)
 * @param {Object} [options]
 *   saturdayMode       'Mode 1' | 'Mode 2'
 *   classTimingSets    { [classId]: 'SET_1' | 'SET_2' } used when a slot does not carry its set
 *   defaultTimingSet   fallback set, default 'SET_1'
 * @returns {Object} Comprehensive workload analysis
 */
function computeTeacherLoad(teacherId, slots = [], options = {}) {
  const targetId = String(teacherId || '');
  const saturdayMode = options.saturdayMode || 'Mode 1';
  const classSets = options.classTimingSets || {};
  const defaultSet = options.defaultTimingSet || 'SET_1';
  const enabledRules = (options && options.enabledRules) || null;
  const useStf7 = ttRulebook.isEnabledInMap(enabledRules, 'STF-7');
  const useStf13 = ttRulebook.isEnabledInMap(enabledRules, 'STF-13');
  const useStf16 = ttRulebook.isEnabledInMap(enabledRules, 'STF-16');
  const useSat1 = ttRulebook.isEnabledInMap(enabledRules, 'SAT-1');
  const useSat8 = ttRulebook.isEnabledInMap(enabledRules, 'SAT-8');

  const dayKeys = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const perDayCounts = { Mon: 0, Tue: 0, Wed: 0, Thu: 0, Fri: 0, Sat: 0 };

  // One entry per teaching session. A combined class is one session (STF-7): its copies share a
  // combinedGroupId, or sit at the same day, period and timing set.
  const uniqueSessions = new Map();
  const distinctSubjects = new Set();
  let saturdayLoad = 0;

  for (const slot of slots) {
    if (!slot) continue;

    // Filter to this teacher
    const slotTeacherId = String(slot.teacherId || slot.teacherTrackId || '');
    if (slotTeacherId && slotTeacherId !== targetId) continue;
    if (!slotTeacherId && targetId && slot.teacher !== targetId) continue;

    // STF-13: Fixed activity counts in workload ONLY when enabled & assigned to a teacher
    const isActivity = Boolean(slot.activityId || slot.activityLabel || slot.type === 'activity' || slot.kind === 'activity');
    if (isActivity && ((!slot.teacherId && !slot.teacher) || !useStf13)) {
      continue;
    }

    // Skip span continuation slots so double or lab isn't counted twice
    if (slot.isSpanContinuation === true || (typeof slot.spanIndex === 'number' && slot.spanIndex > 0)) {
      continue;
    }

    const day = slot.day ? String(slot.day).slice(0, 3) : '';
    const period = Number(slot.period);
    if (!day || isNaN(period)) continue;

    // Span / duration
    let span = 1;
    if (slot.kind === 'lab' || slot.isLab || slot.type === 'Lab') span = 3;
    else if (slot.kind === 'double' || slot.type === 'Double') span = 2;
    else if (typeof slot.span === 'number' && slot.span > 0) span = slot.span;
    else if (typeof slot.duration === 'number' && slot.duration > 0) span = slot.duration;

    const setCode = slot.timingSetCode || classSets[String(slot.classId)] || defaultSet;

    const sessionKey = (useStf7 && slot.combinedGroupId)
      ? `comb_${slot.combinedGroupId}`
      : `${useStf7 ? '' : String(slot.classId || '') + '_'}${day}_${period}_${setCode}`;

    if (!uniqueSessions.has(sessionKey)) {
      uniqueSessions.set(sessionKey, {
        day,
        period,
        span,
        kind: slot.kind || (span === 3 ? 'lab' : (span === 2 ? 'double' : 'single')),
        subject: slot.subject || slot.subjectCode || '',
        subjectId: slot.subjectId ? String(slot.subjectId) : null,
        part: slot.part || (slot.isLab ? 'lab' : 'single'),
        isActivity,
        setCode,
        clock: clockOf(setCode, period, span)
      });
    }
  }

  // Calculate workload and register what each day holds
  let workload = 0;
  let labHours = 0; // the part of the workload that is taught in a laboratory
  const dayIntervals = { Mon: [], Tue: [], Wed: [], Thu: [], Fri: [], Sat: [] };
  for (const session of uniqueSessions.values()) {
    const isSat = session.day === 'Sat';

    // SAT-8 / SAT-1: Saturday periods count inside workload under Mode 2 when SAT-8 enabled.
    if (isSat && ((saturdayMode !== 'Mode 2' && useSat1) || (saturdayMode === 'Mode 2' && !useSat8))) {
      // not counted
    } else {
      workload += session.span;
      if (session.part === 'lab' || session.kind === 'lab') labHours += session.span;
      perDayCounts[session.day] = (perDayCounts[session.day] || 0) + session.span;
      if (isSat) saturdayLoad += session.span;
      if (dayIntervals[session.day] && session.clock) {
        dayIntervals[session.day].push({ start: session.clock[0], end: session.clock[1], span: session.span });
      }
    }

    // Prep load tracking (STF-16). Fixed activities add nothing.
    if (!session.isActivity && (session.subject || session.subjectId)) {
      const baseSubj = session.subjectId || session.subject;
      // STF-2 & STF-16: A theory subject and its lab count as two
      const subPart = session.part === 'lab' || session.kind === 'lab' ? 'lab' : 'theory';
      distinctSubjects.add(`${baseSubj}:${subPart}`);
    }
  }

  // STF-16: Prep load adds +1 for each different subject beyond the first when enabled
  const subjectCount = distinctSubjects.size;
  const prepLoad = (useStf16 && subjectCount > 1) ? subjectCount - 1 : 0;
  const totalLoad = workload + prepLoad; // STF-5: Total load = workload + prep load

  // STF-8: longest run of back-to-back periods. Judged by clock time: two sessions are one run
  // when one ends exactly when the next starts, so any break (short or lunch) ends a run, whichever
  // timing set the classes follow. A 3-period lab is one run.
  let longestRun = 0;
  for (const day of dayKeys) {
    const list = dayIntervals[day].slice().sort((a, b) => a.start - b.start || a.end - b.end);
    let run = 0;
    let runEnd = null;
    for (const iv of list) {
      if (runEnd !== null && iv.start <= runEnd) {
        run += iv.span;
        runEnd = Math.max(runEnd, iv.end);
      } else {
        run = iv.span;
        runEnd = iv.end;
      }
      if (run > longestRun) longestRun = run;
    }
  }

  // STF-14: every teacher keeps at least one configured institutional lunch window free each day.
  let freeLunchEachDay = true;
  for (const day of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']) {
    const list = dayIntervals[day];
    if (list && list.length && !TTTime.hasFreeLunchWindow(list.map(iv => [iv.start, iv.end]))) {
      freeLunchEachDay = false;
    }
  }

  return {
    workload,
    theoryHours: workload - labHours,
    labHours,
    prepLoad,
    totalLoad,
    saturdayLoad,
    subjectCount,
    perDayCounts,
    longestRun,
    freeLunchEachDay
  };
}

module.exports = {
  computeSeniorityScore,
  computeSeniorityBonus,
  getTeacherAllowedLoad,
  computeTeacherLoad,
  DESIGNATION_RANKS,
  CLOCK
};
