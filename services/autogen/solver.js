/**
 * services/autogen/solver.js
 * Pure deterministic AutoGen constraint solver running place -> check rules -> reassign / swap / ejection chain (<= 4) -> restart.
 * Zero DB I/O; safe to execute inside node:worker_threads.
 */
'use strict';

const crypto = require('node:crypto');
const TTTime = require('../../public/js/shared/ttTime.shared');
const TTRules = require('../../public/js/shared/ttRules.shared');
const { buildConditionPolicy } = require('./conditions');
const { certifyAll } = require('./certify');
const { pickTwoOptionsPerClass, computeGridDiversityPct } = require('./diversity');
const { runPostAutogenAuditAndFix } = require('./postAutogenAudit');

const EJECTION_MAX_DEPTH = 4;
const MAX_CANDIDATE_POOL = 32;

function resolveSubjectShortName(subj) {
  if (!subj) return '';
  return String(subj.shortName || subj.shortForm || subj.code || subj.name || '').trim();
}

function retainTopCandidates(candidates, targetIds, maxPool = MAX_CANDIDATE_POOL) {
  if (!Array.isArray(candidates) || candidates.length <= maxPool) return candidates;
  const sorted = [...candidates].sort((a, b) =>
    (a.hardViolationCount - b.hardViolationCount)
    || ((a.postAuditIssues || 0) - (b.postAuditIssues || 0))
    || (a.unplacedCount - b.unplacedCount)
    || (b.prefScore - a.prefScore)
  );
  const topBest = sorted[0];
  const kept = sorted.slice(0, 20);
  const tail = sorted.slice(20).map(cand => {
    let minDiv = Infinity;
    for (const cid of targetIds) {
      const d = computeGridDiversityPct(topBest.grids[cid], cand.grids[cid]);
      if (d < minDiv) minDiv = d;
    }
    return { cand, minDiv: Number.isFinite(minDiv) ? minDiv : 0 };
  });
  tail.sort((a, b) =>
    (a.cand.hardViolationCount - b.cand.hardViolationCount)
    || (a.cand.unplacedCount - b.cand.unplacedCount)
    || (b.minDiv - a.minDiv)
    || (b.cand.prefScore - a.cand.prefScore)
  );
  for (const item of tail.slice(0, Math.max(0, maxPool - kept.length))) {
    kept.push(item.cand);
  }
  return kept;
}

/** FNV-1a 32-bit seed hash */
function hashSeed(str) {
  const s = String(str ?? 'autogen-default');
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 1;
}

