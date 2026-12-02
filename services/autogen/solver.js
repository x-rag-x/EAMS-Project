/**
 * services/autogen/solver.js
 * Pure deterministic AutoGen constraint solver running place -> check rules -> reassign / swap / ejection chain (<= 4) -> restart.
 * Zero DB I/O; safe to execute inside node:worker_threads.
 */
'use strict';

const TTTime = require('../../public/js/shared/ttTime.shared');
const TTRules = require('../../public/js/shared/ttRules.shared');
const { buildConditionPolicy } = require('./conditions');
const { certifyAll } = require('./certify');
const { pickTwoOptionsPerClass, computeGridDiversityPct } = require('./diversity');

const EJECTION_MAX_DEPTH = 4;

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

function getTeacherPolicyLimits(teacher, workloadPolicy) {
  const desig = String(teacher?.designation || 'Assistant Professor').trim();
  const p = (workloadPolicy && (workloadPolicy[desig] || workloadPolicy[desig.toLowerCase()])) || {};
  return {
    weeklyMax: Number(p.weeklyMax || 24),
    weeklyMin: Number(p.weeklyMin || 12),
    perDay: Number(p.perDay || 6),
    inARow: Number(p.inARow || 3),
    floor: Number(p.floor || 10)
  };
}

/**
 * Checks if a teacher already has max distinct subjects in a class (STF-2: <= 2 subjects).
 */
function distinctSubjectsForTeacherInClass(slots, teacherId, excludeKey = null) {
  const set = new Set();
  for (const s of slots || []) {
    if (!s || String(s.teacherId || '') !== String(teacherId)) continue;
    if (s.kind === 'activity' || s.activityId) continue;
    const key = `${s.subjectId}:${s.part || (s.isLab ? 'lab' : 'theory')}`;
    if (excludeKey && key === excludeKey) continue;
    set.add(String(s.subjectId));
  }
  return set;
}

/**
 * Resolves teachers for each (classId, subjectId, part) according to GEN-12, STF-1, STF-2, STF-3, STF-5, STF-11, STF-16.
 */
