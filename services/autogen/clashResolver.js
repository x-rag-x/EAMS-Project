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
const {
  idOf, spanOf, endOf, roomIdOf, isLabSlot, isActivity, isPinned, partOf, partKeyOf, isLabHall, isHallAvailable,
  homeHallIdOf, workingDaysOf, isTeacherOff, makeError
} = require('./slotKit');
const {
  slotInt, getSlotLabel, slotTeachersMatch, slotRoomsMatch, isSameCombinedSession, lookupsOf, eachOverlap,
  teacherNameOf, hallNameOf, pairClashes
} = require('./slotMatch');

const MAX_STEPS = 40;
const isPlaced = (slot) => Boolean(slot && slot.day && slot.period && !slot.isSpanContinuation);
const isLocked = (slot) => !slot || isPinned(slot) || Boolean(slot.combinedGroupId);
const copyOf = (grid) => JSON.parse(JSON.stringify(grid));
const numericPeriod = (slot) => Number(slot.period);

function detectCrossClassClashes(gridsByClass, classTimingMap, classNameMap, teacherNames, hallNames, optionByClass) {
  const sides = [];
  for (const [cid, grid] of Object.entries(gridsByClass)) {
    const base = { classId: cid, className: classNameMap.get(cid) || cid, option: Number(optionByClass[cid] || 1) };
    (grid || []).forEach((slot, idx) => {
      if (isPlaced(slot)) sides.push({ ...base, slot, idx, interval: slotInt(slot, classTimingMap.get(cid)) });
    });
  }
  const clashes = [];
  eachOverlap(sides, (a, b) => {
    if (isSameCombinedSession(a.slot, b.slot, teacherNames, hallNames)) return;
    clashes.push(...pairClashes(a, b, { teacherNames, hallNames }, numericPeriod, (ruleId, resourceKey) => ({
      head: { key: `${ruleId}|${a.slot.day}|${resourceKey}|${a.classId}:${a.idx}|${b.classId}:${b.idx}` },
      tail: { slotIndexA: a.idx, slotIndexB: b.idx }
    })));
  });
  return clashes;
}

/** Clashes of the draft grids with slots already live in Production. */
function detectProductionClashes({ gridsByClass, snapshot, classTimingMap, teacherNames, hallNames }, classNameMap, scopeSet) {
  const live = (snapshot.productionSlots || [])
    .filter(ps => ps && !ps.isSpanContinuation)
    .map(ps => ({ ps, interval: slotInt(ps, classTimingMap.get(String(ps.classId || ''))) }));
  const clashes = [];
  for (const [cid, grid] of Object.entries(gridsByClass)) {
    if (scopeSet && !scopeSet.has(cid)) continue;
    const classA = classNameMap.get(cid) || cid;
    (grid || []).forEach((slot, idx) => {
      if (!isPlaced(slot)) return;
      const interval = slotInt(slot, classTimingMap.get(cid));
      const label = getSlotLabel(slot);
      for (const { ps, interval: liveInterval } of live) {
        if (ps.day !== slot.day || !TTTime.overlaps(interval, liveInterval)) continue;
        if (isSameCombinedSession(slot, ps, teacherNames, hallNames)) continue;
        const classB = ps.className || 'Production';
        const add = (ruleId, type, resource, lead) => clashes.push({
          key: `PROD|${ruleId}|${slot.day}|${cid}:${idx}|${ps.classId || ''}`,
          ruleId,
          type,
          source: 'Production',
          day: slot.day,
          ...resource,
          classIdA: cid,
          classIdB: '',
          classA,
          classB,
          subjectA: label,
          periodA: Number(slot.period),
          slotIndexA: idx,
          reason: `${lead} in ${classA} (${label}, P${slot.period}) clashes with ${classB} (P${ps.period}) on ${slot.day}.`
        });
        if (slotTeachersMatch(slot, ps, teacherNames)) {
          const teacherName = teacherNameOf(slot, ps, teacherNames);
          add('STF-4', 'teacher', { teacherId: String(slot.teacherId || ''), teacherName }, teacherName);
        }
        if (slotRoomsMatch(slot, ps, hallNames)) {
          const hallName = hallNameOf(slot, ps, hallNames);
          add('HALL-2', 'hall', { hallId: roomIdOf(slot), hallName }, `Room ${hallName}`);
        }
      }
    });
  }
  return clashes;
}

