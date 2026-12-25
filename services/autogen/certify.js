/**
 * services/autogen/certify.js
 * AutoGen pre-flight Test Step (POST /api/autogen/test) and rule certification engine.
 * Evaluates TTRules safely under condition policies; zero database writes.
 */
'use strict';

const TTRules = require('../../public/js/shared/ttRules.shared');
const TTTime = require('../../public/js/shared/ttTime.shared');
const { buildConditionPolicy, filterEvaluation } = require('./conditions');
const {
  WEEKDAYS, idOf, byId, spanOf, isActivity, isLabHall, isHallAvailable, workingDaysOf, deriveStaffLinks, pushTo
} = require('./slotKit');

/**
 * Normalizes classes & slots for safe evaluation (so unusual manual grids never throw).
 */
function toSafeEvaluationInput(snapshot, slots, cid, siblingSlots) {
  const safeSlots = slots.filter(s => s && s.day && Number(s.period) >= 1).map(s => ({
    ...s,
    classId: String(s.classId || cid),
    span: spanOf({ span: s.span || s.duration }),
    hallId: s.hallId || s.roomId || '',
    roomId: s.roomId || s.hallId || ''
  }));
  const own = snapshot.classConfigs?.[cid]?.subjects;
  const subjects = Array.isArray(own) && own.length ? own : (snapshot.subjects || []);
  // Merge non-target external occupancy + sibling target classes already resolved in same batch
  const productionSlots = [...(snapshot.productionSlots || []), ...siblingSlots];
  const allSlots = [...safeSlots, ...productionSlots];
  const placedClassIds = new Set();
  for (const s of allSlots) if (s && s.classId && s.teacherId && s.subjectId && !isActivity(s)) placedClassIds.add(String(s.classId));

  return {
    classes: snapshot.classes || [],
    subjects,
    halls: snapshot.halls || [],
    teachers: snapshot.teachers || [],
    teacherSeniority: snapshot.teacherSeniority || {},
    workloadPolicy: snapshot.workloadPolicy || {},
    staffLinks: [
      ...deriveStaffLinks(allSlots, subjects),
      ...(snapshot.staffLinks || []).filter(l => l && !placedClassIds.has(String(l.classId)))
    ],
    combinedGroups: snapshot.combinedGroups || [],
    slots: safeSlots,
    productionSlots,
    workloadSlots: allSlots,
    draftSlots: snapshot.draftSlots || [],
    classId: cid
  };
}

/**
 * Certifies a single class grid against the active condition policy.
 */
function certifyClass(snapshot, classId, slots, policy, siblingTargetSlots = []) {
  const cid = String(classId);
  try {
    const input = toSafeEvaluationInput(snapshot, slots || [], cid, siblingTargetSlots || []);
    const cfg = snapshot.classConfigs?.[cid] || {};
    const fillsWeek = Boolean(policy && policy.isEnabled('TIM-9'));
    const raw = TTRules.evaluate('both', input, {
      enforceNoEmptyWeekdaySlots: fillsWeek,
      allowTim9Overflow: fillsWeek && input.slots.some(s => s.tim9Fill === true),
      workingDays: workingDaysOf(cfg),
      maxPeriod: Number(cfg.maxPeriod || 9) || 9,
      enabledRules: snapshot.enabledRules || (policy && policy.rulebookRules) || null
    });
    const { hardBlocks, warnings, preferences, all } = filterEvaluation(raw, policy, [cid]);
    // A double the audit merged on purpose does not break PER-2
    const merged = new Set(input.slots.filter(s => s.postAutogenMergedDouble && s.subjectId).map(s => String(s.subjectId)));
    const blocks = merged.size ? hardBlocks.filter(f => !(f.id === 'PER-2' && f.details && merged.has(String(f.details.subjectId || '')))) : hardBlocks;
    return { classId: cid, ok: blocks.length === 0, hardBlocks: blocks, warnings, preferences, all };
  } catch (err) {
    return {
      classId: cid,
      ok: false,
      hardBlocks: [{
        id: 'EVAL_ERROR',
        level: 'Hard',
        when: 'both',
        message: err.message || 'Certification failed safely',
        details: { classId: cid }
      }],
      warnings: [],
      preferences: [],
      all: []
    };
  }
}

