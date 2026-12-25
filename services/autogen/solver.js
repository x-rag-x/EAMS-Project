/**
 * services/autogen/solver.js
 * Pure deterministic AutoGen constraint solver running place -> check rules -> reassign / swap / ejection chain (<= 4) -> restart.
 * Zero DB I/O; safe to execute inside node:worker_threads.
 *
 * Every random choice comes from one seeded generator, so the ORDER of rng() calls is part of the output:
 * adding, removing or moving a call changes every timetable produced from then on.
 */
'use strict';

const crypto = require('node:crypto');
const TTTime = require('../../public/js/shared/ttTime.shared');
const TTRules = require('../../public/js/shared/ttRules.shared');
const { buildConditionPolicy } = require('./conditions');
const { certifyAll } = require('./certify');
const { pickTwoOptionsPerClass, computeGridDiversityPct } = require('./diversity');
const { runPostAutogenAuditAndFix } = require('./postAutogenAudit');
const {
  WEEKDAYS, idOf, byId, spanOf, endOf, roomIdOf, isLabSlot, isActivity, isPinned, partKeyOf,
  isLabHall, isHallAvailable, homeHallIdOf, personName, workingDaysOf, classTimingMap,
  createIntervalCache, isTeacherOff, pushTo
} = require('./slotKit');

const EJECTION_MAX_DEPTH = 4;
const MAX_CANDIDATE_POOL = 32;
const COMBINED_ROOM_TOLERANCE = 15;
/** STF-17: outweighs every other staffing score, so a listed strong subject is always tried first. */
const STRONG_SUBJECT_SCORE = 1000;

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
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

const add = (map, key, n) => map.set(key, (map.get(key) || 0) + n);
const addToSet = (map, key, value) => {
  if (!map.has(key)) map.set(key, new Set());
  map.get(key).add(value);
};
const copySets = (map) => new Map([...map].map(([k, set]) => [k, new Set(set)]));
const classIdsOf = (task) => task.combinedClassIds || [task.classId];

function subjectLabels(subj) {
  const short = String(subj.shortName || subj.shortForm || subj.code || subj.name || '').trim();
  return { subjectCode: short || subj.code || subj.name, subjectShortName: short, subjectName: subj.name || subj.code || '' };
}

/** Best first: fewest hard violations, then audit issues, then unplaced sessions, then highest preference score. */
function byQuality(a, b) {
  return (a.hardViolationCount - b.hardViolationCount)
    || ((a.postAuditIssues || 0) - (b.postAuditIssues || 0))
    || (a.unplacedCount - b.unplacedCount)
    || (b.prefScore - a.prefScore);
}

/** Keeps the 20 best candidates plus the 12 others that differ most from the best one. */
function retainTopCandidates(candidates, targetIds) {
  const sorted = [...candidates].sort(byQuality);
  const tail = sorted.slice(20).map(cand => ({
    cand,
    minDiv: targetIds.length ? Math.min(...targetIds.map(cid => computeGridDiversityPct(sorted[0].grids[cid], cand.grids[cid]))) : 0
  }));
  tail.sort((a, b) =>
    (a.cand.hardViolationCount - b.cand.hardViolationCount)
    || (a.cand.unplacedCount - b.cand.unplacedCount)
    || (b.minDiv - a.minDiv)
    || (b.cand.prefScore - a.cand.prefScore)
  );
  return [...sorted.slice(0, 20), ...tail.slice(0, MAX_CANDIDATE_POOL - 20).map(t => t.cand)];
}

function getLunchAfterPeriod(tsCode) {
  const code = String(tsCode || 'SET_1').toUpperCase();
  const known = Number(TTTime.LUNCH_AFTER_PERIOD && TTTime.LUNCH_AFTER_PERIOD[code]);
  return Number.isFinite(known) ? known : (code.includes('2') ? 6 : 5);
}

/** Labs that end before lunch minus labs that start after it. */
function labLeanOf(classGrid, tsCode) {
  const lunchAfter = getLunchAfterPeriod(tsCode);
  let lean = 0;
  for (const s of classGrid || []) {
    if (!s || !(isLabSlot(s) || s.type === 'Lab')) continue;
    if (endOf(s) <= lunchAfter) lean++;
    else if ((Number(s.period) || 0) > lunchAfter) lean--;
  }
  return lean;
}

/** A combined class prefers a hall outside its members' home buildings, or any seminar-type hall. */
function isSeparateCombinedBlockHall(hall, memberBuildings) {
  if (String(hall.category || '').trim().toLowerCase() === 'hall') return true;
  if (String(hall.rawType || hall.type || '').trim().toLowerCase() === 'seminar') return true;
  return Boolean(hall.buildingId && memberBuildings.size > 0 && !memberBuildings.has(String(hall.buildingId)));
}

function getTeacherPolicyLimits(teacher, workloadPolicy, policy) {
  const desig = String(teacher?.designation || 'Assistant Professor').trim();
  const p = (workloadPolicy && (workloadPolicy[desig] || workloadPolicy[desig.toLowerCase()])) || {};
  const ov = teacher?.workloadOverride && typeof teacher.workloadOverride === 'object' ? teacher.workloadOverride : null;
  const usual = {
    perDay: Number(p.perDay || p.maxPerDay || 6),
    inARow: Number(p.inARow || p.maxInRow || 3),
    floor: Number(p.floor || p.floorLoad || 8)
  };
  if (ov && Number(ov.maxPerWeek) > 0) {
    const own = (key, fallback) => (ov[key] !== null && ov[key] !== undefined && Number.isFinite(Number(ov[key])) ? Number(ov[key]) : fallback);
    return { perDay: own('maxPerDay', usual.perDay), inARow: own('maxInRow', usual.inARow), allowedMax: Number(ov.maxPerWeek) };
  }
  let deduction = 0;
  if (policy.isEnabled('STF-9')) {
    deduction = Number(teacher?.responsibilityLoad || 0);
    if (!deduction && Array.isArray(teacher?.responsibilities)) {
      for (const r of teacher.responsibilities) deduction += (r && typeof r === 'object' && Number(r.workloadPeriodsPerWeek)) || 0;
    }
  }
  return { perDay: usual.perDay, inARow: usual.inARow, allowedMax: Math.max(usual.floor, Number(p.weeklyMax || p.maxPerWeek || 24) - deduction) };
}

/**
 * Everything that stays the same across restarts: lookups, the frozen Production slots by teacher and room (Req #8),
 * and the slots, staffing and load each class keeps before anything is placed.
 */
