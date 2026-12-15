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

function slotPeriodEnd(slot) {
  return Number(slot.period) + Math.max(1, Number(slot.span || 1) || 1) - 1;
}

function slotInterval(timingSetCode, day, period, span) {
  return TTTime.getSlotInterval(
    { day, period: Number(period), span: Math.max(1, Number(span || 1) || 1) },
    timingSetCode
  );
}

function intervalsOverlap(a, b) {
  return Boolean(a && b && TTTime.overlaps(a, b));
}

function isLabOrActivity(slot) {
  if (!slot) return true;
  return Boolean(slot.isLab || slot.kind === 'lab' || slot.type === 'Lab' || slot.kind === 'activity' || slot.activityId);
}

function isCombinedSlot(slot) {
  if (!slot) return false;
  return Boolean(slot.combinedGroupId || (Array.isArray(slot.combinedWith) && slot.combinedWith.length > 0));
}

function isMovableSingle(slot) {
  if (!slot) return false;
  if (slot.pinned) return false;
  if (isLabOrActivity(slot)) return false;
  if (isCombinedSlot(slot)) return false;
  return Math.max(1, Number(slot.span || 1) || 1) === 1;
}

function isDoubleSlot(slot) {
  if (!slot || isLabOrActivity(slot)) return false;
  return slot.kind === 'double' || Math.max(1, Number(slot.span || 1) || 1) === 2;
}

function countDoublesOnDay(classGrid, day) {
  return (classGrid || []).filter(s => s && s.day === day && isDoubleSlot(s)).length;
}

function subjectKey(slot) {
  return String((slot && (slot.subjectId || slot.subjectCode || slot.subjectName || slot.subject)) || '').trim();
}

function teacherKey(slot) {
  if (!slot) return '';
  if (slot.teacherId) return `id:${String(slot.teacherId)}`;
  if (slot.teacherName || slot.teacher) return `name:${String(slot.teacherName || slot.teacher).trim().toLowerCase()}`;
  return '';
}

function hallKey(slot) {
  if (!slot) return '';
  if (slot.hallId || slot.roomId) return `id:${String(slot.hallId || slot.roomId)}`;
  if (slot.room || slot.hallNo) return `name:${String(slot.room || slot.hallNo).trim().toLowerCase()}`;
  return '';
}

function resolveClassTimingMap(snapshot, state) {
  if (state && state.classTimingById) return state.classTimingById;
  const map = {};
  for (const c of (snapshot.classes || [])) {
    map[String(c.id || c._id)] = c.timingSetCode || 'SET_1';
  }
  for (const cid of Object.keys(snapshot.classConfigs || {})) {
    map[cid] = snapshot.classConfigs[cid].timingSetCode || map[cid] || 'SET_1';
  }
  return map;
}

function resolveTeacherLimits(tKey, snapshot, state) {
  let tDoc = null;
  if (tKey && tKey.startsWith('id:')) {
    const tid = tKey.slice(3);
    tDoc = (state && state.teacherById && state.teacherById.get(tid))
      || (snapshot.teachers || []).find(t => String(t.id || t._id) === tid)
      || null;
  }
  const desig = String(tDoc?.designation || 'Assistant Professor').trim();
  const wp = snapshot.workloadPolicy || {};
  const p = wp[desig] || wp[desig.toLowerCase()] || {};
  return {
    perDay: Number(p.perDay || p.maxPerDay || 6),
    inARow: Number(p.inARow || p.maxInRow || 3)
  };
}

/**
 * Checks if moving `slot` to (targetDay, targetPeriod, targetSpan) with optional override hall
 * is free of clock overlaps (same class excluding `excludeSlots`, other classes, productionSlots)
 * and respects lunch/window bounds and teacher daily caps on cross-day moves.
 */
