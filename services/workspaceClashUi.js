/**
 * services/workspaceClashUi.js
 * Provides per-clash weekly schedule inspection and up to 3 concrete fix candidates
 * for the Conflict & Verification Center Clashes tab, reusing clashResolver primitives.
 */
'use strict';

const M = require('../models');
const TTBlocks = require('../utils/spanBlocks');
const TTTime = require('../public/js/shared/ttTime.shared');
const ttAccess = require('./ttAccess');
const { applyGridToDraft } = require('./draftApply');
const { recordHistoryEvents } = require('./draftOps');
const { buildWorkspaceSnapshot } = require('./autogen/snapshot');
const { buildConditionPolicy } = require('./autogen/conditions');
const clashResolver = require('./autogen/clashResolver');
const { spanOf, endOf, roomIdOf, idOf, isPinned } = require('./autogen/slotKit');
const { lookupsOf } = require('./autogen/slotMatch');

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SHORT_DAY = { Monday: 'Mon', Tuesday: 'Tue', Wednesday: 'Wed', Thursday: 'Thu', Friday: 'Fri', Saturday: 'Sat' };

function normDay(raw) {
  const s = String(raw || '').trim().toLowerCase();
  return DAYS.find(d => d.toLowerCase() === s || d.slice(0, 3).toLowerCase() === s) || String(raw || '');
}

/** The slot is on this day and its block includes this period. */
const covers = (s, day, period) => Boolean(s && normDay(s.day) === day && Number(s.period) <= period && endOf(s) >= period);

function formatSlotMeta(slot, className = '') {
  if (!slot) return '';
  const dShort = SHORT_DAY[normDay(slot.day)] || String(slot.day || '').slice(0, 3);
  const p = Number(slot.period || 1);
  const sp = spanOf(slot);
  const pLbl = sp > 1 ? `P${p} to P${p + sp - 1}` : `P${p}`;
  const parts = [
    `${dShort} ${pLbl}`,
    slot.room || slot.hallNo || '',
    slot.teacherName || slot.teacher || ''
  ].filter(Boolean);
  return (className ? `${className} · ` : '') + parts.join(' · ');
}

function buildResourceWeekGrid({
  kind,
  teacherId,
  teacherName,
  roomId,
  roomName,
  clashDay,
  clashPeriod,
  gridsByClass,
  classNameMap,
  snapshot,
  optionSlots = []
}) {
  const isHall = kind === 'hall' || kind === 'room';
  const targetTeacher = { teacherId, teacherName, teacher: teacherName };
  const targetRoom = { hallId: roomId, roomId, room: roomName, hallNo: roomName };
  const optionSet = new Set(optionSlots.map(o => `${normDay(o.day)}_${Number(o.period)}`));

  const busyMap = new Map();
  const recordSlot = (slot, cName) => {
    if (!slot || !slot.day || !slot.period || slot.isSpanContinuation) return;
    const match = isHall
      ? clashResolver.slotRoomsMatch(slot, targetRoom)
      : clashResolver.slotTeachersMatch(slot, targetTeacher);
    if (!match) return;
    const day = normDay(slot.day);
    for (let off = 0; off < spanOf(slot); off++) {
      const k = `${day}_${Number(slot.period) + off}`;
      if (!busyMap.has(k)) busyMap.set(k, []);
      busyMap.get(k).push({
        className: cName || slot.className || 'Class',
        label: clashResolver.getSlotLabel(slot)
      });
    }
  };

  for (const [cid, grid] of Object.entries(gridsByClass)) {
    const cName = classNameMap.get(cid) || cid;
    for (const s of grid || []) recordSlot(s, cName);
  }
  for (const ps of snapshot.productionSlots || []) {
    const cIdStr = String(ps.classId || '');
    if (cIdStr && gridsByClass[cIdStr]) continue;
    recordSlot(ps, ps.className || 'Live');
  }

  const cDay = normDay(clashDay);
  const cPer = Number(clashPeriod || 0);

  return DAYS.map(day => ({
    day: SHORT_DAY[day] || day.slice(0, 3),
    fullDay: day,
    cells: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(p => {
      const k = `${day}_${p}`;
      const hits = busyMap.get(k) || [];
      if (day === cDay && p === cPer) {
        return { a: 'Clash', b: `${Math.max(2, hits.length)} classes`, t: 'clash' };
      }
      if (optionSet.has(k) && hits.length === 0) {
        return { a: 'Free', b: 'option', t: 'pick' };
      }
      if (hits.length > 0) {
        return {
          a: hits[0].className,
          b: isHall ? (hits[0].label || 'Lab') : (hits[0].label || 'class'),
          t: hits.length > 1 ? 'clash' : 'busy'
        };
      }
      return { a: '', b: '', t: 'free' };
    })
  }));
}