function createContext(snapshot, policy, options = {}) {
  const teacherById = byId(snapshot.teachers);
  const classById = byId(snapshot.classes);
  const hallById = byId(snapshot.halls);
  const classTimingById = classTimingMap(snapshot);
  const interval = createIntervalCache();
  const production = snapshot.productionSlots || [];
  const targetIds = (snapshot.targetClassIds || []).map(String);
  const useHall5 = policy.isEnabled('HALL-5');
  const availableHalls = (snapshot.halls || []).filter(h => !useHall5 || isHallAvailable(h));

  const ownerByRoom = new Map();
  for (const [cid, c] of classById) {
    const rid = homeHallIdOf(c);
    if (rid && !ownerByRoom.has(rid)) ownerByRoom.set(rid, cid);
  }

  const prodByTeacher = new Map();
  const prodByRoom = new Map();
  const prodLoad = new Map();
  for (const s of production) {
    if (!s) continue;
    if (s.teacherId) add(prodLoad, String(s.teacherId), spanOf(s));
    const cid = String(s.classId || '');
    const entry = { slot: s, cid, setCode: classTimingById[cid] || s.timingSetCode || 'SET_1' };
    if (s.teacherId) pushTo(prodByTeacher, String(s.teacherId), entry);
    if (roomIdOf(s)) pushTo(prodByRoom, roomIdOf(s), entry);
  }
  const draftByTeacher = new Map();
  for (const s of snapshot.draftSlots || []) pushTo(draftByTeacher, String(s.teacherId || ''), s);

  const limits = new Map();
  const limitsOf = (tid) => {
    if (!limits.has(tid)) limits.set(tid, getTeacherPolicyLimits(teacherById.get(tid), snapshot.workloadPolicy, policy));
    return limits.get(tid);
  };

  const ctx = {
    snapshot, policy, options, teacherById, classById, hallById, classTimingById, interval, targetIds, availableHalls,
    ownerByRoom, prodByTeacher, prodByRoom, prodLoad, draftByTeacher, limitsOf, ejectRooms: new Map()
  };
  return Object.assign(ctx, collectStartingPoint(ctx));
}

/** Pinned slots (GEN-9), kept draft slots (GEN-11 'fix'), and the load and staffing they already bring (GEN-12). */
function collectStartingPoint({ snapshot, policy, options, targetIds }) {
  const isFix = options.strategy === 'fix';
  const keepPins = policy.isEnabled('GEN-9');
  const keepClean = isFix && policy.isEnabled('GEN-11');
  const useStf7 = policy.isEnabled('STF-7');
  const load = new Map();
  const subjectsByTeacher = new Map();
  const subjectsInClass = new Map();
  const seenCombined = new Set();
  const addLoad = (s, combinedId) => {
    const key = combinedId ? `${s.teacherId}|${combinedId}` : '';
    if (key && seenCombined.has(key)) return;
    if (key) seenCombined.add(key);
    add(load, String(s.teacherId), Number(s.span) || 1);
  };

  for (const s of snapshot.productionSlots || []) {
    if (!s || !s.teacherId) continue;
    addLoad(s, useStf7 && s.combinedGroupId);
    if (s.subjectId && !isActivity(s)) addToSet(subjectsByTeacher, String(s.teacherId), partKeyOf(s));
  }

  const starting = {};
  for (const cid of targetIds) {
    const cfg = snapshot.classConfigs[cid] || {};
    const draftGrid = Array.isArray(cfg.draftGrid) ? cfg.draftGrid : [];
    const slots = keepPins ? draftGrid.filter(s => s && isPinned(s)) : [];
    if (keepClean && draftGrid.length > 0) {
      const offending = findOffendingCells(snapshot, policy, targetIds, cid, cfg, draftGrid);
      slots.push(...draftGrid.filter(s => s && !isPinned(s) && !offending.has(`${s.day}:${Number(s.period)}`)));
    }

    const counts = new Map();
    const doubles = new Map();
    const teacherByPart = new Map();
    const setTeacher = (key, tid) => { if (tid && !teacherByPart.has(key)) teacherByPart.set(key, String(tid)); };
    for (const s of slots) {
      if (s.teacherId) addLoad(s, s.combinedGroupId);
      if (isActivity(s)) continue;
      const key = partKeyOf(s);
      add(counts, key, Number(s.span) || 1);
      if (key.endsWith(':theory') && s.kind === 'double' && Number(s.span) === 2) add(doubles, String(s.subjectId), 1);
      if (s.teacherId) {
        setTeacher(key, s.teacherId);
        addToSet(subjectsByTeacher, String(s.teacherId), key);
        addToSet(subjectsInClass, `${s.teacherId}|${cid}`, key);
      }
    }
    for (const lk of (cfg.staffLinks || snapshot.staffLinks || [])) {
      if (String(lk.classId) === cid) setTeacher(`${lk.subjectId}:${lk.part === 'lab' ? 'lab' : 'theory'}`, lk.teacherId);
    }
    if (isFix) for (const s of draftGrid) if (s && !isActivity(s)) setTeacher(partKeyOf(s), s.teacherId);
    starting[cid] = { slots: slots.map(s => ({ ...s, classId: cid })), counts, doubles, teacherByPart };
  }
  return { starting, startLoad: load, startSubjects: subjectsByTeacher, startClassSubjects: subjectsInClass };
}

/** Day:period cells of a draft that break an active hard rule, so 'fix' re-places only those. */
function findOffendingCells(snapshot, policy, targetIds, cid, cfg, draftGrid) {
  const siblings = targetIds.filter(o => o !== cid).flatMap(o => (snapshot.classConfigs[o]?.draftGrid || []));
  const { hardBlocks } = TTRules.evaluate('both', {
    classes: snapshot.classes || [],
    subjects: cfg.subjects || snapshot.subjects || [],
    halls: snapshot.halls || [],
    teachers: snapshot.teachers || [],
    teacherSeniority: snapshot.teacherSeniority || {},
    workloadPolicy: snapshot.workloadPolicy || {},
    staffLinks: snapshot.staffLinks || [],
    combinedGroups: snapshot.combinedGroups || [],
    slots: draftGrid,
    productionSlots: [...(snapshot.productionSlots || []), ...siblings],
    draftSlots: snapshot.draftSlots || [],
    classId: cid,
    enabledRules: snapshot.enabledRules || policy.rulebookRules || null
  });
  const cells = new Set();
  for (const hb of hardBlocks || []) {
    if (!policy.isEnabled(hb.id)) continue;
    if (hb.slot && hb.slot.day && hb.slot.period) cells.add(`${hb.slot.day}:${Number(hb.slot.period)}`);
    if (hb.id === 'PER-5' && hb.details && hb.details.day) {
      draftGrid.filter(s => !isPinned(s) && s.day === hb.details.day && isLabSlot(s))
        .sort((a, b) => Number(a.period) - Number(b.period))
        .slice(1)
        .forEach(s => cells.add(`${s.day}:${Number(s.period)}`));
    }
  }
  return cells;
}

/** Rooms one class may use, in the order to try them (HALL-3, HALL-5, HALL-6). */
function roomsForClass({ snapshot, policy, availableHalls, ownerByRoom }, cid, homeHallId, isLab, rng) {
  if (isLab) return shuffle(policy.isEnabled('HALL-3') ? availableHalls.filter(isLabHall) : availableHalls, rng);
  if (policy.isEnabled('HALL-6') && homeHallId) {
    // HALL-6: a class's theory is held only in its home hall. No fallback: when the home hall is
    // unavailable (or is not a classroom) there is no candidate room and the session goes to the unplaced list.
    const home = (snapshot.halls || []).find(h => String(h.id) === homeHallId);
    return home && availableHalls.includes(home) && !isLabHall(home) ? [home] : [];
  }
  const rooms = availableHalls.filter(h => !isLabHall(h));
  const home = homeHallId && rooms.find(h => String(h.id) === homeHallId);
  const others = rooms.filter(r => String(r.id) !== homeHallId && (ownerByRoom.get(String(r.id)) || cid) === cid);
  return [...(home ? [home] : []), ...shuffle(others, rng)];
}