function canPlaceSlotAt(slot, targetDay, targetPeriod, targetSpan, cid, gridsByClass, snapshot, classTimingById, excludeSet, overrideHall, state) {
  const tsCode = classTimingById[cid] || 'SET_1';
  const candInt = slotInterval(tsCode, targetDay, targetPeriod, targetSpan);
  if (!candInt) return false;

  const endP = targetPeriod + targetSpan - 1;
  const classGrid = gridsByClass[cid] || [];
  for (const s of classGrid) {
    if (!s || s.day !== targetDay) continue;
    if (excludeSet && excludeSet.has(s)) continue;
    const sStart = Number(s.period);
    const sEnd = slotPeriodEnd(s);
    if (targetPeriod <= sEnd && sStart <= endP) return false;
  }

  const tKey = teacherKey(slot);
  const hKey = overrideHall ? hallKey(overrideHall) : hallKey(slot);

  const checkAgainst = (otherList, fallbackTs, skipCidCheck) => {
    for (const s of otherList) {
      if (!s || s.day !== targetDay) continue;
      if (skipCidCheck && String(s.classId || '') === cid) continue;
      const otherTs = classTimingById[String(s.classId || '')] || fallbackTs;
      const otherInt = slotInterval(otherTs, targetDay, s.period, s.span || 1);
      if (!intervalsOverlap(candInt, otherInt)) continue;
      if (tKey && teacherKey(s) === tKey) return false;
      if (hKey && hallKey(s) === hKey) return false;
    }
    return true;
  };

  if (!checkAgainst(snapshot.productionSlots || [], tsCode, true)) return false;
  for (const otherCid of Object.keys(gridsByClass)) {
    if (otherCid === cid) continue;
    if (!checkAgainst(gridsByClass[otherCid] || [], tsCode, false)) return false;
  }

  // Check teacher daily load + consecutive limit on targetDay (both same-day and cross-day)
  if (tKey) {
    const limits = resolveTeacherLimits(tKey, snapshot, state);
    const daySlots = [];
    for (const otherCid of Object.keys(gridsByClass)) {
      for (const s of (gridsByClass[otherCid] || [])) {
        if (!s || s.day !== targetDay) continue;
        if (excludeSet && excludeSet.has(s)) continue;
        if (teacherKey(s) === tKey) daySlots.push(s);
      }
    }
    for (const s of (snapshot.productionSlots || [])) {
      if (!s || s.day !== targetDay || String(s.classId || '') === cid) continue;
      if (teacherKey(s) === tKey) daySlots.push(s);
    }
    if (targetDay !== slot.day) {
      const dayHours = daySlots.reduce((acc, s) => acc + Math.max(1, Number(s.span || 1) || 1), 0);
      if (dayHours + targetSpan > limits.perDay) return false;
    }

    const pSet = new Set();
    for (const s of daySlots) {
      const p0 = Number(s.period);
      const sp = Math.max(1, Number(s.span || 1) || 1);
      for (let p = p0; p <= p0 + sp - 1; p++) pSet.add(p);
    }
    for (let p = targetPeriod; p <= endP; p++) pSet.add(p);
    let streak = 0;
    let maxStreak = 0;
    for (let p = 1; p <= 12; p++) {
      if (pSet.has(p)) {
        streak++;
        if (streak > maxStreak) maxStreak = streak;
      } else {
        streak = 0;
      }
    }
    if (maxStreak > limits.inARow) return false;
  }

  return true;
}

/**
 * Checks whether placing `subjKey` at `(day, period)` would sit adjacent or gap-1 to another
 * Theory slot of the same subject on `day` (excluding slots in `excludeSet`).
 */
function wouldCreateNearbySameSubject(classGrid, day, period, subjKey, excludeSet) {
  if (!subjKey) return false;
  for (const s of (classGrid || [])) {
    if (!s || s.day !== day || isLabOrActivity(s)) continue;
    if (excludeSet && excludeSet.has(s)) continue;
    if (subjectKey(s) !== subjKey) continue;
    const sStart = Number(s.period);
    const sEnd = slotPeriodEnd(s);
    // Distance <= 2 periods (adjacent or 1 period in between)
    if (period >= sStart - 2 && period <= sEnd + 2) return true;
  }
  return false;
}

/**
 * Finds all same-subject Theory single pairs on `day` that are adjacent (gap = 0, dist = 1)
 * or separated by 1 period (gap = 1, dist = 2).
 */
