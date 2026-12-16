/**
 * services/autogen/clashResolver.js
 * Deterministic clash-resolution engine for AutoGen mixed Option 1/2 selections.
 * Attempts resolution in strict preference order:
 *   1. Move to empty slot ("Altered slots, now clash is solved")
 *   2. Swap two periods within the same class ("Swapped two periods, solved clash")
 *   3. Reassign classroom for HALL-2 clashes ("Changed classroom, solved clash")
 *   4. Last resort for STF-4: reassign subject to an eligible same-department teacher ("Changed Teacher X to Y")
 */
'use strict';

const TTBlocks = require('../../utils/spanBlocks');
const { applyGridToDraft } = require('../draftApply');

const M = require('../../models');
const TTTime = require('../../public/js/shared/ttTime.shared');
const ttAccess = require('../ttAccess');
const { buildWorkspaceSnapshot } = require('./snapshot');
const { buildConditionPolicy } = require('./conditions');
const optionWorkspacesSvc = require('./optionWorkspaces');
const { recordHistoryEvents } = require('../draftOps');

function slotInt(slot, tsCode) {
  return TTTime.getSlotInterval({
    day: slot.day,
    period: Number(slot.period),
    span: Math.max(1, Number(slot.span || 1) || 1)
  }, tsCode || 'SET_1');
}

function getSlotPart(s) {
  return (s.isLab || s.kind === 'lab' || s.part === 'lab') ? 'lab' : 'theory';
}

function getSlotLabel(s) {
  return String(s.shortName || s.subjectShortName || s.subjectCode || s.subject || 'Subject');
}

function normMatchKey(val) {
  return String(val || '').trim().toLowerCase();
}

function slotTeachersMatch(a, b, teacherNameMap = null) {
  if (!a || !b) return false;
  if (a.teacherId && b.teacherId && String(a.teacherId) === String(b.teacherId)) return true;
  const nA = normMatchKey(a.teacherName || a.teacher || (teacherNameMap && a.teacherId ? teacherNameMap.get(String(a.teacherId)) : ''));
  const nB = normMatchKey(b.teacherName || b.teacher || (teacherNameMap && b.teacherId ? teacherNameMap.get(String(b.teacherId)) : ''));
  return Boolean(nA && nB && nA === nB);
}

function slotRoomsMatch(a, b, hallNameMap = null) {
  if (!a || !b) return false;
  const hA = String(a.hallId || a.roomId || '');
  const hB = String(b.hallId || b.roomId || '');
  if (hA && hB && hA === hB) return true;
  const rA = normMatchKey(a.room || a.hallNo || (hallNameMap && hA ? hallNameMap.get(hA) : ''));
  const rB = normMatchKey(b.room || b.hallNo || (hallNameMap && hB ? hallNameMap.get(hB) : ''));
  return Boolean(rA && rB && rA === rB);
}

function isSameCombinedSession(a, b, teacherNameMap = null, hallNameMap = null) {
  if (a.combinedGroupId && b.combinedGroupId && String(a.combinedGroupId) === String(b.combinedGroupId)) {
    return true;
  }
  const aComb = (Array.isArray(a.combinedWith) && a.combinedWith.length > 0) || a.kind === 'combined';
  const bComb = (Array.isArray(b.combinedWith) && b.combinedWith.length > 0) || b.kind === 'combined';
  if (!aComb || !bComb) return false;
  if (!slotTeachersMatch(a, b, teacherNameMap) || !slotRoomsMatch(a, b, hallNameMap)) return false;
  if (Number(a.period) !== Number(b.period)) return false;
  const sA = normMatchKey(a.subjectId || a.shortName || a.subjectShortName || a.subjectCode || a.subject);
  const sB = normMatchKey(b.subjectId || b.shortName || b.subjectShortName || b.subjectCode || b.subject);
  return Boolean(sA && sA === sB);
}

function detectCrossClassClashes(gridsByClass, classTimingMap, classNameMap, teacherNameMap, hallNameMap, optionByClass) {
  const all = [];
  for (const [cid, grid] of Object.entries(gridsByClass)) {
    (grid || []).forEach((slot, idx) => {
      if (!slot || !slot.day || !slot.period || slot.isSpanContinuation) return;
      all.push({
        slot,
        idx,
        cid,
        className: classNameMap.get(cid) || cid,
        option: Number(optionByClass[cid] || 1),
        tsCode: classTimingMap.get(cid) || 'SET_1'
      });
    });
  }

  const clashes = [];
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i];
      const b = all[j];
      if (a.cid === b.cid || a.slot.day !== b.slot.day) continue;
      if (isSameCombinedSession(a.slot, b.slot, teacherNameMap, hallNameMap)) {
        continue;
      }
      const intA = slotInt(a.slot, a.tsCode);
      const intB = slotInt(b.slot, b.tsCode);
      if (!TTTime.overlaps(intA, intB)) continue;

      const subjA = getSlotLabel(a.slot);
      const subjB = getSlotLabel(b.slot);

      if (slotTeachersMatch(a.slot, b.slot, teacherNameMap)) {
        const tid = String(a.slot.teacherId || b.slot.teacherId || '');
        const tName = a.slot.teacherName || a.slot.teacher || teacherNameMap.get(String(a.slot.teacherId || '')) || b.slot.teacherName || b.slot.teacher || teacherNameMap.get(String(b.slot.teacherId || '')) || 'Faculty';
        const resKey = tid || normMatchKey(tName);
        clashes.push({
          key: `STF-4|${a.slot.day}|${resKey}|${a.cid}:${a.idx}|${b.cid}:${b.idx}`,
          ruleId: 'STF-4',
          type: 'teacher',
          day: a.slot.day,
          teacherId: tid,
          teacherName: tName,
          classIdA: a.cid,
          classIdB: b.cid,
          classA: a.className,
          classB: b.className,
          optionA: a.option,
          optionB: b.option,
          subjectA: subjA,
          subjectB: subjB,
          periodA: Number(a.slot.period),
          periodB: Number(b.slot.period),
          slotIndexA: a.idx,
          slotIndexB: b.idx,
          reason: `${tName} is scheduled in ${a.className} (${subjA}, Option ${a.option}, P${a.slot.period}) and ${b.className} (${subjB}, Option ${b.option}, P${b.slot.period}) on ${a.slot.day}.`
        });
      }

      if (slotRoomsMatch(a.slot, b.slot, hallNameMap)) {
        const hA = String(a.slot.hallId || a.slot.roomId || '');
        const hB = String(b.slot.hallId || b.slot.roomId || '');
        const hid = hA || hB;
        const hName = a.slot.room || a.slot.hallNo || b.slot.room || b.slot.hallNo || hallNameMap.get(hid) || 'Room';
        const resKey = hid || normMatchKey(hName);
        clashes.push({
          key: `HALL-2|${a.slot.day}|${resKey}|${a.cid}:${a.idx}|${b.cid}:${b.idx}`,
          ruleId: 'HALL-2',
          type: 'hall',
          day: a.slot.day,
          hallId: hid,
          hallName: hName,
          classIdA: a.cid,
          classIdB: b.cid,
          classA: a.className,
          classB: b.className,
          optionA: a.option,
          optionB: b.option,
          subjectA: subjA,
          subjectB: subjB,
          periodA: Number(a.slot.period),
          periodB: Number(b.slot.period),
          slotIndexA: a.idx,
          slotIndexB: b.idx,
          reason: `Classroom ${hName} is assigned to both ${a.className} (${subjA}, Option ${a.option}, P${a.slot.period}) and ${b.className} (${subjB}, Option ${b.option}, P${b.slot.period}) on ${a.slot.day}.`
        });
      }
    }
  }
  return clashes;
}