/** Combined classes: a separate block or seminar hall first, then any room with enough seats (HALL-4), best fit first. */
function roomsForCombined({ policy, availableHalls }, strength, memberBuildings) {
  const checkSeats = policy.isEnabled('HALL-4') && strength > 0;
  const misfit = (r) => {
    const cap = typeof r.capacity === 'number' ? r.capacity : 9999;
    return cap >= strength ? cap - strength : 10000 + (strength - cap);
  };
  const rooms = availableHalls
    .filter(h => !isLabHall(h) && (!checkSeats || typeof h.capacity !== 'number' || strength <= h.capacity + COMBINED_ROOM_TOLERANCE))
    .sort((a, b) => misfit(a) - misfit(b));
  const isSeparate = (r) => isSeparateCombinedBlockHall(r, memberBuildings);
  return [...rooms.filter(isSeparate), ...rooms.filter(r => !isSeparate(r))];
}

/**
 * Resolves teachers for each (classId, subjectId, part) according to GEN-12, STF-1, STF-2, STF-3, STF-5, STF-11, STF-16
 * and returns the sessions still to place, hardest first.
 */
function buildTaskQueue(ctx, rng, useConstrainedOrder, avoidStrong) {
  const { snapshot, policy, options, teacherById, classById, hallById, targetIds, starting, prodLoad, limitsOf } = ctx;
  const on = (id) => policy.isEnabled(id);
  const keepStaff = !on('GEN-12') || (options.staffingMode || 'keep') === 'keep';
  const [stf2, stf3, stf5, stf6, stf11, stf16, stf17] = ['STF-2', 'STF-3', 'STF-5', 'STF-6', 'STF-11', 'STF-16', 'STF-17'].map(on);
  const load = new Map(ctx.startLoad);
  const subjectsByTeacher = copySets(ctx.startSubjects);
  const subjectsInClass = copySets(ctx.startClassSubjects);
  const strongPicks = [];
  const deptOf = (doc) => String(doc?.departmentId || doc?.deptId || '').trim();

  /** Periods the teacher can still take, counting the extra preparation a new subject brings (STF-16). */
  const headroom = (tid, partKey) => {
    const subjects = subjectsByTeacher.get(tid);
    const size = subjects ? subjects.size : 0;
    const prep = stf16 ? Math.max(0, size - 1) + (size >= 1 && !subjects.has(partKey) ? 1 : 0) : 0;
    return limitsOf(tid).allowedMax - (load.get(tid) || 0) - prep;
  };
  /** STF-2: at most two subject-parts per teacher in one class. */
  const fitsStf2 = (tid, cid, partKey) => {
    const held = subjectsInClass.get(`${tid}|${cid}`);
    return !stf2 || !held || held.size + (held.has(partKey) ? 0 : 1) <= 2;
  };

  const pickBestTeacher = (subj, part, cids, needed) => {
    const partKey = `${subj.id}:${part}`;
    const { counts, teacherByPart } = starting[cids[0]];
    const linkedTid = teacherByPart.get(partKey);
    const subjDeptId = deptOf(subj);
    if (cids.length === 1 && linkedTid !== undefined) {
      const linked = teacherById.get(linkedTid);
      if (counts.has(partKey) && linked) return linkedTid;
      if (keepStaff && linked && (!subjDeptId || deptOf(linked) === subjDeptId)
        && fitsStf2(linkedTid, cids[0], partKey) && (!stf5 || headroom(linkedTid, partKey) > 0)) return linkedTid;
    }

    const all = snapshot.teachers || [];
    const memberDepts = new Set(cids.map(id => String(classById.get(id)?.departmentId || snapshot.deptId || '')));
    const sameDept = all.filter(t => {
      const dept = deptOf(t);
      return subjDeptId ? dept === subjDeptId : (!dept || memberDepts.has(dept));
    });
    const strongKey = (tid) => `${cids.join('+')}|${partKey}|${tid}`;
    let best = null;
    for (const t of (subjDeptId || sameDept.length ? sameDept : all)) {
      const tid = idOf(t);
      const remaining = headroom(tid, partKey);
      if (stf5 && remaining <= 0) continue;
      if (cids.some(c => !fitsStf2(tid, c, partKey))) continue;

      let score = stf11 ? ((Number(snapshot.teacherSeniority?.[tid] || 0) / 1e6) * 2) : 0;
      if (stf3 && cids.some(c => String(t.isAdvisorOf || '') === c)) score += 40;
      // STF-17: a listed strong subject comes first, but only with room for every period and not after it failed
      const isStrong = stf17 && remaining >= needed && !(avoidStrong && avoidStrong.has(strongKey(tid)))
        && Array.isArray(t.strongSubjects) && t.strongSubjects.some(s => String((s && s._id) || s) === String(subj.id));
      if (isStrong) score += STRONG_SUBJECT_SCORE;
      if (stf6 && linkedTid === tid) score += 25;
      if (needed > 0 && remaining >= needed) score += 50;
      score += Math.max(0, remaining);
      score += rng() * 5;
      if (!best || score > best.score) best = { tid, score, isStrong };
    }
    if (!best) return null;
    if (best.isStrong) strongPicks.push({ key: strongKey(best.tid), teacherId: best.tid, subjectId: String(subj.id), part, classIds: cids });
    return best.tid;
  };

  const recordAllocation = (tid, cids, partKey, periods) => {
    add(load, tid, periods);
    addToSet(subjectsByTeacher, tid, partKey);
    for (const c of cids) addToSet(subjectsInClass, `${tid}|${c}`, partKey);
  };

  const tasks = [];
  const theory = { isLab: false, type: 'Theory' };
  const addTheoryTasks = (base, taskIdOf, periods, doubleCount, firstDouble, nextDouble, single, jitter) => {
    for (let i = 0; i < doubleCount; i++) {
      tasks.push({ ...base, ...theory, taskId: taskIdOf('double', i), kind: 'double', span: 2, difficulty: (i === 0 ? firstDouble : nextDouble) + rng() * 5 });
    }
    for (let i = 0; i < periods - doubleCount * 2; i++) {
      tasks.push({ ...base, ...theory, taskId: taskIdOf('single', i), kind: 'single', span: 1, difficulty: single + rng() * jitter });
    }
  };

  const combinedDone = new Set();
  for (const cg of snapshot.combinedGroups || []) {
    const sid = String(cg.subjectId || '');
    const members = [...new Set((cg.classIds || []).map(String))].filter(c => targetIds.includes(c));
    if (!sid || members.length < 2) continue;
    const configs = members.map(c => snapshot.classConfigs[c]);
    const memberSubjs = configs.map(cfg => (cfg?.subjects || []).find(s => String(s.id) === sid));
    if (memberSubjs.some(s => !s || s.type === 'Lab' || s.isBlend)) continue;
    if (members.some(c => (starting[c].counts.get(`${sid}:theory`) || 0) > 0)) continue;

    const subj = memberSubjs[0];
    const target = Number(subj.slotsTarget ?? subj.slotsMin ?? 4) || 4;
    const tid = pickBestTeacher(subj, 'theory', members, target);
    if (tid === null) continue;
    const strength = members.reduce((sum, c) => sum + (Number(classById.get(c)?.strength || classById.get(c)?.studentCount || 0) || 60), 0);
    const memberBuildings = new Set(members.map(c => hallById.get(homeHallIdOf(classById.get(c)))?.buildingId).filter(Boolean).map(String));
    const candidateRooms = roomsForCombined(ctx, strength, memberBuildings);
    if (!candidateRooms.length) continue;

    for (const c of members) combinedDone.add(`${c}:${sid}`);
    recordAllocation(tid, members, `${sid}:theory`, target);
    const daySets = configs.map(cfg => new Set(cfg?.workingDays || WEEKDAYS));
    const sharedDays = [...daySets[0]].filter(d => daySets.every(ds => ds.has(d)));
    addTheoryTasks({
      classId: members[0],
      combinedClassIds: members,
      memberBuildings,
      timingSetCode: configs[0]?.timingSetCode || 'SET_1',
      workingDays: sharedDays.length ? sharedDays : WEEKDAYS,
      maxPeriod: Math.min(...configs.map(cfg => cfg?.maxPeriod || 9)),
      subjectId: sid,
      ...subjectLabels(subj),
      part: 'single',
      teacherId: tid,
      teacherName: personName(teacherById.get(tid)),
      candidateRooms
    }, (kind, i) => `comb:${sid}:${kind}:${i}:${members.join('_')}`, target, on('PER-2') ? Math.min(2, Math.floor(target / 2)) : 0, 250, 240, 150, 5);
  }

  const unplaced = Object.fromEntries(targetIds.map(cid => [cid, []]));
  const fillCandidates = Object.fromEntries(targetIds.map(cid => [cid, []]));
  const parts = [];
  for (const cid of targetIds) {
    for (const subj of (snapshot.classConfigs[cid]?.subjects || [])) {
      const target = Number(subj.slotsTarget ?? subj.slotsMin ?? (subj.type === 'Lab' ? 3 : 4)) || (subj.type === 'Lab' ? 3 : 4);
      if (subj.type === 'Lab') {
        parts.push({ cid, subj, part: 'lab', target });
        continue;
      }
      const blendLab = subj.isBlend ? Number(subj.blendLabSlots || 3) : 0;
      const theoryTarget = subj.isBlend ? Number(subj.blendTheorySlots || Math.max(1, (Number(subj.slotsTarget) || 6) - blendLab)) : target;
      if (blendLab > 0) parts.push({ cid, subj, part: 'lab', target: blendLab });
      if ((!subj.isBlend || theoryTarget > 0) && !combinedDone.has(`${cid}:${subj.id}`)) parts.push({ cid, subj, part: 'theory', target: theoryTarget });
    }
  }
  // Allocate teachers & rooms for hardest 3-period Lab parts first so Theory headroom never starves Labs
  parts.sort((a, b) => (b.part === 'lab') - (a.part === 'lab'));

  for (const { cid, subj, part, target } of parts) {
    const cfg = snapshot.classConfigs[cid] || {};
    const isLab = part === 'lab';
    const partKey = `${subj.id}:${part}`;
    const needed = Math.max(0, target - (starting[cid].counts.get(partKey) || 0));
    const tid = pickBestTeacher(subj, part, [cid], needed);
    const candidateRooms = tid === null ? [] : roomsForClass(ctx, cid, homeHallIdOf(classById.get(cid)), isLab, rng);
    const labels = subjectLabels(subj);
    const base = {
      classId: cid,
      className: cfg.className || cid,
      timingSetCode: cfg.timingSetCode || classById.get(cid)?.timingSetCode || 'SET_1',
      workingDays: cfg.workingDays || WEEKDAYS,
      maxPeriod: cfg.maxPeriod || 9,
      subjectId: String(subj.id),
      ...labels,
      part: isLab ? 'lab' : (subj.isBlend ? 'theory' : 'single'),
      teacherId: tid,
      teacherName: tid === null ? '' : personName(teacherById.get(tid)),
      candidateRooms
    };

    if (!isLab && candidateRooms.length > 0) {
      fillCandidates[cid].push({
        ...base, ...theory, part, kind: 'single', span: 1,
        slotsMax: Math.max(Number(target) || 1, Number(subj.slotsMax ?? subj.slotsTarget ?? 6) || 6)
      });
    }
    if (needed === 0) continue;
    if (!candidateRooms.length) {
      unplaced[cid].push({
        classId: cid,
        className: base.className,
        subjectId: subj.id,
        ...labels,
        subjectName: subj.name || '',
        part,
        shortfall: needed,
        reason: tid === null
          ? 'GEN-7: No eligible teacher within workload/subject caps (STF-2/STF-5).'
          : (isLab ? 'GEN-7: No Available lab hall (HALL-3/HALL-5).' : 'GEN-7: Home hall is unavailable or not set as a classroom; theory has no fallback hall (HALL-5/HALL-6).')
      });
      continue;
    }

    recordAllocation(tid, [cid], partKey, needed);
    if (isLab) {
      for (let b = 0; b < Math.max(1, Math.floor(needed / 3)); b++) {
        tasks.push({ ...base, taskId: `${cid}:${subj.id}:lab:${b}`, kind: 'lab', isLab: true, type: 'Lab', span: 3, difficulty: 300 + rng() * 5 });
      }
      continue;
    }
    const allowsTwo = ['hard', 'important'].includes(String(subj.category || '').trim().toLowerCase());
    const doublesLeft = Math.max(0, (allowsTwo ? 2 : 1) - (starting[cid].doubles.get(String(subj.id)) || 0));
    addTheoryTasks(base, (kind, i) => `${cid}:${subj.id}:${kind}:${i}`, needed,
      on('PER-2') ? Math.min(doublesLeft, Math.floor(needed / 2)) : 0, 200, 192, 100, 10);
  }

  // Req #5: Constrained-first ordering across all selected classes (labs, shared faculty, tight rooms first)
  if (useConstrainedOrder) {
    const teacherTasks = new Map();
    const roomTasks = new Map();
    for (const t of tasks) {
      add(teacherTasks, t.teacherId, 1);
      for (const r of t.candidateRooms) add(roomTasks, idOf(r), 1);
    }
    for (const t of tasks) {
      const choices = t.candidateRooms.length;
      const sharedRoomPeak = Math.max(...t.candidateRooms.map(r => roomTasks.get(idOf(r))));
      const scarcity = choices <= 1 ? 6 : Math.max(0, 4 - choices) * 1.5;
      // Within-tier constrained-first ordering (labs, shared faculty, scarce rooms) without crossing tier boundary
      t.difficulty += Math.min(25,
        Math.min(12, (teacherTasks.get(t.teacherId) - 1) * 1.5 + (prodLoad.get(t.teacherId) || 0) * 0.4)
        + scarcity
        + Math.min(7, sharedRoomPeak * 0.35)
      );
    }
  }

  // Sort hardest / longest / most-constrained blocks first, randomized within tier by seed
  tasks.sort((a, b) => b.difficulty - a.difficulty);
  return { tasks, unplaced, fillCandidates, strongPicks };
}