function findNearbySameSubjectPairs(classGrid, day) {
  const singles = (classGrid || [])
    .filter(s => s && s.day === day && !isLabOrActivity(s) && Math.max(1, Number(s.span || 1) || 1) === 1)
    .sort((a, b) => Number(a.period) - Number(b.period));

  const pairs = [];
  for (let i = 0; i < singles.length; i++) {
    const a = singles[i];
    const sk = subjectKey(a);
    if (!sk) continue;
    for (let j = i + 1; j < singles.length; j++) {
      const b = singles[j];
      if (subjectKey(b) !== sk) continue;
      const dist = Number(b.period) - Number(a.period);
      if (dist === 1 || dist === 2) {
        pairs.push({ s1: a, s2: b, dist });
        break;
      }
    }
  }
  return pairs;
}

function swapTwoSlotsInPlace(sA, sB) {
  const dayA = sA.day;
  const perA = Number(sA.period);
  sA.day = sB.day;
  sA.period = Number(sB.period);
  sB.day = dayA;
  sB.period = perA;
}

function tryCrossDaySwapToResolve(targetSlot, partnerSlot, cid, days, gridsByClass, snapshot, classTimingById, state, policy) {
  if (!isMovableSingle(targetSlot)) return false;
  const classGrid = gridsByClass[cid] || [];
  const tSubj = subjectKey(targetSlot);
  const tTeacher = teacherKey(targetSlot);
  const baseHard = policy ? certifyAll(snapshot, gridsByClass, policy).totalHard : null;
  const p1Teachers = new Set();
  const p1Subjects = new Set();
  for (const s of classGrid) {
    if (s && Number(s.period) === 1) {
      if (teacherKey(s)) p1Teachers.add(teacherKey(s));
      if (subjectKey(s)) p1Subjects.add(subjectKey(s));
    }
  }

  for (const otherDay of days) {
    if (otherDay === targetSlot.day) continue;
    const candidates = classGrid.filter(s =>
      s && s.day === otherDay && isMovableSingle(s) && subjectKey(s) !== tSubj
    );
    for (const cand of candidates) {
      const cSubj = subjectKey(cand);
      const cTeacher = teacherKey(cand);
      // Do not introduce a new P1 repeat when swapping into or out of P1
      if (Number(cand.period) === 1 && (p1Teachers.has(tTeacher) || p1Subjects.has(tSubj))) continue;
      if (Number(targetSlot.period) === 1 && (p1Teachers.has(cTeacher) || p1Subjects.has(cSubj))) continue;

      const excl = new Set([targetSlot, cand]);
      if (wouldCreateNearbySameSubject(classGrid, targetSlot.day, Number(targetSlot.period), cSubj, excl)) continue;
      if (wouldCreateNearbySameSubject(classGrid, otherDay, Number(cand.period), tSubj, excl)) continue;
      // Also avoid adding same subject twice on otherDay if otherDay already has tSubj
      const otherHasT = classGrid.some(s => s && s !== cand && s.day === otherDay && !isLabOrActivity(s) && subjectKey(s) === tSubj);
      if (otherHasT) continue;
      const dayHasC = classGrid.some(s => s && s !== targetSlot && s !== partnerSlot && s.day === targetSlot.day && !isLabOrActivity(s) && subjectKey(s) === cSubj);
      if (dayHasC) continue;

      if (!canPlaceSlotAt(targetSlot, otherDay, Number(cand.period), 1, cid, gridsByClass, snapshot, classTimingById, excl, null, state)) continue;
      if (!canPlaceSlotAt(cand, targetSlot.day, Number(targetSlot.period), 1, cid, gridsByClass, snapshot, classTimingById, excl, null, state)) continue;

      swapTwoSlotsInPlace(targetSlot, cand);
      if (baseHard !== null && certifyAll(snapshot, gridsByClass, policy).totalHard > baseHard) {
        swapTwoSlotsInPlace(targetSlot, cand);
        continue;
      }
      return true;
    }
  }
  return false;
}

