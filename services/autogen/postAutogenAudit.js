/**
 * services/autogen/postAutogenAudit.js
 * Post-AutoGen verification & automatic repair pass:
 * 1. Detects two separate nearby/adjacent same-subject Theory slots (Img 1 & Img 2) and resolves
 *    them by cross-day swapping or merging into a continuous 2-period double (<= 2 doubles/day).
 * 2. Enforces <= 2 doubles per working day; flags `needsRerun` if exceeded or unresolvable.
 * 3. Eliminates repeated starting period (Period 1) teacher/subject across days (Img 3) via swap.
 */
'use strict';

const TTTime = require('../../public/js/shared/ttTime.shared');
const { certifyAll } = require('./certify');
const {
  byId, spanOf, endOf, isLabSlot, isActivity, workingDaysOf, classTimingMap, createIntervalCache, isTeacherOff, pushTo
} = require('./slotKit');

const isTheory = (slot) => !(isLabSlot(slot) || slot.type === 'Lab' || isActivity(slot));
const isSingleTheory = (slot) => isTheory(slot) && spanOf(slot) === 1;
const isCombinedSlot = (slot) => Boolean(slot.combinedGroupId || (Array.isArray(slot.combinedWith) && slot.combinedWith.length > 0));
const isMovableSingle = (slot) => !slot.pinned && isSingleTheory(slot) && !isCombinedSlot(slot);
const isDouble = (slot) => isTheory(slot) && (slot.kind === 'double' || spanOf(slot) === 2);

const nameKey = (name) => `name:${String(name).trim().toLowerCase()}`;
const subjectKey = (s) => String(s.subjectId || s.subjectCode || s.subjectName || s.subject || '').trim();
function teacherKey(s) {
  if (s.teacherId) return `id:${s.teacherId}`;
  return s.teacherName || s.teacher ? nameKey(s.teacherName || s.teacher) : '';
}
function hallKey(s) {
  if (s.hallId || s.roomId) return `id:${s.hallId || s.roomId}`;
  return s.room || s.hallNo ? nameKey(s.room || s.hallNo) : '';
}

function countDoublesOnDay(classGrid, day) {
  return (classGrid || []).filter(s => s && s.day === day && isDouble(s)).length;
}

/**
 * Finds all same-subject Theory single pairs on `day` that are adjacent (gap = 0, dist = 1)
 * or separated by 1 period (gap = 1, dist = 2).
 */
function findNearbySameSubjectPairs(classGrid, day) {
  const singles = (classGrid || []).filter(s => s && s.day === day && isSingleTheory(s)).sort((a, b) => Number(a.period) - Number(b.period));
  const pairs = [];
  singles.forEach((s1, i) => {
    const subj = subjectKey(s1);
    const distTo = (s) => Number(s.period) - Number(s1.period);
    const s2 = subj && singles.slice(i + 1).find(s => subjectKey(s) === subj && (distTo(s) === 1 || distTo(s) === 2));
    if (s2) pairs.push({ s1, s2, dist: distTo(s2) });
  });
  return pairs;
}

/** True when `subj` already has a Theory slot on `day` (other than `except`), optionally only within 2 periods of `period`. */
function hasSubjectOnDay(grid, day, subj, except, period = null) {
  return grid.some(s => s.day === day && !except.includes(s) && isTheory(s) && subjectKey(s) === subj
    && (period === null || (period >= Number(s.period) - 2 && period <= endOf(s) + 2)));
}

function swapPlaces(a, b) {
  const { day, period } = a;
  Object.assign(a, { day: b.day, period: Number(b.period) });
  Object.assign(b, { day, period: Number(period) });
}

/** Turns `keep` into the double that replaces both singles and drops the other one. */
function mergeIntoDouble(grid, keep, drop) {
  Object.assign(keep, { span: 2, duration: 2, kind: 'double', part: keep.part || 'theory', postAutogenMergedDouble: true });
  if (drop.tim9Fill) keep.tim9Fill = true;
  grid.splice(grid.indexOf(drop), 1);
}