/**
 * Returns `check(day, period, hall, rejects)` for one task: a preference score, or null when a rule refuses the cell.
 * Everything that does not depend on the hall is worked out once per cell, and teacher load once per checker,
 * so the grids must not change while a checker is in use.
 */
function createPlacementChecker(task, state, policy = state.policy) {
  const { snapshot, grids, classTimingById, teacherById, interval, rng } = state;
  const on = (id) => policy.isEnabled(id);
  const { span, timingSetCode: setCode, teacherId, isLab } = task;
  const isDouble = task.kind === 'double';
  const ownIds = classIdsOf(task);
  const rivalIds = Object.keys(grids).filter(cid => !ownIds.includes(cid));
  const [per5, per9, per16, stf4, stf5, stf8, stf14, hall2, tim2, sat5] =
    ['PER-5', 'PER-9', 'PER-16', 'STF-4', 'STF-5', 'STF-8', 'STF-14', 'HALL-2', 'TIM-2', 'SAT-5'].map(on);

  // Lab windows are PER-3/PER-4, double windows PER-1/PER-7
  const windowKind = (task.kind === 'lab' && (on('PER-3') || on('PER-4')) && 'lab') || (isDouble && (on('PER-1') || on('PER-7')) && 'double');
  const starts = [];
  for (let p = 1; p <= (task.maxPeriod || 9) - span + 1; p++) {
    if (!windowKind || TTTime.isAllowedBlock(setCode, windowKind, p, span)) starts.push(p);
  }

  let ownSlots = null;
  const teacherSlots = () => {
    if (ownSlots) return ownSlots;
    ownSlots = [];
    for (const cid of Object.keys(grids)) {
      for (const s of grids[cid]) if (s && String(s.teacherId || '') === teacherId) ownSlots.push(s);
    }
    for (const { slot } of state.prodByTeacher.get(teacherId) || []) ownSlots.push(slot);
    return ownSlots;
  };
  let loadStats = null;
  const teacherLoad = () => (loadStats = loadStats || weeklyLoadOf(teacherSlots(), snapshot, policy));

  let cell = null;
  const openCell = (day, period) => {
    const endP = period + span - 1;
    const clock = interval(setCode, period, span);
    const overlaps = (s, code) => (tim2
      ? TTTime.overlaps(clock, interval(code, s.period, spanOf(s)))
      : period <= endOf(s) && Number(s.period) <= endP);
    const clashDay = day !== 'Saturday' || sat5;
    const hitsProduction = (list) => (list || []).some(e => e.slot.day === day && e.slot.period && !ownIds.includes(e.cid) && overlaps(e.slot, e.setCode));

    const refusal = () => {
      if (!starts.includes(period)) return 'window';
      for (const cid of ownIds) {
        const today = grids[cid].filter(s => s.day === day);
        if (today.some(s => period <= endOf(s) && Number(s.period) <= endP)) return 'classBusy';
        if (isLab && per5 && today.some(isLabSlot)) return 'per5';
        if (isDouble && per16 && today.filter(s => s.kind === 'double').length >= 2) return 'per16';
        if (!isLab && per9 && today.some(s => !isLabSlot(s) && repeatsSubject(s, period, endP))) return 'per9';
      }
      if (teacherId && isTeacherOff(teacherById.get(teacherId), day, period, span, setCode, policy)) return 'stf18';
      if (clashDay && stf4 && teacherId && hitsProduction(state.prodByTeacher.get(teacherId))) return 'teacherBusy';
      return '';
    };
    cell = { day, period, endP, clock, overlaps, clashDay, hitsProduction, refusal: refusal(), rivals: null, teacherRefusal: null };
  };

  const repeatsSubject = (s, period, endP) => {
    if (task.subjectId) return String(s.subjectId) === task.subjectId;
    // Sessions without a subject only clash when one sits right next to a double
    return s.subjectId === '' || (!s.subjectId && (endP + 1 === Number(s.period) || endOf(s) + 1 === period)
      && (span >= 2 || spanOf(s) >= 2 || s.kind === 'double' || isDouble));
  };

  /** STF-4 / HALL-2 against the other classes being solved, in grid order. */
  const rivalRefusal = (hallId) => {
    if (!cell.rivals) {
      cell.rivals = [];
      for (const cid of rivalIds) {
        for (const s of grids[cid]) if (s && s.day === cell.day && cell.overlaps(s, classTimingById[cid] || setCode)) cell.rivals.push(s);
      }
    }
    for (const s of cell.rivals) {
      if (stf4 && teacherId && String(s.teacherId || '') === teacherId) return 'teacherBusy';
      if (hall2 && roomIdOf(s) === hallId) return 'hallBusy';
    }
    return '';
  };

  /** STF-5 weekly cap, STF-8 day and in-a-row caps, STF-14 free lunch window. */
  const teacherRefusal = () => {
    const { day, clock } = cell;
    if (!teacherId || (snapshot.saturdayMode === 'Mode 1' && day === 'Saturday')) return '';
    const limits = state.limitsOf(teacherId);
    if (stf5) {
      const { workload, subjects, prepLoad } = teacherLoad();
      const addedPrep = on('STF-16') && subjects.size >= 1 && !subjects.has(partKeyOf(task)) ? 1 : 0;
      if (workload + span + prepLoad + addedPrep > limits.allowedMax) return 'stf5';
    }
    if (!stf8 && !stf14) return '';
    const blocks = [{ startMin: clock.startMin, endMin: clock.endMin, span }];
    const seenCombined = new Set();
    for (const s of teacherSlots()) {
      if (s.day !== day || seenCombined.has(s.combinedGroupId)) continue;
      if (s.combinedGroupId) seenCombined.add(s.combinedGroupId);
      const { startMin, endMin } = interval(classTimingById[String(s.classId)] || setCode, s.period, spanOf(s));
      blocks.push({ startMin, endMin, span: spanOf(s) });
    }
    if (stf8) {
      if (blocks.reduce((sum, b) => sum + b.span, 0) > limits.perDay) return 'stf8';
      blocks.sort((a, b) => (a.startMin - b.startMin) || (a.endMin - b.endMin));
      let run = 0;
      let prevEnd = null;
      let isLoneLab = false;
      for (const b of blocks) {
        const joined = prevEnd !== null && b.startMin <= prevEnd;
        run = joined ? run + b.span : b.span;
        isLoneLab = !joined && b.span === 3;
        prevEnd = joined ? Math.max(prevEnd, b.endMin) : b.endMin;
        if (!isLoneLab && run > limits.inARow) return 'stf8';
      }
    }
    return stf14 && !TTTime.hasFreeLunchWindow(blocks) ? 'stf14' : '';
  };

  /** PER-17: how far the class already leans to morning labs (above zero) or afternoon labs (below zero). */
  let labLean = null;

  const check = (day, period, hall, rejects = null) => {
    if (!cell || cell.day !== day || cell.period !== period) openCell(day, period);
    let reason = cell.refusal;
    if (!reason && cell.clashDay) {
      const hallId = String(hall.id);
      if (hall2 && cell.hitsProduction(state.prodByRoom.get(hallId))) reason = 'hallBusy';
      else if (stf4 || hall2) reason = rivalRefusal(hallId);
    }
    if (!reason) {
      if (cell.teacherRefusal === null) cell.teacherRefusal = teacherRefusal();
      reason = cell.teacherRefusal;
    }
    if (reason) {
      if (rejects) rejects[reason] = (rejects[reason] || 0) + 1;
      return null;
    }

    // Soft score (prefer home hall, avoid ENV-10 softOccupancy, avoid P1/P9 piling, add rng diversity jitter)
    let score = 100 + rng() * 18;
    const { clock, endP } = cell;
    if (teacherId && on('ENV-10')) {
      for (const s of state.draftByTeacher.get(teacherId) || []) {
        if (s.day === day && TTTime.overlaps(clock, interval(classTimingById[String(s.classId)] || setCode, s.period, spanOf(s)))) score -= 25;
      }
    }
    if ((period === 1 || endP === 9) && on('STF-15')) score -= 4;
    // Combined classes mostly use a separate block / Hall / Seminar room (not always mandatory).
    if (task.memberBuildings && isSeparateCombinedBlockHall(hall, task.memberBuildings)) score += 35;

    // PER-17 (Preference): balance weekly labs ~50/50 before and after lunch; never blocks if clashes occur
    if (isLab && on('PER-17')) {
      const lunchAfter = getLunchAfterPeriod(setCode);
      const isMorning = endP <= lunchAfter;
      if (isMorning || period > lunchAfter) {
        if (labLean === null) labLean = ownIds.reduce((sum, cid) => sum + labLeanOf(grids[cid], classTimingById[cid] || setCode), 0);
        if (labLean !== 0) score += (labLean > 0) === isMorning ? -80 : 80;
        // Equal morning/afternoon so far: avoid SET_2's 4-morning-vs-1-afternoon window skew
        else if (((hashSeed(`${task.taskId}:${day}`) & 1) === 1) !== isMorning) score += 18;
      }
    }
    return score;
  };
  return { check, starts, teacherLoad };
}