function tryMergePairIntoDouble(s1, s2, cid, gridsByClass, snapshot, classTimingById, state) {
  if (!isMovableSingle(s1) || !isMovableSingle(s2)) return { ok: false };
  const day = s1.day;
  const classGrid = gridsByClass[cid] || [];
  if (countDoublesOnDay(classGrid, day) >= 2) {
    return { ok: false, maxDoublesExceeded: true };
  }

  // Require compatible teacher (same teacher or unstaffed)
  if (teacherKey(s1) && teacherKey(s2) && teacherKey(s1) !== teacherKey(s2)) {
    return { ok: false };
  }

  const p1 = Number(s1.period);
  const p2 = Number(s2.period);
  const dist = p2 - p1;

  if (dist === 1) {
    const excl = new Set([s1, s2]);
    // Check merged 2-period block at [p1, p1+1] using s1's teacher & hall
    if (!canPlaceSlotAt(s1, day, p1, 2, cid, gridsByClass, snapshot, classTimingById, excl, s1, state)) {
      return { ok: false };
    }
    s1.span = 2;
    s1.duration = 2;
    s1.kind = 'double';
    s1.part = s1.part || 'theory';
    s1.postAutogenMergedDouble = true;
    if (s2.tim9Fill) s1.tim9Fill = true;
    const idx2 = classGrid.indexOf(s2);
    if (idx2 !== -1) classGrid.splice(idx2, 1);
    return { ok: true, mode: 'merged_adjacent_double' };
  }

  if (dist === 2) {
    const midPeriod = p1 + 1;
    const mid = classGrid.find(s => s && s.day === day && Number(s.period) <= midPeriod && slotPeriodEnd(s) >= midPeriod);
    if (!mid || !isMovableSingle(mid)) return { ok: false };

    const excl = new Set([s1, s2, mid]);
    // Option A: merge A at [p1, p1+1], move mid to p2
    const optAValid = canPlaceSlotAt(s1, day, p1, 2, cid, gridsByClass, snapshot, classTimingById, excl, s1, state)
      && canPlaceSlotAt(mid, day, p2, 1, cid, gridsByClass, snapshot, classTimingById, excl, null, state);
    if (optAValid) {
      mid.period = p2;
      s1.span = 2;
      s1.duration = 2;
      s1.kind = 'double';
      s1.part = s1.part || 'theory';
      s1.postAutogenMergedDouble = true;
      if (s2.tim9Fill) s1.tim9Fill = true;
      const idx2 = classGrid.indexOf(s2);
      if (idx2 !== -1) classGrid.splice(idx2, 1);
      return { ok: true, mode: 'merged_gap1_double_left' };
    }

    // Option B: move mid to p1, merge A at [p1+1, p2]
    const optBValid = canPlaceSlotAt(mid, day, p1, 1, cid, gridsByClass, snapshot, classTimingById, excl, null, state)
      && canPlaceSlotAt(s2, day, midPeriod, 2, cid, gridsByClass, snapshot, classTimingById, excl, s2, state);
    if (optBValid) {
      mid.period = p1;
      s2.period = midPeriod;
      s2.span = 2;
      s2.duration = 2;
      s2.kind = 'double';
      s2.part = s2.part || 'theory';
      s2.postAutogenMergedDouble = true;
      if (s1.tim9Fill) s2.tim9Fill = true;
      const idx1 = classGrid.indexOf(s1);
      if (idx1 !== -1) classGrid.splice(idx1, 1);
      return { ok: true, mode: 'merged_gap1_double_right' };
    }
  }

  return { ok: false };
}