/** Deterministic Mulberry32 PRNG */
function createRng(seedInt) {
  let a = (Number(seedInt) >>> 0) || 1;
  return function rng() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(arr, rng) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

function slotPeriodEnd(slot) {
  return Number(slot.period) + Math.max(1, Number(slot.span || 1) || 1) - 1;
}

function slotInterval(timingSetCode, day, period, span) {
  return TTTime.getSlotInterval({ day, period: Number(period), span: Math.max(1, Number(span || 1) || 1) }, timingSetCode);
}

function intervalsOverlap(a, b) {
  return Boolean(a && b && TTTime.overlaps(a, b));
}

function getTeacherPolicyLimits(teacher, workloadPolicy, policy = null) {
  const desig = String(teacher?.designation || 'Assistant Professor').trim();
  const p = (workloadPolicy && (workloadPolicy[desig] || workloadPolicy[desig.toLowerCase()])) || {};
  const ov = teacher?.workloadOverride && typeof teacher.workloadOverride === 'object' ? teacher.workloadOverride : null;
  const hasCustomMax = Boolean(ov && ov.maxPerWeek !== null && ov.maxPerWeek !== undefined && Number(ov.maxPerWeek) > 0);
  if (hasCustomMax) {
    const weeklyMax = Number(ov.maxPerWeek);
    const floor = (ov.floorLoad !== null && ov.floorLoad !== undefined && Number.isFinite(Number(ov.floorLoad)))
      ? Number(ov.floorLoad)
      : Number(p.floor || p.floorLoad || 8);
    return {
      weeklyMax,
      weeklyMin: (ov.minPerWeek !== null && ov.minPerWeek !== undefined && Number.isFinite(Number(ov.minPerWeek))) ? Number(ov.minPerWeek) : Number(p.weeklyMin || p.minPerWeek || 12),
      perDay: (ov.maxPerDay !== null && ov.maxPerDay !== undefined && Number.isFinite(Number(ov.maxPerDay))) ? Number(ov.maxPerDay) : Number(p.perDay || p.maxPerDay || 6),
      inARow: (ov.maxInRow !== null && ov.maxInRow !== undefined && Number.isFinite(Number(ov.maxInRow))) ? Number(ov.maxInRow) : Number(p.inARow || p.maxInRow || 3),
      floor,
      respDeduction: 0,
      allowedMax: weeklyMax
    };
  }
  const weeklyMax = Number(p.weeklyMax || p.maxPerWeek || 24);
  const floor = Number(p.floor || p.floorLoad || 8);
  let respDeduction = 0;
  if (!policy || policy.isEnabled('STF-9')) {
    respDeduction = Number(teacher?.responsibilityLoad || 0);
    if (!respDeduction && Array.isArray(teacher?.responsibilities)) {
      for (const r of teacher.responsibilities) {
        if (r && typeof r === 'object') respDeduction += (Number(r.workloadPeriodsPerWeek) || 0);
      }
    }
  }
  return {
    weeklyMax,
    weeklyMin: Number(p.weeklyMin || p.minPerWeek || 12),
    perDay: Number(p.perDay || p.maxPerDay || 6),
    inARow: Number(p.inARow || p.maxInRow || 3),
    floor,
    respDeduction,
    allowedMax: Math.max(floor, weeklyMax - respDeduction)
  };
}

function getSlotPartKey(s) {
  const part = (s.isLab || s.kind === 'lab' || s.part === 'lab') ? 'lab' : 'theory';
  return `${s.subjectId}:${part}`;
}

/**
 * Checks if a teacher already has max distinct subjects in a class (STF-2: <= 2 subject-parts).
 */
function distinctSubjectsForTeacherInClass(slots, teacherId, excludeKey = null) {
  const set = new Set();
  for (const s of slots || []) {
    if (!s || String(s.teacherId || '') !== String(teacherId)) continue;
    if (s.kind === 'activity' || s.activityId) continue;
    const key = getSlotPartKey(s);
    if (excludeKey && key === excludeKey) continue;
    set.add(key);
  }
  return set;
}

/**
 * Shared room candidate selector for a class (or combined group) respecting HALL-3, HALL-4, HALL-5, HALL-6.
 */
function selectCandidateRoomsForClass(snapshot, policy, classIds, isLab, rng, opts = {}) {
  const { homeHallId = '', isCombined = false, combinedStrength = 0 } = opts;
  const availAll = (snapshot.halls || []).filter(h => !policy || !policy.isEnabled('HALL-5') || h.status === 'Available' || !h.status);
  if (isLab) {
    const labs = (!policy || policy.isEnabled('HALL-3'))
      ? availAll.filter(h => h.type === 'Lab' || h.rawType === 'Lab')
      : availAll;
    return shuffle(labs, rng);
  }
  let clsRooms = availAll.filter(h => h.type !== 'Lab' && h.rawType !== 'Lab');
  if (isCombined && policy && policy.isEnabled('HALL-4') && combinedStrength > 0) {
    clsRooms = clsRooms.filter(h => typeof h.capacity !== 'number' || combinedStrength <= h.capacity);
  }
  const primaryOwnerByRoom = new Map();
  for (const c of snapshot.classes || []) {
    const rid = c?.roomId ? String(c.roomId) : (c?.hallId ? String(c.hallId) : '');
    if (rid && !primaryOwnerByRoom.has(rid)) primaryOwnerByRoom.set(rid, String(c.id || c._id));
  }
  if ((!policy || policy.isEnabled('HALL-6')) && !isCombined && classIds.length === 1 && homeHallId) {
    // HALL-6: a class's theory is held only in its home hall. No fallback: when the home hall is
    // unavailable (or is not a classroom) there is no candidate room and the session goes to the unplaced list.
    const homeRaw = (snapshot.halls || []).find(h => String(h.id) === homeHallId);
    const homeAvailable = homeRaw && (!policy || !policy.isEnabled('HALL-5') || homeRaw.status === 'Available' || !homeRaw.status);
    if (homeAvailable && homeRaw.type !== 'Lab' && homeRaw.rawType !== 'Lab') {
      return [homeRaw];
    }
    return [];
  }
  const ordered = [];
  if (homeHallId) {
    const homeAvail = clsRooms.find(h => String(h.id) === homeHallId);
    if (homeAvail) ordered.push(homeAvail);
  }
  const primarySet = new Set(classIds.map(String));
  const nonReserved = clsRooms.filter(r => {
    const rid = String(r.id);
    if (rid === homeHallId) return false;
    const owner = primaryOwnerByRoom.get(rid);
    return !owner || primarySet.has(owner);
  });
  for (const r of shuffle(nonReserved, rng)) {
    ordered.push(r);
  }
  return ordered;
}

/**
 * Resolves teachers for each (classId, subjectId, part) according to GEN-12, STF-1, STF-2, STF-3, STF-5, STF-11, STF-16.
 */
function buildTaskQueueForState(snapshot, strategy, staffingMode, policy, rng, useConstrainedOrder = false) {
  const teacherById = new Map((snapshot.teachers || []).map(t => [String(t.id || t._id), t]));
  const classById = new Map((snapshot.classes || []).map(c => [String(c.id || c._id), c]));

  const useGen9 = !policy || policy.isEnabled('GEN-9');
  const useGen11 = !policy || policy.isEnabled('GEN-11');
  const useStf7 = !policy || policy.isEnabled('STF-7');
  const useStf16 = !policy || policy.isEnabled('STF-16');
  const effectiveStaffingMode = (!policy || policy.isEnabled('GEN-12')) ? staffingMode : 'keep';

  const externalLoadByTeacher = new Map();
  const externalSubjectsByTeacher = new Map();
  const seenExtComb = new Set();
  for (const ps of snapshot.productionSlots || []) {
    if (!ps || !ps.teacherId) continue;
    const tid = String(ps.teacherId);
    const combKey = (useStf7 && ps.combinedGroupId) ? `${tid}|${ps.combinedGroupId}` : '';
    if (!combKey || !seenExtComb.has(combKey)) {
      if (combKey) seenExtComb.add(combKey);
      externalLoadByTeacher.set(tid, (externalLoadByTeacher.get(tid) || 0) + (Number(ps.span) || 1));
    }
    if (ps.subjectId && ps.kind !== 'activity' && !ps.activityId) {
      if (!externalSubjectsByTeacher.has(tid)) externalSubjectsByTeacher.set(tid, new Set());
      externalSubjectsByTeacher.get(tid).add(getSlotPartKey(ps));
    }
  }

  const fixedPreservedByClass = {};
  const preservedCountsByClass = {};
  const preservedDoublesByClass = {};
  const teacherByPartKeyByClass = {};
  const targetIds = (snapshot.targetClassIds || []).map(String);
  const targetIdSet = new Set(targetIds);

  for (const cid of targetIds) {
    const cfg = snapshot.classConfigs[cid] || {};
    const draftGrid = Array.isArray(cfg.draftGrid) ? cfg.draftGrid : [];
    const pinnedSlots = useGen9
      ? draftGrid.filter(s => s && (s.pinned || s.isPinned)).map(s => ({ ...s, classId: cid }))
      : [];
    const preservedSlots = [...pinnedSlots];

    if (strategy === 'fix' && useGen11 && draftGrid.length > 0) {
      const siblingOther = targetIds
        .filter(o => o !== cid)
        .flatMap(o => (snapshot.classConfigs[o]?.draftGrid || []));
      const preEval = TTRules.evaluate('both', {
        classes: snapshot.classes || [],
        subjects: cfg.subjects || snapshot.subjects || [],
        halls: snapshot.halls || [],
        teachers: snapshot.teachers || [],
        teacherSeniority: snapshot.teacherSeniority || {},
        workloadPolicy: snapshot.workloadPolicy || {},
        staffLinks: snapshot.staffLinks || [],
        combinedGroups: snapshot.combinedGroups || [],
        slots: draftGrid,
        productionSlots: [...(snapshot.productionSlots || []), ...siblingOther],
        draftSlots: snapshot.draftSlots || [],
        classId: cid,
        enabledRules: snapshot.enabledRules || (policy && policy.rulebookRules) || null
      });

      const offendingKeys = new Set();
      for (const hb of preEval.hardBlocks || []) {
        if (!policy.isEnabled(hb.id)) continue;
        if (hb.slot && hb.slot.day && hb.slot.period) {
          offendingKeys.add(`${hb.slot.day}:${Number(hb.slot.period)}`);
        }
        if (hb.id === 'PER-5' && hb.details && hb.details.day) {
          const dayLabs = draftGrid
            .filter(s => !s.pinned && !s.isPinned && s.day === hb.details.day && (s.isLab || s.kind === 'lab'))
            .sort((a, b) => Number(a.period) - Number(b.period));
          for (let li = 1; li < dayLabs.length; li++) {
            offendingKeys.add(`${dayLabs[li].day}:${Number(dayLabs[li].period)}`);
          }
        }
      }

      for (const s of draftGrid) {
        if (!s || s.pinned || s.isPinned) continue;
        const k = `${s.day}:${Number(s.period)}`;
        if (!offendingKeys.has(k)) preservedSlots.push({ ...s, classId: cid });
      }
    }

    fixedPreservedByClass[cid] = preservedSlots;
    const pCounts = new Map();
    const pDoubles = new Set();
    const tMap = new Map();
    for (const s of preservedSlots) {
      if (s.teacherId) {
        const tid = String(s.teacherId);
        const combKey = s.combinedGroupId ? `${tid}|${s.combinedGroupId}` : '';
        if (!combKey || !seenExtComb.has(combKey)) {
          if (combKey) seenExtComb.add(combKey);
          externalLoadByTeacher.set(tid, (externalLoadByTeacher.get(tid) || 0) + (Number(s.span) || 1));
        }
      }
      if (s.kind === 'activity' || s.activityId) continue;
      const pk = getSlotPartKey(s);
      pCounts.set(pk, (pCounts.get(pk) || 0) + (Number(s.span) || 1));
      if (pk.endsWith(':theory') && s.kind === 'double' && Number(s.span) === 2) pDoubles.add(String(s.subjectId));
      if (s.teacherId) {
        const tid = String(s.teacherId);
        if (!tMap.has(pk)) tMap.set(pk, tid);
        if (!externalSubjectsByTeacher.has(tid)) externalSubjectsByTeacher.set(tid, new Set());
        externalSubjectsByTeacher.get(tid).add(pk);
      }
    }
    for (const lk of (cfg.staffLinks || snapshot.staffLinks || [])) {
      if (String(lk.classId) !== cid) continue;
      const k = `${lk.subjectId}:${lk.part === 'lab' ? 'lab' : 'theory'}`;
      if (lk.teacherId && !tMap.has(k)) tMap.set(k, String(lk.teacherId));
    }
    if (strategy === 'fix') {
      for (const s of draftGrid) {
        if (!s || s.kind === 'activity' || s.activityId) continue;
        const k = getSlotPartKey(s);
        if (s.teacherId && !tMap.has(k)) tMap.set(k, String(s.teacherId));
      }
    }
    preservedCountsByClass[cid] = pCounts;
    preservedDoublesByClass[cid] = pDoubles;
    teacherByPartKeyByClass[cid] = tMap;
  }

  const allocatedLoadDelta = new Map();
  const allocatedSubjectsByTeacher = new Map();
  const assignedSubjsByTeacherClass = new Map();

  const getTeacherUsedAndHeadroom = (tid, newPartKey) => {
    const t = teacherById.get(tid);
    const limits = getTeacherPolicyLimits(t, snapshot.workloadPolicy, policy);
    const baseSubjs = externalSubjectsByTeacher.get(tid);
    const allocSubjs = allocatedSubjectsByTeacher.get(tid);
    const combinedSet = new Set([...(baseSubjs || []), ...(allocSubjs || [])]);
    const curPrep = useStf16 ? Math.max(0, combinedSet.size - 1) : 0;
    const newSubjPrepDelta = (useStf16 && newPartKey && !combinedSet.has(newPartKey) && combinedSet.size >= 1) ? 1 : 0;
    const curLoad = (externalLoadByTeacher.get(tid) || 0) + (allocatedLoadDelta.get(tid) || 0) + curPrep;
    return { limits, curLoad, newSubjPrepDelta, remaining: limits.allowedMax - curLoad - newSubjPrepDelta };
  };

  const getStf2CountIfAdded = (tid, cid, partKey) => {
    const existing = distinctSubjectsForTeacherInClass(fixedPreservedByClass[cid] || [], tid);
    const added = assignedSubjsByTeacherClass.get(`${tid}|${cid}`) || new Set();
    return new Set([...existing, ...added, partKey]).size;
  };

  const pickBestTeacher = (subj, part, targetCids, neededPeriods = 0) => {
    const primaryCid = targetCids[0];
    const partKey = `${subj.id}:${part}`;

    const subjDeptId = String(subj.departmentId || subj.deptId || '').trim();
    const pCounts = preservedCountsByClass[primaryCid];
    const tByPart = teacherByPartKeyByClass[primaryCid];
    const lockedTid = (targetCids.length === 1 && pCounts?.has(partKey)) ? tByPart?.get(partKey) : null;
    if (lockedTid && teacherById.has(lockedTid)) return lockedTid;

    if (targetCids.length === 1 && effectiveStaffingMode === 'keep' && tByPart?.has(partKey)) {
      const keepTid = tByPart.get(partKey);
      const keepDoc = teacherById.get(keepTid);
      const keepDept = String(keepDoc?.departmentId || keepDoc?.deptId || '').trim();
      const deptMatch = !subjDeptId || keepDept === subjDeptId;
      if (keepDoc && deptMatch) {
        const usage = getTeacherUsedAndHeadroom(keepTid, partKey);
        const stf2Ok = !policy.isEnabled('STF-2') || getStf2CountIfAdded(keepTid, primaryCid, partKey) <= 2;
        if (stf2Ok && (!policy.isEnabled('STF-5') || usage.remaining > 0)) return keepTid;
      }
    }

    const memberDepts = new Set(targetCids.map(id => String(classById.get(id)?.departmentId || snapshot.deptId || '')));
    const deptMatchTeachers = (snapshot.teachers || []).filter(t => {
      const tDept = String(t.departmentId || t.deptId || '').trim();
      if (subjDeptId) return tDept === subjDeptId;
      return !tDept || memberDepts.has(tDept);
    });
    const pool = subjDeptId
      ? deptMatchTeachers
      : (deptMatchTeachers.length ? deptMatchTeachers : (snapshot.teachers || []));

    const scored = [];
    for (const t of pool) {
      const tid = String(t.id || t._id);
      const usage = getTeacherUsedAndHeadroom(tid, partKey);
      if (policy.isEnabled('STF-5') && usage.remaining <= 0) continue;
      if (policy.isEnabled('STF-2') && targetCids.some(c => getStf2CountIfAdded(tid, c, partKey) > 2)) continue;

      let score = (!policy || policy.isEnabled('STF-11')) ? ((Number(snapshot.teacherSeniority?.[tid] || 0) / 1e6) * 2) : 0;
      if ((!policy || policy.isEnabled('STF-3')) && targetCids.some(c => String(t.isAdvisorOf || '') === c)) score += 40;
      if (Array.isArray(t.strongSubjects) && t.strongSubjects.some(sid => String(sid) === String(subj.id))) score += 15;
      if ((!policy || policy.isEnabled('STF-6')) && tByPart?.get(partKey) === tid) score += 25;
      if (neededPeriods > 0 && usage.remaining >= neededPeriods) score += 50;
      score += Math.max(0, usage.remaining);
      score += rng() * 5;
      scored.push({ tid, score });
    }
    scored.sort((a, b) => b.score - a.score);
    if (scored.length) return scored[0].tid;
    return null;
  };

  const recordTeacherAllocation = (tid, targetCids, partKey, periods) => {
    if (!tid) return;
    allocatedLoadDelta.set(tid, (allocatedLoadDelta.get(tid) || 0) + periods);
    if (!allocatedSubjectsByTeacher.has(tid)) allocatedSubjectsByTeacher.set(tid, new Set());
    allocatedSubjectsByTeacher.get(tid).add(partKey);
    for (const c of targetCids) {
      const ck = `${tid}|${c}`;
      if (!assignedSubjsByTeacherClass.has(ck)) assignedSubjsByTeacherClass.set(ck, new Set());
      assignedSubjsByTeacherClass.get(ck).add(partKey);
    }
  };

  const tasks = [];
  const immediateUnplaced = {};
  const fillCandidatesByClass = {};
  for (const cid of targetIds) {
    immediateUnplaced[cid] = [];
    fillCandidatesByClass[cid] = [];
  }

  const handledCombinedKeys = new Set();
  for (const cg of snapshot.combinedGroups || []) {
    const sid = String(cg.subjectId || '');
    const members = [...new Set((cg.classIds || []).map(String))].filter(c => targetIdSet.has(c));
    if (!sid || members.length < 2) continue;
    const memberSubjs = members.map(c => (snapshot.classConfigs[c]?.subjects || []).find(s => String(s.id) === sid));
    if (memberSubjs.some(s => !s || s.type === 'Lab' || s.isBlend)) continue;
    if (members.some(c => (preservedCountsByClass[c]?.get(`${sid}:theory`) || 0) > 0)) continue;

    const repSubj = memberSubjs[0];
    const target = Number(repSubj.slotsTarget ?? repSubj.slotsMin ?? 4) || 4;
    const tid = pickBestTeacher(repSubj, 'theory', members, target);
    const combinedStrength = members.reduce((sum, c) => sum + Number(classById.get(c)?.strength || 0), 0);
    const candidateRooms = tid === null
      ? []
      : selectCandidateRoomsForClass(snapshot, policy, members, false, rng, { isCombined: true, combinedStrength });

    if (tid !== null && candidateRooms.length > 0) {
      for (const c of members) handledCombinedKeys.add(`${c}:${sid}:theory`);
      recordTeacherAllocation(tid, members, `${sid}:theory`, target);
      const tDoc = tid ? teacherById.get(String(tid)) : null;
      const teacherName = tDoc ? (tDoc.fullName || tDoc.name || '') : '';
      const memberDaySets = members.map(c => new Set(snapshot.classConfigs[c]?.workingDays || ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']));
      const sharedDays = [...memberDaySets[0]].filter(d => memberDaySets.every(ds => ds.has(d)));
      const sharedMaxP = Math.min(...members.map(c => snapshot.classConfigs[c]?.maxPeriod || 9));
      const tsCode = snapshot.classConfigs[members[0]]?.timingSetCode || 'SET_1';
      const leadLabel = members.map(c => snapshot.classConfigs[c]?.className || c).join(' + ');

      let rem = target;
      const needDouble = policy.isEnabled('PER-2') && rem >= 2;
      if (needDouble) {
        tasks.push({
          taskId: `comb:${sid}:double:0:${members.join('_')}`,
          classId: members[0],
          combinedClassIds: members,
          className: leadLabel,
          timingSetCode: tsCode,
          workingDays: sharedDays.length ? sharedDays : ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
          maxPeriod: sharedMaxP,
          subjectId: sid,
          subjectCode: resolveSubjectShortName(repSubj) || repSubj.code || repSubj.name,
          subjectShortName: resolveSubjectShortName(repSubj),
          subjectName: repSubj.name || repSubj.code || '',
          part: 'single',
          kind: 'double',
          isLab: false,
          type: 'Theory',
          span: 2,
          teacherId: tid,
          teacherName,
          candidateRooms,
          difficulty: 250 + rng() * 5
        });
        rem -= 2;
      }
      for (let sIdx = 0; sIdx < rem; sIdx++) {
        tasks.push({
          taskId: `comb:${sid}:single:${sIdx}:${members.join('_')}`,
          classId: members[0],
          combinedClassIds: members,
          className: leadLabel,
          timingSetCode: tsCode,
          workingDays: sharedDays.length ? sharedDays : ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
          maxPeriod: sharedMaxP,
          subjectId: sid,
          subjectCode: resolveSubjectShortName(repSubj) || repSubj.code || repSubj.name,
          subjectShortName: resolveSubjectShortName(repSubj),
          subjectName: repSubj.name || repSubj.code || '',
          part: 'single',
          kind: 'single',
          isLab: false,
          type: 'Theory',
          span: 1,
          teacherId: tid,
          teacherName,
          candidateRooms,
          difficulty: 150 + rng() * 5
        });
      }
    }
  }

  const pendingParts = [];
  for (const cid of targetIds) {
    const cfg = snapshot.classConfigs[cid] || {};
    const cls = classById.get(cid) || { id: cid, departmentId: snapshot.deptId, timingSetCode: cfg.timingSetCode || 'SET_1' };
    const tsCode = cfg.timingSetCode || cls.timingSetCode || 'SET_1';
    const homeHallId = cls.roomId ? String(cls.roomId) : (cls.hallId ? String(cls.hallId) : '');
    const preservedCounts = preservedCountsByClass[cid];
    const preservedDoubles = preservedDoublesByClass[cid];

    for (const subj of (cfg.subjects || [])) {
      const partsToBuild = [];
      if (subj.type === 'Lab') {
        const target = Number(subj.slotsTarget ?? subj.slotsMin ?? 3) || 3;
        partsToBuild.push({ part: 'lab', isLab: true, target });
      } else if (subj.isBlend) {
        const bLab = Number(subj.blendLabSlots || 3);
        const bTheory = Number(subj.blendTheorySlots || Math.max(1, (Number(subj.slotsTarget) || 6) - bLab));
        if (bLab > 0) partsToBuild.push({ part: 'lab', isLab: true, target: bLab });
        if (bTheory > 0) partsToBuild.push({ part: 'theory', isLab: false, target: bTheory });
      } else {
        const target = Number(subj.slotsTarget ?? subj.slotsMin ?? 4) || 4;
        partsToBuild.push({ part: 'theory', isLab: false, target });
      }
      for (const pInfo of partsToBuild) {
        if (!pInfo.isLab && handledCombinedKeys.has(`${cid}:${subj.id}:theory`)) continue;
        pendingParts.push({ cid, cfg, tsCode, homeHallId, preservedCounts, preservedDoubles, subj, pInfo });
      }
    }
  }

  // Allocate teachers & rooms for hardest 3-period Lab parts first so Theory headroom never starves Labs
  pendingParts.sort((a, b) => (a.pInfo.isLab === b.pInfo.isLab ? 0 : (a.pInfo.isLab ? -1 : 1)));

  for (const { cid, cfg, tsCode, homeHallId, preservedCounts, preservedDoubles, subj, pInfo } of pendingParts) {
    const partKey = `${subj.id}:${pInfo.part}`;
    const alreadyPlaced = preservedCounts.get(partKey) || 0;
    const needed = Math.max(0, pInfo.target - alreadyPlaced);
    const tid = pickBestTeacher(subj, pInfo.part, [cid], needed);
    const candidateRooms = tid === null
      ? []
      : selectCandidateRoomsForClass(snapshot, policy, [cid], pInfo.isLab, rng, { homeHallId });
    const tDoc = tid ? teacherById.get(String(tid)) : null;
    const teacherName = tDoc ? (tDoc.fullName || tDoc.name || '') : '';

    if (!pInfo.isLab && tid !== null && candidateRooms.length > 0) {
      fillCandidatesByClass[cid].push({
        classId: cid,
        className: cfg.className || cid,
        timingSetCode: tsCode,
        workingDays: cfg.workingDays || ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
        maxPeriod: cfg.maxPeriod || 9,
        subjectId: String(subj.id),
        subjectCode: resolveSubjectShortName(subj) || subj.code || subj.name,
        subjectShortName: resolveSubjectShortName(subj),
        subjectName: subj.name || subj.code || '',
        part: pInfo.part,
        kind: 'single',
        isLab: false,
        type: 'Theory',
        span: 1,
        teacherId: tid || '',
        teacherName,
        candidateRooms,
        slotsMax: Math.max(
          Number(pInfo.target) || 1,
          Number(subj.slotsMax ?? subj.slotsTarget ?? 6) || 6
        )
      });
    }

    if (needed === 0) continue;

    if (tid === null) {
      immediateUnplaced[cid].push({
        classId: cid,
        className: cfg.className || cid,
        subjectId: subj.id,
        subjectCode: resolveSubjectShortName(subj) || subj.code || subj.name,
        subjectShortName: resolveSubjectShortName(subj),
        subjectName: subj.name || '',
        part: pInfo.part,
        shortfall: needed,
        reason: 'GEN-7: No eligible teacher within workload/subject caps (STF-2/STF-5).'
      });
      continue;
    }

    if (candidateRooms.length === 0) {
      immediateUnplaced[cid].push({
        classId: cid,
        className: cfg.className || cid,
        subjectId: subj.id,
        subjectCode: resolveSubjectShortName(subj) || subj.code || subj.name,
        subjectShortName: resolveSubjectShortName(subj),
        subjectName: subj.name || '',
        part: pInfo.part,
        shortfall: needed,
        reason: pInfo.isLab ? 'GEN-7: No Available lab hall (HALL-3/HALL-5).' : 'GEN-7: Home hall is unavailable or not set as a classroom; theory has no fallback hall (HALL-5/HALL-6).'
      });
      continue;
    }
    recordTeacherAllocation(tid, [cid], partKey, needed);

    if (pInfo.isLab) {
      const blocks = Math.max(1, Math.floor(needed / 3));
      for (let b = 0; b < blocks; b++) {
        tasks.push({
          taskId: `${cid}:${subj.id}:lab:${b}`,
          classId: cid,
          className: cfg.className || cid,
          timingSetCode: tsCode,
          workingDays: cfg.workingDays || ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
          maxPeriod: cfg.maxPeriod || 9,
          subjectId: String(subj.id),
          subjectCode: resolveSubjectShortName(subj) || subj.code || subj.name,
          subjectShortName: resolveSubjectShortName(subj),
          subjectName: subj.name || subj.code || '',
          part: 'lab',
          kind: 'lab',
          isLab: true,
          type: 'Lab',
          span: 3,
          teacherId: tid,
          teacherName,
          candidateRooms,
          difficulty: 300 + rng() * 5
        });
      }
    } else {
      let rem = needed;
      const needDouble = policy.isEnabled('PER-2') && !preservedDoubles.has(String(subj.id)) && rem >= 2;
      if (needDouble) {
        tasks.push({
          taskId: `${cid}:${subj.id}:double:0`,
          classId: cid,
          className: cfg.className || cid,
          timingSetCode: tsCode,
          workingDays: cfg.workingDays || ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
          maxPeriod: cfg.maxPeriod || 9,
          subjectId: String(subj.id),
          subjectCode: resolveSubjectShortName(subj) || subj.code || subj.name,
          subjectShortName: resolveSubjectShortName(subj),
          subjectName: subj.name || subj.code || '',
          part: subj.isBlend ? 'theory' : 'single',
          kind: 'double',
          isLab: false,
          type: 'Theory',
          span: 2,
          teacherId: tid,
          teacherName,
          candidateRooms,
          difficulty: 200 + rng() * 5
        });
        rem -= 2;
      }
      for (let sIdx = 0; sIdx < rem; sIdx++) {
        tasks.push({
          taskId: `${cid}:${subj.id}:single:${sIdx}`,
          classId: cid,
          className: cfg.className || cid,
          timingSetCode: tsCode,
          workingDays: cfg.workingDays || ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
          maxPeriod: cfg.maxPeriod || 9,
          subjectId: String(subj.id),
          subjectCode: resolveSubjectShortName(subj) || subj.code || subj.name,
          subjectShortName: resolveSubjectShortName(subj),
          subjectName: subj.name || subj.code || '',
          part: subj.isBlend ? 'theory' : 'single',
          kind: 'single',
          isLab: false,
          type: 'Theory',
          span: 1,
          teacherId: tid,
          teacherName,
          candidateRooms,
          difficulty: 100 + rng() * 10
        });
      }
    }
  }

  // Req #5: Constrained-first ordering across all selected classes (labs, shared faculty, tight rooms first)
  const teacherTaskCount = new Map();
  const roomTaskCount = new Map();
  for (const t of tasks) {
    if (t.teacherId) teacherTaskCount.set(t.teacherId, (teacherTaskCount.get(t.teacherId) || 0) + 1);
    for (const r of t.candidateRooms || []) {
      const rid = String(r.id || r._id || '');
      if (rid) roomTaskCount.set(rid, (roomTaskCount.get(rid) || 0) + 1);
    }
  }
  const prodTeacherCount = new Map();
  for (const ps of snapshot.productionSlots || []) {
    if (ps && ps.teacherId) {
      const tid = String(ps.teacherId);
      prodTeacherCount.set(tid, (prodTeacherCount.get(tid) || 0) + Math.max(1, Number(ps.span || 1) || 1));
    }
  }
  if (useConstrainedOrder) {
    for (const t of tasks) {
      const tFreq = t.teacherId ? (teacherTaskCount.get(t.teacherId) || 0) : 0;
      const tProd = t.teacherId ? (prodTeacherCount.get(t.teacherId) || 0) : 0;
      const roomChoices = Array.isArray(t.candidateRooms) ? t.candidateRooms.length : 0;
      const sharedRoomPeak = roomChoices > 0
        ? Math.max(...t.candidateRooms.map(r => roomTaskCount.get(String(r.id || r._id || '')) || 0))
        : 0;
      const roomScarcityBonus = roomChoices <= 1 ? 6 : Math.max(0, 4 - roomChoices) * 1.5;
      // Within-tier constrained-first ordering (labs, shared faculty, scarce rooms) without crossing tier boundary
      const tierOffset = Math.min(25,
        Math.min(12, Math.max(0, tFreq - 1) * 1.5 + tProd * 0.4)
        + roomScarcityBonus
        + Math.min(7, sharedRoomPeak * 0.35)
      );
      t.difficulty = (Number(t.difficulty) || 0) + tierOffset;
    }
  }

  // Sort hardest / longest / most-constrained blocks first, randomized within tier by seed
  tasks.sort((a, b) => b.difficulty - a.difficulty);
  return { tasks, fixedPreservedByClass, immediateUnplaced, fillCandidatesByClass };
}

/**
 * Req #8: Pre-indexes frozen Production/accounted slots by teacher x day and room x day once per attempt.
 */
function createProdOccupancyIndex(productionSlots, classTimingById, defaultTs = 'SET_1') {
  const teacherByDay = new Map();
  const roomByDay = new Map();
  const add = (map, id, day, entry) => {
    if (!id || !day) return;
    if (!map.has(id)) map.set(id, new Map());
    const dMap = map.get(id);
    if (!dMap.has(day)) dMap.set(day, []);
    dMap.get(day).push(entry);
  };
  for (const s of productionSlots || []) {
    if (!s || !s.day || !s.period) continue;
    const cid = String(s.classId || '');
    const ts = classTimingById[cid] || s.timingSetCode || defaultTs;
    const span = Math.max(1, Number(s.span || 1) || 1);
    const interval = slotInterval(ts, s.day, s.period, span);
    const entry = {
      classId: cid,
      day: s.day,
      period: Number(s.period),
      endP: Number(s.period) + span - 1,
      interval
    };
    if (s.teacherId) add(teacherByDay, String(s.teacherId), s.day, entry);
    const rid = String(s.hallId || s.roomId || '');
    if (rid) add(roomByDay, rid, s.day, entry);
  }
  return { teacherByDay, roomByDay };
}

function findIndexedOverlap(indexMap, id, day, candInt, period, endP, targetCidSet, useTim2) {
  const dMap = indexMap.get(String(id));
  if (!dMap) return false;
  const list = dMap.get(day);
  if (!list || !list.length) return false;
  for (const e of list) {
    if (targetCidSet.has(e.classId)) continue;
    const doesOverlap = useTim2
      ? intervalsOverlap(candInt, e.interval)
      : (period <= e.endP && e.period <= endP);
    if (doesOverlap) return true;
  }
  return false;
}

/**
 * Checks structural and rule constraints for placing `task` at `(day, period, room)` given current grids.
 */
function canPlaceBlock(task, day, period, hall, state, snapshot, policy, rejectCounts = null) {
  const { gridsByClass, classTimingById, teacherById } = state;
  const tsCode = task.timingSetCode;
  const span = task.span;
  const endP = period + span - 1;
  const fail = (key) => {
    if (rejectCounts && key) rejectCounts[key] = (rejectCounts[key] || 0) + 1;
    return { ok: false, reason: key };
  };
  if (period < 1 || endP > (task.maxPeriod || 9)) return fail('window');

  // Window check for lab (PER-3/PER-4) and double (PER-1/PER-7)
  if (task.kind === 'lab' && (policy.isEnabled('PER-3') || policy.isEnabled('PER-4'))) {
    if (!TTTime.isAllowedBlock(tsCode, 'lab', period, span)) return fail('window');
  }
  if (task.kind === 'double' && (policy.isEnabled('PER-1') || policy.isEnabled('PER-7'))) {
    if (!TTTime.isAllowedBlock(tsCode, 'double', period, span)) return fail('window');
  }

  const targetCids = Array.isArray(task.combinedClassIds) && task.combinedClassIds.length >= 2
    ? task.combinedClassIds.map(String)
    : [String(task.classId)];
  const targetCidSet = new Set(targetCids);

  for (const cid of targetCids) {
    const classGrid = gridsByClass[cid] || [];
    for (const s of classGrid) {
      if (s.day !== day) continue;
      const sStart = Number(s.period);
      const sEnd = slotPeriodEnd(s);
      if (period <= sEnd && sStart <= endP) return fail('classBusy');
    }

    if (task.isLab && policy.isEnabled('PER-5')) {
      if (classGrid.some(s => s.day === day && (s.isLab || s.kind === 'lab'))) return fail('per5');
    }
    if (task.kind === 'double' && policy.isEnabled('PER-16')) {
      if (classGrid.filter(s => s.day === day && s.kind === 'double').length >= 2) return fail('per16');
    }
    if (!task.isLab) {
      if (policy.isEnabled('PER-9') && classGrid.some(s => s.day === day && !s.isLab && s.kind !== 'lab' && String(s.subjectId) === task.subjectId)) {
        return fail('per9');
      }
      // Never place a Theory single immediately adjacent to a Theory double of the same subject
      const adjDoubleConflict = classGrid.some(s => {
        if (!s || s.day !== day || s.isLab || s.kind === 'lab' || String(s.subjectId || '') !== String(task.subjectId || '')) return false;
        const sp = Math.max(1, Number(s.span || 1) || 1);
        const isAdjacent = (endP + 1 === Number(s.period)) || (Number(s.period) + sp === period);
        return isAdjacent && (span >= 2 || sp >= 2 || s.kind === 'double' || task.kind === 'double');
      });
      if (adjDoubleConflict) return fail('per9');
    }
  }

  const candInt = slotInterval(tsCode, day, period, span);
  if (!candInt) return fail('window');

  const useTim2 = !policy || policy.isEnabled('TIM-2');
  const useStf4 = !policy || policy.isEnabled('STF-4');
  const useHall2 = !policy || policy.isEnabled('HALL-2');
  const useSat5 = !policy || policy.isEnabled('SAT-5');

  const checkOverlapList = (slotList, fallbackTs) => {
    for (const s of slotList) {
      if (!s || s.day !== day) continue;
      if (targetCidSet.has(String(s.classId || ''))) continue;
      const otherTs = classTimingById[String(s.classId)] || fallbackTs;
      const doesOverlap = useTim2
        ? intervalsOverlap(candInt, slotInterval(otherTs, day, s.period, s.span || 1))
        : (period <= Number(s.period) + Math.max(1, Number(s.span || 1) || 1) - 1 && Number(s.period) <= endP);
      if (!doesOverlap) continue;
      const checkSat = day !== 'Saturday' || useSat5;
      if (checkSat && useStf4 && task.teacherId && String(s.teacherId || '') === task.teacherId) return 'teacherBusy';
      if (checkSat && useHall2 && hall && String(s.hallId || s.roomId || '') === String(hall.id)) return 'hallBusy';
    }
    return '';
  };

  if (useStf4 || useHall2) {
    const checkSat = day !== 'Saturday' || useSat5;
    if (state.prodOccIndex) {
      if (checkSat && useStf4 && task.teacherId
        && findIndexedOverlap(state.prodOccIndex.teacherByDay, task.teacherId, day, candInt, period, endP, targetCidSet, useTim2)) {
        return fail('teacherBusy');
      }
      if (checkSat && useHall2 && hall
        && findIndexedOverlap(state.prodOccIndex.roomByDay, hall.id, day, candInt, period, endP, targetCidSet, useTim2)) {
        return fail('hallBusy');
      }
    } else {
      const prodClash = checkOverlapList(snapshot.productionSlots || [], tsCode);
      if (prodClash) return fail(prodClash);
    }
    for (const cid of Object.keys(gridsByClass)) {
      if (targetCidSet.has(cid)) continue;
      const gridClash = checkOverlapList(gridsByClass[cid] || [], tsCode);
      if (gridClash) return fail(gridClash);
    }
  }

  // STF-8 & STF-14 check for teacher across day
  if (task.teacherId) {
    const tDoc = teacherById.get(task.teacherId);
    const limits = getTeacherPolicyLimits(tDoc, snapshot.workloadPolicy, policy);
    const isSatMode1 = snapshot.saturdayMode === 'Mode 1' && day === 'Saturday';
    if (policy.isEnabled('STF-5') && !isSatMode1) {
      const partKey = `${task.subjectId}:${task.isLab || task.kind === 'lab' || task.part === 'lab' ? 'lab' : 'theory'}`;
      const stats = computeTeacherWorkloadStats(task.teacherId, state, snapshot, policy);
      const addedPrep = (policy.isEnabled('STF-16') && !stats.distinctSubjs.has(partKey) && stats.distinctSubjs.size >= 1) ? 1 : 0;
      if ((stats.workload + span + stats.prepLoad + addedPrep) > limits.allowedMax) return fail('stf5');
    }
    const dayIntervals = [{ startMin: candInt.startMin, endMin: candInt.endMin, span }];
    let dayCount = span;
    const seenTeacherComb = new Set();
    const collectTeacherDaySlots = (slotList, fallbackTs) => {
      for (const s of slotList || []) {
        if (!s || s.day !== day || String(s.teacherId || '') !== task.teacherId) continue;
        const sSet = classTimingById[String(s.classId)] || fallbackTs;
        const combKey = s.combinedGroupId ? `${s.combinedGroupId}` : `${day}_${s.period}_${sSet}_${s.classId}`;
        if (s.combinedGroupId && seenTeacherComb.has(combKey)) continue;
        if (s.combinedGroupId) seenTeacherComb.add(combKey);
        const sSpan = Math.max(1, Number(s.span || 1) || 1);
        dayCount += sSpan;
        const iv = slotInterval(sSet, day, s.period, sSpan);
        if (iv) dayIntervals.push({ startMin: iv.startMin, endMin: iv.endMin, span: sSpan });
      }
    };
    if (!isSatMode1) {
      for (const cid of Object.keys(gridsByClass)) collectTeacherDaySlots(gridsByClass[cid], tsCode);
      collectTeacherDaySlots(snapshot.productionSlots || [], tsCode);
    }

    if (policy.isEnabled('STF-8') && !(snapshot.saturdayMode === 'Mode 1' && day === 'Saturday')) {
      if (dayCount > limits.perDay) return fail('stf8');
      dayIntervals.sort((a, b) => (a.startMin - b.startMin) || (a.endMin - b.endMin));
      let runPeriods = 0;
      let prevEnd = null;
      let isSingleLabRun = false;
      for (const iv of dayIntervals) {
        if (prevEnd !== null && iv.startMin <= prevEnd) {
          runPeriods += iv.span;
          prevEnd = Math.max(prevEnd, iv.endMin);
          isSingleLabRun = false;
        } else {
          runPeriods = iv.span;
          prevEnd = iv.endMin;
          isSingleLabRun = (iv.span === 3);
        }
        if (!(isSingleLabRun && runPeriods === 3) && runPeriods > limits.inARow) {
          return fail('stf8');
        }
      }
    }

    if (policy.isEnabled('STF-14') && !(snapshot.saturdayMode === 'Mode 1' && day === 'Saturday')) {
      if (!TTTime.hasFreeLunchWindow(dayIntervals)) return fail('stf14');
    }
  }

  // Soft score (prefer home hall, avoid ENV-10 softOccupancy, avoid P1/P9 piling, add rng diversity jitter)
  let softScore = 100 + state.rng() * 18;
  if (!policy || policy.isEnabled('ENV-10')) {
    for (const od of snapshot.draftSlots || []) {
      if (od.day !== day) continue;
      const oInt = slotInterval(classTimingById[String(od.classId)] || tsCode, day, od.period, od.span || 1);
      if (intervalsOverlap(candInt, oInt) && task.teacherId && String(od.teacherId || '') === task.teacherId) {
        softScore -= 25;
      }
    }
  }
  if ((!policy || policy.isEnabled('STF-15')) && (period === 1 || endP === 9)) softScore -= 4;

  return { ok: true, softScore };
}

function slotFromPlacement(task, day, period, hall, overrideCid = null, combGroupId = '', combWith = null) {
  const cid = overrideCid ? String(overrideCid) : task.classId;
  const shortLabel = String(task.subjectShortName || task.subjectCode || task.subjectName || '').trim();
  return {
    id: `ag_${task.taskId}_${cid}_${day}_${period}`,
    classId: cid,
    day,
    period,
    span: task.span,
    kind: task.kind,
    part: task.part,
    type: task.type,
    isLab: task.isLab,
    subject: shortLabel,
    subjectCode: shortLabel,
    subjectShortName: shortLabel,
    shortName: shortLabel,
    subjectName: task.subjectName || '',
    subjectId: task.subjectId,
    teacher: task.teacherName || '',
    teacherName: task.teacherName || '',
    teacherId: task.teacherId || '',
    hallId: hall.id,
    roomId: hall.id,
    room: hall.hallNo || hall.name || '',
    ...(combGroupId ? { combinedGroupId: combGroupId, combinedWith: combWith || [] } : {}),
    pinned: false,
    isPinned: false
  };
}

function findValidPlacements(task, state, snapshot, policy, rejectCounts = null) {
  const candidates = [];
  const checkLabWindow = task.kind === 'lab' && (policy.isEnabled('PER-3') || policy.isEnabled('PER-4'));
  const checkDoubleWindow = task.kind === 'double' && (policy.isEnabled('PER-1') || policy.isEnabled('PER-7'));
  for (const day of task.workingDays) {
    const startPeriods = [];
    for (let p = 1; p <= (task.maxPeriod || 9) - task.span + 1; p++) {
      if (checkLabWindow && !TTTime.isAllowedBlock(task.timingSetCode, 'lab', p, task.span)) continue;
      if (checkDoubleWindow && !TTTime.isAllowedBlock(task.timingSetCode, 'double', p, task.span)) continue;
      startPeriods.push(p);
    }
    for (const p of shuffle(startPeriods, state.rng)) {
      for (const hall of task.candidateRooms) {
        const chk = canPlaceBlock(task, day, p, hall, state, snapshot, policy, rejectCounts);
        if (chk.ok) {
          candidates.push({ day, period: p, hall, softScore: chk.softScore });
          break;
        }
      }
    }
  }
  candidates.sort((a, b) => b.softScore - a.softScore);
  return candidates;
}

function taskFromSlot(slot, classCfg, snapshot, policy) {
  const isLab = Boolean(slot.isLab || slot.kind === 'lab');
  const clsDoc = (snapshot.classes || []).find(c => String(c.id || c._id) === String(slot.classId));
  const homeHallId = clsDoc?.roomId ? String(clsDoc.roomId) : (clsDoc?.hallId ? String(clsDoc.hallId) : '');
  const availHalls = selectCandidateRoomsForClass(snapshot, policy, [String(slot.classId)], isLab, () => 0.5, { homeHallId });
  const tDoc = (snapshot.teachers || []).find(tr => String(tr.id || tr._id) === String(slot.teacherId || ''));
  return {
    taskId: `eject_${slot.classId}_${slot.subjectId}_${slot.day}_${slot.period}`,
    classId: String(slot.classId),
    className: classCfg?.className || String(slot.classId),
    timingSetCode: classCfg?.timingSetCode || 'SET_1',
    workingDays: classCfg?.workingDays || ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
    maxPeriod: classCfg?.maxPeriod || 9,
    subjectId: String(slot.subjectId || ''),
    subjectCode: slot.subjectCode || slot.subject || '',
    subjectShortName: String(slot.subjectShortName || slot.shortName || slot.subjectCode || slot.subject || '').trim(),
    subjectName: slot.subjectName || '',
    part: slot.part || (isLab ? 'lab' : 'single'),
    kind: slot.kind || (isLab ? 'lab' : (Number(slot.span) === 2 ? 'double' : 'single')),
    isLab,
    type: slot.type || (isLab ? 'Lab' : 'Theory'),
    span: Math.max(1, Number(slot.span || 1) || 1),
    teacherId: String(slot.teacherId || ''),
    teacherName: slot.teacher || slot.teacherName || (tDoc ? (tDoc.fullName || tDoc.name || '') : ''),
    candidateRooms: availHalls
  };
}

function commitTaskPlacement(task, pick, state) {
  if (Array.isArray(task.combinedClassIds) && task.combinedClassIds.length >= 2) {
    const combId = crypto.createHash('sha1').update(`cg_${task.subjectId}_${pick.day}_${pick.period}`).digest('hex').slice(0, 24);
    const members = task.combinedClassIds.map(String);
    for (const cid of members) {
      const others = members.filter(x => x !== cid);
      state.gridsByClass[cid].push(slotFromPlacement(task, pick.day, pick.period, pick.hall, cid, combId, others));
    }
    return;
  }
  state.gridsByClass[task.classId].push(slotFromPlacement(task, pick.day, pick.period, pick.hall));
}

function describeRejectionReason(rejectCounts, task) {
  const entries = Object.entries(rejectCounts || {})
    .filter(([k]) => k !== 'window' && k !== 'classBusy')
    .sort((a, b) => b[1] - a[1]);
  const top = entries[0]?.[0];
  if (top === 'hallBusy') {
    const availCnt = Array.isArray(task.candidateRooms) ? task.candidateRooms.length : 0;
    return `GEN-7: Available ${task.isLab ? 'lab' : 'Theory'} room(s) exhausted across classes at matching periods (HALL-2 \u00B7 ${availCnt} candidate room(s)).`;
  }
  if (top === 'teacherBusy') return 'GEN-7: Teacher scheduled in another class at all remaining free periods (STF-4).';
  if (top === 'stf5' || top === 'stf8') return 'GEN-7: Teacher weekly/daily/in-row limit reached (STF-5/STF-8).';
  if (top === 'per5') return 'GEN-7: One lab per day limit exhausted across working days (PER-5).';
  if (top === 'per9') return 'GEN-7: Same theory subject already scheduled on remaining days (PER-9).';
  if (top === 'stf14') return 'GEN-7: No free lunch window left for assigned teacher (STF-14).';
  return 'GEN-7: No valid non-conflicting period/room slot within constraints.';
}

/**
 * Bounded ejection chain (depth <= 4): evicts one overlapping movable block in same class and re-places it elsewhere.
 */
function tryPlaceWithEjection(task, state, snapshot, policy, depth = 0, rejectCounts = null) {
  const direct = findValidPlacements(task, state, snapshot, policy, rejectCounts);
  if (direct.length > 0) {
    commitTaskPlacement(task, direct[0], state);
    return true;
  }
  if (depth >= EJECTION_MAX_DEPTH) return false;
  if (Array.isArray(task.combinedClassIds) && task.combinedClassIds.length >= 2) return false;

  const classGrid = state.gridsByClass[task.classId] || [];
  const movable = shuffle(classGrid.filter(s => !s.pinned && !s.isPinned && !s.combinedGroupId), state.rng);
  const classCfg = snapshot.classConfigs[task.classId];

  for (const blocker of movable.slice(0, 6)) {
    const idx = classGrid.indexOf(blocker);
    if (idx === -1) continue;
    classGrid.splice(idx, 1);

    const opts = findValidPlacements(task, state, snapshot, policy);
    if (opts.length > 0) {
      const chosen = opts[0];
      const placedSlot = slotFromPlacement(task, chosen.day, chosen.period, chosen.hall);
      classGrid.push(placedSlot);

      const evictedTask = taskFromSlot(blocker, classCfg, snapshot, policy);
      if (tryPlaceWithEjection(evictedTask, state, snapshot, policy, depth + 1)) {
        return true;
      }

      const pIdx = classGrid.indexOf(placedSlot);
      if (pIdx !== -1) classGrid.splice(pIdx, 1);
    }
    classGrid.splice(idx, 0, blocker);
  }
  return false;
}

/**
 * Returns teacher's live weekly workload, distinct subject-parts, and STF-16 prepLoad across state + productionSlots.
 */
function computeTeacherWorkloadStats(teacherId, state, snapshot, policy = null) {
  if (!teacherId) return { workload: 0, distinctSubjs: new Set(), prepLoad: 0, totalLoad: 0 };
  const tid = String(teacherId);
  let workload = 0;
  const distinctSubjs = new Set();
  const seenSessions = new Set();
  const useStf7 = !policy || policy.isEnabled('STF-7');
  const useStf13 = !policy || policy.isEnabled('STF-13');
  const useStf16 = !policy || policy.isEnabled('STF-16');
  const useSat1 = !policy || policy.isEnabled('SAT-1');
  const useSat8 = !policy || policy.isEnabled('SAT-8');
  const countList = (list) => {
    for (const s of list || []) {
      if (!s || String(s.teacherId || '') !== tid) continue;
      const isActivity = (s.kind === 'activity' || s.activityId);
      if (isActivity && !useStf13) continue;
      const isSat = s.day === 'Saturday';
      if (isSat && ((snapshot.saturdayMode !== 'Mode 2' && useSat1) || (snapshot.saturdayMode === 'Mode 2' && !useSat8))) {
        continue;
      }
      if (!isActivity && s.subjectId) {
        distinctSubjs.add(getSlotPartKey(s));
      }
      const sKey = (useStf7 && s.combinedGroupId) ? `cg:${s.combinedGroupId}` : `${s.classId}:${s.day}:${s.period}`;
      if (seenSessions.has(sKey)) continue;
      seenSessions.add(sKey);
      workload += Math.max(1, Number(s.span || 1) || 1);
    }
  };
  for (const g of Object.values(state.gridsByClass || {})) countList(g);
  countList(snapshot.productionSlots || []);
  const prepLoad = useStf16 ? Math.max(0, distinctSubjs.size - 1) : 0;
  return { workload, distinctSubjs, prepLoad, totalLoad: workload + prepLoad };
}

function computeTeacherLiveWeeklyLoad(teacherId, state, snapshot, policy = null) {
  return computeTeacherWorkloadStats(teacherId, state, snapshot, policy).totalLoad;
}

/**
 * TIM-9 ("No Empty Weekday Slots"): fills remaining unscheduled Mon-Fri periods per class using
 * real curriculum theory candidates in 3 disciplined passes (within slotsMax -> +extra keeping PER-9 -> balanced fallback)
 * while strictly keeping STF-1, STF-2, STF-4, STF-5, STF-8, STF-14, HALL-2, HALL-5, HALL-6.
 */
function fillEmptyWeekdaySlotsForTim9(snapshot, state, policy, fillCandidatesByClass) {
  const relaxedPer9Policy = {
    isEnabled: (ruleId) => (String(ruleId || '').toUpperCase() === 'PER-9' ? false : policy.isEnabled(ruleId)),
    isRuleChecked: (ruleId) => (String(ruleId || '').toUpperCase() === 'PER-9' ? false : policy.isEnabled(ruleId))
  };

  for (const cid of shuffle((snapshot.targetClassIds || []).map(String), state.rng)) {
    const classCandidates = fillCandidatesByClass[cid] || [];
    if (!classCandidates.length) continue;

    const cfg = (snapshot.classConfigs && snapshot.classConfigs[cid]) || {};
    const rawDays = Array.isArray(cfg.workingDays) && cfg.workingDays.length
      ? cfg.workingDays
      : ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
    const workingDays = rawDays.filter(d => String(d).toLowerCase() !== 'saturday');
    const maxPeriod = Math.max(1, Number(cfg.maxPeriod || 9) || 9);

    const grid = state.gridsByClass[cid] || [];
    const occupied = new Set();
    const subjCount = new Map();
    for (const s of grid) {
      if (!s || !s.day) continue;
      const p0 = Number(s.period);
      const sp = Math.max(1, Number(s.span || 1) || 1);
      for (let p = p0; p <= p0 + sp - 1; p++) occupied.add(`${s.day}:${p}`);
      if (String(s.day).toLowerCase() !== 'saturday' && s.subjectId && s.kind !== 'activity' && !s.activityId) {
        const sid = String(s.subjectId);
        subjCount.set(sid, (subjCount.get(sid) || 0) + sp);
      }
    }

    let emptyCells = [];
    for (const d of workingDays) {
      for (let p = 1; p <= maxPeriod; p++) {
        if (!occupied.has(`${d}:${p}`)) emptyCells.push({ day: d, period: p });
      }
    }
    if (!emptyCells.length) continue;

    // Preserve STF-1: if primary tasks assigned a different teacher for a subject part, sync candidate teacherId
    const resolvedCands = classCandidates.map(c => {
      const existing = grid.find(s => !s.isLab && s.kind !== 'lab' && s.kind !== 'activity'
        && String(s.subjectId || '') === c.subjectId && s.teacherId);
      if (existing && existing.teacherId && String(existing.teacherId) !== String(c.teacherId || '')) {
        const tDoc = state.teacherById.get(String(existing.teacherId));
        return {
          ...c,
          teacherId: String(existing.teacherId),
          teacherName: existing.teacherName || existing.teacher || tDoc?.fullName || tDoc?.name || c.teacherName
        };
      }
      return c;
    });

    const passes = [
      { relaxMax: false, relaxPer9: false }
    ];
    if (policy.isEnabled('TIM-9')) {
      passes.push({ relaxMax: true, relaxPer9: false }, { relaxMax: true, relaxPer9: true });
    }

    for (const pass of passes) {
      if (!emptyCells.length) break;
      const nextEmpty = [];
      for (const cell of shuffle(emptyCells, state.rng)) {
        const ordered = [...resolvedCands]
          .map(c => ({ cand: c, count: subjCount.get(c.subjectId) || 0, jitter: state.rng() }))
          .filter(item => pass.relaxMax || item.count < item.cand.slotsMax)
          .sort((a, b) => {
            const aUnder = a.count < a.cand.slotsMax ? 0 : 1;
            const bUnder = b.count < b.cand.slotsMax ? 0 : 1;
            if (aUnder !== bUnder) return aUnder - bUnder;
            if (a.count !== b.count) return a.count - b.count;
            return a.jitter - b.jitter;
          });

        let placedCell = false;
        const activePol = pass.relaxPer9 ? relaxedPer9Policy : policy;
        for (const item of ordered) {
          const c = item.cand;
          if (c.teacherId) {
            const tDoc = state.teacherById.get(String(c.teacherId));
            const limits = getTeacherPolicyLimits(tDoc, snapshot.workloadPolicy);
            const curLoad = computeTeacherLiveWeeklyLoad(c.teacherId, state, snapshot);
            if (curLoad + 1 > limits.allowedMax) continue;
          }
          const taskObj = {
            ...c,
            taskId: `tim9_${cid}_${c.subjectId}_${cell.day}_${cell.period}`,
            span: 1,
            kind: 'single'
          };
          for (const hall of shuffle(c.candidateRooms, state.rng)) {
            const chk = canPlaceBlock(taskObj, cell.day, cell.period, hall, state, snapshot, activePol);
            if (chk.ok) {
              const slot = slotFromPlacement(taskObj, cell.day, cell.period, hall);
              if (pass.relaxMax) slot.tim9Fill = true;
              grid.push(slot);
              occupied.add(`${cell.day}:${cell.period}`);
              subjCount.set(c.subjectId, (subjCount.get(c.subjectId) || 0) + 1);
              placedCell = true;
              break;
            }
          }
          if (placedCell) break;
        }
        if (!placedCell) nextEmpty.push(cell);
      }
      emptyCells = nextEmpty;
    }
  }
}

/**
 * Single deterministic placement attempt + certify check + targeted violation repair loop.
 */
function runSingleAttempt(snapshot, options, policy, seedInt) {
  const rng = createRng(seedInt);
  const classTimingById = {};
  for (const c of snapshot.classes || []) {
    classTimingById[String(c.id || c._id)] = c.timingSetCode || 'SET_1';
  }
  for (const cid of Object.keys(snapshot.classConfigs || {})) {
    classTimingById[cid] = snapshot.classConfigs[cid].timingSetCode || classTimingById[cid] || 'SET_1';
  }
  const teacherById = new Map((snapshot.teachers || []).map(t => [String(t.id || t._id), t]));

  const hasProdLocks = Array.isArray(snapshot.productionSlots) && snapshot.productionSlots.length > 0;
  const useConstrainedOrder = Number(options.iter || 0) % 2 === 0 || hasProdLocks;
  const { tasks, fixedPreservedByClass, immediateUnplaced, fillCandidatesByClass } = buildTaskQueueForState(
    snapshot,
    options.strategy || 'overwrite',
    options.staffingMode || 'keep',
    policy,
    rng,
    useConstrainedOrder
  );

  const gridsByClass = {};
  const unplacedByClass = {};
  for (const cid of (snapshot.targetClassIds || []).map(String)) {
    gridsByClass[cid] = (fixedPreservedByClass[cid] || []).map(s => ({ ...s }));
    unplacedByClass[cid] = [...(immediateUnplaced[cid] || [])];
  }

  const prodOccIndex = createProdOccupancyIndex(snapshot.productionSlots || [], classTimingById);
  const state = { gridsByClass, classTimingById, teacherById, rng, prodOccIndex };

  const per13WarningsByClass = {};
  const deferredTasks = [];

  // Place phase with reassign / swap / ejection chain <= 4 (+ PER-13 double->singles fallback)
  for (const task of tasks) {
    const rejectCounts = {};
    const placed = tryPlaceWithEjection(task, state, snapshot, policy, 0, rejectCounts);
    if (!placed) {
      if (task.kind === 'double' && task.span === 2 && policy.isEnabled('PER-13')) {
        let singlesPlaced = 0;
        for (let sIdx = 0; sIdx < 2; sIdx++) {
          const singleTask = {
            ...task,
            taskId: `${task.taskId}:per13:${sIdx}`,
            kind: 'single',
            span: 1
          };
          const sRejects = {};
          if (tryPlaceWithEjection(singleTask, state, snapshot, policy, 0, sRejects)) {
            singlesPlaced++;
          } else {
            deferredTasks.push({ task: singleTask, rejectCounts: sRejects });
          }
        }
        if (singlesPlaced > 0) {
          const targetCids = Array.isArray(task.combinedClassIds) && task.combinedClassIds.length >= 2
            ? task.combinedClassIds.map(String)
            : [String(task.classId)];
          for (const uCid of targetCids) {
            if (!per13WarningsByClass[uCid]) per13WarningsByClass[uCid] = [];
            per13WarningsByClass[uCid].push({
              id: 'PER-13',
              level: 'Warning',
              when: 'both',
              message: `Placed ${task.subjectCode || task.subjectName} as singles (no adjacent 2-period double window remained · Rule PER-13).`,
              details: { classId: uCid, subjectId: task.subjectId }
            });
          }
        }
        continue;
      }
      deferredTasks.push({ task, rejectCounts });
    }
  }

  // Cross-class room-swap recovery pass for unplaced single/double tasks blocked by room contention
  for (const item of deferredTasks) {
    const { task, rejectCounts } = item;
    let recovered = tryPlaceWithEjection(task, state, snapshot, policy, 0, rejectCounts);
    if (!recovered && !(Array.isArray(task.combinedClassIds) && task.combinedClassIds.length >= 2)) {
      const availRooms = (snapshot.halls || []).filter(h =>
        (Boolean(h.isLab || h.type === 'Lab' || h.rawType === 'Lab') === Boolean(task.isLab))
        && (!policy.isEnabled('HALL-5') || h.status === 'Available' || !h.status)
      );
      const validSet = new Set((task.candidateRooms || []).map(h => String(h.id)));
      const candHalls = availRooms.filter(h => validSet.has(String(h.id)));
      const clsByIdMap = new Map((snapshot.classes || []).map(c => [String(c.id || c._id), c]));

      outerSwap:
      for (const day of (task.workingDays || ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'])) {
        for (let p = 1; p <= (task.maxPeriod || 9) - task.span + 1; p++) {
          const intv = slotInterval(task.timingSetCode, day, p, task.span);
          for (const targetHall of candHalls) {
            const tHid = String(targetHall.id);
            // Find single blocking movable slot occupying targetHall at this overlapping time
            let blockerEntry = null;
            for (const [oCid, oGrid] of Object.entries(gridsByClass)) {
              if (oCid === task.classId) continue;
              const oTs = classTimingById[oCid] || task.timingSetCode;
              for (const s of oGrid || []) {
                if (!s || String(s.hallId || s.roomId || '') !== tHid) continue;
                const sInt = slotInterval(oTs, s.day, s.period, s.span || 1);
                if (s.day === day && intervalsOverlap(intv, sInt)) {
                  if (blockerEntry || s.pinned || s.isPinned || s.combinedGroupId) { blockerEntry = 'MULTI'; break; }
                  blockerEntry = { oCid, slot: s, sInt, oTs };
                }
              }
              if (blockerEntry === 'MULTI') break;
            }
            if (!blockerEntry || blockerEntry === 'MULTI') continue;

            const oCls = clsByIdMap.get(blockerEntry.oCid);
            const oHome = oCls?.roomId ? String(oCls.roomId) : '';
            if (oHome && oHome === tHid) continue;

            const altHall = availRooms.find(ah => {
              const ahId = String(ah.id);
              if (ahId === tHid) return false;
              const ownerCls = [...clsByIdMap.values()].find(c => String(c.roomId || c.hallId || '') === ahId);
              if (ownerCls && String(ownerCls.id || ownerCls._id) !== blockerEntry.oCid) return false;
              for (const [c2, g2] of Object.entries(gridsByClass)) {
                const c2Ts = classTimingById[c2] || blockerEntry.oTs;
                for (const s2 of g2 || []) {
                  if (!s2 || String(s2.hallId || s2.roomId || '') !== ahId || s2.day !== day) continue;
                  if (intervalsOverlap(blockerEntry.sInt, slotInterval(c2Ts, s2.day, s2.period, s2.span || 1))) return false;
                }
              }
              return true;
            });
            if (!altHall) continue;

            const prevHallId = blockerEntry.slot.hallId;
            const prevRoomId = blockerEntry.slot.roomId;
            const prevRoom = blockerEntry.slot.room;
            blockerEntry.slot.hallId = altHall.id;
            blockerEntry.slot.roomId = altHall.id;
            blockerEntry.slot.room = altHall.hallNo || altHall.name || '';
            const chk = canPlaceBlock(task, day, p, targetHall, state, snapshot, policy);
            if (chk.ok) {
              commitTaskPlacement(task, { day, period: p, hall: targetHall }, state);
              recovered = true;
              break outerSwap;
            }
            blockerEntry.slot.hallId = prevHallId;
            blockerEntry.slot.roomId = prevRoomId;
            blockerEntry.slot.room = prevRoom;
          }
        }
      }
    }
    if (!recovered) {
      const targetCids = Array.isArray(task.combinedClassIds) && task.combinedClassIds.length >= 2
        ? task.combinedClassIds.map(String)
        : [String(task.classId)];
      const reason = describeRejectionReason(rejectCounts, task);
      for (const uCid of targetCids) {
        unplacedByClass[uCid].push({
          classId: uCid,
          className: snapshot.classConfigs[uCid]?.className || uCid,
          subjectId: task.subjectId,
          subjectCode: task.subjectCode,
          subjectShortName: task.subjectShortName || task.subjectCode || '',
          subjectName: task.subjectName || '',
          part: task.part,
          shortfall: task.span,
          reason
        });
      }
    }
  }

  // Check rules phase -> targeted repair loop if any hard violations surfaced
  let cert = certifyAll(snapshot, gridsByClass, policy);
  if (cert.totalHard > 0) {
    for (const cid of Object.keys(cert.perClass)) {
      const hb = cert.perClass[cid].hardBlocks || [];
      if (!hb.length) continue;
      for (const violation of hb.slice(0, 4)) {
        if (!violation.slot || !violation.slot.day || !violation.slot.period) continue;
        const g = gridsByClass[cid] || [];
        const offendingIdx = g.findIndex(s => !s.pinned && !s.isPinned
          && s.day === violation.slot.day && Number(s.period) === Number(violation.slot.period));
        if (offendingIdx === -1) continue;
        const [evicted] = g.splice(offendingIdx, 1);
        const classCfg = snapshot.classConfigs[cid];
        const repairTask = taskFromSlot(evicted, classCfg, snapshot, policy);
        if (!tryPlaceWithEjection(repairTask, state, snapshot, policy, 0)) {
          g.splice(offendingIdx, 0, evicted); // Restore if no better move found
        }
      }
    }
    cert = certifyAll(snapshot, gridsByClass, policy);
  }

  // TIM-9: Fill leftover empty weekday periods using real curriculum subjects cleanly (with optional stop-at-max cap)
  if (policy.isEnabled('TIM-9')) {
    fillEmptyWeekdaySlotsForTim9(snapshot, state, policy, fillCandidatesByClass);
  }

  // Post-AutoGen audit & automatic repair (nearby/gap-1 same-subject singles, <= 2 doubles/day, P1 staff/subject repeat)
  const postAudit = runPostAutogenAuditAndFix(snapshot, gridsByClass, policy, state);
  cert = certifyAll(snapshot, gridsByClass, policy);

  for (const [cid, p13List] of Object.entries(per13WarningsByClass)) {
    if (!cert.perClass[cid] || !p13List.length) continue;
    cert.perClass[cid].warnings = [...(cert.perClass[cid].warnings || []), ...p13List];
    cert.totalWarnings = (cert.totalWarnings || 0) + p13List.length;
  }

  const unplacedCount = Object.values(unplacedByClass).reduce((acc, arr) => acc + arr.length, 0);
  // Rule GEN-3: rank valid drafts higher when more Preference rules are satisfied
  const prefScore = Math.max(0, 100 - (cert.totalWarnings * 3) - (cert.totalPreferences * 2));

  return {
    grids: gridsByClass,
    evaluations: cert.perClass,
    hardViolationCount: cert.totalHard,
    postAuditIssues: postAudit.issueCount,
    postAuditSummary: postAudit,
    unplacedCount,
    unplacedByClass,
    prefScore
  };
}

/**
 * Main synchronous solver entry point (invoked inside worker_threads or directly in unit tests).
 */
function countCandidatePeriods(cand) {
  const placed = Object.values(cand?.grids || {}).reduce((sum, g) =>
    sum + (g ? g.reduce((acc, s) => acc + Math.max(1, Number(s?.span || 1) || 1), 0) : 0), 0);
  const unplacedPeriods = Object.values(cand?.unplacedByClass || {}).reduce((sum, list) =>
    sum + (Array.isArray(list) ? list.reduce((acc, u) => acc + Math.max(1, Number(u?.shortfall || 1) || 1), 0) : 0), 0);
  return { placedTotal: placed, targetTotal: placed + unplacedPeriods };
}

function solve(input = {}) {
  const {
    snapshot,
    strategy = 'overwrite',
    staffingMode = 'keep',
    conditions = [],
    seed = 'autogen-seed-1',
    maxRestarts = 12,
    timeBudgetMs = 60000,
    minDiversityPct = 20,
    shouldStop = null,
    onProgress = null
  } = input;

  const startMs = Date.now();
  if (snapshot && Array.isArray(snapshot.timingSets) && snapshot.timingSets.length) {
    TTTime.applyTimingSets(snapshot.timingSets);
  }
  const policy = buildConditionPolicy(conditions, (snapshot && snapshot.enabledRules) || input.enabledRules || null);
  const useGen4 = policy.isEnabled('GEN-4');
  const targetIds = (snapshot.targetClassIds || []).map(String);
  const baseGridsByClass = {};
  for (const cid of targetIds) {
    baseGridsByClass[cid] = (snapshot.classConfigs && snapshot.classConfigs[cid]?.draftGrid) || [];
  }

  let candidates = [];
  let stoppedEarly = false;
  let attempts = 0;
  let bestIterSoFar = 0;
  let bestTuple = null;
  let bestUnplacedPeriods = 0;

  for (let iter = 0; iter < maxRestarts; iter++) {
    if (typeof shouldStop === 'function' && shouldStop()) {
      stoppedEarly = true;
      break;
    }
    if (iter > 0 && timeBudgetMs > 0 && (Date.now() - startMs) >= timeBudgetMs) {
      break;
    }

    attempts++;
    const iterSeed = hashSeed(`${seed}:${iter}`);
    const cand = runSingleAttempt(snapshot, { strategy, staffingMode, iter }, policy, iterSeed);
    candidates.push(cand);
    const { placedTotal, targetTotal } = countCandidatePeriods(cand);
    const candUnplacedPeriods = Math.max(0, targetTotal - placedTotal);
    const curTuple = [cand.hardViolationCount, cand.postAuditIssues || 0, candUnplacedPeriods, -cand.prefScore];
    if (!bestTuple
      || curTuple[0] < bestTuple[0]
      || (curTuple[0] === bestTuple[0] && curTuple[1] < bestTuple[1])
      || (curTuple[0] === bestTuple[0] && curTuple[1] === bestTuple[1] && curTuple[2] < bestTuple[2])
      || (curTuple[0] === bestTuple[0] && curTuple[1] === bestTuple[1] && curTuple[2] === bestTuple[2] && curTuple[3] < bestTuple[3])) {
      bestTuple = curTuple;
      bestIterSoFar = attempts;
      bestUnplacedPeriods = candUnplacedPeriods;
    }
    if (candidates.length > MAX_CANDIDATE_POOL) {
      candidates = retainTopCandidates(candidates, targetIds, MAX_CANDIDATE_POOL);
    }

    if (typeof onProgress === 'function') {
      onProgress({
        iteration: attempts,
        maxAttempts: maxRestarts,
        bestIteration: bestIterSoFar,
        bestUnplacedPeriods,
        phase: iter === 0 ? 'placing' : 'diversifying',
        totalPlaced: placedTotal,
        totalTarget: targetTotal,
        hardViolations: cand.hardViolationCount,
        prefScore: cand.prefScore,
        elapsedMs: Date.now() - startMs
      });
    }

    // Check early finish once >= 2 valid solutions pass post-autogen audit & meet target diversity (or >= 1 when GEN-4 off)
    const validCands = candidates.filter(c => c.hardViolationCount === 0 && c.unplacedCount === 0 && (c.postAuditIssues || 0) === 0);
    if (!useGen4 && validCands.length >= 1) {
      break;
    }
    if (useGen4 && validCands.length >= 2) {
      const first = validCands[0];
      const hasDiverseSecond = validCands.slice(1).some(sec =>
        targetIds.every(cid => computeGridDiversityPct(first.grids[cid], sec.grids[cid]) >= minDiversityPct)
      );
      if (hasDiverseSecond) break;
    }
  }

  const paired = pickTwoOptionsPerClass(candidates, targetIds, minDiversityPct, baseGridsByClass);
  const classResults = paired.map(entry => {
    const cfg = (snapshot.classConfigs && snapshot.classConfigs[entry.classId]) || {};
    return {
      classId: entry.classId,
      className: cfg.className || entry.classId,
      batch: cfg.batch || snapshot.batch || '',
      chosenOption: null,
      seed: String(seed),
      options: useGen4 ? entry.options : (entry.options || []).slice(0, 1)
    };
  });

  const bestCandidate = [...candidates].sort((a, b) =>
    (a.hardViolationCount - b.hardViolationCount)
    || ((a.postAuditIssues || 0) - (b.postAuditIssues || 0))
    || (a.unplacedCount - b.unplacedCount)
    || (b.prefScore - a.prefScore)
  )[0];
  const { placedTotal: bestPlaced, targetTotal: bestTarget } = countCandidatePeriods(bestCandidate);

  return {
    attempts,
    maxAttempts: maxRestarts,
    bestIteration: bestIterSoFar || attempts,
    bestUnplacedPeriods,
    elapsedMs: Date.now() - startMs,
    stoppedEarly,
    bestScore: bestCandidate ? bestCandidate.prefScore : 0,
    hardViolationCount: bestCandidate ? bestCandidate.hardViolationCount : 0,
    unplacedCount: bestCandidate ? bestCandidate.unplacedCount : 0,
    totalPlaced: bestPlaced,
    totalTarget: bestTarget,
    classResults
  };
}

module.exports = {
  hashSeed,
  createRng,
  solve,
  runSingleAttempt
};