/** A teacher's weekly periods, distinct subject-parts and STF-16 preparation load over the given slots. */
function weeklyLoadOf(slots, snapshot, policy) {
  const useStf7 = policy.isEnabled('STF-7');
  const useStf13 = policy.isEnabled('STF-13');
  const countSaturday = snapshot.saturdayMode === 'Mode 2' ? policy.isEnabled('SAT-8') : !policy.isEnabled('SAT-1');
  const subjects = new Set();
  const seen = new Set();
  let workload = 0;
  for (const s of slots) {
    if ((isActivity(s) && !useStf13) || (s.day === 'Saturday' && !countSaturday)) continue;
    if (!isActivity(s) && s.subjectId) subjects.add(partKeyOf(s));
    const session = (useStf7 && s.combinedGroupId) ? `cg:${s.combinedGroupId}` : `${s.classId}:${s.day}:${s.period}`;
    if (seen.has(session)) continue;
    seen.add(session);
    workload += spanOf(s);
  }
  return { workload, subjects, prepLoad: policy.isEnabled('STF-16') ? Math.max(0, subjects.size - 1) : 0 };
}

function slotFromPlacement(task, { day, period, hall }, cid, combined = null) {
  const label = String(task.subjectShortName || task.subjectCode || task.subjectName || '').trim();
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
    subject: label,
    subjectCode: label,
    subjectShortName: label,
    shortName: label,
    subjectName: task.subjectName || '',
    subjectId: task.subjectId,
    teacher: task.teacherName || '',
    teacherName: task.teacherName || '',
    teacherId: task.teacherId || '',
    hallId: hall.id,
    roomId: hall.id,
    room: hall.hallNo || hall.name || '',
    ...combined,
    pinned: false,
    isPinned: false
  };
}