/**
 * Certifies all target classes in a batch or single-class run, including cross-class overlaps.
 */
function certifyAll(snapshot, gridsByClassId, policy) {
  const targetIds = (snapshot.targetClassIds || Object.keys(snapshot.classConfigs || {})).map(String);
  const totals = { totalHard: 0, totalWarnings: 0, totalPreferences: 0 };
  const perClass = {};
  for (const cid of targetIds) {
    const siblings = targetIds.filter(id => id !== cid).flatMap(id => gridsByClassId[id] || []);
    const res = certifyClass(snapshot, cid, gridsByClassId[cid], policy, siblings);
    perClass[cid] = res;
    totals.totalHard += res.hardBlocks.length;
    totals.totalWarnings += res.warnings.length;
    totals.totalPreferences += res.preferences.length;
  }
  return { ok: totals.totalHard === 0, ...totals, perClass };
}

/** Weekly periods a subject asks for: lab blocks, and min / target / max periods (theory counted apart). */
function periodDemand(s) {
  const num = (value, fallback) => Number(value) || fallback;
  if (s.type === 'Lab') {
    const min = num(s.slotsMin ?? s.slotsTarget ?? 3, 3);
    return { labBlocks: Math.ceil(min / 3), min, max: Math.max(min, num(s.slotsMax ?? s.slotsTarget ?? min, min)), theoryMin: 0, theoryTarget: 0 };
  }
  if (s.isBlend) {
    const lab = Number(s.blendLabSlots || 3);
    const theory = Number(s.blendTheorySlots || Math.max(0, (s.slotsMin || 3) - lab));
    const min = lab + theory;
    return { labBlocks: Math.ceil(lab / 3), min, max: Math.max(min, num(s.slotsMax ?? s.slotsTarget ?? min, min)), theoryMin: theory, theoryTarget: theory };
  }
  const min = num(s.slotsMin ?? s.slotsTarget ?? 1, 0);
  const target = Math.max(min, num(s.slotsTarget ?? min, min));
  return { labBlocks: 0, min, max: Math.max(target, num(s.slotsMax ?? target, target)), theoryMin: min, theoryTarget: target };
}

/**
 * Pre-flight mathematical & structural feasibility checks prior to running solver.
 */