function getLunchPeriodForTs(tsCode) {
  const ts = TTTime.TIMING_SETS && TTTime.TIMING_SETS[tsCode];
  return ts && Number(ts.lunchAfterPeriod) ? Number(ts.lunchAfterPeriod) : 5;
}

function isPlacementValid({
  slot,
  cid,
  day,
  period,
  hallId,
  gridsByClass,
  classTimingMap,
  snapshot,
  policy,
  teacherById,
  ignorePred = null
}) {
  const span = Math.max(1, Number(slot.span || 1) || 1);
  const tsCode = classTimingMap.get(cid) || 'SET_1';
  const cfg = (snapshot.classConfigs && snapshot.classConfigs[cid]) || {};
  const maxPeriod = Math.max(1, Number(cfg.maxPeriod || 9) || 9);
  const endP = period + span - 1;
  if (period < 1 || endP > maxPeriod) return false;

  const isSatMode1 = snapshot.saturdayMode === 'Mode 1' && day === 'Saturday';
  if (isSatMode1) return false;

  // PER-4 / PER-7: multi-period blocks must not cross lunch
  if (span >= 2 && (policy.isEnabled('PER-4') || policy.isEnabled('PER-7'))) {
    const lunchAfter = getLunchPeriodForTs(tsCode);
    if (period <= lunchAfter && endP > lunchAfter) return false;
  }

  const classGrid = gridsByClass[cid] || [];
  for (let i = 0; i < classGrid.length; i++) {
    const s = classGrid[i];
    if (!s || s.day !== day) continue;
    if (ignorePred && ignorePred(cid, i, s)) continue;
    const sp = Math.max(1, Number(s.span || 1) || 1);
    const sEnd = Number(s.period) + sp - 1;
    if (period <= sEnd && endP >= Number(s.period)) return false;

    // PER-9: theory subject appears at most once per day (forbids single + double AND single + single on same day)
    const isLab = Boolean(slot.isLab || slot.kind === 'lab');
    const sIsLab = Boolean(s.isLab || s.kind === 'lab');
    if (!isLab && !sIsLab && String(s.subjectId || '') === String(slot.subjectId || '')) {
      if (policy.isEnabled('PER-9')) return false;
      const isAdjacent = (endP + 1 === Number(s.period)) || (sEnd + 1 === period);
      if (isAdjacent && (span >= 2 || sp >= 2 || s.kind === 'double' || slot.kind === 'double')) {
        return false;
      }
    }
    if (isLab && policy.isEnabled('PER-5') && (s.isLab || s.kind === 'lab')) {
      return false;
    }
  }

  const candInt = TTTime.getSlotInterval({ day, period, span }, tsCode);
  const tid = String(slot.teacherId || '');
  const hid = String(hallId || '');

  const candWithHall = { ...slot, hallId: hid || slot.hallId, roomId: hid || slot.roomId };
  for (const [oCid, oGrid] of Object.entries(gridsByClass)) {
    const oTs = classTimingMap.get(oCid) || 'SET_1';
    for (let oi = 0; oi < (oGrid || []).length; oi++) {
      const s = oGrid[oi];
      if (!s || s.day !== day) continue;
      if (ignorePred && ignorePred(oCid, oi, s)) continue;
      const oInt = slotInt(s, oTs);
      if (!TTTime.overlaps(candInt, oInt)) continue;
      if (slotTeachersMatch(candWithHall, s)) return false;
      if (slotRoomsMatch(candWithHall, s)) return false;
    }
  }

  for (const ext of [...(snapshot.productionSlots || []), ...(snapshot.draftSlots || [])]) {
    if (!ext || ext.day !== day) continue;
    const extTs = classTimingMap.get(String(ext.classId || '')) || 'SET_1';
    if (!TTTime.overlaps(candInt, slotInt(ext, extTs))) continue;
    if (slotTeachersMatch(candWithHall, ext)) return false;
    if (slotRoomsMatch(candWithHall, ext)) return false;
  }

  // STF-8 & STF-14 checks for teacher
  if (tid && (policy.isEnabled('STF-8') || policy.isEnabled('STF-14'))) {
    const tDoc = teacherById.get(tid);
    const maxInRow = Number(tDoc?.maxConsecutive || tDoc?.inARow || 3) || 3;
    const busyPeriods = new Set();
    for (let p = period; p <= endP; p++) busyPeriods.add(p);
    for (const [oCid, oGrid] of Object.entries(gridsByClass)) {
      for (let oi = 0; oi < (oGrid || []).length; oi++) {
        const s = oGrid[oi];
        if (!s || s.day !== day || String(s.teacherId || '') !== tid) continue;
        if (ignorePred && ignorePred(oCid, oi, s)) continue;
        const sp = Math.max(1, Number(s.span || 1) || 1);
        for (let p = Number(s.period); p <= Number(s.period) + sp - 1; p++) busyPeriods.add(p);
      }
    }
    if (policy.isEnabled('STF-8')) {
      let runLen = 0;
      for (let p = 1; p <= maxPeriod; p++) {
        if (busyPeriods.has(p)) {
          runLen++;
          if (runLen > maxInRow) return false;
        } else {
          runLen = 0;
        }
      }
    }
    if (policy.isEnabled('STF-14')) {
      const lunchAfter = getLunchPeriodForTs(tsCode);
      if (busyPeriods.has(lunchAfter) && busyPeriods.has(lunchAfter + 1)) {
        // Teacher has both periods straddling lunch busy -> still allow unless lunch period itself is blocked; keep conservative parity
      }
    }
  }

  return true;
}