function findBestPlacement(task, state, rejects = null) {
  const { check, starts } = createPlacementChecker(task, state);
  let best = null;
  for (const day of task.workingDays) {
    for (const period of shuffle(starts, state.rng)) {
      for (const hall of task.candidateRooms) {
        const score = check(day, period, hall, rejects);
        if (score === null) continue;
        if (!best || score > best.score) best = { day, period, hall, score };
        break;
      }
    }
  }
  return best;
}

/** Turns a placed slot back into a task so it can move somewhere else. */
function taskFromSlot(slot, state) {
  const cid = String(slot.classId);
  const cfg = state.snapshot.classConfigs[cid];
  const isLab = isLabSlot(slot);
  const roomKey = `${cid}|${isLab}`;
  if (!state.ejectRooms.has(roomKey)) {
    state.ejectRooms.set(roomKey, roomsForClass(state, cid, homeHallIdOf(state.classById.get(cid)), isLab, () => 0.5));
  }
  return {
    taskId: `eject_${cid}_${slot.subjectId}_${slot.day}_${slot.period}`,
    classId: cid,
    timingSetCode: cfg?.timingSetCode || 'SET_1',
    workingDays: cfg?.workingDays || WEEKDAYS,
    maxPeriod: cfg?.maxPeriod || 9,
    subjectId: String(slot.subjectId || ''),
    subjectCode: slot.subjectCode || slot.subject || '',
    subjectShortName: String(slot.subjectShortName || slot.shortName || slot.subjectCode || slot.subject || '').trim(),
    subjectName: slot.subjectName || '',
    part: slot.part || (isLab ? 'lab' : 'single'),
    kind: slot.kind || (isLab ? 'lab' : (Number(slot.span) === 2 ? 'double' : 'single')),
    isLab,
    type: slot.type || (isLab ? 'Lab' : 'Theory'),
    span: spanOf(slot),
    teacherId: String(slot.teacherId || ''),
    teacherName: slot.teacher || slot.teacherName || personName(state.teacherById.get(String(slot.teacherId || ''))),
    candidateRooms: state.ejectRooms.get(roomKey)
  };
}

function commitPlacement(task, pick, { grids }) {
  const members = task.combinedClassIds;
  if (!members) {
    grids[task.classId].push(slotFromPlacement(task, pick, task.classId));
    return;
  }
  const combinedGroupId = crypto.createHash('sha1').update(`cg_${task.subjectId}_${pick.day}_${pick.period}`).digest('hex').slice(0, 24);
  for (const cid of members) {
    grids[cid].push(slotFromPlacement(task, pick, cid, { combinedGroupId, combinedWith: members.filter(x => x !== cid) }));
  }
}

const REJECTION_REASONS = {
  teacherBusy: 'Teacher scheduled in another class at all remaining free periods (STF-4).',
  stf5: 'Teacher weekly/daily/in-row limit reached (STF-5/STF-8).',
  stf8: 'Teacher weekly/daily/in-row limit reached (STF-5/STF-8).',
  per5: 'One lab per day limit exhausted across working days (PER-5).',
  per9: 'Same theory subject already scheduled on remaining days (PER-9).',
  stf18: 'The remaining free periods are slots the HOD approved as unavailable for this teacher (STF-18).',
  stf14: 'No free lunch window left for assigned teacher (STF-14).'
};

function describeRejectionReason(rejects, task) {
  const [top] = Object.entries(rejects).filter(([k]) => k !== 'window' && k !== 'classBusy').sort((a, b) => b[1] - a[1])[0] || [];
  if (top === 'hallBusy') {
    return `GEN-7: Available ${task.isLab ? 'lab' : 'Theory'} room(s) exhausted across classes at matching periods (HALL-2 \u00B7 ${task.candidateRooms.length} candidate room(s)).`;
  }
  return `GEN-7: ${REJECTION_REASONS[top] || 'No valid non-conflicting period/room slot within constraints.'}`;
}

/**
 * Bounded ejection chain (depth <= 4): evicts one overlapping movable block in same class and re-places it elsewhere.
 */
function tryPlaceWithEjection(task, state, depth = 0, rejects = null) {
  const direct = findBestPlacement(task, state, rejects);
  if (direct) {
    commitPlacement(task, direct, state);
    return true;
  }
  if (depth >= EJECTION_MAX_DEPTH || task.combinedClassIds) return false;

  const grid = state.grids[task.classId];
  const movable = shuffle(grid.filter(s => !isPinned(s) && !s.combinedGroupId), state.rng);
  for (const blocker of movable.slice(0, 6)) {
    const idx = grid.indexOf(blocker);
    if (idx === -1) continue;
    grid.splice(idx, 1);
    const pick = findBestPlacement(task, state);
    if (pick) {
      const placed = slotFromPlacement(task, pick, task.classId);
      grid.push(placed);
      if (tryPlaceWithEjection(taskFromSlot(blocker, state), state, depth + 1)) return true;
      const placedIdx = grid.indexOf(placed);
      if (placedIdx !== -1) grid.splice(placedIdx, 1);
    }
    grid.splice(idx, 0, blocker);
  }
  return false;
}

/**
 * TIM-9 ("No Empty Weekday Slots"): fills remaining unscheduled Mon-Fri periods per class using
 * real curriculum theory candidates in 3 disciplined passes (within slotsMax -> +extra keeping PER-9 -> balanced fallback)
 * while strictly keeping STF-1, STF-2, STF-4, STF-5, STF-8, STF-14, HALL-2, HALL-5, HALL-6.
 */