function collectCandidateFixes({
  kind,
  day,
  period,
  classId,
  otherClassId,
  gridsByClass,
  classNameMap,
  classTimingMap,
  snapshot,
  policy,
  teacherById
}) {
  const isHall = kind === 'hall' || kind === 'room';
  const targetDay = normDay(day);
  const targetPeriod = Number(period || 0);
  const candidates = [];
  const optionSlots = [];
  const seen = new Set();

  const addFix = (key, fix) => {
    if (seen.has(key) || candidates.length >= 3) return false;
    seen.add(key);
    candidates.push({ id: key, ...fix });
    return true;
  };

  const tryOnSide = (cid) => {
    if (!cid || !gridsByClass[cid]) return;
    const grid = gridsByClass[cid];
    const idx = grid.findIndex(s => covers(s, targetDay, targetPeriod));
    if (idx < 0) return;
    const slot = grid[idx];
    if (isPinned(slot) || slot.combinedGroupId) return;
    const cName = classNameMap.get(cid) || cid;
    const subjLabel = clashResolver.getSlotLabel(slot);
    const ignoreSelf = (cId, sIdx) => cId === cid && sIdx === idx;
    const curHid = roomIdOf(slot);
    const dayLabel = SHORT_DAY[normDay(slot.day)] || slot.day;
    const isFree = (change, day, period, hallId) => clashResolver.isPlacementValid({
      slot: { ...slot, ...change }, cid, day, period, hallId, gridsByClass, classTimingMap, snapshot, policy, teacherById, ignorePred: ignoreSelf
    });
    const inHall = (hallId, room) => ({ hallId, roomId: hallId, room, hallNo: room });

    // 1. Hall reassignments first when it is a hall clash
    if (isHall) {
      for (const h of clashResolver.hallsOfSameKind(slot, snapshot, policy)) {
        const hid = idOf(h);
        const newRoom = h.hallNo || h.name || hid;
        if (hid === curHid || !isFree(inHall(hid, newRoom), slot.day, Number(slot.period), hid)) continue;
        addFix(`room:${cid}:${hid}`, {
          title: `Move ${cName} to ${newRoom}`,
          desc: `Free on ${dayLabel} P${slot.period}${Number(slot.span || 1) > 1 ? ` to P${Number(slot.period) + Number(slot.span) - 1}` : ''}`,
          classId: cid,
          strategy: 'room',
          payload: { slotIndex: idx, day: slot.day, period: Number(slot.period), hallId: hid, room: newRoom }
        });
      }
    }

    // 2. Move to empty slot
    const cfg = (snapshot.classConfigs && snapshot.classConfigs[cid]) || {};
    const maxPeriod = Math.max(1, Number(cfg.maxPeriod || 9) || 9);
    const halls = clashResolver.hallsCurrentFirst(slot, cid, snapshot, policy);

    for (const d of clashResolver.openDaysOf(cfg, snapshot)) {
      for (let p = 1; p <= maxPeriod && candidates.length < 3; p++) {
        if (normDay(d) === targetDay && p === Number(slot.period)) continue;
        const roomOf = (h) => h.hallNo || h.name || slot.room || '';
        const hall = halls.find(h => isFree(inHall(idOf(h), roomOf(h)), d, p, idOf(h)));
        if (!hall) continue;
        const newRoom = roomOf(hall);
        const isAdded = addFix(`move:${cid}:${d}:${p}`, {
          title: `Move ${cName} ${subjLabel} to ${SHORT_DAY[normDay(d)] || d} P${p}`,
          desc: `${cName}${slot.teacher ? `, ${slot.teacher}` : ''} and ${newRoom || 'room'} are all free`,
          classId: cid,
          strategy: 'move',
          payload: { slotIndex: idx, fromDay: slot.day, fromPeriod: Number(slot.period), toDay: d, toPeriod: p, hallId: idOf(hall), room: newRoom }
        });
        if (isAdded) optionSlots.push({ day: d, period: p });
      }
      if (candidates.length >= 3) break;
    }

    // 3. Reassign teacher (for teacher clashes)
    if (!isHall && candidates.length < 3) {
      const subjId = String(slot.subjectId || '');
      const oldTid = String(slot.teacherId || '');
      const subjDoc = (cfg.subjects || []).find(s => idOf(s) === subjId)
        || (snapshot.subjects || []).find(s => idOf(s) === subjId)
        || {};
      const subjDeptId = String(subjDoc.departmentId || subjDoc.deptId || '').trim();
      for (const candT of snapshot.teachers || []) {
        const newTid = idOf(candT);
        if (!newTid || newTid === oldTid) continue;
        if (subjDeptId && String(candT.departmentId || candT.deptId || '').trim() !== subjDeptId) continue;
        const newTName = candT.fullName || candT.name || newTid;
        if (!isFree({ teacherId: newTid, teacherName: newTName, teacher: newTName }, slot.day, Number(slot.period), curHid)) continue;
        addFix(`restaff:${cid}:${newTid}`, {
          title: `Give ${dayLabel} P${slot.period} to ${newTName}`,
          desc: `Free then and eligible in this department`,
          classId: cid,
          strategy: 'restaff',
          payload: { slotIndex: idx, day: slot.day, period: Number(slot.period), teacherId: newTid, teacherName: newTName }
        });
      }
    }
  };

  tryOnSide(classId ? String(classId) : '');
  if (candidates.length < 3 && otherClassId) {
    tryOnSide(String(otherClassId));
  }
  return { candidates, optionSlots };
}