function getLunchPeriodForTs(tsCode) {
  const ts = TTTime.TIMING_SETS && TTTime.TIMING_SETS[tsCode];
  return ts && Number(ts.lunchAfterPeriod) ? Number(ts.lunchAfterPeriod) : 5;
}

const configOf = (snapshot, cid) => (snapshot.classConfigs && snapshot.classConfigs[cid]) || {};
const maxPeriodOf = (cfg) => Math.max(1, Number(cfg.maxPeriod || 9) || 9);

/** Every rule that does not depend on the room: class hours, lunch, the class's own day, and the teacher. */
function isTimeValid({ slot, cid, day, period, gridsByClass, classTimingMap, snapshot, policy, teacherById, ignorePred = null }) {
  const span = spanOf(slot);
  const tsCode = classTimingMap.get(cid) || 'SET_1';
  const maxPeriod = maxPeriodOf(configOf(snapshot, cid));
  const endP = period + span - 1;
  if (period < 1 || endP > maxPeriod) return false;
  if (snapshot.saturdayMode === 'Mode 1' && day === 'Saturday') return false;

  // PER-4 / PER-7: multi-period blocks must not cross lunch
  if (span >= 2 && (policy.isEnabled('PER-4') || policy.isEnabled('PER-7'))) {
    const lunchAfter = getLunchPeriodForTs(tsCode);
    if (period <= lunchAfter && endP > lunchAfter) return false;
  }

  const isLab = isLabSlot(slot);
  const classGrid = gridsByClass[cid] || [];
  for (let i = 0; i < classGrid.length; i++) {
    const s = classGrid[i];
    if (!s || s.day !== day || (ignorePred && ignorePred(cid, i, s))) continue;
    const start = Number(s.period);
    const end = endOf(s);
    if (period <= end && endP >= start) return false;
    const sIsLab = isLabSlot(s);
    // PER-9: theory subject appears at most once per day (forbids single + double AND single + single on same day)
    if (!isLab && !sIsLab && String(s.subjectId || '') === String(slot.subjectId || '')) {
      if (policy.isEnabled('PER-9')) return false;
      const isAdjacent = endP + 1 === start || end + 1 === period;
      if (isAdjacent && (span >= 2 || spanOf(s) >= 2 || s.kind === 'double' || slot.kind === 'double')) return false;
    }
    if (isLab && sIsLab && policy.isEnabled('PER-5')) return false;
  }

  const tid = String(slot.teacherId || '');
  if (tid && isTeacherOff(teacherById.get(tid), day, period, span, tsCode, policy)) return false;

  // STF-8: periods in a row
  if (tid && policy.isEnabled('STF-8')) {
    const teacher = teacherById.get(tid);
    const maxInRow = Number(teacher?.maxConsecutive || teacher?.inARow || 3) || 3;
    const busy = new Set();
    for (let p = period; p <= endP; p++) busy.add(p);
    for (const [oCid, oGrid] of Object.entries(gridsByClass)) {
      (oGrid || []).forEach((s, oi) => {
        if (!s || s.day !== day || String(s.teacherId || '') !== tid || (ignorePred && ignorePred(oCid, oi, s))) return;
        for (let p = Number(s.period); p <= endOf(s); p++) busy.add(p);
      });
    }
    for (let p = 1, inRow = 0; p <= maxPeriod; p++) {
      inRow = busy.has(p) ? inRow + 1 : 0;
      if (inRow > maxInRow) return false;
    }
  }
  return true;
}