function buildTaskQueueForState(snapshot, strategy, staffingMode, policy, rng) {
  const deptById = new Map((snapshot.departments || []).map(d => [String(d.id || d._id), d]));
  const teacherById = new Map((snapshot.teachers || []).map(t => [String(t.id || t._id), t]));
  const classById = new Map((snapshot.classes || []).map(c => [String(c.id || c._id), c]));
  const hallById = new Map((snapshot.halls || []).map(h => [String(h.id || h._id), h]));

  const externalLoadByTeacher = new Map();
  const externalSubjectsByTeacher = new Map();
  for (const ps of snapshot.productionSlots || []) {
    if (!ps || !ps.teacherId) continue;
    const tid = String(ps.teacherId);
    const weight = (ps.kind === 'activity' || ps.activityId) ? (Number(ps.span) || 1) : (Number(ps.span) || 1);
    externalLoadByTeacher.set(tid, (externalLoadByTeacher.get(tid) || 0) + weight);
    if (ps.subjectId && ps.kind !== 'activity' && !ps.activityId) {
      if (!externalSubjectsByTeacher.has(tid)) externalSubjectsByTeacher.set(tid, new Set());
      externalSubjectsByTeacher.get(tid).add(`${ps.subjectId}:${ps.part || (ps.isLab ? 'lab' : 'theory')}`);
    }
  }

  const fixedPreservedByClass = {};
  const tasks = [];
  const immediateUnplaced = {};
  const fillCandidatesByClass = {};

  for (const cid of (snapshot.targetClassIds || []).map(String)) {
    const cfg = snapshot.classConfigs[cid] || {};
    const cls = classById.get(cid) || { id: cid, departmentId: snapshot.deptId, timingSetCode: cfg.timingSetCode || 'SET_1' };
    const tsCode = cfg.timingSetCode || cls.timingSetCode || 'SET_1';
    const homeHallId = cls.roomId ? String(cls.roomId) : (cls.hallId ? String(cls.hallId) : '');
    const draftGrid = Array.isArray(cfg.draftGrid) ? cfg.draftGrid : [];

    // Separate GEN-9 pins and (in fix mode) valid vs offending slots
    const pinnedSlots = draftGrid.filter(s => s && (s.pinned || s.isPinned)).map(s => ({ ...s, classId: cid }));
    const preservedSlots = [...pinnedSlots];

    let offendingKeys = new Set();
    if (strategy === 'fix' && draftGrid.length > 0) {
      const siblingOther = (snapshot.targetClassIds || [])
        .map(String)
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
        classId: cid
      });

      const badFindingIds = new Set();
      for (const hb of preEval.hardBlocks || []) {
        if (!policy.isEnabled(hb.id)) continue;
        if (hb.slot && hb.slot.day && hb.slot.period) {
          badFindingIds.add(`${hb.slot.day}:${Number(hb.slot.period)}`);
        }
        // Handle PER-5 two labs on same day: keep first, mark later lab(s) on that day for repair!
        if (hb.id === 'PER-5' && hb.details && hb.details.day) {
          const dayLabs = draftGrid
            .filter(s => !s.pinned && !s.isPinned && s.day === hb.details.day && (s.isLab || s.kind === 'lab'))
            .sort((a, b) => Number(a.period) - Number(b.period));
          for (let li = 1; li < dayLabs.length; li++) {
            offendingKeys.add(`${dayLabs[li].day}:${Number(dayLabs[li].period)}`);
          }
        }
      }
      for (const k of badFindingIds) offendingKeys.add(k);

      for (const s of draftGrid) {
        if (!s || s.pinned || s.isPinned) continue;
        const k = `${s.day}:${Number(s.period)}`;
        if (!offendingKeys.has(k)) {
          preservedSlots.push({ ...s, classId: cid });
        }
      }
    }

    fixedPreservedByClass[cid] = preservedSlots;
    immediateUnplaced[cid] = [];
    fillCandidatesByClass[cid] = [];

    // Count already-preserved periods per (subjectId, part)
    const preservedCounts = new Map();
    const preservedDoubles = new Set();
    const teacherByPartKey = new Map();
    const hallByPartKey = new Map();

    for (const s of preservedSlots) {
      if (s.kind === 'activity' || s.activityId) continue;
      const part = (s.isLab || s.kind === 'lab' || s.part === 'lab') ? 'lab' : 'theory';
      const key = `${s.subjectId}:${part}`;
      preservedCounts.set(key, (preservedCounts.get(key) || 0) + (Number(s.span) || 1));
      if (part === 'theory' && s.kind === 'double' && Number(s.span) === 2) preservedDoubles.add(String(s.subjectId));
      if (s.teacherId && !teacherByPartKey.has(key)) teacherByPartKey.set(key, String(s.teacherId));
      if ((s.hallId || s.roomId) && !hallByPartKey.has(key)) hallByPartKey.set(key, String(s.hallId || s.roomId));
    }

    // Seed existing links from staffLinks when keep mode
    const staffLinks = cfg.staffLinks || snapshot.staffLinks || [];
    for (const lk of staffLinks) {
      if (String(lk.classId) !== cid) continue;
      const p = lk.part === 'lab' ? 'lab' : 'theory';
      const k = `${lk.subjectId}:${p}`;
      if (lk.teacherId && !teacherByPartKey.has(k)) teacherByPartKey.set(k, String(lk.teacherId));
      if (lk.roomId && !hallByPartKey.has(k)) hallByPartKey.set(k, String(lk.roomId));
    }
    if (strategy === 'fix') {
      for (const s of draftGrid) {
        if (!s || s.kind === 'activity' || s.activityId) continue;
        const p = (s.isLab || s.kind === 'lab' || s.part === 'lab') ? 'lab' : 'theory';
        const k = `${s.subjectId}:${p}`;
        if (s.teacherId && !teacherByPartKey.has(k)) teacherByPartKey.set(k, String(s.teacherId));
      }
    }

    // Also allocate teachers for subjects without a preserved link (respecting GEN-12 keep vs restaff, STF-2, STF-5, STF-11, GEN-10)
    const assignedSubjectCountInClass = new Map();
    const allocatedLoadDelta = new Map();

    const pickBestTeacher = (subj, part) => {
      const partKey = `${subj.id}:${part}`;
      const subjDept = deptById.get(String(subj.departmentId || ''));
      const isSupporting = subjDept && (subjDept.category === 'supporting' || subjDept.category === 'service')
        && String(subj.departmentId) !== String(cls.departmentId || snapshot.deptId);

      // Existing link in keep mode (GEN-12) or STF-1 locked preserved slots
      const lockedTid = preservedCounts.has(partKey) ? teacherByPartKey.get(partKey) : null;
      if (lockedTid && teacherById.has(lockedTid)) return lockedTid;

      if (staffingMode === 'keep' && teacherByPartKey.has(partKey)) {
        const keepTid = teacherByPartKey.get(partKey);
        const keepT = teacherById.get(keepTid);
        if (keepT) {
          const limits = getTeacherPolicyLimits(keepT, snapshot.workloadPolicy);
          const curExt = (externalLoadByTeacher.get(keepTid) || 0) + (allocatedLoadDelta.get(keepTid) || 0);
          const subjSet = distinctSubjectsForTeacherInClass(preservedSlots, keepTid);
          const extraInClass = assignedSubjectCountInClass.get(keepTid) || new Set();
          const combinedSubjs = new Set([...subjSet, ...extraInClass]);
          if ((!policy.isEnabled('STF-2') || combinedSubjs.has(String(subj.id)) || combinedSubjs.size < 2)
            && curExt < limits.weeklyMax) {
            return keepTid;
          }
        }
      }

      // Dynamically rank eligible teachers (STF-11 seniority, STF-3 advisor, STF-6 strongSubject, headroom)
      const deptMatchTeachers = (snapshot.teachers || []).filter(t => {
        if (isSupporting) return String(t.departmentId) === String(subj.departmentId);
        return !t.departmentId || !subj.departmentId || String(t.departmentId) === String(subj.departmentId) || String(t.departmentId) === String(cls.departmentId);
      });
      const pool = deptMatchTeachers.length ? deptMatchTeachers : (snapshot.teachers || []);

      const scored = [];
      for (const t of pool) {
        const tid = String(t.id || t._id);
        const limits = getTeacherPolicyLimits(t, snapshot.workloadPolicy);
        const curLoad = (externalLoadByTeacher.get(tid) || 0) + (allocatedLoadDelta.get(tid) || 0) + Number(t.responsibilityLoad || 0);
        if (curLoad >= limits.weeklyMax) continue;

        const subjSet = distinctSubjectsForTeacherInClass(preservedSlots, tid);
        const newSet = assignedSubjectCountInClass.get(tid) || new Set();
        const classSubjCount = new Set([...subjSet, ...newSet, String(subj.id)]).size;
        if (policy.isEnabled('STF-2') && classSubjCount > 2) continue;

        let score = (Number(snapshot.teacherSeniority?.[tid] || 0) / 1e6) * 2;
        if (String(t.isAdvisorOf || '') === cid) score += 40;
        if (Array.isArray(t.strongSubjects) && t.strongSubjects.some(sid => String(sid) === String(subj.id))) score += 15;
        if (teacherByPartKey.get(partKey) === tid) score += 25;
        score += Math.max(0, limits.weeklyMax - curLoad);
        score += rng() * 5;
        scored.push({ tid, score });
      }
      scored.sort((a, b) => b.score - a.score);
      if (scored.length) return scored[0].tid;

      // GEN-10: supporting subject without teacher leaves teacherId empty rather than inventing placeholder
      if (isSupporting) return '';
      return null;
    };

    const pickRooms = (subj, isLab) => {
      const avail = (snapshot.halls || []).filter(h => !policy.isEnabled('HALL-5') || h.status === 'Available' || !h.status);
      if (isLab) {
        const labs = policy.isEnabled('HALL-3')
          ? avail.filter(h => h.type === 'Lab' || h.rawType === 'Lab')
          : avail;
        return shuffle(labs, rng);
      }
      const clsRooms = avail.filter(h => h.type !== 'Lab' && h.rawType !== 'Lab');
      if (policy.isEnabled('HALL-6') && homeHallId) {
        const home = clsRooms.find(h => String(h.id) === homeHallId);
        return home ? [home] : [];
      }
      const ordered = [];
      if (homeHallId && hallById.has(homeHallId) && clsRooms.some(h => h.id === homeHallId)) {
        ordered.push(hallById.get(homeHallId));
      }
      for (const r of shuffle(clsRooms, rng)) {
        if (r.id !== homeHallId) ordered.push(r);
      }
      return ordered;
    };

    // Convert subjects -> parts -> blocks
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
        const partKey = `${subj.id}:${pInfo.part}`;
        const alreadyPlaced = preservedCounts.get(partKey) || 0;
        const needed = Math.max(0, pInfo.target - alreadyPlaced);
        const tid = pickBestTeacher(subj, pInfo.part);
        const candidateRooms = tid === null ? [] : pickRooms(subj, pInfo.isLab);
        const tDoc = tid ? teacherById.get(String(tid)) : null;
        const teacherName = tDoc ? (tDoc.fullName || tDoc.name || '') : '';

        // Register real theory/blend-theory candidates for optional TIM-9 gap-filling pass
        if (!pInfo.isLab && tid !== null && candidateRooms.length > 0) {
          fillCandidatesByClass[cid].push({
            classId: cid,
            className: cfg.className || cid,
            timingSetCode: tsCode,
            workingDays: cfg.workingDays || ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
            maxPeriod: cfg.maxPeriod || 9,
            subjectId: String(subj.id),
            subjectCode: subj.code || subj.name,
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
            subjectCode: subj.code || subj.name,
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
            subjectCode: subj.code || subj.name,
            part: pInfo.part,
            shortfall: needed,
            reason: pInfo.isLab ? 'GEN-7: No Available lab hall (HALL-3/HALL-5).' : 'GEN-7: No Available home classroom (HALL-5/HALL-6).'
          });
          continue;
        }
        if (tid) {
          allocatedLoadDelta.set(tid, (allocatedLoadDelta.get(tid) || 0) + needed);
          if (!assignedSubjectCountInClass.has(tid)) assignedSubjectCountInClass.set(tid, new Set());
          assignedSubjectCountInClass.get(tid).add(String(subj.id));
        }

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
              subjectCode: subj.code || subj.name,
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
              subjectCode: subj.code || subj.name,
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
              subjectCode: subj.code || subj.name,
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
    }
  }

  // Sort hardest / longest blocks first, randomized within tier by seed
  tasks.sort((a, b) => b.difficulty - a.difficulty);
  return { tasks, fixedPreservedByClass, immediateUnplaced, fillCandidatesByClass };
}