function checkFeasibility(snapshot, policy) {
  const blockers = [];
  const warnings = [];
  const on = (id) => policy.isEnabled(id);
  const targetIds = (snapshot.targetClassIds || []).map(String);
  const classById = byId(snapshot.classes);
  const halls = snapshot.halls || [];
  const hallOf = (id) => halls.find(h => idOf(h) === id);
  const availableHalls = halls.filter(isHallAvailable);
  const labHalls = availableHalls.filter(isLabHall);
  const theoryHalls = availableHalls.filter(h => !isLabHall(h));
  const homeHallClasses = new Map();
  const batch = { labBlocks: 0, theoryMin: 0, theoryTarget: 0 };
  let maxWeekdayRoomCap = 45;
  let maxWeekdayCount = 5;

  for (const cid of targetIds) {
    const cfg = snapshot.classConfigs[cid] || {};
    const cName = cfg.className || cid;
    const subjects = cfg.subjects || [];
    const workingDays = cfg.workingDays || WEEKDAYS;
    const maxPeriod = cfg.maxPeriod || 9;
    const pinned = (cfg.draftGrid || []).filter(s => s && s.pinned);
    const note = (list, code, ruleId, message) => list.push({ code, ...(ruleId && { ruleId }), classId: cid, className: cName, message });

    // 1. D6 Subject-set confirmation warning (non-blocking)
    if (cfg.subjectSetConfirmed === false) {
      note(warnings, 'SUBJECT_SET_UNCONFIRMED', '', `Subject set for ${cName} is not confirmed yet. Confirm or proceed deliberately (D6).`);
    }
    // 2. Empty curriculum check
    if (subjects.length === 0 && pinned.length === 0) {
      note(blockers, 'NO_CURRICULUM_SUBJECTS', '', `No curriculum subjects or pinned activities configured for ${cName}.`);
      continue;
    }

    // 3. Total lab blocks vs available lab days (PER-5 = max 1 lab/day)
    const fixedPeriods = pinned.filter(isActivity).reduce((sum, s) => sum + (Number(s.span) || 1), 0);
    const need = { labBlocks: 0, min: 0, max: 0, theoryMin: 0, theoryTarget: 0 };
    for (const s of subjects) for (const [key, n] of Object.entries(periodDemand(s))) need[key] += n;
    for (const key of Object.keys(batch)) batch[key] += need[key];

    const cls = classById.get(cid);
    const homeHallId = cls?.roomId ? String(cls.roomId) : '';
    if (homeHallId) {
      pushTo(homeHallClasses, homeHallId, cName);
      const home = on('HALL-6') && hallOf(homeHallId);
      if (home && !isHallAvailable(home)) {
        note(warnings, 'HOME_HALL_UNAVAILABLE', 'HALL-6', `Home classroom ${home.hallNo || home.name || homeHallId} for ${cName} is ${home.status}; AutoGen will use another Available classroom.`);
      }
    }

    const weekdayCount = workingDays.filter(d => String(d).toLowerCase() !== 'saturday').length;
    const weekdayCapacity = weekdayCount * maxPeriod;
    const gridCapacity = workingDays.length * maxPeriod;
    maxWeekdayCount = Math.max(maxWeekdayCount, weekdayCount);
    maxWeekdayRoomCap = Math.max(maxWeekdayRoomCap, weekdayCapacity);
    if (on('TIM-9') && subjects.length > 0 && need.max + fixedPeriods < weekdayCapacity) {
      note(warnings, 'TIM9_QUOTA_EXPANSION', 'TIM-9', `${cName} max curriculum periods (${need.max + fixedPeriods}) is below ${weekdayCapacity} weekday slots; TIM-9 will fill remaining empty slots with balanced theory periods within faculty/room limits.`);
    }
    if (on('PER-5') && need.labBlocks > workingDays.length) {
      note(blockers, 'LAB_DAYS_EXCEEDED', 'PER-5', `${cName} requires ${need.labBlocks} lab sessions across ${workingDays.length} working days, violating one-lab-per-day (PER-5).`);
    }
    if (need.min + fixedPeriods > gridCapacity) {
      note(blockers, 'CAPACITY_EXCEEDED', 'TIM-3', `${cName} minimum periods (${need.min + fixedPeriods}) exceed grid capacity (${gridCapacity}).`);
    }
    if (need.labBlocks > 0 && on('HALL-3') && labHalls.length === 0) {
      note(blockers, 'NO_LAB_ROOMS_AVAILABLE', 'HALL-3', `${cName} has lab sessions but zero Available lab halls are registered.`);
    }
  }

  // Batch-wide room capacity vs aggregate demand diagnostics (HALL-2)
  if (targetIds.length > 0 && on('HALL-2')) {
    let shared = 0; // periods saved by teaching classes together
    for (const cg of snapshot.combinedGroups || []) {
      const members = (cg.classIds || []).map(String).filter(cid => targetIds.includes(cid));
      if (members.length < 2) continue;
      const subj = (snapshot.classConfigs[members[0]]?.subjects || []).find(s => String(s.id) === String(cg.subjectId));
      if (subj && subj.type !== 'Lab') shared += (members.length - 1) * (Number(subj.slotsTarget ?? subj.slotsMin ?? 3) || 3);
    }
    const theoryMin = Math.max(0, batch.theoryMin - shared);
    const theoryTarget = Math.max(theoryMin, batch.theoryTarget - shared);
    const theoryRoomCap = theoryHalls.length * maxWeekdayRoomCap;
    if (batch.theoryTarget > 0 && theoryHalls.length === 0) {
      blockers.push({
        code: 'NO_THEORY_ROOMS_AVAILABLE',
        ruleId: 'HALL-2',
        message: `${targetIds.length} classes require ${theoryTarget} Theory periods/week, but zero Available Theory classrooms are registered.`
      });
    } else if (batch.theoryTarget > 0 && theoryTarget > theoryRoomCap) {
      warnings.push({
        code: 'THEORY_ROOM_CAPACITY_SHORTFALL',
        ruleId: 'HALL-2',
        message: `${targetIds.length} classes need ${theoryMin}–${theoryTarget} Theory periods/week, but ${theoryHalls.length} Available Theory classroom(s) only provide ${theoryRoomCap} weekly slots (~${Math.floor(theoryRoomCap / targetIds.length)} Theory periods/class max). Add Theory classrooms or assign home rooms.`
      });
    }

    const labRoomCap = labHalls.length * maxWeekdayCount * 2;
    if (labHalls.length > 0 && batch.labBlocks > labRoomCap) {
      warnings.push({
        code: 'LAB_ROOM_CAPACITY_SHORTFALL',
        ruleId: 'HALL-2',
        message: `${targetIds.length} classes require ${batch.labBlocks} 3-period Lab blocks/week, but ${labHalls.length} Available Lab room(s) support at most ${labRoomCap} standard Lab windows/week.`
      });
    }
    for (const [hallId, names] of on('HALL-6') ? homeHallClasses : []) {
      if (names.length < 2) continue;
      const hall = hallOf(hallId);
      warnings.push({
        code: 'SHARED_HOME_HALL',
        ruleId: 'HALL-6',
        message: `${names.length} classes (${names.join(', ')}) share home classroom ${hall?.hallNo || hall?.name || hallId} while HALL-6 is active; assign distinct home rooms or disable HALL-6 to avoid HALL-2 bottlenecks.`
      });
    }
  }

  return { blockers, warnings };
}