/** Slots of other classes, Production and other drafts that overlap this placement. */
function slotsAtSameTime({ slot, cid, day, period, gridsByClass, classTimingMap, snapshot, ignorePred = null }) {
  const interval = TTTime.getSlotInterval({ day, period, span: spanOf(slot) }, classTimingMap.get(cid) || 'SET_1');
  const overlaps = (s, ownerId) => TTTime.overlaps(interval, slotInt(s, classTimingMap.get(ownerId)));
  const found = [];
  for (const [oCid, oGrid] of Object.entries(gridsByClass)) {
    (oGrid || []).forEach((s, oi) => {
      if (s && s.day === day && !(ignorePred && ignorePred(oCid, oi, s)) && overlaps(s, oCid)) found.push(s);
    });
  }
  for (const list of [snapshot.productionSlots, snapshot.draftSlots]) {
    for (const s of list || []) if (s && s.day === day && overlaps(s, String(s.classId || ''))) found.push(s);
  }
  return found;
}

/** The first of `hallIds` this placement can use, or undefined when the time itself does not work. */
function firstValidHall(place, hallIds) {
  if (!hallIds.length || !isTimeValid(place)) return undefined;
  const others = slotsAtSameTime(place);
  if (others.some(s => slotTeachersMatch(place.slot, s))) return undefined;
  return hallIds.find(hid => {
    const there = { ...place.slot, hallId: hid || place.slot.hallId, roomId: hid || place.slot.roomId };
    return !others.some(s => slotRoomsMatch(there, s));
  });
}

function isPlacementValid({ hallId, ...place }) {
  return firstValidHall(place, [String(hallId || '')]) !== undefined;
}

/** Hall id -> the class that has it as its own classroom. */
function primaryOwners(snapshot) {
  const owners = new Map();
  for (const c of snapshot.classes || []) {
    const rid = homeHallIdOf(c);
    if (rid && !owners.has(rid)) owners.set(rid, idOf(c));
  }
  return owners;
}

const usableHalls = (snapshot, policy) => (snapshot.halls || []).filter(h => !policy.isEnabled('HALL-5') || isHallAvailable(h));

/** Usable halls of the slot's own kind: labs for a lab, classrooms for theory. */
function hallsOfSameKind(slot, snapshot, policy) {
  const isLab = isLabSlot(slot);
  return usableHalls(snapshot, policy).filter(h => Boolean(h.isLab || isLabHall(h)) === isLab);
}

function candidateHallsForSlot(slot, cid, snapshot, policy) {
  const halls = usableHalls(snapshot, policy);
  if (isLabSlot(slot)) return policy.isEnabled('HALL-3') ? halls.filter(isLabHall) : halls;

  const rooms = halls.filter(h => !isLabHall(h));
  const homeId = homeHallIdOf((snapshot.classes || []).find(c => idOf(c) === cid));
  const home = homeId && rooms.find(h => idOf(h) === homeId);
  if (home) return [home];
  const owners = primaryOwners(snapshot);
  const unreserved = rooms.filter(r => (owners.get(idOf(r)) || cid) === cid);
  return unreserved.length ? unreserved : rooms;
}

/** Candidate halls with the slot's current hall first. */
function hallsCurrentFirst(slot, cid, snapshot, policy) {
  const halls = candidateHallsForSlot(slot, cid, snapshot, policy);
  const isCurrent = (h) => idOf(h) === roomIdOf(slot);
  return [...halls.filter(isCurrent), ...halls.filter(h => !isCurrent(h))];
}

/** The class's working days; Saturday is left out in Saturday Mode 1. */
const openDaysOf = (cfg, snapshot) => workingDaysOf(cfg).filter(d => !(snapshot.saturdayMode === 'Mode 1' && d === 'Saturday'));

function clashSide(clash, side, gridsByClass) {
  const cid = clash[`classId${side}`];
  const idx = clash[`slotIndex${side}`];
  const grid = gridsByClass[cid] || [];
  return { cid, idx, grid, slot: grid[idx], className: clash[`class${side}`] };
}

function placeAt(slot, day, period, hallId, room) {
  Object.assign(slot, { day, period, spanRootPeriod: period, spanIndex: 0, isSpanContinuation: false, hallId, roomId: hallId, room });
}

const solved = (strategy, label, { cid, className }, summary) => ({ resolved: true, strategy, label, classId: cid, className, summary });