/**
 * Checks structural and rule constraints for placing `task` at `(day, period, room)` given current grids.
 */
function canPlaceBlock(task, day, period, hall, state, snapshot, policy) {
  const { gridsByClass, classTimingById, teacherById } = state;
  const tsCode = task.timingSetCode;
  const span = task.span;
  const endP = period + span - 1;
  if (period < 1 || endP > (task.maxPeriod || 9)) return { ok: false };

  // Window check for lab (PER-3/PER-4) and double (PER-1/PER-7)
  if (task.kind === 'lab' && (policy.isEnabled('PER-3') || policy.isEnabled('PER-4'))) {
    if (!TTTime.isAllowedBlock(tsCode, 'lab', period, span)) return { ok: false };
  }
  if (task.kind === 'double' && (policy.isEnabled('PER-1') || policy.isEnabled('PER-7'))) {
    if (!TTTime.isAllowedBlock(tsCode, 'double', period, span)) return { ok: false };
  }

  const classGrid = gridsByClass[task.classId] || [];
  for (const s of classGrid) {
    if (s.day !== day) continue;
    const sStart = Number(s.period);
    const sEnd = slotPeriodEnd(s);
    if (period <= sEnd && sStart <= endP) return { ok: false };
  }

  // Class day rules: PER-5 (max 1 lab/day), PER-16 (<= 2 doubles/day), PER-9 (theory at most once a day apart from double)
  if (task.isLab && policy.isEnabled('PER-5')) {
    if (classGrid.some(s => s.day === day && (s.isLab || s.kind === 'lab'))) return { ok: false };
  }
  if (task.kind === 'double' && policy.isEnabled('PER-16')) {
    if (classGrid.filter(s => s.day === day && s.kind === 'double').length >= 2) return { ok: false };
  }
  if (!task.isLab && policy.isEnabled('PER-9')) {
    if (classGrid.some(s => s.day === day && !s.isLab && String(s.subjectId) === task.subjectId)) {
      return { ok: false };
    }
  }

  const candInt = slotInterval(tsCode, day, period, span);
  if (!candInt) return { ok: false };

  // Clock interval clash checks across all active target classes + GEN-6 productionSlots (STF-4, HALL-2)
  const checkOverlapList = (slotList, fallbackTs) => {
    for (const s of slotList) {
      if (!s || s.day !== day) continue;
      const otherTs = classTimingById[String(s.classId)] || fallbackTs;
      const otherInt = slotInterval(otherTs, day, s.period, s.span || 1);
      if (!intervalsOverlap(candInt, otherInt)) continue;
      if (task.teacherId && String(s.teacherId || '') === task.teacherId) return false;
      if (hall && String(s.hallId || s.roomId || '') === String(hall.id)) return false;
    }
    return true;
  };

  if (!checkOverlapList(snapshot.productionSlots || [], tsCode)) return { ok: false };
  for (const cid of Object.keys(gridsByClass)) {
    if (cid === task.classId) continue;
    if (!checkOverlapList(gridsByClass[cid] || [], tsCode)) return { ok: false };
  }

  // STF-8 & STF-14 check for teacher across day
  if (task.teacherId) {
    const tDoc = teacherById.get(task.teacherId);
    const limits = getTeacherPolicyLimits(tDoc, snapshot.workloadPolicy);
    const dayIntervals = [candInt];
    let dayCount = span;
    for (const cid of Object.keys(gridsByClass)) {
      for (const s of gridsByClass[cid] || []) {
        if (s.day === day && String(s.teacherId || '') === task.teacherId) {
          dayCount += Number(s.span || 1);
          const iv = slotInterval(classTimingById[cid] || tsCode, day, s.period, s.span || 1);
          if (iv) dayIntervals.push(iv);
        }
      }
    }
    for (const ps of snapshot.productionSlots || []) {
      if (ps.day === day && String(ps.teacherId || '') === task.teacherId) {
        dayCount += Number(ps.span || 1);
        const iv = slotInterval(classTimingById[String(ps.classId)] || tsCode, day, ps.period, ps.span || 1);
        if (iv) dayIntervals.push(iv);
      }
    }

    if (policy.isEnabled('STF-8')) {
      if (dayCount > limits.perDay) return { ok: false };
      // Check max consecutive chain by touching clock boundaries (gap <= 15 mins counts contiguous unless lunch)
      dayIntervals.sort((a, b) => a.startMin - b.startMin);
      let runPeriods = 0;
      let prevEnd = null;
      for (const iv of dayIntervals) {
        const ivPeriods = Math.max(1, Math.round((iv.endMin - iv.startMin) / 45));
        if (prevEnd !== null && (iv.startMin - prevEnd) <= 15) {
          runPeriods += ivPeriods;
        } else {
          runPeriods = ivPeriods;
        }
        if (runPeriods > limits.inARow) return { ok: false };
        prevEnd = iv.endMin;
      }
    }

    if (policy.isEnabled('STF-14')) {
      if (!TTTime.hasFreeLunchWindow(dayIntervals)) return { ok: false };
    }
  }

  // Soft score (prefer home hall, avoid ENV-10 softOccupancy, avoid P1/P9 piling, add rng diversity jitter)
  let softScore = 100 + state.rng() * 18;
  for (const od of snapshot.draftSlots || []) {
    if (od.day !== day) continue;
    const oInt = slotInterval(classTimingById[String(od.classId)] || tsCode, day, od.period, od.span || 1);
    if (intervalsOverlap(candInt, oInt) && task.teacherId && String(od.teacherId || '') === task.teacherId) {
      softScore -= 25;
    }
  }
  if (period === 1 || endP === 9) softScore -= 4;

  return { ok: true, softScore };
}