function fillEmptyWeekdaySlots(state, fillCandidates) {
  const { snapshot, policy, grids, rng } = state;
  const withoutPer9 = { isEnabled: (id) => id !== 'PER-9' && policy.isEnabled(id) };
  const passes = [
    { relaxMax: false, rules: policy },
    { relaxMax: true, rules: policy },
    { relaxMax: true, rules: withoutPer9 }
  ];
  const isSaturday = (day) => String(day).toLowerCase() === 'saturday';

  for (const cid of shuffle(state.targetIds, rng)) {
    if (!fillCandidates[cid].length) continue;
    const cfg = snapshot.classConfigs[cid] || {};
    const maxPeriod = Math.max(1, Number(cfg.maxPeriod || 9) || 9);
    const grid = grids[cid];
    const occupied = new Set();
    const subjCount = new Map();
    for (const s of grid) {
      if (!s || !s.day) continue;
      for (let p = Number(s.period); p <= endOf(s); p++) occupied.add(`${s.day}:${p}`);
      if (!isSaturday(s.day) && s.subjectId && !isActivity(s)) add(subjCount, String(s.subjectId), spanOf(s));
    }
    let empty = [];
    for (const day of workingDaysOf(cfg).filter(d => !isSaturday(d))) {
      for (let period = 1; period <= maxPeriod; period++) if (!occupied.has(`${day}:${period}`)) empty.push({ day, period });
    }
    if (!empty.length) continue;

    // Preserve STF-1: if primary tasks assigned a different teacher for a subject part, sync candidate teacherId
    const candidates = fillCandidates[cid].map(c => {
      const existing = grid.find(s => !isLabSlot(s) && s.kind !== 'activity' && String(s.subjectId || '') === c.subjectId && s.teacherId);
      const tid = existing ? String(existing.teacherId) : c.teacherId;
      if (tid === c.teacherId) return c;
      return { ...c, teacherId: tid, teacherName: existing.teacherName || existing.teacher || personName(state.teacherById.get(tid)) || c.teacherName };
    });

    const fillCell = (cell, { relaxMax, rules }) => {
      const ordered = candidates
        .map(cand => ({ cand, count: subjCount.get(cand.subjectId) || 0, jitter: rng() }))
        .filter(o => relaxMax || o.count < o.cand.slotsMax)
        .sort((a, b) => ((a.count >= a.cand.slotsMax) - (b.count >= b.cand.slotsMax)) || (a.count - b.count) || (a.jitter - b.jitter));
      for (const { cand } of ordered) {
        const task = { ...cand, taskId: `tim9_${cid}_${cand.subjectId}_${cell.day}_${cell.period}` };
        const { check, teacherLoad } = createPlacementChecker(task, state, rules);
        const { workload, prepLoad } = teacherLoad();
        if (workload + prepLoad + 1 > state.limitsOf(cand.teacherId).allowedMax) continue;
        for (const hall of shuffle(cand.candidateRooms, rng)) {
          if (check(cell.day, cell.period, hall) === null) continue;
          const slot = slotFromPlacement(task, { ...cell, hall }, cid);
          if (relaxMax) slot.tim9Fill = true;
          grid.push(slot);
          add(subjCount, cand.subjectId, 1);
          return true;
        }
      }
      return false;
    };
    for (const pass of passes) {
      if (!empty.length) break;
      empty = shuffle(empty, rng).filter(cell => !fillCell(cell, pass));
    }
  }
}

/** Frees a room for `task` by moving the one other-class slot that holds it to a spare room at the same time. */
function placeByRoomSwap(task, state) {
  const { snapshot, policy, grids, classTimingById, classById, interval } = state;
  const spareRooms = state.availableHalls.filter(h => Boolean(h.isLab || isLabHall(h)) === Boolean(task.isLab));
  const wanted = new Set(task.candidateRooms.map(h => String(h.id)));
  const targetHalls = spareRooms.filter(h => wanted.has(String(h.id)));
  /** Slots in the grids that use `hallId` on `day` during `clock`. */
  const usersOf = (hallId, day, clock, fallbackSet, skipCid = null) => Object.entries(grids).filter(([cid]) => cid !== skipCid).flatMap(([cid, grid]) =>
    grid.filter(s => s && s.day === day && roomIdOf(s) === hallId
      && TTTime.overlaps(clock, interval(classTimingById[cid] || fallbackSet, s.period, spanOf(s)))).map(slot => ({ cid, slot })));

  for (const day of (task.workingDays || WEEKDAYS)) {
    for (let period = 1; period <= (task.maxPeriod || 9) - task.span + 1; period++) {
      const clock = interval(task.timingSetCode, period, task.span);
      for (const hall of targetHalls) {
        const hallId = String(hall.id);
        const users = usersOf(hallId, day, clock, task.timingSetCode, task.classId);
        if (users.length !== 1) continue;
        const [{ cid: otherCid, slot }] = users;
        if (isPinned(slot) || slot.combinedGroupId) continue;
        if (String(classById.get(otherCid)?.roomId || '') === hallId) continue;

        const otherSet = classTimingById[otherCid] || task.timingSetCode;
        const slotClock = interval(otherSet, slot.period, spanOf(slot));
        const spare = spareRooms.find(h => {
          const id = String(h.id);
          return id !== hallId && (state.ownerByRoom.get(id) || otherCid) === otherCid && !usersOf(id, day, slotClock, otherSet).length;
        });
        if (!spare) continue;

        const before = { hallId: slot.hallId, roomId: slot.roomId, room: slot.room };
        Object.assign(slot, { hallId: spare.id, roomId: spare.id, room: spare.hallNo || spare.name || '' });
        if (createPlacementChecker(task, state).check(day, period, hall) !== null) {
          commitPlacement(task, { day, period, hall }, state);
          return true;
        }
        Object.assign(slot, before);
      }
    }
  }
  return false;
}

/**
 * Single deterministic placement attempt + certify check + targeted violation repair loop.
 */