/**
 * Executes Step 3 Test endpoint logic without mutating any DB state.
 */
async function runTest(input = {}) {
  const {
    snapshot: prebuiltSnapshot,
    workspaceId,
    scope = 'batch',
    targetClassId = null,
    targetClassIds = null,
    referenceClassIds = null,
    strategy = 'overwrite',
    staffingMode = 'keep',
    saturdayMode = 'Mode 1',
    conditions = []
  } = input;

  // Loaded on use: the solver's worker thread needs this file but not the database behind snapshots
  const snapshot = prebuiltSnapshot || await require('./snapshot').buildWorkspaceSnapshot({
    workspaceId,
    scope,
    targetClassId,
    targetClassIds,
    referenceClassIds,
    strategy,
    staffingMode,
    saturdayMode
  });

  if (Array.isArray(snapshot.timingSets) && snapshot.timingSets.length) TTTime.applyTimingSets(snapshot.timingSets);
  const policy = buildConditionPolicy(conditions, snapshot.enabledRules || input.enabledRules || null);
  const { blockers, warnings } = checkFeasibility(snapshot, policy);
  const targetIds = snapshot.targetClassIds || [];
  const audit = certifyAll(snapshot, Object.fromEntries(targetIds.map(cid => [cid, snapshot.classConfigs[cid]?.draftGrid || []])), policy);

  // Surface any ENV-10 or current-draft warnings cleanly
  const allWarnings = [...warnings, ...Object.entries(audit.perClass).flatMap(([classId, res]) =>
    res.warnings.map(w => ({ code: w.id, classId, message: w.message, details: w.details })))];

  const canStart = blockers.length === 0;
  return {
    ok: canStart && (strategy === 'overwrite' || audit.ok),
    canStart,
    strategy,
    scope: snapshot.scope,
    targetClasses: targetIds.map(cid => ({
      classId: cid,
      className: snapshot.classConfigs[cid]?.className || cid,
      subjectSetConfirmed: Boolean(snapshot.classConfigs[cid]?.subjectSetConfirmed)
    })),
    referenceClassIds: snapshot.referenceClassIds || [],
    referenceSummary: snapshot.referenceSummary || null,
    conditions: {
      locked: policy.lockedIds,
      enabled: policy.normalizedConditions,
      disabled: policy.disabledSelectableIds,
      invariants: policy.invariantIds
    },
    blockers,
    warnings: allWarnings,
    currentDraftAudit: audit.perClass,
    summary: {
      blockerCount: blockers.length,
      warningCount: allWarnings.length,
      draftHardViolations: audit.totalHard,
      draftWarnings: audit.totalWarnings,
      draftPreferenceGaps: audit.totalPreferences
    }
  };
}

module.exports = {
  certifyClass,
  certifyAll,
  checkFeasibility,
  runTest
};