function slotFromPlacement(task, day, period, hall) {
  return {
    id: `ag_${task.taskId}_${day}_${period}`,
    classId: task.classId,
    day,
    period,
    span: task.span,
    kind: task.kind,
    part: task.part,
    type: task.type,
    isLab: task.isLab,
    subject: task.subjectCode,
    subjectCode: task.subjectCode,
    subjectName: task.subjectName || '',
    subjectId: task.subjectId,
    teacher: task.teacherName || '',
    teacherName: task.teacherName || '',
    teacherId: task.teacherId || '',
    hallId: hall.id,
    roomId: hall.id,
    room: hall.hallNo || hall.name || '',
    pinned: false,
    isPinned: false
  };
}

/**
 * Generates candidate placements across valid (day, period, hall), ordered by softScore.
 */
function findValidPlacements(task, state, snapshot, policy) {
  const candidates = [];
  for (const day of task.workingDays) {
    const startPeriods = [];
    for (let p = 1; p <= (task.maxPeriod || 9) - task.span + 1; p++) startPeriods.push(p);
    for (const p of shuffle(startPeriods, state.rng)) {
      for (const hall of task.candidateRooms) {
        const chk = canPlaceBlock(task, day, p, hall, state, snapshot, policy);
        if (chk.ok) {
          candidates.push({ day, period: p, hall, softScore: chk.softScore });
          break; // First valid hall in randomized preference order for this (day, p)
        }
      }
    }
  }
  candidates.sort((a, b) => b.softScore - a.softScore);
  return candidates;
}