/** The repairs, sharing one set of lookups and the latest rule check of the grids. */
function createRepairer(snapshot, grids, policy, state) {
  const timing = state ? state.classTimingById : classTimingMap(snapshot);
  const interval = state ? state.interval : createIntervalCache();
  const teacherById = state ? state.teacherById : byId(snapshot.teachers);
  const workloadPolicy = snapshot.workloadPolicy || {};
  const productionByDay = new Map();
  for (const s of snapshot.productionSlots || []) {
    if (s) pushTo(productionByDay, s.day, { slot: s, cid: String(s.classId || ''), teacher: teacherKey(s), hall: hallKey(s) });
  }
  let cert = null;

  const limitsOf = (tKey) => {
    const teacher = tKey.startsWith('id:') ? teacherById.get(tKey.slice(3)) : null;
    const desig = String(teacher?.designation || 'Assistant Professor').trim();
    const p = workloadPolicy[desig] || workloadPolicy[desig.toLowerCase()] || {};
    return { perDay: Number(p.perDay || p.maxPerDay || 6), inARow: Number(p.inARow || p.maxInRow || 3) };
  };

  /**
   * Checks if moving `slot` to (day, period, span) is free of clock overlaps (its own class apart from `moving`,
   * other classes, Production) and respects the teacher's in-a-row cap and, on another day, the daily cap.
   */
  const canPlace = (cid, slot, day, period, span, moving) => {
    const endP = period + span - 1;
    if (grids[cid].some(s => s.day === day && !moving.includes(s) && period <= endOf(s) && Number(s.period) <= endP)) return false;
    const setCode = timing[cid] || 'SET_1';
    if (state && isTeacherOff(teacherById.get(String(slot.teacherId || '')), day, period, span, setCode, state.policy)) return false;

    const tKey = teacherKey(slot);
    const hKey = hallKey(slot);
    const clock = interval(setCode, period, span);
    const teacherToday = grids[cid].filter(s => tKey && s.day === day && !moving.includes(s) && teacherKey(s) === tKey);
    const isBusyWith = (s, code, teacher, hall) => {
      const sameTeacher = tKey && teacher === tKey;
      if (sameTeacher) teacherToday.push(s);
      return (sameTeacher || (hKey && hall === hKey)) && TTTime.overlaps(clock, interval(code || setCode, s.period, spanOf(s)));
    };
    for (const e of productionByDay.get(day) || []) {
      if (e.cid !== cid && isBusyWith(e.slot, timing[e.cid], e.teacher, e.hall)) return false;
    }
    for (const otherCid of Object.keys(grids)) {
      if (otherCid === cid) continue;
      for (const s of grids[otherCid]) {
        if (s && s.day === day && isBusyWith(s, timing[String(s.classId || '')], teacherKey(s), hallKey(s))) return false;
      }
    }
    if (!tKey) return true;

    const limits = limitsOf(tKey);
    if (day !== slot.day && teacherToday.reduce((sum, s) => sum + spanOf(s), 0) + span > limits.perDay) return false;
    const taught = new Set();
    for (const s of [...teacherToday, { period, span }]) for (let p = Number(s.period); p <= endOf(s); p++) taught.add(p);
    let streak = 0;
    for (let p = 1; p <= 12; p++) {
      streak = taught.has(p) ? streak + 1 : 0;
      if (streak > limits.inARow) return false;
    }
    return true;
  };

  /**
   * Swaps two slots when both fit and the hard-rule count stays within the limit: the current count, or
   * the count when `budget` was first used.
   */
  const trySwap = (cid, a, b, budget = {}) => {
    const moving = [a, b];
    if (!canPlace(cid, a, b.day, Number(b.period), 1, moving) || !canPlace(cid, b, a.day, Number(a.period), 1, moving)) return false;
    if (!policy) {
      swapPlaces(a, b);
      return true;
    }
    cert = cert || certifyAll(snapshot, grids, policy);
    budget.limit = budget.limit ?? cert.totalHard;
    swapPlaces(a, b);
    const after = certifyAll(snapshot, grids, policy);
    if (after.totalHard > budget.limit) {
      swapPlaces(a, b);
      return false;
    }
    cert = after;
    return true;
  };

  /** Moves `target` to another day by swapping it with a single of a different subject. */
  const trySwapAcrossDays = (cid, days, target, partner) => {
    if (!isMovableSingle(target)) return false;
    const grid = grids[cid];
    const tSubj = subjectKey(target);
    const firstPeriods = grid.filter(s => Number(s.period) === 1);
    const repeatsFirst = (s) => firstPeriods.some(f => (teacherKey(s) && teacherKey(f) === teacherKey(s)) || (subjectKey(s) && subjectKey(f) === subjectKey(s)));
    for (const day of days) {
      if (day === target.day || hasSubjectOnDay(grid, day, tSubj, [])) continue;
      for (const cand of grid.filter(s => s.day === day && isMovableSingle(s) && subjectKey(s) !== tSubj)) {
        // Do not introduce a new P1 repeat when swapping into or out of P1
        if (Number(cand.period) === 1 && repeatsFirst(target)) continue;
        if (Number(target.period) === 1 && repeatsFirst(cand)) continue;
        if (hasSubjectOnDay(grid, target.day, subjectKey(cand), [target, partner])) continue;
        if (trySwap(cid, target, cand)) return true;
      }
    }
    return false;
  };

  /** Merges two nearby singles into one double: 'ok', 'full' (already 2 doubles that day) or ''. */
  const tryMerge = (cid, s1, s2, dist) => {
    if (!isMovableSingle(s1) || !isMovableSingle(s2)) return '';
    const grid = grids[cid];
    const { day } = s1;
    if (countDoublesOnDay(grid, day) >= 2) return 'full';
    // Require compatible teacher (same teacher or unstaffed)
    if (teacherKey(s1) && teacherKey(s2) && teacherKey(s1) !== teacherKey(s2)) return '';

    const p1 = Number(s1.period);
    const p2 = Number(s2.period);
    if (dist === 1) {
      if (!canPlace(cid, s1, day, p1, 2, [s1, s2])) return '';
      mergeIntoDouble(grid, s1, s2);
    } else {
      const mid = grid.find(s => s.day === day && Number(s.period) <= p1 + 1 && endOf(s) >= p1 + 1);
      if (!mid || !isMovableSingle(mid)) return '';
      const moving = [s1, s2, mid];
      if (canPlace(cid, s1, day, p1, 2, moving) && canPlace(cid, mid, day, p2, 1, moving)) {
        mid.period = p2;
        mergeIntoDouble(grid, s1, s2);
      } else if (canPlace(cid, mid, day, p1, 1, moving) && canPlace(cid, s2, day, p1 + 1, 2, moving)) {
        mid.period = p1;
        s2.period = p1 + 1;
        mergeIntoDouble(grid, s2, s1);
      } else return '';
    }
    cert = null;
    return 'ok';
  };

  const fixNearbySameSubject = (cid, days) => {
    const res = { swaps: 0, merges: 0, unresolved: 0, maxDoublesExceeded: false };
    const swap = ({ s1, s2 }) => {
      const done = trySwapAcrossDays(cid, days, s2, s1) || trySwapAcrossDays(cid, days, s1, s2);
      if (done) res.swaps++;
      return done;
    };
    const merge = ({ s1, s2, dist }) => {
      const outcome = tryMerge(cid, s1, s2, dist);
      if (outcome === 'full') res.maxDoublesExceeded = true;
      if (outcome === 'ok') res.merges++;
      return outcome === 'ok';
    };
    for (const day of days) {
      // Img 2 (P7, P8(other), P9): merge into a continuous double first; Img 1 (adjacent singles): cross-day swap first
      for (let guard = 0; guard < 8; guard++) {
        if (!findNearbySameSubjectPairs(grids[cid], day).some(pair => (pair.dist === 2 ? merge(pair) || swap(pair) : swap(pair) || merge(pair)))) break;
      }
      res.unresolved += findNearbySameSubjectPairs(grids[cid], day).length;
      if (countDoublesOnDay(grids[cid], day) > 2) res.maxDoublesExceeded = true;
    }
    return res;
  };

  const fixRepeatedP1 = (cid, days) => {
    const grid = grids[cid];
    const seen = new Set();
    const budget = {};
    const keysOf = (s) => [teacherKey(s) && `t:${teacherKey(s)}`, subjectKey(s) && `s:${subjectKey(s)}`].filter(Boolean);
    const isSeen = (s) => keysOf(s).some(k => seen.has(k));
    const markSeen = (s) => keysOf(s).forEach(k => seen.add(k));
    const res = { swaps: 0, unresolved: 0 };

    for (const day of days) {
      const first = grid.find(s => s.day === day && Number(s.period) === 1);
      if (!first) continue;
      let opener = first;
      if (isSeen(first)) {
        const subj = subjectKey(first);
        const fits = (cand) => {
          if (isSeen(cand)) return false;
          const cSubj = subjectKey(cand);
          const moving = [first, cand];
          if (cSubj && hasSubjectOnDay(grid, day, cSubj, moving, 1)) return false;
          if (subj && hasSubjectOnDay(grid, cand.day, subj, moving, Number(cand.period))) return false;
          if (cand.day !== day && (hasSubjectOnDay(grid, day, cSubj, [first]) || hasSubjectOnDay(grid, cand.day, subj, [cand]))) return false;
          return trySwap(cid, first, cand, budget);
        };
        const later = (d) => grid.filter(s => s.day === d && Number(s.period) >= 2 && isMovableSingle(s));
        // Prefer a same-day swap with P2..Pn (preserves weekly & daily subject quotas 100%), then another day
        const swapped = isMovableSingle(first) && (later(day).sort((a, b) => Number(a.period) - Number(b.period)).find(fits)
          || days.filter(d => d !== day).reduce((hit, d) => hit || later(d).find(fits), null));
        if (swapped) {
          opener = swapped;
          res.swaps++;
        } else res.unresolved++;
      }
      markSeen(opener);
    }
    return res;
  };

  return { fixNearbySameSubject, fixRepeatedP1, latestCert: () => cert };
}