function candidateHallsForSlot(slot, cid, snapshot, policy) {
  const isLab = Boolean(slot.isLab || slot.kind === 'lab');
  const clsDoc = (snapshot.classes || []).find(c => String(c.id || c._id) === cid);
  const homeHallId = clsDoc?.roomId ? String(clsDoc.roomId) : (clsDoc?.hallId ? String(clsDoc.hallId) : '');
  const availAll = (snapshot.halls || []).filter(h => !policy.isEnabled('HALL-5') || h.status === 'Available' || !h.status);

  if (isLab) {
    return policy.isEnabled('HALL-3')
      ? availAll.filter(h => h.type === 'Lab' || h.rawType === 'Lab')
      : availAll;
  }

  const clsRooms = availAll.filter(h => h.type !== 'Lab' && h.rawType !== 'Lab');
  const primaryOwner = new Map();
  for (const c of snapshot.classes || []) {
    const rid = c?.roomId ? String(c.roomId) : (c?.hallId ? String(c.hallId) : '');
    if (rid && !primaryOwner.has(rid)) primaryOwner.set(rid, String(c.id || c._id));
  }

  if (homeHallId) {
    const homeRaw = clsRooms.find(h => String(h.id || h._id) === homeHallId);
    if (homeRaw) return [homeRaw];
  }
  const unreserved = clsRooms.filter(r => {
    const owner = primaryOwner.get(String(r.id || r._id));
    return !owner || owner === cid;
  });
  return unreserved.length ? unreserved : clsRooms;
}