function tryMoveSlotToEmpty(ctx, side) {
  const { snapshot, policy } = ctx;
  const { cid, idx, slot, className } = side;
  if (isLocked(slot)) return null;
  const cfg = configOf(snapshot, cid);
  const halls = hallsCurrentFirst(slot, cid, snapshot, policy);
  const hallIds = halls.map(idOf);
  const ignorePred = (cId, sIdx) => cId === cid && sIdx === idx;
  for (const day of openDaysOf(cfg, snapshot)) {
    for (let period = 1; period <= maxPeriodOf(cfg); period++) {
      if (day === slot.day && period === Number(slot.period)) continue;
      const hid = firstValidHall({ ...ctx, slot, cid, day, period, ignorePred }, hallIds);
      if (hid === undefined) continue;
      const hall = halls[hallIds.indexOf(hid)];
      const from = `${slot.day} P${Number(slot.period)}`;
      const oldRoom = slot.room || '';
      const newRoom = hall.hallNo || hall.name || oldRoom;
      placeAt(slot, day, period, hid, newRoom);
      return solved('move', 'Altered slots, now clash is solved', side,
        `Moved ${getSlotLabel(slot)} in ${className} from ${from} to ${day} P${period}${newRoom && newRoom !== oldRoom ? ` (Room ${newRoom})` : ''}; clash solved.`);
    }
  }
  return null;
}

function trySwapTwoPeriods(ctx, side) {
  const { snapshot, policy } = ctx;
  const { cid, idx, grid, slot: s1, className } = side;
  if (isLocked(s1)) return null;
  const { day: d1 } = s1;
  const p1 = Number(s1.period);
  const halls1 = candidateHallsForSlot(s1, cid, snapshot, policy);

  for (let idx2 = 0; idx2 < grid.length; idx2++) {
    const s2 = grid[idx2];
    if (idx2 === idx || isLocked(s2) || spanOf(s2) !== spanOf(s1)) continue;
    const { day: d2 } = s2;
    const p2 = Number(s2.period);
    if (d1 === d2 && p1 === p2) continue;
    const ignorePred = (cId, sIdx) => cId === cid && (sIdx === idx || sIdx === idx2);
    const pick = (slot, day, period, halls) => {
      const hid = firstValidHall({ ...ctx, slot, cid, day, period, ignorePred }, halls.map(idOf));
      return hid === undefined ? null : halls.find(h => idOf(h) === hid);
    };
    const h1 = pick(s1, d2, p2, halls1);
    const h2 = h1 && pick(s2, d1, p1, candidateHallsForSlot(s2, cid, snapshot, policy));
    if (!h2) continue;
    placeAt(s1, d2, p2, idOf(h1), h1.hallNo || h1.name || s1.room);
    placeAt(s2, d1, p1, idOf(h2), h2.hallNo || h2.name || s2.room);
    return solved('swap', 'Swapped two periods, solved clash', side,
      `Swapped ${getSlotLabel(s1)} (${d1} P${p1}) with ${getSlotLabel(s2)} (${d2} P${p2}) in ${className}; clash solved.`);
  }
  return null;
}

function tryReassignHall(ctx, side, clash) {
  const { snapshot, policy } = ctx;
  const { cid, idx, slot, className } = side;
  if (clash.type !== 'hall' || isLocked(slot)) return null;
  const owners = primaryOwners(snapshot);
  const isLab = isLabSlot(slot);
  const curHid = roomIdOf(slot);
  if (!isLab && owners.get(curHid) === cid) return null; // Never move a class out of its own primary classroom
  const halls = hallsOfSameKind(slot, snapshot, policy)
    // Never steal another class's primary classroom
    .filter(h => idOf(h) !== curHid && (isLab || (owners.get(idOf(h)) || cid) === cid));
  const hid = firstValidHall({
    ...ctx, slot, cid, day: slot.day, period: Number(slot.period), ignorePred: (cId, sIdx) => cId === cid && sIdx === idx
  }, halls.map(idOf));
  if (hid === undefined) return null;
  const hall = halls.find(h => idOf(h) === hid);
  const oldRoom = slot.room || clash.hallName || 'Room';
  const room = hall.hallNo || hall.name || hid;
  Object.assign(slot, { hallId: hid, roomId: hid, room });
  return solved('room', 'Changed classroom, solved clash', side,
    `Moved ${className} (${getSlotLabel(slot)}) on ${slot.day} P${slot.period} from Room ${oldRoom} to free Room ${room}.`);
}