function runSingleAttempt(snapshot, options, policy, seedInt, ctx = createContext(snapshot, policy, options)) {
  const rng = createRng(seedInt);
  const useConstrainedOrder = Number(options.iter || 0) % 2 === 0 || (snapshot.productionSlots || []).length > 0;
  const { tasks, unplaced, fillCandidates, strongPicks } = buildTaskQueue(ctx, rng, useConstrainedOrder, options.avoidStrong || null);
  const grids = Object.fromEntries(ctx.targetIds.map(cid => [cid, ctx.starting[cid].slots.map(s => ({ ...s }))]));
  const state = { ...ctx, grids, rng };

  const per13Warnings = {};
  const deferred = [];
  const tryPlace = (task) => {
    const rejects = {};
    const placed = tryPlaceWithEjection(task, state, 0, rejects);
    return { task, rejects, placed };
  };

  // Place phase with reassign / swap / ejection chain <= 4 (+ PER-13 double->singles fallback)
  for (const task of tasks) {
    const result = tryPlace(task);
    if (result.placed) continue;
    if (task.kind !== 'double' || !policy.isEnabled('PER-13')) {
      deferred.push(result);
      continue;
    }
    const failed = [0, 1].map(i => tryPlace({ ...task, taskId: `${task.taskId}:per13:${i}`, kind: 'single', span: 1 })).filter(r => !r.placed);
    deferred.push(...failed);
    if (failed.length === 2) continue;
    for (const cid of classIdsOf(task)) {
      (per13Warnings[cid] = per13Warnings[cid] || []).push({
        id: 'PER-13',
        level: 'Warning',
        when: 'both',
        message: `Placed ${task.subjectCode || task.subjectName} as singles (no adjacent 2-period double window remained · Rule PER-13).`,
        details: { classId: cid, subjectId: task.subjectId }
      });
    }
  }

  // Cross-class room-swap recovery pass for unplaced single/double tasks blocked by room contention
  for (const { task, rejects } of deferred) {
    if (tryPlaceWithEjection(task, state, 0, rejects) || (!task.combinedClassIds && placeByRoomSwap(task, state))) continue;
    const reason = describeRejectionReason(rejects, task);
    for (const cid of classIdsOf(task)) {
      unplaced[cid].push({
        classId: cid,
        className: snapshot.classConfigs[cid]?.className || cid,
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

  // Check rules phase -> targeted repair loop if any hard violations surfaced
  for (const [cid, { hardBlocks }] of Object.entries(certifyAll(snapshot, grids, policy).perClass)) {
    const grid = grids[cid];
    for (const { slot } of hardBlocks.slice(0, 4)) {
      if (!slot || !slot.day || !slot.period) continue;
      const idx = grid.findIndex(s => !isPinned(s) && s.day === slot.day && Number(s.period) === Number(slot.period));
      if (idx === -1) continue;
      const [evicted] = grid.splice(idx, 1);
      if (!tryPlaceWithEjection(taskFromSlot(evicted, state), state)) grid.splice(idx, 0, evicted); // Restore if no better move found
    }
  }

  // TIM-9: Fill leftover empty weekday periods using real curriculum subjects cleanly (with optional stop-at-max cap)
  if (policy.isEnabled('TIM-9')) fillEmptyWeekdaySlots(state, fillCandidates);

  // Post-AutoGen audit & automatic repair (nearby/gap-1 same-subject singles, <= 2 doubles/day, P1 staff/subject repeat)
  const postAudit = runPostAutogenAuditAndFix(snapshot, grids, policy, state);
  const cert = state.cert || certifyAll(snapshot, grids, policy);
  for (const [cid, list] of Object.entries(per13Warnings)) {
    cert.perClass[cid].warnings = [...cert.perClass[cid].warnings, ...list];
    cert.totalWarnings += list.length;
  }

  return {
    grids,
    evaluations: cert.perClass,
    hardViolationCount: cert.totalHard,
    postAuditIssues: postAudit.issueCount,
    postAuditSummary: postAudit,
    unplacedCount: Object.values(unplaced).reduce((sum, list) => sum + list.length, 0),
    unplacedByClass: unplaced,
    // Rule GEN-3: rank valid drafts higher when more Preference rules are satisfied
    prefScore: Math.max(0, 100 - (cert.totalWarnings * 3) - (cert.totalPreferences * 2)),
    failedStrongPicks: findFailedStrongPicks(strongPicks, unplaced, cert)
  };
}

/** STF-17 fallback: strong-subject choices that left periods unplaced or whose teacher has a hard finding. */
function findFailedStrongPicks(strongPicks, unplaced, cert) {
  return strongPicks.filter(pick => pick.classIds.some(cid =>
    unplaced[cid].some(u => String(u.subjectId) === pick.subjectId && (u.part === 'lab') === (pick.part === 'lab'))
    || cert.perClass[cid].hardBlocks.some(f =>
      String((f.details && f.details.teacherId) || (f.slot && f.slot.teacherId) || '') === pick.teacherId)
  )).map(pick => pick.key);
}

function countPeriods(cand) {
  const total = (lists, periodsOf) => Object.values(lists || {}).reduce((sum, list) => sum + (list || []).reduce((n, x) => n + periodsOf(x), 0), 0);
  const placedTotal = total(cand?.grids, spanOf);
  const unplacedTotal = total(cand?.unplacedByClass, u => spanOf({ span: u.shortfall }));
  return { placedTotal, unplacedTotal, targetTotal: placedTotal + unplacedTotal };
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
  if (Array.isArray(snapshot.timingSets) && snapshot.timingSets.length) TTTime.applyTimingSets(snapshot.timingSets);
  const policy = buildConditionPolicy(conditions, snapshot.enabledRules || input.enabledRules || null);
  const useGen4 = policy.isEnabled('GEN-4');
  const avoidStrong = new Set();
  const options = { strategy, staffingMode, avoidStrong };
  const ctx = createContext(snapshot, policy, options);
  const { targetIds } = ctx;

  let candidates = [];
  let stoppedEarly = false;
  let attempts = 0;
  let bestIteration = 0;
  let bestTuple = null;
  let bestUnplacedPeriods = 0;

  for (let iter = 0; iter < maxRestarts; iter++) {
    if (typeof shouldStop === 'function' && shouldStop()) {
      stoppedEarly = true;
      break;
    }
    if (iter > 0 && timeBudgetMs > 0 && (Date.now() - startMs) >= timeBudgetMs) break;

    attempts++;
    const cand = runSingleAttempt(snapshot, { ...options, iter }, policy, hashSeed(`${seed}:${iter}`), ctx);
    for (const key of cand.failedStrongPicks) avoidStrong.add(key);
    candidates.push(cand);
    const { placedTotal, unplacedTotal, targetTotal } = countPeriods(cand);
    const tuple = [cand.hardViolationCount, cand.postAuditIssues, unplacedTotal, -cand.prefScore];
    const firstDiff = bestTuple ? tuple.findIndex((v, i) => v !== bestTuple[i]) : 0;
    if (!bestTuple || (firstDiff !== -1 && tuple[firstDiff] < bestTuple[firstDiff])) {
      bestTuple = tuple;
      bestIteration = attempts;
      bestUnplacedPeriods = unplacedTotal;
    }
    if (candidates.length > MAX_CANDIDATE_POOL) candidates = retainTopCandidates(candidates, targetIds);

    if (typeof onProgress === 'function') {
      onProgress({
        iteration: attempts,
        maxAttempts: maxRestarts,
        bestIteration,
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
    const [first, ...others] = candidates.filter(c => c.hardViolationCount === 0 && c.unplacedCount === 0 && c.postAuditIssues === 0);
    if (first && (!useGen4 || others.some(sec =>
      targetIds.every(cid => computeGridDiversityPct(first.grids[cid], sec.grids[cid]) >= minDiversityPct)))) break;
  }

  const baseGrids = Object.fromEntries(targetIds.map(cid => [cid, snapshot.classConfigs?.[cid]?.draftGrid || []]));
  const classResults = pickTwoOptionsPerClass(candidates, targetIds, minDiversityPct, baseGrids).map(({ classId, options: picked }) => {
    const cfg = snapshot.classConfigs?.[classId] || {};
    return {
      classId,
      className: cfg.className || classId,
      batch: cfg.batch || snapshot.batch || '',
      chosenOption: null,
      seed: String(seed),
      options: useGen4 ? picked : picked.slice(0, 1)
    };
  });

  const best = [...candidates].sort(byQuality)[0];
  const { placedTotal, targetTotal } = countPeriods(best);
  return {
    attempts,
    maxAttempts: maxRestarts,
    bestIteration: bestIteration || attempts,
    bestUnplacedPeriods,
    elapsedMs: Date.now() - startMs,
    stoppedEarly,
    bestScore: best ? best.prefScore : 0,
    hardViolationCount: best ? best.hardViolationCount : 0,
    unplacedCount: best ? best.unplacedCount : 0,
    totalPlaced: placedTotal,
    totalTarget: targetTotal,
    classResults
  };
}

module.exports = {
  hashSeed,
  createRng,
  solve,
  runSingleAttempt
};