function tryMoveSlotToEmpty(clash, side, gridsByClass, classTimingMap, snapshot, policy, teacherById) {
  const cid = side === 'A' ? clash.classIdA : clash.classIdB;
  const idx = side === 'A' ? clash.slotIndexA : clash.slotIndexB;
  const className = side === 'A' ? clash.classA : clash.classB;
  const grid = gridsByClass[cid] || [];
  const slot = grid[idx];
  if (!slot || slot.pinned || slot.isPinned || slot.combinedGroupId) return null;

  const cfg = (snapshot.classConfigs && snapshot.classConfigs[cid]) || {};
  const workingDays = (Array.isArray(cfg.workingDays) && cfg.workingDays.length ? cfg.workingDays : ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'])
    .filter(d => !(snapshot.saturdayMode === 'Mode 1' && d === 'Saturday'));
  const maxPeriod = Math.max(1, Number(cfg.maxPeriod || 9) || 9);
  const halls = candidateHallsForSlot(slot, cid, snapshot, policy);
  const curHallId = String(slot.hallId || slot.roomId || '');
  const orderedHalls = [
    ...halls.filter(h => String(h.id || h._id) === curHallId),
    ...halls.filter(h => String(h.id || h._id) !== curHallId)
  ];

  const ignoreSelf = (cId, sIdx) => cId === cid && sIdx === idx;
  for (const day of workingDays) {
    for (let p = 1; p <= maxPeriod; p++) {
      if (day === slot.day && p === Number(slot.period)) continue;
      for (const h of orderedHalls) {
        const hid = String(h.id || h._id);
        if (isPlacementValid({ slot, cid, day, period: p, hallId: hid, gridsByClass, classTimingMap, snapshot, policy, teacherById, ignorePred: ignoreSelf })) {
          const oldDay = slot.day;
          const oldP = Number(slot.period);
          const oldRoom = slot.room || '';
          const newRoom = h.hallNo || h.name || oldRoom;
          slot.day = day;
          slot.period = p;
          slot.spanRootPeriod = p;
          slot.spanIndex = 0;
          slot.isSpanContinuation = false;
          slot.hallId = hid;
          slot.roomId = hid;
          slot.room = newRoom;
          return {
            resolved: true,
            strategy: 'move',
            label: 'Altered slots, now clash is solved',
            classId: cid,
            className,
            summary: `Moved ${getSlotLabel(slot)} in ${className} from ${oldDay} P${oldP} to ${day} P${p}${newRoom && newRoom !== oldRoom ? ` (Room ${newRoom})` : ''}; clash solved.`
          };
        }
      }
    }
  }
  return null;
}

function trySwapTwoPeriods(clash, side, gridsByClass, classTimingMap, snapshot, policy, teacherById) {
  const cid = side === 'A' ? clash.classIdA : clash.classIdB;
  const idx1 = side === 'A' ? clash.slotIndexA : clash.slotIndexB;
  const className = side === 'A' ? clash.classA : clash.classB;
  const grid = gridsByClass[cid] || [];
  const s1 = grid[idx1];
  if (!s1 || s1.pinned || s1.isPinned || s1.combinedGroupId) return null;

  const span1 = Math.max(1, Number(s1.span || 1) || 1);
  const halls1 = candidateHallsForSlot(s1, cid, snapshot, policy);

  for (let idx2 = 0; idx2 < grid.length; idx2++) {
    if (idx2 === idx1) continue;
    const s2 = grid[idx2];
    if (!s2 || s2.pinned || s2.isPinned || s2.combinedGroupId) continue;
    if (Math.max(1, Number(s2.span || 1) || 1) !== span1) continue;
    if (s1.day === s2.day && Number(s1.period) === Number(s2.period)) continue;

    const d1 = s1.day;
    const p1 = Number(s1.period);
    const d2 = s2.day;
    const p2 = Number(s2.period);
    const halls2 = candidateHallsForSlot(s2, cid, snapshot, policy);
    const ignoreBoth = (cId, sIdx) => cId === cid && (sIdx === idx1 || sIdx === idx2);

    const h1Pick = halls1.find(h => isPlacementValid({
      slot: s1, cid, day: d2, period: p2, hallId: String(h.id || h._id),
      gridsByClass, classTimingMap, snapshot, policy, teacherById, ignorePred: ignoreBoth
    }));
    if (!h1Pick) continue;

    const h2Pick = halls2.find(h => {
      const hid2 = String(h.id || h._id);
      if (d1 === d2 && p1 === p2 && hid2 === String(h1Pick.id || h1Pick._id)) return false;
      return isPlacementValid({
        slot: s2, cid, day: d1, period: p1, hallId: hid2,
        gridsByClass, classTimingMap, snapshot, policy, teacherById, ignorePred: ignoreBoth
      });
    });
    if (!h2Pick) continue;

    s1.day = d2;
    s1.period = p2;
    s1.spanRootPeriod = p2;
    s1.spanIndex = 0;
    s1.isSpanContinuation = false;
    s1.hallId = String(h1Pick.id || h1Pick._id);
    s1.roomId = s1.hallId;
    s1.room = h1Pick.hallNo || h1Pick.name || s1.room;

    s2.day = d1;
    s2.period = p1;
    s2.spanRootPeriod = p1;
    s2.spanIndex = 0;
    s2.isSpanContinuation = false;
    s2.hallId = String(h2Pick.id || h2Pick._id);
    s2.roomId = s2.hallId;
    s2.room = h2Pick.hallNo || h2Pick.name || s2.room;

    return {
      resolved: true,
      strategy: 'swap',
      label: 'Swapped two periods, solved clash',
      classId: cid,
      className,
      summary: `Swapped ${getSlotLabel(s1)} (${d1} P${p1}) with ${getSlotLabel(s2)} (${d2} P${p2}) in ${className}; clash solved.`
    };
  }
  return null;
}

function tryReassignHall(clash, side, gridsByClass, classTimingMap, snapshot, policy, teacherById) {
  if (clash.type !== 'hall') return null;
  const cid = side === 'A' ? clash.classIdA : clash.classIdB;
  const idx = side === 'A' ? clash.slotIndexA : clash.slotIndexB;
  const className = side === 'A' ? clash.classA : clash.classB;
  const grid = gridsByClass[cid] || [];
  const slot = grid[idx];
  if (!slot || slot.pinned || slot.isPinned || slot.combinedGroupId) return null;

  const isLab = Boolean(slot.isLab || slot.kind === 'lab');
  const availAll = (snapshot.halls || []).filter(h =>
    (Boolean(h.isLab || h.type === 'Lab' || h.rawType === 'Lab') === isLab)
    && (!policy.isEnabled('HALL-5') || h.status === 'Available' || !h.status)
  );
  const primaryOwner = new Map();
  for (const c of snapshot.classes || []) {
    const rid = c?.roomId ? String(c.roomId) : (c?.hallId ? String(c.hallId) : '');
    if (rid && !primaryOwner.has(rid)) primaryOwner.set(rid, String(c.id || c._id));
  }

  const curHid = String(slot.hallId || slot.roomId || '');
  if (!isLab && primaryOwner.get(curHid) === cid) return null; // Never move a class out of its own primary classroom

  const ignoreSelf = (cId, sIdx) => cId === cid && sIdx === idx;
  for (const h of availAll) {
    const hid = String(h.id || h._id);
    if (hid === curHid) continue;
    const owner = primaryOwner.get(hid);
    if (!isLab && owner && owner !== cid) continue; // Never steal another class's primary classroom
    if (isPlacementValid({ slot, cid, day: slot.day, period: Number(slot.period), hallId: hid, gridsByClass, classTimingMap, snapshot, policy, teacherById, ignorePred: ignoreSelf })) {
      const oldRoom = slot.room || clash.hallName || 'Room';
      const newRoom = h.hallNo || h.name || hid;
      slot.hallId = hid;
      slot.roomId = hid;
      slot.room = newRoom;
      return {
        resolved: true,
        strategy: 'room',
        label: 'Changed classroom, solved clash',
        classId: cid,
        className,
        summary: `Moved ${className} (${getSlotLabel(slot)}) on ${slot.day} P${slot.period} from Room ${oldRoom} to free Room ${newRoom}.`
      };
    }
  }
  return null;
}

function tryRestaffSubjectAsLastResort(clash, side, gridsByClass, classTimingMap, snapshot, policy, teacherById) {
  if (clash.type !== 'teacher') return null;
  const cid = side === 'A' ? clash.classIdA : clash.classIdB;
  const idx = side === 'A' ? clash.slotIndexA : clash.slotIndexB;
  const className = side === 'A' ? clash.classA : clash.classB;
  const grid = gridsByClass[cid] || [];
  const targetSlot = grid[idx];
  if (!targetSlot || targetSlot.pinned || targetSlot.isPinned || targetSlot.combinedGroupId) return null;

  const part = getSlotPart(targetSlot);
  const subjId = String(targetSlot.subjectId || '');
  const oldTid = String(targetSlot.teacherId || '');
  const oldTeacherName = clash.teacherName || targetSlot.teacherName || targetSlot.teacher || 'Current teacher';

  const cfg = (snapshot.classConfigs && snapshot.classConfigs[cid]) || {};
  const subjDoc = (cfg.subjects || []).find(s => String(s.id || s._id) === subjId)
    || (snapshot.subjects || []).find(s => String(s.id || s._id) === subjId)
    || {};
  const subjDeptId = String(subjDoc.departmentId || subjDoc.deptId || '').trim();

  // Gather all non-pinned slots of this (classId, subjectId, part) to preserve STF-1
  const partIndices = [];
  for (let i = 0; i < grid.length; i++) {
    const s = grid[i];
    if (!s || String(s.subjectId || '') !== subjId || getSlotPart(s) !== part) continue;
    if (s.pinned || s.isPinned || s.combinedGroupId) return null;
    partIndices.push(i);
  }
  if (!partIndices.length) return null;
  const partPeriods = partIndices.reduce((acc, i) => acc + Math.max(1, Number(grid[i].span || 1) || 1), 0);

  // Filter teachers strictly from X dept when subjDeptId is present
  const candidates = (snapshot.teachers || []).filter(t => {
    const tid = String(t.id || t._id);
    if (!tid || tid === oldTid) return false;
    if (subjDeptId) {
      return String(t.departmentId || t.deptId || '').trim() === subjDeptId;
    }
    return true;
  });

  const ignorePart = (cId, sIdx) => cId === cid && partIndices.includes(sIdx);
  for (const candT of candidates) {
    const newTid = String(candT.id || candT._id);
    const newTName = candT.fullName || candT.name || newTid;

    // STF-2: distinct subject-parts for candT in cid
    if (policy.isEnabled('STF-2')) {
      const distinct = new Set();
      for (const s of grid) {
        if (!s || String(s.teacherId || '') !== newTid || s.kind === 'activity' || s.activityId) continue;
        distinct.add(`${s.subjectId}:${getSlotPart(s)}`);
      }
      distinct.add(`${subjId}:${part}`);
      if (distinct.size > 2) continue;
    }

    // STF-5: weekly load check
    if (policy.isEnabled('STF-5')) {
      const ovMax = candT.workloadOverride && Number(candT.workloadOverride.maxPerWeek) > 0 ? Number(candT.workloadOverride.maxPerWeek) : null;
      const maxWk = ovMax || Number(candT.weeklyMax || candT.maxPerWeek || 24) || 24;
      let used = 0;
      for (const oGrid of Object.values(gridsByClass)) {
        for (const s of oGrid || []) {
          if (s && String(s.teacherId || '') === newTid) used += Math.max(1, Number(s.span || 1) || 1);
        }
      }
      if (used + partPeriods > maxWk) continue;
    }

    // Check candT is free and valid at EVERY slot of this subject-part
    const allSlotsOk = partIndices.every(i => {
      const s = grid[i];
      const probe = { ...s, teacherId: newTid, teacherName: newTName };
      return isPlacementValid({
        slot: probe,
        cid,
        day: s.day,
        period: Number(s.period),
        hallId: String(s.hallId || s.roomId || ''),
        gridsByClass,
        classTimingMap,
        snapshot,
        policy,
        teacherById,
        ignorePred: ignorePart
      });
    });
    if (!allSlotsOk) continue;

    for (const i of partIndices) {
      grid[i].teacherId = newTid;
      grid[i].teacherName = newTName;
      grid[i].teacher = newTName;
    }
    return {
      resolved: true,
      strategy: 'restaff',
      label: 'Reassigned teacher (last option)',
      classId: cid,
      className,
      summary: `No period swap or free slot available; changed ${oldTeacherName} to ${newTName} for ${getSlotLabel(targetSlot)} in ${className}.`
    };
  }
  return null;
}

/**
 * Resolves mixed-option clashes via move -> 2-period swap -> room change -> last-resort teacher reassignment.
 * When previewOnly=true, returns detailed alternate methods without mutating persisted DB records.
 */
async function resolveMixedClashes({
  runId,
  selections = [],
  previewOnly = true,
  targetClashKey = '',
  runDoc = null,
  snapshot = null,
  actor = null
}) {
  const rawRun = runDoc || (ttAccess.isModelQueryable(M.AutoGenRun, 'findById') ? await M.AutoGenRun.findById(runId).lean() : null);
  if (!rawRun) {
    const err = new Error('AutoGen run not found.');
    err.status = 404;
    err.code = 'RUN_NOT_FOUND';
    throw err;
  }
  const run = await optionWorkspacesSvc.hydrateRunOptionsFromWorkspaces(rawRun);

  const classResults = Array.isArray(run.classResults) ? run.classResults : [];
  const selMap = new Map();
  for (const s of selections) {
    selMap.set(String(s.classId), Number(s.option));
  }

  const isAppliedRun = Boolean(run.applyState && (run.applyState.appliedAt || run.applyState.status === 'applied'));
  const selectionsMatchChosen = classResults.every(cr => Number(cr.chosenOption || 0) > 0 && Number(cr.chosenOption) === Number(selMap.get(String(cr.classId)) || cr.chosenOption));
  const liveDraftByClass = new Map();
  if (isAppliedRun && selectionsMatchChosen && !snapshot && run.workspaceId && ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'find')) {
    try {
      const qLive = M.WorkspaceClassDraft.find({ workspaceId: run.workspaceId });
      const liveDrafts = (typeof qLive?.lean === 'function' ? await qLive.lean() : await qLive) || [];
      for (const d of liveDrafts) {
        if (d && d.classId && Array.isArray(d.grid) && d.grid.length > 0) {
          liveDraftByClass.set(String(d.classId), TTBlocks.blocksOf(d.grid));
        }
      }
    } catch (_) {}
  }

  const gridsByClass = {};
  const optionByClass = {};
  const classNameMap = new Map();
  for (const cr of classResults) {
    const cid = String(cr.classId);
    const optNum = selMap.get(cid) || Number(cr.chosenOption || 1);
    const optObj = (cr.options || []).find(o => Number(o.option) === optNum) || (cr.options || [])[0];
    optionByClass[cid] = optNum;
    classNameMap.set(cid, cr.className || cid);
    const liveGrid = liveDraftByClass.get(cid);
    gridsByClass[cid] = JSON.parse(JSON.stringify(liveGrid || ((optObj && Array.isArray(optObj.grid)) ? optObj.grid : [])));
  }

  const freshSnapshot = snapshot || await buildWorkspaceSnapshot({
    workspaceId: String(run.workspaceId),
    scope: run.scope || 'batch',
    targetClassId: run.targetClassId ? String(run.targetClassId) : null,
    saturdayMode: run.saturdayMode || 'Mode 1'
  });

  if (freshSnapshot && Array.isArray(freshSnapshot.timingSets) && freshSnapshot.timingSets.length) {
    TTTime.applyTimingSets(freshSnapshot.timingSets);
  }
  const policy = buildConditionPolicy(run.conditions || [], freshSnapshot.enabledRules || null);
  const classTimingMap = new Map();
  for (const c of freshSnapshot.classes || []) {
    classTimingMap.set(String(c.id || c._id), c.timingSetCode || 'SET_1');
  }
  for (const cid of Object.keys(freshSnapshot.classConfigs || {})) {
    classTimingMap.set(cid, freshSnapshot.classConfigs[cid].timingSetCode || classTimingMap.get(cid) || 'SET_1');
  }
  const teacherById = new Map((freshSnapshot.teachers || []).map(t => [String(t.id || t._id), t]));
  const teacherNameMap = new Map((freshSnapshot.teachers || []).map(t => [String(t.id || t._id), t.fullName || t.name || '']));
  const hallNameMap = new Map((freshSnapshot.halls || []).map(h => [String(h.id || h._id), h.hallNo || h.name || '']));

  const initialClashes = detectCrossClassClashes(gridsByClass, classTimingMap, classNameMap, teacherNameMap, hallNameMap, optionByClass);
  const resolutions = [];
  const unsolvableKeys = new Set();

  const targetKey = String(targetClashKey || '').trim();
  for (let step = 0; step < 40; step++) {
    const current = detectCrossClassClashes(gridsByClass, classTimingMap, classNameMap, teacherNameMap, hallNameMap, optionByClass)
      .filter(c => !unsolvableKeys.has(c.key) && (!targetKey || c.key === targetKey));
    if (!current.length) break;

    const clash = current[0];
    let fix = tryMoveSlotToEmpty(clash, 'B', gridsByClass, classTimingMap, freshSnapshot, policy, teacherById)
      || tryMoveSlotToEmpty(clash, 'A', gridsByClass, classTimingMap, freshSnapshot, policy, teacherById);

    if (!fix) {
      fix = trySwapTwoPeriods(clash, 'B', gridsByClass, classTimingMap, freshSnapshot, policy, teacherById)
        || trySwapTwoPeriods(clash, 'A', gridsByClass, classTimingMap, freshSnapshot, policy, teacherById);
    }

    if (!fix && clash.type === 'hall') {
      fix = tryReassignHall(clash, 'B', gridsByClass, classTimingMap, freshSnapshot, policy, teacherById)
        || tryReassignHall(clash, 'A', gridsByClass, classTimingMap, freshSnapshot, policy, teacherById);
    }

    if (!fix && clash.type === 'teacher') {
      fix = tryRestaffSubjectAsLastResort(clash, 'B', gridsByClass, classTimingMap, freshSnapshot, policy, teacherById)
        || tryRestaffSubjectAsLastResort(clash, 'A', gridsByClass, classTimingMap, freshSnapshot, policy, teacherById);
    }

    if (fix) {
      resolutions.push({ clash, ...fix });
      if (targetKey) break;
    } else {
      unsolvableKeys.add(clash.key);
      resolutions.push({
        clash,
        resolved: false,
        strategy: 'unresolved',
        label: 'No automatic fix available',
        classId: clash.classIdB,
        className: clash.classB,
        summary: 'No free slot, 2-period swap, free classroom, or same-department replacement teacher satisfies all hard constraints.'
      });
      if (targetKey) break;
    }
  }

  const remainingClashes = detectCrossClassClashes(gridsByClass, classTimingMap, classNameMap, teacherNameMap, hallNameMap, optionByClass);
  const resolvedCount = resolutions.filter(r => r.resolved).length;

  if (!previewOnly && resolvedCount > 0 && ttAccess.isModelQueryable(M.AutoGenRun, 'updateOne')) {
    const updatedResults = classResults.map(cr => {
      const cid = String(cr.classId);
      const pickedOpt = optionByClass[cid];
      return {
        ...cr,
        options: (cr.options || []).map(o => {
          if (Number(o.option) !== pickedOpt) return o;
          return { ...o, grid: gridsByClass[cid] || o.grid };
        })
      };
    });
    await M.AutoGenRun.updateOne(
      { _id: run._id },
      { $set: { classResults: updatedResults, 'optionWorkspaces.syncedAt': null } }
    );
    await optionWorkspacesSvc.syncOptionWorkspacesFromRun(String(run._id), { force: true }).catch(() => {});
    if (isAppliedRun && selectionsMatchChosen && liveDraftByClass.size > 0 && run.workspaceId) {
      for (const cr of classResults) {
        const cid = String(cr.classId);
        if (!liveDraftByClass.has(cid)) continue;
        await applyGridToDraft({
          workspaceId: run.workspaceId,
          classId: cid,
          grid: gridsByClass[cid] || [],
          actor: { _id: actor?._id, name: actor?.name || 'Coordinator' },
          label: 'autogen-clash-fix',
          actionLabel: `Clash Fix resolved overlap in ${cr.className || 'Class'}`
        }).catch(() => {});
      }
    }
    if (run.workspaceId) {
      const resolvedEvents = resolutions
        .filter(r => r && r.resolved)
        .map(r => ({
          type: 'autogen.clash_resolve',
          classId: r.classId || null,
          slotKey: r.clash?.day && r.clash?.periodB ? `${r.clash.day}_${r.clash.periodB}` : '',
          actionLabel: `AutoGen clash resolved (${r.strategy || 'fix'}): ${r.summary || r.label || ''}`.slice(0, 200),
          meta: {
            runId: String(run._id),
            runTrackId: run.trackId || '',
            strategy: r.strategy || '',
            className: r.className || ''
          }
        }));
      const resolverActor = (actor && (actor._id || actor.teacherId))
        ? { _id: actor._id || actor.teacherId, name: actor.name || 'Coordinator' }
        : { _id: run.startedByUserId || run.deptId, name: run.startedBy || 'AutoGen' };
      await recordHistoryEvents({ workspaceId: run.workspaceId, draftId: run.workspaceId }, resolvedEvents, resolverActor).catch(() => {});
    }
  }

  return {
    ok: remainingClashes.length === 0,
    previewOnly: Boolean(previewOnly),
    totalInitialClashes: initialClashes.length,
    resolvedCount,
    remainingClashes,
    resolutions
  };
}