function tryRestaffSubjectAsLastResort(ctx, side, clash) {
  const { gridsByClass, snapshot, policy } = ctx;
  const { cid, grid, slot: target, className } = side;
  if (clash.type !== 'teacher' || isLocked(target)) return null;

  const partKey = partKeyOf({ ...target, subjectId: String(target.subjectId || '') });
  const subjId = String(target.subjectId || '');
  const oldTid = String(target.teacherId || '');
  const oldName = clash.teacherName || target.teacherName || target.teacher || 'Current teacher';

  // Every slot of this class, subject and part moves together, to preserve STF-1
  const indices = [];
  for (let i = 0; i < grid.length; i++) {
    const s = grid[i];
    if (!s || String(s.subjectId || '') !== subjId || partOf(s) !== partOf(target)) continue;
    if (isLocked(s)) return null;
    indices.push(i);
  }
  const partPeriods = indices.reduce((sum, i) => sum + spanOf(grid[i]), 0);
  const ignorePred = (cId, sIdx) => cId === cid && indices.includes(sIdx);

  // Only teachers of the subject's own department, when it has one
  const isSubject = (s) => idOf(s) === subjId;
  const subject = (configOf(snapshot, cid).subjects || []).find(isSubject) || (snapshot.subjects || []).find(isSubject) || {};
  const deptOf = (doc) => String(doc.departmentId || doc.deptId || '').trim();
  const subjDeptId = deptOf(subject);

  for (const teacher of snapshot.teachers || []) {
    const tid = idOf(teacher);
    if (!tid || tid === oldTid || (subjDeptId && deptOf(teacher) !== subjDeptId)) continue;
    const name = teacher.fullName || teacher.name || tid;

    // STF-2: at most two subject-parts for one teacher in one class
    if (policy.isEnabled('STF-2')) {
      const parts = new Set([partKey]);
      for (const s of grid) if (s && String(s.teacherId || '') === tid && !isActivity(s)) parts.add(partKeyOf(s));
      if (parts.size > 2) continue;
    }

    // STF-5: weekly load
    if (policy.isEnabled('STF-5')) {
      const override = Number(teacher.workloadOverride && teacher.workloadOverride.maxPerWeek);
      const maxWeek = override > 0 ? override : Number(teacher.weeklyMax || teacher.maxPerWeek || 24) || 24;
      let used = partPeriods;
      for (const g of Object.values(gridsByClass)) {
        for (const s of g || []) if (s && String(s.teacherId || '') === tid) used += spanOf(s);
      }
      if (used > maxWeek) continue;
    }

    const isFreeEverywhere = indices.every(i => isPlacementValid({
      ...ctx, slot: { ...grid[i], teacherId: tid, teacherName: name }, cid,
      day: grid[i].day, period: Number(grid[i].period), hallId: roomIdOf(grid[i]), ignorePred
    }));
    if (!isFreeEverywhere) continue;

    for (const i of indices) Object.assign(grid[i], { teacherId: tid, teacherName: name, teacher: name });
    return solved('restaff', 'Reassigned teacher (last option)', side,
      `No period swap or free slot available; changed ${oldName} to ${name} for ${getSlotLabel(target)} in ${className}.`);
  }
  return null;
}

const FIXES = [tryMoveSlotToEmpty, trySwapTwoPeriods, tryReassignHall, tryRestaffSubjectAsLastResort];

function fixClash(ctx, clash) {
  // A clash with Production can only be fixed on the draft's own side
  const sides = clash.source === 'Production' ? ['A'] : ['B', 'A'];
  for (const attempt of FIXES) {
    for (const side of sides) {
      const fix = attempt(ctx, clashSide(clash, side, ctx.gridsByClass), clash);
      if (fix) return fix;
    }
  }
  return null;
}