async function inspectWorkspaceClash({ workspaceId, clash = {} }) {
  const snapshot = await buildWorkspaceSnapshot({ workspaceId: String(workspaceId), scope: 'batch' });
  if (snapshot && Array.isArray(snapshot.timingSets) && snapshot.timingSets.length) {
    TTTime.applyTimingSets(snapshot.timingSets);
  }
  const drafts = ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'find')
    ? await M.WorkspaceClassDraft.find({ workspaceId }).lean()
    : [];

  const gridsByClass = {};
  const classNameMap = new Map();
  for (const d of drafts || []) {
    if (!d || !d.classId) continue;
    const cid = String(d.classId);
    gridsByClass[cid] = TTBlocks.blocksOf(d.grid || []);
    classNameMap.set(cid, d.className || cid);
  }
  for (const c of snapshot.classes || []) {
    if (!classNameMap.has(idOf(c))) classNameMap.set(idOf(c), c.name || idOf(c));
  }
  const { timing: classTimingMap, teacherById } = lookupsOf(snapshot);
  const policy = buildConditionPolicy([]);
  const targetDay = normDay(clash.day);
  const targetPeriod = Number(clash.period || 0);
  const cidA = clash.classId ? String(clash.classId) : '';
  const cidB = clash.otherClassId ? String(clash.otherClassId) : '';

  const findSlot = (cid) => (gridsByClass[cid] || []).find(s => covers(s, targetDay, targetPeriod)) || null;
  const slotA = cidA ? findSlot(cidA) : null;
  let slotB = cidB ? findSlot(cidB) : null;
  if (!slotB) {
    slotB = (snapshot.productionSlots || []).find(s =>
      covers(s, targetDay, targetPeriod) &&
      (!cidB || String(s.classId || '') === cidB) &&
      ((clash.kind === 'hall' || clash.kind === 'room')
        ? clashResolver.slotRoomsMatch(s, { hallId: clash.roomId, roomId: clash.roomId, room: clash.roomName })
        : clashResolver.slotTeachersMatch(s, { teacherId: clash.teacherId, teacherName: clash.teacherName }))
    ) || null;
  }

  const { candidates, optionSlots } = collectCandidateFixes({
    kind: clash.kind || clash.type,
    day: targetDay,
    period: targetPeriod,
    classId: cidA,
    otherClassId: cidB,
    gridsByClass,
    classNameMap,
    classTimingMap,
    snapshot,
    policy,
    teacherById
  });

  const isHall = clash.kind === 'hall' || clash.kind === 'room' || clash.type === 'hall' || clash.type === 'room';
  const resourceLabel = isHall ? (clash.roomName || slotA?.room || 'Room') : (clash.teacherName || slotA?.teacher || 'Faculty');

  return {
    ok: true,
    placing: {
      title: `${clash.className || classNameMap.get(cidA) || 'Class'} · ${slotA ? clashResolver.getSlotLabel(slotA) : 'Scheduled slot'}`,
      meta: slotA ? formatSlotMeta(slotA) : (clash.message || '')
    },
    booked: {
      title: `${clash.otherClassName || slotB?.className || 'Other class'} · ${slotB ? clashResolver.getSlotLabel(slotB) : 'Existing booking'}`,
      meta: slotB ? formatSlotMeta(slotB) : (clash.layerLabel || 'Live Production')
    },
    weekTitle: `${resourceLabel} this week`,
    weekGrid: buildResourceWeekGrid({
      kind: isHall ? 'hall' : 'teacher',
      teacherId: clash.teacherId,
      teacherName: clash.teacherName,
      roomId: clash.roomId,
      roomName: clash.roomName,
      clashDay: targetDay,
      clashPeriod: targetPeriod,
      gridsByClass,
      classNameMap,
      snapshot,
      optionSlots
    }),
    fixes: candidates
  };
}