/**
 * Reconstructs a virtual task descriptor from an existing unpinned grid slot for ejection/repair.
 */
function taskFromSlot(slot, classCfg, snapshot, policy) {
  const isLab = Boolean(slot.isLab || slot.kind === 'lab');
  const clsDoc = (snapshot.classes || []).find(c => String(c.id || c._id) === String(slot.classId));
  const homeHallId = clsDoc?.roomId ? String(clsDoc.roomId) : (clsDoc?.hallId ? String(clsDoc.hallId) : '');
  const availAll = (snapshot.halls || []).filter(h => !policy?.isEnabled('HALL-5') || h.status === 'Available' || !h.status);
  let availHalls;
  if (isLab) {
    availHalls = (!policy || policy.isEnabled('HALL-3'))
      ? availAll.filter(h => h.type === 'Lab' || h.rawType === 'Lab')
      : availAll;
  } else {
    const clsRooms = availAll.filter(h => h.type !== 'Lab' && h.rawType !== 'Lab');
    if (policy?.isEnabled('HALL-6') && homeHallId) {
      const home = clsRooms.find(h => String(h.id) === homeHallId);
      availHalls = home ? [home] : [];
    } else {
      availHalls = clsRooms;
    }
  }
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

/**
 * Bounded ejection chain (depth <= 4): evicts one overlapping movable block in same class and re-places it elsewhere.
 */
function tryPlaceWithEjection(task, state, snapshot, policy, depth = 0) {
  const direct = findValidPlacements(task, state, snapshot, policy);
  if (direct.length > 0) {
    const pick = direct[0];
    state.gridsByClass[task.classId].push(slotFromPlacement(task, pick.day, pick.period, pick.hall));
    return true;
  }
  if (depth >= EJECTION_MAX_DEPTH) return false;

  const classGrid = state.gridsByClass[task.classId] || [];
  const movable = shuffle(classGrid.filter(s => !s.pinned && !s.isPinned), state.rng);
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

      // Rollback placedSlot cleanly
      const pIdx = classGrid.indexOf(placedSlot);
      if (pIdx !== -1) classGrid.splice(pIdx, 1);
    }
    classGrid.splice(idx, 0, blocker);
  }
  return false;
}