/** Fixes the first open clash until none is left; `blame` is the side ('A' or 'B') an unsolved clash is filed under. */
function solveClashes(ctx, findClashes, { blame, once = false }) {
  const resolutions = [];
  const unsolvable = new Set();
  for (let step = 0; step < MAX_STEPS; step++) {
    const clash = findClashes().find(c => !unsolvable.has(c.key));
    if (!clash) break;
    const fix = fixClash(ctx, clash);
    if (!fix) unsolvable.add(clash.key);
    resolutions.push({
      clash,
      ...(fix || {
        resolved: false,
        strategy: 'unresolved',
        label: 'No automatic fix available',
        classId: clash[`classId${blame}`],
        className: clash[`class${blame}`],
        summary: 'No free slot, 2-period swap, free classroom, or same-department replacement teacher satisfies all hard constraints.'
      })
    });
    if (once) break;
  }
  return resolutions;
}

function contextOf(gridsByClass, snapshot, policy) {
  const { timing, ...lookups } = lookupsOf(snapshot);
  return { gridsByClass, snapshot, policy, classTimingMap: timing, ...lookups };
}

const editorOf = (actor) => ({ _id: actor?._id, name: actor?.name || 'Coordinator' });

/** Writes the repaired option grids to the run, its option workspaces, the live drafts and the history. */
async function saveMixedFixes({ run, classResults, ctx, optionByClass, liveGrids, resolutions, actor }) {
  const { gridsByClass } = ctx;
  await M.AutoGenRun.updateOne({ _id: run._id }, {
    $set: {
      classResults: classResults.map(cr => {
        const cid = String(cr.classId);
        return {
          ...cr,
          options: (cr.options || []).map(o => (Number(o.option) === optionByClass[cid] ? { ...o, grid: gridsByClass[cid] || o.grid } : o))
        };
      }),
      'optionWorkspaces.syncedAt': null
    }
  });
  await optionWorkspacesSvc.syncOptionWorkspacesFromRun(String(run._id), { force: true }).catch(() => {});
  if (!run.workspaceId) return;

  for (const cr of classResults) {
    const cid = String(cr.classId);
    if (!liveGrids.has(cid)) continue;
    await applyGridToDraft({
      workspaceId: run.workspaceId,
      classId: cid,
      grid: gridsByClass[cid] || [],
      actor: editorOf(actor),
      label: 'autogen-clash-fix',
      actionLabel: `Clash Fix resolved overlap in ${cr.className || 'Class'}`
    }).catch(() => {});
  }
  const events = resolutions.filter(r => r.resolved).map(r => ({
    type: 'autogen.clash_resolve',
    classId: r.classId || null,
    slotKey: r.clash?.day && r.clash?.periodB ? `${r.clash.day}_${r.clash.periodB}` : '',
    actionLabel: `AutoGen clash resolved (${r.strategy || 'fix'}): ${r.summary || r.label || ''}`.slice(0, 200),
    meta: { runId: String(run._id), runTrackId: run.trackId || '', strategy: r.strategy || '', className: r.className || '' }
  }));
  const author = (actor && (actor._id || actor.teacherId))
    ? { _id: actor._id || actor.teacherId, name: actor.name || 'Coordinator' }
    : { _id: run.startedByUserId || run.deptId, name: run.startedBy || 'AutoGen' };
  await recordHistoryEvents({ workspaceId: run.workspaceId, draftId: run.workspaceId }, events, author).catch(() => {});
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
  if (!rawRun) throw makeError(404, 'RUN_NOT_FOUND', 'AutoGen run not found.');
  const run = await optionWorkspacesSvc.hydrateRunOptionsFromWorkspaces(rawRun);

  const classResults = Array.isArray(run.classResults) ? run.classResults : [];
  const chosen = new Map(selections.map(s => [String(s.classId), Number(s.option)]));
  const liveGrids = snapshot
    ? new Map()
    : await optionWorkspacesSvc.loadAppliedGrids(run, cr => chosen.get(String(cr.classId)) || cr.chosenOption);

  const gridsByClass = {};
  const optionByClass = {};
  const classNameMap = new Map();
  for (const cr of classResults) {
    const cid = String(cr.classId);
    const optNum = chosen.get(cid) || Number(cr.chosenOption || 1);
    const opt = (cr.options || []).find(o => Number(o.option) === optNum) || (cr.options || [])[0];
    optionByClass[cid] = optNum;
    classNameMap.set(cid, cr.className || cid);
    gridsByClass[cid] = copyOf(liveGrids.get(cid) || (opt && Array.isArray(opt.grid) ? opt.grid : []));
  }

  const fresh = snapshot || await buildWorkspaceSnapshot({
    workspaceId: String(run.workspaceId),
    scope: run.scope || 'batch',
    targetClassId: run.targetClassId ? String(run.targetClassId) : null,
    saturdayMode: run.saturdayMode || 'Mode 1'
  });
  if (Array.isArray(fresh.timingSets) && fresh.timingSets.length) TTTime.applyTimingSets(fresh.timingSets);

  const ctx = contextOf(gridsByClass, fresh, buildConditionPolicy(run.conditions || [], fresh.enabledRules || null));
  const findAll = () => detectCrossClassClashes(gridsByClass, ctx.classTimingMap, classNameMap, ctx.teacherNames, ctx.hallNames, optionByClass);
  const targetKey = String(targetClashKey || '').trim();

  const totalInitialClashes = findAll().length;
  const resolutions = solveClashes(ctx, () => findAll().filter(c => !targetKey || c.key === targetKey), { blame: 'B', once: Boolean(targetKey) });
  const remainingClashes = findAll();
  const resolvedCount = resolutions.filter(r => r.resolved).length;

  if (!previewOnly && resolvedCount > 0 && ttAccess.isModelQueryable(M.AutoGenRun, 'updateOne')) {
    await saveMixedFixes({ run, classResults, ctx, optionByClass, liveGrids, resolutions, actor });
  }

  return {
    ok: remainingClashes.length === 0,
    previewOnly: Boolean(previewOnly),
    totalInitialClashes,
    resolvedCount,
    remainingClashes,
    resolutions
  };
}