async function applyWorkspaceClashFix({ workspaceId, classId, strategy, payload = {}, actor = {} }) {
  const draft = await M.WorkspaceClassDraft.findOne({ workspaceId, classId }).lean();
  if (!draft) {
    throw Object.assign(new Error('Class draft not found in this workspace'), { statusCode: 404 });
  }
  const grid = JSON.parse(JSON.stringify(TTBlocks.blocksOf(draft.grid || [])));
  const idx = Number(payload.slotIndex);
  let slot = (Number.isInteger(idx) && idx >= 0 && idx < grid.length) ? grid[idx] : null;
  if (!slot && payload.day && payload.period !== undefined) {
    slot = grid.find(s => s && normDay(s.day) === normDay(payload.day) && Number(s.period) === Number(payload.period));
  }
  if (!slot && payload.fromDay && payload.fromPeriod !== undefined) {
    slot = grid.find(s => s && normDay(s.day) === normDay(payload.fromDay) && Number(s.period) === Number(payload.fromPeriod));
  }
  if (!slot) {
    throw Object.assign(new Error('Target slot was changed or moved. Refresh and try again.'), { statusCode: 409 });
  }

  let summary = '';
  if (strategy === 'room') {
    slot.hallId = String(payload.hallId || '');
    slot.roomId = String(payload.hallId || '');
    slot.room = String(payload.room || '');
    summary = `${draft.className || 'Class'} moved to ${slot.room || 'new room'} on ${slot.day} P${slot.period}.`;
  } else if (strategy === 'move') {
    slot.day = String(payload.toDay || slot.day);
    slot.period = Number(payload.toPeriod || slot.period);
    slot.spanRootPeriod = slot.period;
    slot.spanIndex = 0;
    slot.isSpanContinuation = false;
    if (payload.hallId) {
      slot.hallId = String(payload.hallId);
      slot.roomId = String(payload.hallId);
    }
    if (payload.room) slot.room = String(payload.room);
    summary = `${clashResolver.getSlotLabel(slot)} moved to ${slot.day} P${slot.period}.`;
  } else if (strategy === 'restaff') {
    slot.teacherId = String(payload.teacherId || '');
    slot.teacherName = String(payload.teacherName || '');
    slot.teacher = String(payload.teacherName || '');
    summary = `${slot.teacherName || 'Faculty'} assigned to ${clashResolver.getSlotLabel(slot)} on ${slot.day} P${slot.period}.`;
  } else {
    throw Object.assign(new Error(`Unsupported clash fix strategy '${strategy}'`), { statusCode: 400 });
  }

  await applyGridToDraft({
    workspaceId,
    classId,
    grid,
    actor: { _id: actor?._id, name: actor?.name || 'Coordinator' },
    label: 'clash-fix',
    actionLabel: `Clash resolved: ${summary}`
  });

  await recordHistoryEvents(
    { workspaceId, draftId: workspaceId },
    [{
      type: 'clash.resolve',
      classId,
      slotKey: `${slot.day}_${slot.period}`,
      actionLabel: summary,
      meta: { strategy }
    }],
    actor
  ).catch(() => {});

  return { ok: true, message: summary };
}

module.exports = {
  inspectWorkspaceClash,
  applyWorkspaceClashFix
};
