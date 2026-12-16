/**
 * services/autogen/certify.js
 * AutoGen pre-flight Test Step (POST /api/autogen/test) and rule certification engine.
 * Evaluates TTRules safely under condition policies; zero database writes.
 */
'use strict';

const TTRules = require('../../public/js/shared/ttRules.shared');
const TTTime = require('../../public/js/shared/ttTime.shared');
const { deriveStaffLinks } = require('../ttChecks');
const { buildConditionPolicy, filterEvaluation } = require('./conditions');
const { buildWorkspaceSnapshot } = require('./snapshot');

/**
 * Normalizes classes & slots for safe evaluation (so unusual manual grids never throw).
 */
function toSafeEvaluationInput(snapshot, slots, classId, siblingTargetSlots = []) {
  const safeSlots = (slots || []).filter(s => s && s.day && Number(s.period) >= 1).map(s => ({
    ...s,
    classId: String(s.classId || classId),
    span: Math.max(1, Number(s.span || s.duration || 1) || 1),
    hallId: s.hallId || s.roomId || '',
    roomId: s.roomId || s.hallId || ''
  }));

  const cfg = snapshot.classConfigs && snapshot.classConfigs[String(classId)];
  const subjects = (cfg && Array.isArray(cfg.subjects) && cfg.subjects.length)
    ? cfg.subjects
    : (snapshot.subjects || []);

  // Merge non-target external occupancy + sibling target classes already resolved in same batch
  const combinedProd = [
    ...(snapshot.productionSlots || []),
    ...(siblingTargetSlots || [])
  ];
  const allEvalSlots = [...safeSlots, ...combinedProd];
  const derivedLinks = deriveStaffLinks(allEvalSlots, subjects);
  const placedClassIds = new Set(
    allEvalSlots
      .filter(s => s && s.classId && s.teacherId && s.subjectId && s.kind !== 'activity' && !s.activityId)
      .map(s => String(s.classId))
  );
  const effectiveStaffLinks = [
    ...derivedLinks,
    ...(snapshot.staffLinks || []).filter(l => l && !placedClassIds.has(String(l.classId)))
  ];

  return {
    classes: snapshot.classes || [],
    subjects,
    halls: snapshot.halls || [],
    teachers: snapshot.teachers || [],
    teacherSeniority: snapshot.teacherSeniority || {},
    workloadPolicy: snapshot.workloadPolicy || {},
    staffLinks: effectiveStaffLinks,
    combinedGroups: snapshot.combinedGroups || [],
    slots: safeSlots,
    productionSlots: combinedProd,
    workloadSlots: allEvalSlots,
    draftSlots: snapshot.draftSlots || [],
    classId: String(classId)
  };
}

/**
 * Certifies a single class grid against the active condition policy.
 */