function fixNearbySameSubjectForClass(cid, days, gridsByClass, snapshot, classTimingById, state, policy) {
  const classGrid = gridsByClass[cid] || [];
  let swaps = 0;
  let merges = 0;
  let maxDoublesExceeded = false;
  let unresolved = 0;

  for (const day of days) {
    for (let guard = 0; guard < 8; guard++) {
      const pairs = findNearbySameSubjectPairs(classGrid, day);
      if (!pairs.length) break;

      let fixedAny = false;
      for (const pair of pairs) {
        const { s1, s2, dist } = pair;
        if (dist === 2) {
          // Img 2 (P7, P8(other), P9): merge into continuous double if <= 2 doubles/day, else swap
          const merged = tryMergePairIntoDouble(s1, s2, cid, gridsByClass, snapshot, classTimingById, state);
          if (merged.ok) {
            merges++;
            fixedAny = true;
            break;
          }
          if (merged.maxDoublesExceeded) maxDoublesExceeded = true;
          if (tryCrossDaySwapToResolve(s2, s1, cid, days, gridsByClass, snapshot, classTimingById, state, policy)
            || tryCrossDaySwapToResolve(s1, s2, cid, days, gridsByClass, snapshot, classTimingById, state, policy)) {
            swaps++;
            fixedAny = true;
            break;
          }
        } else {
          // Img 1 (adjacent singles): try cross-day swap first, or last option merge into double
          if (tryCrossDaySwapToResolve(s2, s1, cid, days, gridsByClass, snapshot, classTimingById, state, policy)
            || tryCrossDaySwapToResolve(s1, s2, cid, days, gridsByClass, snapshot, classTimingById, state, policy)) {
            swaps++;
            fixedAny = true;
            break;
          }
          const merged = tryMergePairIntoDouble(s1, s2, cid, gridsByClass, snapshot, classTimingById, state);
          if (merged.ok) {
            merges++;
            fixedAny = true;
            break;
          }
          if (merged.maxDoublesExceeded) maxDoublesExceeded = true;
        }
      }
      if (!fixedAny) break;
    }

    const remainingPairs = findNearbySameSubjectPairs(classGrid, day);
    unresolved += remainingPairs.length;
    if (countDoublesOnDay(classGrid, day) > 2) {
      maxDoublesExceeded = true;
    }
  }

  return { swaps, merges, unresolved, maxDoublesExceeded };
}

function fixRepeatedP1ForClass(cid, days, gridsByClass, snapshot, classTimingById, state, policy) {
  const classGrid = gridsByClass[cid] || [];
  const seenTeachers = new Set();
  const seenSubjects = new Set();
  const baseHard = policy ? certifyAll(snapshot, gridsByClass, policy).totalHard : null;
  let swaps = 0;
  let unresolved = 0;

  for (const day of days) {
    const p1Slot = classGrid.find(s => s && s.day === day && Number(s.period) === 1);
    if (!p1Slot) continue;

    const tk = teacherKey(p1Slot);
    const sk = subjectKey(p1Slot);
    const isRepeated = Boolean((tk && seenTeachers.has(tk)) || (sk && seenSubjects.has(sk)));

    if (!isRepeated) {
      if (tk) seenTeachers.add(tk);
      if (sk) seenSubjects.add(sk);
      continue;
    }

    let fixed = false;
    if (isMovableSingle(p1Slot)) {
      // 1. Prefer same-day swap with P2..Pn (preserves weekly & daily subject quotas 100%)
      const sameDayCands = classGrid
        .filter(s => s && s !== p1Slot && s.day === day && Number(s.period) >= 2 && isMovableSingle(s))
        .sort((a, b) => Number(a.period) - Number(b.period));

      for (const cand of sameDayCands) {
        const ctk = teacherKey(cand);
        const csk = subjectKey(cand);
        if ((ctk && seenTeachers.has(ctk)) || (csk && seenSubjects.has(csk))) continue;

        const excl = new Set([p1Slot, cand]);
        if (wouldCreateNearbySameSubject(classGrid, day, Number(cand.period), sk, excl)) continue;
        if (wouldCreateNearbySameSubject(classGrid, day, 1, csk, excl)) continue;

        if (!canPlaceSlotAt(p1Slot, day, Number(cand.period), 1, cid, gridsByClass, snapshot, classTimingById, excl, null, state)) continue;
        if (!canPlaceSlotAt(cand, day, 1, 1, cid, gridsByClass, snapshot, classTimingById, excl, null, state)) continue;

        swapTwoSlotsInPlace(p1Slot, cand);
        if (baseHard !== null && certifyAll(snapshot, gridsByClass, policy).totalHard > baseHard) {
          swapTwoSlotsInPlace(p1Slot, cand);
          continue;
        }
        if (ctk) seenTeachers.add(ctk);
        if (csk) seenSubjects.add(csk);
        swaps++;
        fixed = true;
        break;
      }

      // 2. Fallback: cross-day swap with a P2..Pn slot on another day
      if (!fixed) {
        for (const otherDay of days) {
          if (otherDay === day) continue;
          const crossCands = classGrid.filter(s =>
            s && s.day === otherDay && Number(s.period) >= 2 && isMovableSingle(s)
          );
          for (const cand of crossCands) {
            const ctk = teacherKey(cand);
            const csk = subjectKey(cand);
            if ((ctk && seenTeachers.has(ctk)) || (csk && seenSubjects.has(csk))) continue;

            const excl = new Set([p1Slot, cand]);
            if (wouldCreateNearbySameSubject(classGrid, day, 1, csk, excl)) continue;
            if (wouldCreateNearbySameSubject(classGrid, otherDay, Number(cand.period), sk, excl)) continue;
            if (classGrid.some(s => s && s !== p1Slot && s.day === day && !isLabOrActivity(s) && subjectKey(s) === csk)) continue;
            if (classGrid.some(s => s && s !== cand && s.day === otherDay && !isLabOrActivity(s) && subjectKey(s) === sk)) continue;

            if (!canPlaceSlotAt(p1Slot, otherDay, Number(cand.period), 1, cid, gridsByClass, snapshot, classTimingById, excl, null, state)) continue;
            if (!canPlaceSlotAt(cand, day, 1, 1, cid, gridsByClass, snapshot, classTimingById, excl, null, state)) continue;

            swapTwoSlotsInPlace(p1Slot, cand);
            if (baseHard !== null && certifyAll(snapshot, gridsByClass, policy).totalHard > baseHard) {
              swapTwoSlotsInPlace(p1Slot, cand);
              continue;
            }
            if (ctk) seenTeachers.add(ctk);
            if (csk) seenSubjects.add(csk);
            swaps++;
            fixed = true;
            break;
          }
          if (fixed) break;
        }
      }
    }

    if (!fixed) {
      unresolved++;
      if (tk) seenTeachers.add(tk);
      if (sk) seenSubjects.add(sk);
    }
  }

  return { swaps, unresolved };
}