/**
 * Runs all 3 post-AutoGen checks and repairs across every target class grid:
 * 1. Nearby / adjacent same-subject singles -> swap or merge to double
 * 2. Gap-1 same-subject singles (e.g. P7 & P9) -> merge to continuous double if <= 2 doubles/day
 * 3. Repeated Period 1 starting teacher/subject -> swap to diversify morning openings
 *
 * Returns `{ passed, needsRerun, issueCount, details }`. With a solver `state`, `state.cert` is left holding
 * the rule check of the finished grids when one is already known (null otherwise).
 */
function runPostAutogenAuditAndFix(snapshot, gridsByClass, policy = null, state = null) {
  const targetIds = (snapshot.targetClassIds || Object.keys(gridsByClass || {})).map(String);
  const repair = createRepairer(snapshot, gridsByClass, policy, state);
  const runNearby = !policy || policy.isEnabled('PER-9');
  const runP1 = !policy || policy.isEnabled('STF-15');
  const total = { swaps: 0, merges: 0, nearby: 0, p1: 0, tooManyDoubles: false };
  const perClass = {};

  for (const cid of targetIds) {
    const days = workingDaysOf(snapshot.classConfigs && snapshot.classConfigs[cid]);
    const hasGrid = Boolean(gridsByClass[cid]);
    const nearby = runNearby && hasGrid ? repair.fixNearbySameSubject(cid, days) : { swaps: 0, merges: 0, unresolved: 0, maxDoublesExceeded: false };
    const p1 = runP1 && hasGrid ? repair.fixRepeatedP1(cid, days) : { swaps: 0, unresolved: 0 };
    total.swaps += nearby.swaps + p1.swaps;
    total.merges += nearby.merges;
    total.nearby += nearby.unresolved;
    total.p1 += p1.unresolved;
    total.tooManyDoubles = total.tooManyDoubles || nearby.maxDoublesExceeded;
    perClass[cid] = {
      nearbySwaps: nearby.swaps,
      nearbyMerges: nearby.merges,
      unresolvedNearby: nearby.unresolved,
      maxDoublesExceeded: nearby.maxDoublesExceeded,
      p1Swaps: p1.swaps,
      unresolvedP1: p1.unresolved
    };
  }
  if (state) state.cert = repair.latestCert();

  const issueCount = total.nearby + total.p1 + (total.tooManyDoubles ? 1 : 0);
  return {
    passed: issueCount === 0,
    needsRerun: total.tooManyDoubles || total.nearby > 0,
    issueCount,
    totalSwaps: total.swaps,
    totalMerges: total.merges,
    totalUnresolvedNearby: total.nearby,
    totalUnresolvedP1: total.p1,
    perClass
  };
}

module.exports = {
  runPostAutogenAuditAndFix,
  findNearbySameSubjectPairs,
  countDoublesOnDay
};