function certifyClass(snapshot, classId, slots, policy, siblingTargetSlots = []) {
  const cid = String(classId);
  try {
    const evalInput = toSafeEvaluationInput(snapshot, slots, cid, siblingTargetSlots);
    const cfg = (snapshot.classConfigs && snapshot.classConfigs[cid]) || {};
    const workingDays = Array.isArray(cfg.workingDays) && cfg.workingDays.length
      ? cfg.workingDays
      : ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
    const maxPeriod = Number(cfg.maxPeriod || 9) || 9;
    const tim9Enabled = Boolean(policy && policy.isEnabled('TIM-9'));
    const hasTim9Overflow = Boolean(tim9Enabled && evalInput.slots.some(s => s && s.tim9Fill === true));
    const raw = TTRules.evaluate('both', evalInput, {
      enforceNoEmptyWeekdaySlots: tim9Enabled,
      allowTim9Overflow: hasTim9Overflow,
      workingDays,
      maxPeriod,
      enabledRules: snapshot.enabledRules || (policy && policy.rulebookRules) || null
    });
    const filtered = filterEvaluation(raw, policy, [cid]);
    const mergedSubjIds = new Set(
      evalInput.slots
        .filter(s => s && s.postAutogenMergedDouble && s.subjectId)
        .map(s => String(s.subjectId))
    );
    if (mergedSubjIds.size > 0 && Array.isArray(filtered.hardBlocks)) {
      filtered.hardBlocks = filtered.hardBlocks.filter(f =>
        !(f && f.id === 'PER-2' && f.details && mergedSubjIds.has(String(f.details.subjectId || '')))
      );
      filtered.ok = filtered.hardBlocks.length === 0;
    }
    return {
      classId: cid,
      ok: filtered.ok,
      hardBlocks: filtered.hardBlocks,
      warnings: filtered.warnings,
      preferences: filtered.preferences,
      all: filtered.all
    };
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
  const perClass = {};
  let totalHard = 0;
  let totalWarnings = 0;
  let totalPreferences = 0;

  for (const cid of targetIds) {
    const siblingTargetSlots = [];
    for (const otherId of targetIds) {
      if (otherId === cid) continue;
      for (const s of (gridsByClassId[otherId] || [])) siblingTargetSlots.push(s);
    }
    const res = certifyClass(snapshot, cid, gridsByClassId[cid] || [], policy, siblingTargetSlots);
    perClass[cid] = res;
    totalHard += res.hardBlocks.length;
    totalWarnings += res.warnings.length;
    totalPreferences += res.preferences.length;
  }

  return {
    ok: totalHard === 0,
    totalHard,
    totalWarnings,
    totalPreferences,
    perClass
  };
}

/**
 * Pre-flight mathematical & structural feasibility checks prior to running solver.
 */
function checkFeasibility(snapshot, policy) {
  const blockers = [];
  const warnings = [];
  const targetIds = (snapshot.targetClassIds || []).map(String);
  const targetIdSet = new Set(targetIds);
  const classById = new Map((snapshot.classes || []).map(c => [String(c.id || c._id), c]));
  const availableHalls = (snapshot.halls || []).filter(h => h.status === 'Available' || !h.status);
  const availableLabHalls = availableHalls.filter(h => h.type === 'Lab' || h.rawType === 'Lab');
  const availableTheoryHalls = availableHalls.filter(h => h.type !== 'Lab' && h.rawType !== 'Lab');
  const homeHallClasses = new Map();
  let totalLabBlocksNeeded = 0;
  let totalTheoryMinNeeded = 0;
  let totalTheoryTargetNeeded = 0;
  let maxWeekdayRoomCap = 45;
  let maxWeekdayCount = 5;

  for (const cid of targetIds) {
    const cfg = snapshot.classConfigs[cid] || {};
    const cName = cfg.className || cid;
    const subjects = cfg.subjects || [];
    const workingDays = cfg.workingDays || ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
    const maxPeriod = cfg.maxPeriod || 9;
    const totalGridCapacity = workingDays.length * maxPeriod;

    // 1. D6 Subject-set confirmation warning (non-blocking)
    if (cfg.subjectSetConfirmed === false) {
      warnings.push({
        code: 'SUBJECT_SET_UNCONFIRMED',
        classId: cid,
        className: cName,
        message: `Subject set for ${cName} is not confirmed yet. Confirm or proceed deliberately (D6).`
      });
    }

    // 2. Empty curriculum check
    const pinnedCount = (cfg.draftGrid || []).filter(s => s && s.pinned).length;
    if (subjects.length === 0 && pinnedCount === 0) {
      blockers.push({
        code: 'NO_CURRICULUM_SUBJECTS',
        classId: cid,
        className: cName,
        message: `No curriculum subjects or pinned activities configured for ${cName}.`
      });
      continue;
    }

    // 3. Total lab blocks vs available lab days (PER-5 = max 1 lab/day)
    let labBlockCount = 0;
    let minPeriodTotal = 0;
    let maxPeriodTotal = 0;
    let theoryMinTotal = 0;
    let theoryTargetTotal = 0;
    for (const s of subjects) {
      if (s.type === 'Lab') {
        const minP = Number(s.slotsMin ?? s.slotsTarget ?? 3) || 3;
        const maxP = Math.max(minP, Number(s.slotsMax ?? s.slotsTarget ?? minP) || minP);
        labBlockCount += Math.ceil(minP / 3);
        minPeriodTotal += minP;
        maxPeriodTotal += maxP;
      } else if (s.isBlend) {
        const bLab = Number(s.blendLabSlots || 3);
        const bTheory = Number(s.blendTheorySlots || Math.max(0, (s.slotsMin || 3) - bLab));
        const maxP = Math.max(bLab + bTheory, Number(s.slotsMax ?? s.slotsTarget ?? (bLab + bTheory)) || (bLab + bTheory));
        labBlockCount += Math.ceil(bLab / 3);
        minPeriodTotal += bLab + bTheory;
        maxPeriodTotal += maxP;
        theoryMinTotal += bTheory;
        theoryTargetTotal += bTheory;
      } else {
        const minP = Number(s.slotsMin ?? s.slotsTarget ?? 1) || 0;
        const tgtP = Math.max(minP, Number(s.slotsTarget ?? minP) || minP);
        const maxP = Math.max(tgtP, Number(s.slotsMax ?? tgtP) || tgtP);
        minPeriodTotal += minP;
        maxPeriodTotal += maxP;
        theoryMinTotal += minP;
        theoryTargetTotal += tgtP;
      }
    }
    totalLabBlocksNeeded += labBlockCount;
    totalTheoryMinNeeded += theoryMinTotal;
    totalTheoryTargetNeeded += theoryTargetTotal;

    const clsDoc = classById.get(cid);
    const homeHallId = clsDoc?.roomId ? String(clsDoc.roomId) : '';
    if (homeHallId) {
      if (!homeHallClasses.has(homeHallId)) homeHallClasses.set(homeHallId, []);
      homeHallClasses.get(homeHallId).push(cName);
    }
    if (policy.isEnabled('HALL-6') && homeHallId) {
      const homeHall = (snapshot.halls || []).find(h => String(h.id || h._id) === homeHallId);
      if (homeHall && homeHall.status && homeHall.status !== 'Available') {
        warnings.push({
          code: 'HOME_HALL_UNAVAILABLE',
          ruleId: 'HALL-6',
          classId: cid,
          className: cName,
          message: `Home classroom ${homeHall.hallNo || homeHall.name || homeHallId} for ${cName} is ${homeHall.status}; AutoGen will use another Available classroom.`
        });
      }
    }

    const pinnedFixedPeriods = (cfg.draftGrid || [])
      .filter(s => s && s.pinned && (s.kind === 'activity' || s.activityId))
      .reduce((acc, s) => acc + (Number(s.span) || 1), 0);

    const weekdayCount = workingDays.filter(d => String(d).toLowerCase() !== 'saturday').length;
    const weekdayCapacity = weekdayCount * maxPeriod;
    maxWeekdayCount = Math.max(maxWeekdayCount, weekdayCount);
    maxWeekdayRoomCap = Math.max(maxWeekdayRoomCap, weekdayCapacity);
    if (policy.isEnabled('TIM-9') && subjects.length > 0 && (maxPeriodTotal + pinnedFixedPeriods) < weekdayCapacity) {
      warnings.push({
        code: 'TIM9_QUOTA_EXPANSION',
        ruleId: 'TIM-9',
        classId: cid,
        className: cName,
        message: `${cName} max curriculum periods (${maxPeriodTotal + pinnedFixedPeriods}) is below ${weekdayCapacity} weekday slots; TIM-9 will fill remaining empty slots with balanced theory periods within faculty/room limits.`
      });
    }

    if (policy.isEnabled('PER-5') && labBlockCount > workingDays.length) {
      blockers.push({
        code: 'LAB_DAYS_EXCEEDED',
        ruleId: 'PER-5',
        classId: cid,
        className: cName,
        message: `${cName} requires ${labBlockCount} lab sessions across ${workingDays.length} working days, violating one-lab-per-day (PER-5).`
      });
    }

    if ((minPeriodTotal + pinnedFixedPeriods) > totalGridCapacity) {
      blockers.push({
        code: 'CAPACITY_EXCEEDED',
        ruleId: 'TIM-3',
        classId: cid,
        className: cName,
        message: `${cName} minimum periods (${minPeriodTotal + pinnedFixedPeriods}) exceed grid capacity (${totalGridCapacity}).`
      });
    }

    if (labBlockCount > 0 && policy.isEnabled('HALL-3') && availableLabHalls.length === 0) {
      blockers.push({
        code: 'NO_LAB_ROOMS_AVAILABLE',
        ruleId: 'HALL-3',
        classId: cid,
        className: cName,
        message: `${cName} has lab sessions but zero Available lab halls are registered.`
      });
    }
  }

  // Batch-wide room capacity vs aggregate demand diagnostics (HALL-2)
  if (targetIds.length > 0 && policy.isEnabled('HALL-2')) {
    let combinedTheorySavings = 0;
    for (const cg of snapshot.combinedGroups || []) {
      const members = (cg.classIds || []).map(String).filter(cid => targetIdSet.has(cid));
      if (members.length < 2) continue;
      const repSubj = (snapshot.classConfigs[members[0]]?.subjects || []).find(s => String(s.id) === String(cg.subjectId));
      if (repSubj && repSubj.type !== 'Lab') {
        const tgt = Number(repSubj.slotsTarget ?? repSubj.slotsMin ?? 3) || 3;
        combinedTheorySavings += (members.length - 1) * tgt;
      }
    }
    const netTheoryMin = Math.max(0, totalTheoryMinNeeded - combinedTheorySavings);
    const netTheoryTarget = Math.max(netTheoryMin, totalTheoryTargetNeeded - combinedTheorySavings);
    const theoryRoomCap = availableTheoryHalls.length * maxWeekdayRoomCap;

    if (totalTheoryTargetNeeded > 0 && availableTheoryHalls.length === 0) {
      blockers.push({
        code: 'NO_THEORY_ROOMS_AVAILABLE',
        ruleId: 'HALL-2',
        message: `${targetIds.length} classes require ${netTheoryTarget} Theory periods/week, but zero Available Theory classrooms are registered.`
      });
    } else if (totalTheoryTargetNeeded > 0 && netTheoryTarget > theoryRoomCap) {
      const avgCap = Math.floor(theoryRoomCap / Math.max(1, targetIds.length));
      warnings.push({
        code: 'THEORY_ROOM_CAPACITY_SHORTFALL',
        ruleId: 'HALL-2',
        message: `${targetIds.length} classes need ${netTheoryMin}–${netTheoryTarget} Theory periods/week, but ${availableTheoryHalls.length} Available Theory classroom(s) only provide ${theoryRoomCap} weekly slots (~${avgCap} Theory periods/class max). Add Theory classrooms or assign home rooms.`
      });
    }

    const labRoomCap = availableLabHalls.length * maxWeekdayCount * 2;
    if (totalLabBlocksNeeded > 0 && availableLabHalls.length > 0 && totalLabBlocksNeeded > labRoomCap) {
      warnings.push({
        code: 'LAB_ROOM_CAPACITY_SHORTFALL',
        ruleId: 'HALL-2',
        message: `${targetIds.length} classes require ${totalLabBlocksNeeded} 3-period Lab blocks/week, but ${availableLabHalls.length} Available Lab room(s) support at most ${labRoomCap} standard Lab windows/week.`
      });
    }
    if (policy.isEnabled('HALL-6')) {
      for (const [hhId, clsNames] of homeHallClasses.entries()) {
        if (clsNames.length > 1) {
          const hhObj = (snapshot.halls || []).find(h => String(h.id || h._id) === hhId);
          const hhLabel = hhObj?.hallNo || hhObj?.name || hhId;
          warnings.push({
            code: 'SHARED_HOME_HALL',
            ruleId: 'HALL-6',
            message: `${clsNames.length} classes (${clsNames.join(', ')}) share home classroom ${hhLabel} while HALL-6 is active; assign distinct home rooms or disable HALL-6 to avoid HALL-2 bottlenecks.`
          });
        }
      }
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

  const snapshot = prebuiltSnapshot || await buildWorkspaceSnapshot({
    workspaceId,
    scope,
    targetClassId,
    targetClassIds,
    referenceClassIds,
    strategy,
    staffingMode,
    saturdayMode
  });

  if (snapshot && Array.isArray(snapshot.timingSets) && snapshot.timingSets.length) {
    TTTime.applyTimingSets(snapshot.timingSets);
  }
  const policy = buildConditionPolicy(conditions, (snapshot && snapshot.enabledRules) || input.enabledRules || null);
  const { blockers, warnings } = checkFeasibility(snapshot, policy);

  const draftGrids = {};
  for (const cid of (snapshot.targetClassIds || [])) {
    draftGrids[cid] = (snapshot.classConfigs[cid] && snapshot.classConfigs[cid].draftGrid) || [];
  }
  const audit = certifyAll(snapshot, draftGrids, policy);

  // Surface any ENV-10 or current-draft warnings cleanly
  const allWarnings = [...warnings];
  for (const cid of Object.keys(audit.perClass)) {
    const classRes = audit.perClass[cid];
    for (const w of classRes.warnings) {
      allWarnings.push({ code: w.id, classId: cid, message: w.message, details: w.details });
    }
  }

  const canStart = blockers.length === 0;
  return {
    ok: canStart && (strategy === 'overwrite' || audit.ok),
    canStart,
    strategy,
    scope: snapshot.scope,
    targetClasses: (snapshot.targetClassIds || []).map(cid => ({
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