/**
 * Runs all 3 post-AutoGen checks and repairs across every target class grid:
 * 1. Nearby / adjacent same-subject singles -> swap or merge to double
 * 2. Gap-1 same-subject singles (e.g. P7 & P9) -> merge to continuous double if <= 2 doubles/day
 * 3. Repeated Period 1 starting teacher/subject -> swap to diversify morning openings
 *
 * Returns `{ passed, needsRerun, issueCount, details }`.
 */
function runPostAutogenAuditAndFix(snapshot, gridsByClass, policy = null, state = null) {
  const targetIds = (snapshot.targetClassIds || Object.keys(gridsByClass || {})).map(String);
  const classTimingById = resolveClassTimingMap(snapshot, state);

  let totalSwaps = 0;
  let totalMerges = 0;
  let totalUnresolvedNearby = 0;
  let totalUnresolvedP1 = 0;
  let needsRerun = false;
  const perClass = {};

  for (const cid of targetIds) {
    const cfg = (snapshot.classConfigs && snapshot.classConfigs[cid]) || {};
    const days = Array.isArray(cfg.workingDays) && cfg.workingDays.length
      ? cfg.workingDays
      : ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];

    const nearbyRes = fixNearbySameSubjectForClass(cid, days, gridsByClass, snapshot, classTimingById, state, policy);
    const p1Res = fixRepeatedP1ForClass(cid, days, gridsByClass, snapshot, classTimingById, state, policy);

    totalSwaps += nearbyRes.swaps + p1Res.swaps;
    totalMerges += nearbyRes.merges;
    totalUnresolvedNearby += nearbyRes.unresolved;
    totalUnresolvedP1 += p1Res.unresolved;
    if (nearbyRes.maxDoublesExceeded) needsRerun = true;

    perClass[cid] = {
      nearbySwaps: nearbyRes.swaps,
      nearbyMerges: nearbyRes.merges,
      unresolvedNearby: nearbyRes.unresolved,
      maxDoublesExceeded: nearbyRes.maxDoublesExceeded,
      p1Swaps: p1Res.swaps,
      unresolvedP1: p1Res.unresolved
    };
  }

  const issueCount = totalUnresolvedNearby + totalUnresolvedP1 + (needsRerun ? 1 : 0);
  if (totalUnresolvedNearby > 0) needsRerun = true;

  return {
    passed: issueCount === 0,
    needsRerun,
    issueCount,
    totalSwaps,
    totalMerges,
    totalUnresolvedNearby,
    totalUnresolvedP1,
    perClass
  };
}

module.exports = {
  runPostAutogenAuditAndFix,
  findNearbySameSubjectPairs,
  countDoublesOnDay
};