function detectWorkspaceExternalClashes(gridsByClass, snapshot, classTimingMap, classNameMap, teacherNameMap, hallNameMap, scopeSet) {
  const clashes = [];
  for (const [cid, grid] of Object.entries(gridsByClass)) {
    if (scopeSet && !scopeSet.has(cid)) continue;
    const tsA = classTimingMap.get(cid) || 'SET_1';
    const cName = classNameMap.get(cid) || cid;
    (grid || []).forEach((slot, idx) => {
      if (!slot || !slot.day || !slot.period || slot.isSpanContinuation) return;
      const intA = slotInt(slot, tsA);
      for (const ps of snapshot.productionSlots || []) {
        if (!ps || ps.day !== slot.day || ps.isSpanContinuation) continue;
        if (isSameCombinedSession(slot, ps, teacherNameMap, hallNameMap)) continue;
        const intB = slotInt(ps, classTimingMap.get(String(ps.classId || '')) || 'SET_1');
        if (!TTTime.overlaps(intA, intB)) continue;
        if (slotTeachersMatch(slot, ps, teacherNameMap)) {
          const tName = slot.teacherName || slot.teacher || teacherNameMap.get(String(slot.teacherId || '')) || ps.teacherName || ps.teacher || 'Faculty';
          clashes.push({
            key: `PROD|STF-4|${slot.day}|${cid}:${idx}|${ps.classId || ''}`,
            ruleId: 'STF-4',
            type: 'teacher',
            source: 'Production',
            day: slot.day,
            teacherId: String(slot.teacherId || ''),
            teacherName: tName,
            classIdA: cid,
            classIdB: '',
            classA: cName,
            classB: ps.className || 'Production',
            subjectA: getSlotLabel(slot),
            periodA: Number(slot.period),
            slotIndexA: idx,
            reason: `${tName} in ${cName} (${getSlotLabel(slot)}, P${slot.period}) clashes with ${ps.className || 'Production'} (P${ps.period}) on ${slot.day}.`
          });
        }
        if (slotRoomsMatch(slot, ps, hallNameMap)) {
          const hid = String(slot.hallId || slot.roomId || '');
          const hName = slot.room || slot.hallNo || ps.room || ps.hallNo || hallNameMap.get(hid) || 'Room';
          clashes.push({
            key: `PROD|HALL-2|${slot.day}|${cid}:${idx}|${ps.classId || ''}`,
            ruleId: 'HALL-2',
            type: 'hall',
            source: 'Production',
            day: slot.day,
            hallId: hid,
            hallName: hName,
            classIdA: cid,
            classIdB: '',
            classA: cName,
            classB: ps.className || 'Production',
            subjectA: getSlotLabel(slot),
            periodA: Number(slot.period),
            slotIndexA: idx,
            reason: `Room ${hName} in ${cName} (${getSlotLabel(slot)}, P${slot.period}) clashes with ${ps.className || 'Production'} (P${ps.period}) on ${slot.day}.`
          });
        }
      }
    });
  }
  return clashes;
}