/**
 * Returns a teacher's live weekly load (teaching + production + responsibility) for STF-5 checks.
 */
function computeTeacherLiveWeeklyLoad(teacherId, state, snapshot) {
  if (!teacherId) return 0;
  const tid = String(teacherId);
  const tDoc = state.teacherById.get(tid);
  let total = Number(tDoc?.responsibilityLoad || 0);
  const countList = (list) => {
    for (const s of list || []) {
      if (s && String(s.teacherId || '') === tid) {
        total += Math.max(1, Number(s.span || 1) || 1);
      }
    }
  };
  for (const g of Object.values(state.gridsByClass || {})) countList(g);
  countList(snapshot.productionSlots || []);
  return total;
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
      { relaxMax: false, relaxPer9: false },
      { relaxMax: true, relaxPer9: false },
      { relaxMax: true, relaxPer9: true }
    ];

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
            if (curLoad + 1 > limits.weeklyMax) continue;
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

  const { tasks, fixedPreservedByClass, immediateUnplaced, fillCandidatesByClass } = buildTaskQueueForState(
    snapshot,
    options.strategy || 'overwrite',
    options.staffingMode || 'keep',
    policy,
    rng
  );

  const gridsByClass = {};
  const unplacedByClass = {};
  for (const cid of (snapshot.targetClassIds || []).map(String)) {
    gridsByClass[cid] = (fixedPreservedByClass[cid] || []).map(s => ({ ...s }));
    unplacedByClass[cid] = [...(immediateUnplaced[cid] || [])];
  }

  const state = { gridsByClass, classTimingById, teacherById, rng };

  const per13WarningsByClass = {};

  // Place phase with reassign / swap / ejection chain <= 4 (+ PER-13 double->singles fallback)
  for (const task of tasks) {
    const placed = tryPlaceWithEjection(task, state, snapshot, policy, 0);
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
          if (tryPlaceWithEjection(singleTask, state, snapshot, policy, 0)) {
            singlesPlaced++;
          } else {
            unplacedByClass[task.classId].push({
              classId: task.classId,
              className: task.className,
              subjectId: task.subjectId,
              subjectCode: task.subjectCode,
              part: task.part,
              shortfall: 1,
              reason: 'GEN-7: No valid non-conflicting period/room slot within constraints.'
            });
          }
        }
        if (singlesPlaced > 0) {
          if (!per13WarningsByClass[task.classId]) per13WarningsByClass[task.classId] = [];
          per13WarningsByClass[task.classId].push({
            id: 'PER-13',
            level: 'Warning',
            when: 'both',
            message: `Placed ${task.subjectCode || task.subjectName} as singles (no adjacent 2-period double window remained · Rule PER-13).`,
            details: { classId: task.classId, subjectId: task.subjectId }
          });
        }
        continue;
      }

      unplacedByClass[task.classId].push({
        classId: task.classId,
        className: task.className,
        subjectId: task.subjectId,
        subjectCode: task.subjectCode,
        part: task.part,
        shortfall: task.span,
        reason: 'GEN-7: No valid non-conflicting period/room slot within constraints.'
      });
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

  // TIM-9: Fill leftover empty weekday periods using real curriculum subjects cleanly
  if (policy.isEnabled('TIM-9')) {
    fillEmptyWeekdaySlotsForTim9(snapshot, state, policy, fillCandidatesByClass);
    cert = certifyAll(snapshot, gridsByClass, policy);
  }

  for (const [cid, p13List] of Object.entries(per13WarningsByClass)) {
    if (!cert.perClass[cid] || !p13List.length) continue;
    cert.perClass[cid].warnings = [...(cert.perClass[cid].warnings || []), ...p13List];
    cert.totalWarnings = (cert.totalWarnings || 0) + p13List.length;
  }

  const unplacedCount = Object.values(unplacedByClass).reduce((acc, arr) => acc + arr.length, 0);
  const prefScore = Math.max(0, 100 - (cert.totalWarnings * 3) - (cert.totalPreferences * 2));

  return {
    grids: gridsByClass,
    evaluations: cert.perClass,
    hardViolationCount: cert.totalHard,
    unplacedCount,
    unplacedByClass,
    prefScore
  };
}