async function resolveWorkspaceClashes({ workspaceId, classIds = [], previewOnly = true, actor = null }) {
  const snapshot = await buildWorkspaceSnapshot({ workspaceId: String(workspaceId), scope: 'batch' });
  const drafts = ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'find')
    ? await M.WorkspaceClassDraft.find({ workspaceId }).lean()
    : [];
  const scopeSet = (Array.isArray(classIds) && classIds.length) ? new Set(classIds.map(String)) : null;

  const gridsByClass = {};
  const classNameMap = new Map((snapshot.classes || []).map(c => [idOf(c), c.name || idOf(c)]));
  for (const d of drafts || []) {
    if (!d || !d.classId || !Array.isArray(d.grid) || !d.grid.length) continue;
    const cid = String(d.classId);
    gridsByClass[cid] = copyOf(TTBlocks.blocksOf(d.grid));
    classNameMap.set(cid, d.className || cid);
  }

  const ctx = contextOf(gridsByClass, snapshot, buildConditionPolicy([]));
  const findAll = () => [
    ...detectCrossClassClashes(gridsByClass, ctx.classTimingMap, classNameMap, ctx.teacherNames, ctx.hallNames, {})
      .filter(c => !scopeSet || scopeSet.has(c.classIdA) || scopeSet.has(c.classIdB)),
    ...detectProductionClashes(ctx, classNameMap, scopeSet)
  ];

  const totalInitialClashes = findAll().length;
  const resolutions = solveClashes(ctx, findAll, { blame: 'A' });
  const remainingClashes = findAll();
  const fixed = resolutions.filter(r => r.resolved);

  if (!previewOnly) {
    for (const cid of new Set(fixed.map(r => String(r.classId)))) {
      await applyGridToDraft({
        workspaceId,
        classId: cid,
        grid: gridsByClass[cid] || [],
        actor: editorOf(actor),
        label: 'publish-clash-fix',
        actionLabel: `Push Clash Fix resolved overlap in ${classNameMap.get(cid) || 'Class'}`
      }).catch(() => {});
    }
  }

  return {
    ok: true,
    previewOnly: Boolean(previewOnly),
    totalInitialClashes,
    resolvedCount: fixed.length,
    unresolvedCount: resolutions.length - fixed.length,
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
  hallsOfSameKind,
  hallsCurrentFirst,
  openDaysOf,
  getSlotLabel,
  getSlotPart: partOf,
  slotTeachersMatch,
  slotRoomsMatch,
  slotInt
};