async function resolveWorkspaceClashes({
  workspaceId,
  classIds = [],
  previewOnly = true,
  actor = null
}) {
  const freshSnapshot = await buildWorkspaceSnapshot({ workspaceId: String(workspaceId), scope: 'batch' });
  const drafts = ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'find')
    ? await M.WorkspaceClassDraft.find({ workspaceId }).lean()
    : [];
  const scopeSet = (Array.isArray(classIds) && classIds.length) ? new Set(classIds.map(String)) : null;

  const gridsByClass = {};
  const optionByClass = {};
  const classNameMap = new Map();
  for (const d of drafts || []) {
    if (!d || !d.classId || !Array.isArray(d.grid) || !d.grid.length) continue;
    const cid = String(d.classId);
    gridsByClass[cid] = JSON.parse(JSON.stringify(TTBlocks.blocksOf(d.grid)));
    optionByClass[cid] = 1;
    classNameMap.set(cid, d.className || cid);
  }

  const classTimingMap = new Map();
  for (const c of freshSnapshot.classes || []) {
    const cid = String(c.id || c._id);
    classTimingMap.set(cid, c.timingSetCode || 'SET_1');
    if (!classNameMap.has(cid)) classNameMap.set(cid, c.name || cid);
  }
  for (const cid of Object.keys(freshSnapshot.classConfigs || {})) {
    classTimingMap.set(cid, freshSnapshot.classConfigs[cid].timingSetCode || classTimingMap.get(cid) || 'SET_1');
  }
  const teacherById = new Map((freshSnapshot.teachers || []).map(t => [String(t.id || t._id), t]));
  const teacherNameMap = new Map((freshSnapshot.teachers || []).map(t => [String(t.id || t._id), t.fullName || t.name || '']));
  const hallNameMap = new Map((freshSnapshot.halls || []).map(h => [String(h.id || h._id), h.hallNo || h.name || '']));
  const policy = buildConditionPolicy([]);

  const findAll = () => {
    const l0 = detectCrossClassClashes(gridsByClass, classTimingMap, classNameMap, teacherNameMap, hallNameMap, optionByClass)
      .filter(c => !scopeSet || scopeSet.has(c.classIdA) || scopeSet.has(c.classIdB));
    const l1 = detectWorkspaceExternalClashes(gridsByClass, freshSnapshot, classTimingMap, classNameMap, teacherNameMap, hallNameMap, scopeSet);
    return [...l0, ...l1];
  };

  const initialClashes = findAll();
  const resolutions = [];
  const unsolvableKeys = new Set();
  const touchedClassIds = new Set();

  for (let step = 0; step < 40; step++) {
    const current = findAll().filter(c => !unsolvableKeys.has(c.key));
    if (!current.length) break;
    const clash = current[0];
    const isProd = clash.source === 'Production';
    let fix = isProd
      ? tryMoveSlotToEmpty(clash, 'A', gridsByClass, classTimingMap, freshSnapshot, policy, teacherById)
      : (tryMoveSlotToEmpty(clash, 'B', gridsByClass, classTimingMap, freshSnapshot, policy, teacherById)
        || tryMoveSlotToEmpty(clash, 'A', gridsByClass, classTimingMap, freshSnapshot, policy, teacherById));
    if (!fix) {
      fix = isProd
        ? trySwapTwoPeriods(clash, 'A', gridsByClass, classTimingMap, freshSnapshot, policy, teacherById)
        : (trySwapTwoPeriods(clash, 'B', gridsByClass, classTimingMap, freshSnapshot, policy, teacherById)
          || trySwapTwoPeriods(clash, 'A', gridsByClass, classTimingMap, freshSnapshot, policy, teacherById));
    }
    if (!fix && clash.type === 'hall') {
      fix = isProd
        ? tryReassignHall(clash, 'A', gridsByClass, classTimingMap, freshSnapshot, policy, teacherById)
        : (tryReassignHall(clash, 'B', gridsByClass, classTimingMap, freshSnapshot, policy, teacherById)
          || tryReassignHall(clash, 'A', gridsByClass, classTimingMap, freshSnapshot, policy, teacherById));
    }
    if (!fix && clash.type === 'teacher') {
      fix = isProd
        ? tryRestaffSubjectAsLastResort(clash, 'A', gridsByClass, classTimingMap, freshSnapshot, policy, teacherById)
        : (tryRestaffSubjectAsLastResort(clash, 'B', gridsByClass, classTimingMap, freshSnapshot, policy, teacherById)
          || tryRestaffSubjectAsLastResort(clash, 'A', gridsByClass, classTimingMap, freshSnapshot, policy, teacherById));
    }
    if (fix) {
      resolutions.push({ clash, ...fix });
      if (fix.classId) touchedClassIds.add(String(fix.classId));
    } else {
      unsolvableKeys.add(clash.key);
      resolutions.push({
        clash,
        resolved: false,
        strategy: 'unresolved',
        label: 'No automatic fix available',
        classId: clash.classIdA,
        className: clash.classA,
        summary: 'No free slot, 2-period swap, free classroom, or same-department replacement teacher satisfies all hard constraints.'
      });
    }
  }

  const remainingClashes = findAll();
  const resolvedCount = resolutions.filter(r => r.resolved).length;

  if (!previewOnly && resolvedCount > 0) {
    for (const cid of touchedClassIds) {
      await applyGridToDraft({
        workspaceId,
        classId: cid,
        grid: gridsByClass[cid] || [],
        actor: { _id: actor?._id, name: actor?.name || 'Coordinator' },
        label: 'publish-clash-fix',
        actionLabel: `Push Clash Fix resolved overlap in ${classNameMap.get(cid) || 'Class'}`
      }).catch(() => {});
    }
  }

  return {
    ok: true,
    previewOnly: Boolean(previewOnly),
    totalInitialClashes: initialClashes.length,
    resolvedCount,
    unresolvedCount: resolutions.filter(r => !r.resolved).length,
    remainingClashes,
    resolutions
  };
}

module.exports = {
  resolveMixedClashes,
  detectCrossClassClashes,
  resolveWorkspaceClashes,
  isPlacementValid,
  candidateHallsForSlot,
  getSlotLabel,
  getSlotPart,
  slotTeachersMatch,
  slotRoomsMatch,
  slotInt
};