/**
 * Main synchronous solver entry point (invoked inside worker_threads or directly in unit tests).
 */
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
  const policy = buildConditionPolicy(conditions);
  const targetIds = (snapshot.targetClassIds || []).map(String);
  const baseGridsByClass = {};
  for (const cid of targetIds) {
    baseGridsByClass[cid] = (snapshot.classConfigs && snapshot.classConfigs[cid]?.draftGrid) || [];
  }

  const candidates = [];
  let stoppedEarly = false;
  let attempts = 0;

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
    const cand = runSingleAttempt(snapshot, { strategy, staffingMode }, policy, iterSeed);
    candidates.push(cand);

    if (typeof onProgress === 'function') {
      const placedTotal = Object.values(cand.grids).reduce((sum, g) => sum + (g ? g.length : 0), 0);
      const targetTotal = placedTotal + Number(cand.unplacedCount || 0);
      onProgress({
        iteration: attempts,
        phase: iter === 0 ? 'placing' : 'diversifying',
        totalPlaced: placedTotal,
        totalTarget: targetTotal,
        hardViolations: cand.hardViolationCount,
        prefScore: cand.prefScore,
        elapsedMs: Date.now() - startMs
      });
    }

    // Check early finish once >= 2 valid solutions meet target diversity across every class
    const validCands = candidates.filter(c => c.hardViolationCount === 0 && c.unplacedCount === 0);
    if (validCands.length >= 2) {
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
      options: entry.options
    };
  });

  const bestCandidate = [...candidates].sort((a, b) =>
    (a.hardViolationCount - b.hardViolationCount) || (a.unplacedCount - b.unplacedCount) || (b.prefScore - a.prefScore)
  )[0];
  const bestPlaced = bestCandidate
    ? Object.values(bestCandidate.grids).reduce((sum, g) => sum + (g ? g.length : 0), 0)
    : 0;
  const bestTarget = bestPlaced + (bestCandidate ? Number(bestCandidate.unplacedCount || 0) : 0);

  return {
    attempts,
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
