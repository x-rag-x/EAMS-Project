/**
 * services/autogen/apply.js
 * Selection compatibility validation and atomic, fenced draft application for AutoGen v2 runs.
 * Re-certifies baseVersions (409 AUTOGEN_STALE), re-checks occupancy (409 AUTOGEN_CLASH),
 * checks SCR-6 lock, creates a workspace checkpoint, writes grids via applyGridToDraft,
 * syncs combined & supporting-dept shares, records GEN-8 draftAllocations, broadcasts WS updates, and logs audit.
 */
'use strict';

const crypto = require('node:crypto');
const M = require('../../models');
const TTTime = require('../../public/js/shared/ttTime.shared');
const TTBlocks = require('../../utils/spanBlocks');
const ttAccess = require('../ttAccess');
const { detectConflictsV2 } = require('../timetableConflicts');
const { buildWorkspaceSnapshot } = require('./snapshot');
const { applyGridToDraft } = require('../draftApply');
const { createWorkspaceCheckpoint } = require('../workspaceCheckpoint');
const { syncCombinedAfterActions } = require('../workspaceCombinedSync');
const { syncSupportingDeptShares } = require('../ttShareSync');
const { broadcastToDraft } = require('../timetable.socket');
const { assertDraftsEditable } = require('../submitLock');
const { logAction } = require('../../utils/logAction');
const optionWorkspacesSvc = require('./optionWorkspaces');

function normMatchKey(val) {
  return String(val || '').trim().toLowerCase();
}

function slotTeachersMatch(a, b, teacherNameById) {
  if (!a || !b) return false;
  if (a.teacherId && b.teacherId && String(a.teacherId) === String(b.teacherId)) return true;
  const nA = normMatchKey(a.teacherName || a.teacher || (a.teacherId ? teacherNameById.get(String(a.teacherId)) : ''));
  const nB = normMatchKey(b.teacherName || b.teacher || (b.teacherId ? teacherNameById.get(String(b.teacherId)) : ''));
  return Boolean(nA && nB && nA === nB);
}

function slotRoomsMatch(a, b, hallNameById) {
  if (!a || !b) return false;
  const hA = String(a.hallId || a.roomId || '');
  const hB = String(b.hallId || b.roomId || '');
  if (hA && hB && hA === hB) return true;
  const rA = normMatchKey(a.room || a.hallNo || (hA ? hallNameById.get(hA) : ''));
  const rB = normMatchKey(b.room || b.hallNo || (hB ? hallNameById.get(hB) : ''));
  return Boolean(rA && rB && rA === rB);
}

function makeError(status, code, message, details = null) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  if (details !== null) err.details = details;
  return err;
}

function slotIntervalForClass(slot, classTimingMap) {
  const tsCode = classTimingMap.get(String(slot.classId)) || 'SET_1';
  return TTTime.getSlotInterval({
    day: slot.day,
    period: Number(slot.period),
    span: Math.max(1, Number(slot.span || 1) || 1)
  }, tsCode);
}

/**
 * Validates selected option grids per class for stale baseVersions, mixed-selection clashes, and external clashes.
 */
async function validateSelection({ runId, selections = [], runDoc = null, snapshot = null }) {
  const rawRun = runDoc || await M.AutoGenRun.findById(runId).lean();
  if (!rawRun) throw makeError(404, 'RUN_NOT_FOUND', 'AutoGen run not found');
  const run = await optionWorkspacesSvc.hydrateRunOptionsFromWorkspaces(rawRun);

  const classResults = Array.isArray(run.classResults) ? run.classResults : [];
  if (run.legacy || classResults.some(cr => (cr.options || []).some(o => o && o.legacy))) {
    throw makeError(409, 'LEGACY_RUN_READONLY', 'Legacy archived AutoGen runs are read-only and cannot be applied.');
  }
  if (!classResults.length) {
    throw makeError(409, 'NO_RESULTS', 'This run does not contain any generated class options.');
  }

  const selMap = new Map();
  for (const s of selections || []) {
    selMap.set(String(s.classId), Number(s.option));
  }

  const isAppliedRun = Boolean(run.applyState && (run.applyState.appliedAt || run.applyState.status === 'applied'));
  const selectionsMatchChosen = classResults.every(cr => Number(cr.chosenOption || 0) > 0 && Number(cr.chosenOption) === Number(selMap.get(String(cr.classId))));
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

  const chosenByClass = {};
  const effectiveGridsMap = new Map();
  const chosenAllSlots = [];
  for (const cr of classResults) {
    const cid = String(cr.classId);
    const optNum = selMap.get(cid);
    if (optNum !== 1 && optNum !== 2) {
      throw makeError(400, 'MISSING_CLASS_SELECTION', `Please choose Option 1 or Option 2 for ${cr.className || cid}.`);
    }
    const optObj = (cr.options || []).find(o => Number(o.option) === optNum);
    if (!optObj || optObj.state === 'failed' || !Array.isArray(optObj.grid)) {
      throw makeError(409, 'OPTION_UNAVAILABLE', `Option ${optNum} is unavailable for ${cr.className || cid}.`);
    }
    chosenByClass[cid] = { option: optNum, grid: optObj.grid, cr };
    const effectiveGrid = liveDraftByClass.get(cid) || TTBlocks.blocksOf(optObj.grid);
    effectiveGridsMap.set(cid, effectiveGrid);
    for (const slot of effectiveGrid) {
      if (!slot || slot.isSpanContinuation) continue;
      chosenAllSlots.push({ ...slot, classId: cid, className: cr.className || cid, option: optNum });
    }
  }

  const freshSnapshot = snapshot || await buildWorkspaceSnapshot({
    workspaceId: String(run.workspaceId),
    scope: run.scope || 'batch',
    targetClassId: run.targetClassId ? String(run.targetClassId) : null,
    targetClassIds: Array.isArray(run.targetClassIds) && run.targetClassIds.length ? run.targetClassIds.map(String) : null,
    referenceClassIds: Array.isArray(run.referenceClassIds) ? run.referenceClassIds.map(String) : null,
    saturdayMode: run.saturdayMode || 'Mode 1'
  });

  const classTimingMap = new Map();
  for (const c of freshSnapshot.classes || []) {
    classTimingMap.set(String(c.id || c._id), c.timingSetCode || 'SET_1');
  }
  for (const cid of Object.keys(freshSnapshot.classConfigs || {})) {
    classTimingMap.set(cid, freshSnapshot.classConfigs[cid].timingSetCode || classTimingMap.get(cid) || 'SET_1');
  }

  // 1. Re-certify baseVersions against current workspace drafts & production commits
  const staleClasses = [];
  // Once an option was saved into the drafts, the drafts are compared with what was saved then: an edit
  // made since is not stale data, it is work that choosing the other option would replace.
  const editedClasses = [];
  const appliedRevisions = run.applyState?.appliedRevisions || null;
  const freshBaseByClass = new Map((freshSnapshot.baseVersions || []).map(b => [String(b.classId), b]));
  for (const bv of run.baseVersions || []) {
    const cid = String(bv.classId);
    const cur = freshBaseByClass.get(cid);
    if (!cur) continue;
    if (appliedRevisions && appliedRevisions[cid] !== undefined
      && String(cur.prodHeadTrackId || '') === String(bv.prodHeadTrackId || '')) {
      if (Number(cur.draftRevision || 0) !== Number(appliedRevisions[cid])) {
        editedClasses.push({ classId: cid, className: bv.className || cur.className || cid });
      }
      continue;
    }
    if (Number(cur.draftRevision || 0) !== Number(bv.draftRevision || 0)
      || String(cur.prodHeadTrackId || '') !== String(bv.prodHeadTrackId || '')) {
      staleClasses.push({
        classId: cid,
        className: bv.className || cur.className || cid,
        expectedDraftRevision: Number(bv.draftRevision || 0),
        currentDraftRevision: Number(cur.draftRevision || 0),
        expectedProdHead: String(bv.prodHeadTrackId || ''),
        currentProdHead: String(cur.prodHeadTrackId || '')
      });
    }
  }

  // 2. Mixed selection cross-class clashes (STF-4 / HALL-2) with clear resource & option metadata
  const teacherNameById = new Map((freshSnapshot.teachers || []).map(t => [String(t.id || t._id), t.fullName || t.name || '']));
  const hallNameById = new Map((freshSnapshot.halls || []).map(h => [String(h.id || h._id), h.hallNo || h.name || '']));
  const mixedClashes = [];
  // A combined session (one staff, one subject, one classroom for several classes) is not a clash.
  // Only the room is checked: the classes' strengths together must fit the room, give or take a margin.
  const COMBINED_ROOM_TOLERANCE = 15;
  const classById = new Map((freshSnapshot.classes || []).map(c => [String(c.id || c._id), c]));
  const hallById = new Map((freshSnapshot.halls || []).map(h => [String(h.id || h._id), h]));
  const combinedSessions = new Map();
  const sameCombinedSession = (a, b) => {
    if (a.combinedGroupId && b.combinedGroupId && String(a.combinedGroupId) === String(b.combinedGroupId)) {
      return true;
    }
    const aComb = (Array.isArray(a.combinedWith) && a.combinedWith.length > 0) || a.kind === 'combined';
    const bComb = (Array.isArray(b.combinedWith) && b.combinedWith.length > 0) || b.kind === 'combined';
    if (!aComb || !bComb) return false;
    if (!slotTeachersMatch(a, b, teacherNameById) || !slotRoomsMatch(a, b, hallNameById)) return false;
    if (Number(a.period) !== Number(b.period)) return false;
    const sA = normMatchKey(a.subjectId || a.shortName || a.subjectShortName || a.subjectCode || a.subject);
    const sB = normMatchKey(b.subjectId || b.shortName || b.subjectShortName || b.subjectCode || b.subject);
    return Boolean(sA && sA === sB);
  };
  for (let i = 0; i < chosenAllSlots.length; i++) {
    for (let j = i + 1; j < chosenAllSlots.length; j++) {
      const a = chosenAllSlots[i];
      const b = chosenAllSlots[j];
      if (String(a.classId) === String(b.classId) || a.day !== b.day) continue;
      const intA = slotIntervalForClass(a, classTimingMap);
      const intB = slotIntervalForClass(b, classTimingMap);
      if (!TTTime.overlaps(intA, intB)) continue;
      const subjA = String(a.shortName || a.subjectShortName || a.subjectCode || a.subject || 'Subject');
      const subjB = String(b.shortName || b.subjectShortName || b.subjectCode || b.subject || 'Subject');
      const optA = Number(a.option || 1);
      const optB = Number(b.option || 1);
      if (sameCombinedSession(a, b)) {
        const hid = String(a.hallId || a.roomId || normMatchKey(a.room || a.hallNo) || '');
        const gKey = [a.day, a.period, String(a.combinedGroupId), hid, subjA].join('|');
        if (!combinedSessions.has(gKey)) {
          combinedSessions.set(gKey, {
            day: a.day,
            period: a.period,
            hallId: String(a.hallId || a.roomId || ''),
            hallName: a.room || hallNameById.get(String(a.hallId || a.roomId || '')) || 'Room',
            subject: subjA,
            members: new Map()
          });
        }
        const g = combinedSessions.get(gKey);
        g.members.set(String(a.classId), { classId: String(a.classId), className: a.className, option: optA });
        g.members.set(String(b.classId), { classId: String(b.classId), className: b.className, option: optB });
        continue;
      }
      if (slotTeachersMatch(a, b, teacherNameById)) {
        const tid = String(a.teacherId || b.teacherId || '');
        const tName = a.teacherName || a.teacher || teacherNameById.get(String(a.teacherId || '')) || b.teacherName || b.teacher || teacherNameById.get(String(b.teacherId || '')) || 'Faculty';
        mixedClashes.push({
          ruleId: 'STF-4',
          type: 'teacher',
          day: a.day,
          teacherId: tid,
          teacherName: tName,
          classIdA: String(a.classId),
          classIdB: String(b.classId),
          classA: a.className,
          classB: b.className,
          optionA: optA,
          optionB: optB,
          subjectA: subjA,
          subjectB: subjB,
          periodA: a.period,
          periodB: b.period,
          reason: `${tName} is scheduled in ${a.className} (${subjA}, Option ${optA}, P${a.period}) and ${b.className} (${subjB}, Option ${optB}, P${b.period}) on ${a.day}.`
        });
      }
      if (slotRoomsMatch(a, b, hallNameById)) {
        const hA = String(a.hallId || a.roomId || '');
        const hB = String(b.hallId || b.roomId || '');
        const hid = hA || hB;
        const hName = a.room || a.hallNo || b.room || b.hallNo || hallNameById.get(hid) || 'Room';
        mixedClashes.push({
          ruleId: 'HALL-2',
          type: 'hall',
          day: a.day,
          hallId: hid,
          hallName: hName,
          classIdA: String(a.classId),
          classIdB: String(b.classId),
          classA: a.className,
          classB: b.className,
          optionA: optA,
          optionB: optB,
          subjectA: subjA,
          subjectB: subjB,
          periodA: a.period,
          periodB: b.period,
          reason: `Classroom ${hName} is assigned to both ${a.className} (${subjA}, Option ${optA}, P${a.period}) and ${b.className} (${subjB}, Option ${optB}, P${b.period}) on ${a.day}.`
        });
      }
    }
  }

  // Combined sessions: room count only (approximate, +/- COMBINED_ROOM_TOLERANCE is fine).
  for (const g of combinedSessions.values()) {
    const members = Array.from(g.members.values());
    const hall = hallById.get(g.hallId);
    const capacity = Number(hall && hall.capacity);
    const total = members.reduce((s, m) => s + Number((classById.get(m.classId) || {}).strength || 0), 0);
    if (!capacity || !total || total <= capacity + COMBINED_ROOM_TOLERANCE) continue;
    mixedClashes.push({
      ruleId: 'HALL-2',
      type: 'hall',
      day: g.day,
      hallId: g.hallId,
      hallName: g.hallName,
      classIdA: members[0].classId,
      classIdB: members[1].classId,
      classA: members[0].className,
      classB: members[1].className,
      optionA: members[0].option,
      optionB: members[1].option,
      subjectA: g.subject,
      subjectB: g.subject,
      periodA: g.period,
      periodB: g.period,
      reason: `Combined session ${g.subject} (${members.map(m => m.className).join(', ')}) has ${total} students but room ${g.hallName} seats ${capacity} (allowed margin +${COMBINED_ROOM_TOLERANCE}) on ${g.day} P${g.period}.`
    });
  }

  // 3. External Production & sibling draft clashes
  const externalClashes = [];
  for (const a of chosenAllSlots) {
    const intA = slotIntervalForClass(a, classTimingMap);
    for (const ps of freshSnapshot.productionSlots || []) {
      if (!ps || ps.day !== a.day || ps.isSpanContinuation) continue;
      const intB = slotIntervalForClass(ps, classTimingMap);
      if (!TTTime.overlaps(intA, intB)) continue;
      if (slotTeachersMatch(a, ps, teacherNameById)) {
        const tid = String(a.teacherId || ps.teacherId || '');
        externalClashes.push({
          ruleId: 'STF-4',
          type: 'teacher',
          day: a.day,
          period: a.period,
          externalPeriod: ps.period,
          teacherId: tid,
          teacherName: a.teacherName || a.teacher || teacherNameById.get(String(a.teacherId || '')) || ps.teacherName || ps.teacher || 'Faculty',
          classId: String(a.classId),
          className: a.className,
          externalClass: ps.className || String(ps.classId || ''),
          source: 'Production'
        });
      }
      if (slotRoomsMatch(a, ps, hallNameById)) {
        const hA = String(a.hallId || a.roomId || '');
        const hid = hA || String(ps.hallId || ps.roomId || '');
        externalClashes.push({
          ruleId: 'HALL-2',
          type: 'hall',
          day: a.day,
          period: a.period,
          externalPeriod: ps.period,
          hallId: hid,
          hallName: a.room || a.hallNo || ps.room || ps.hallNo || hallNameById.get(hid) || 'Room',
          classId: String(a.classId),
          className: a.className,
          externalClass: ps.className || String(ps.classId || ''),
          source: 'Production'
        });
      }
    }
  }

  // 4. Unified Workspace Hub Conflict Engine v2 parity (catches L0 faculty/room/rule, L1, and L2 clashes)
  const workspaceClashes = [];
  if (!snapshot && run.workspaceId && ttAccess.isModelQueryable(M.TimetableWorkspace, 'findById')) {
    try {
      const targetGridsForEngine = (isAppliedRun && selectionsMatchChosen && liveDraftByClass.size > 0)
        ? null
        : effectiveGridsMap;
      const v2Conflicts = await detectConflictsV2({
        workspaceId: run.workspaceId,
        ...(targetGridsForEngine ? { targetGrids: targetGridsForEngine } : {})
      });
      const mixedSigSet = new Set(mixedClashes.map(m => {
        const pair = [String(m.classIdA || ''), String(m.classIdB || '')].sort().join('|');
        const res = m.type === 'teacher' ? normMatchKey(m.teacherName || m.teacherId) : normMatchKey(m.hallName || m.hallId);
        return `${m.type}|${normMatchKey(m.day)}|${pair}|${res}|${Math.min(Number(m.periodA || 0), Number(m.periodB || 0))}`;
      }));
      const extSigSet = new Set(externalClashes.map(c => {
        const res = c.type === 'teacher' ? normMatchKey(c.teacherName || c.teacherId) : normMatchKey(c.hallName || c.hallId);
        return `${c.type}|${normMatchKey(c.day)}|${normMatchKey(c.className)}|${normMatchKey(c.externalClass)}|${res}|${Number(c.period || 0)}`;
      }));

      for (const c of v2Conflicts || []) {
        if (!c) continue;
        const kind = String(c.kind || c.type || '');
        const layer = c.layer || 'L0';
        const isFac = kind === 'faculty' || kind === 'teacher';
        const isRoom = kind === 'room';
        if (layer === 'L0' && (isFac || isRoom)) {
          const cidA = String(c.classId || '');
          const cidB = String(c.otherClassId || c.classId || '');
          const pair = [cidA, cidB].sort().join('|');
          const resName = isFac ? normMatchKey(c.teacherName || c.teacher || c.teacherId) : normMatchKey(c.roomName || c.room || c.roomId);
          const typeKey = isFac ? 'teacher' : 'hall';
          const sig = `${typeKey}|${normMatchKey(c.day)}|${pair}|${resName}|${Number(c.period || 0)}`;
          if (mixedSigSet.has(sig)) continue;
          mixedSigSet.add(sig);
          mixedClashes.push({
            ruleId: isFac ? 'STF-4' : 'HALL-2',
            type: typeKey,
            day: c.day || '',
            ...(isFac
              ? { teacherId: c.teacherId ? String(c.teacherId) : '', teacherName: c.teacherName || c.teacher || 'Faculty' }
              : { hallId: c.roomId ? String(c.roomId) : '', hallName: c.roomName || c.room || 'Room' }),
            classIdA: cidA,
            classIdB: cidB,
            classA: c.className || cidA,
            classB: c.otherClassName || cidB,
            optionA: Number(chosenByClass[cidA]?.option || 1),
            optionB: Number(chosenByClass[cidB]?.option || 1),
            periodA: c.period || 1,
            periodB: c.period || 1,
            reason: c.message || 'Workspace clash detected'
          });
        } else if (layer === 'L1' && (isFac || isRoom)) {
          const typeKey = isFac ? 'teacher' : 'hall';
          const resName = isFac ? normMatchKey(c.teacherName || c.teacher || c.teacherId) : normMatchKey(c.roomName || c.room || c.roomId);
          const sig = `${typeKey}|${normMatchKey(c.day)}|${normMatchKey(c.className)}|${normMatchKey(c.otherClassName)}|${resName}|${Number(c.period || 0)}`;
          if (extSigSet.has(sig)) continue;
          extSigSet.add(sig);
          externalClashes.push({
            ruleId: isFac ? 'STF-4' : 'HALL-2',
            type: typeKey,
            day: c.day || '',
            period: c.period || 1,
            ...(isFac
              ? { teacherId: c.teacherId ? String(c.teacherId) : '', teacherName: c.teacherName || c.teacher || 'Faculty' }
              : { hallId: c.roomId ? String(c.roomId) : '', hallName: c.roomName || c.room || 'Room' }),
            classId: c.classId ? String(c.classId) : '',
            className: c.className || '',
            externalClass: c.otherClassName || '',
            source: 'Production'
          });
        } else {
          workspaceClashes.push({
            id: c.dedupeKey || `${kind}-${c.day || ''}-${c.period || ''}`,
            kind,
            type: c.type || kind,
            severity: c.severity || 'warning',
            layer,
            layerLabel: layer === 'L2' ? (c.otherWorkspaceName ? `Workspace: ${c.otherWorkspaceName}` : 'Other workspace') : 'Within workspace',
            classId: c.classId ? String(c.classId) : '',
            className: c.className || '',
            otherClassName: c.otherClassName || '',
            teacherName: c.teacherName || c.teacher || '',
            roomName: c.roomName || c.room || '',
            day: c.day || '',
            period: c.period || null,
            message: c.message || 'Timetable issue detected'
          });
        }
      }
    } catch (_) {}
  }

  const hasHardWsClash = workspaceClashes.some(c => c.severity === 'hard');

  return {
    ok: staleClasses.length === 0 && mixedClashes.length === 0 && externalClashes.length === 0 && !hasHardWsClash,
    staleClasses,
    editedClasses,
    mixedClashes,
    externalClashes,
    workspaceClashes,
    chosenByClass,
    freshSnapshot
  };
}

/**
 * Atomically locks & applies chosen class timetables to workspace drafts with checkpointing, sync, and audit logging.
 */
async function applyRun({
  runId,
  selections = [],
  confirmMixedClashes = false,
  replace = false,
  confirmReplaceEdits = false,
  confirmStale = false,
  actor = {},
  label = 'autogen',
  ip = '',
  sessionId = ''
}) {
  // Reclaim abandoned apply locks (> 2 minutes old) from timed-out HTTP requests or crashed workers
  if (typeof M.AutoGenRun.updateOne === 'function') {
    const staleThreshold = new Date(Date.now() - 2 * 60 * 1000);
    await M.AutoGenRun.updateOne(
      {
        _id: runId,
        legacy: { $ne: true },
        'applyState.status': 'applying',
        'applyState.startedAt': { $lt: staleThreshold }
      },
      {
        $set: {
          'applyState.status': 'failed',
          'applyState.lockToken': '',
          'applyState.error': 'Previous apply request timed out before completion and was unlocked.'
        }
      }
    ).catch(() => {});
  }

  const lockToken = crypto.randomUUID();
  const locked = await M.AutoGenRun.findOneAndUpdate(
    {
      _id: runId,
      legacy: { $ne: true },
      status: { $in: ['completed', 'partial', 'stopped'] },
      'applyState.status': { $in: replace ? ['idle', 'failed', 'applied'] : ['idle', 'failed'] }
    },
    {
      $set: {
        'applyState.status': 'applying',
        'applyState.lockToken': lockToken,
        'applyState.startedAt': new Date(),
        'applyState.error': ''
      }
    },
    { returnDocument: 'after' }
  );

  if (!locked) {
    const existing = await M.AutoGenRun.findById(runId).lean();
    if (!existing) throw makeError(404, 'RUN_NOT_FOUND', 'AutoGen run not found');
    if (existing.legacy || (existing.classResults || []).some(cr => (cr.options || []).some(o => o && o.legacy))) {
      throw makeError(409, 'LEGACY_RUN_READONLY', 'Legacy archived AutoGen runs are read-only and cannot be applied.');
    }
    if (existing.applyState?.status === 'applying') {
      throw makeError(409, 'APPLY_IN_PROGRESS', 'Another apply operation is currently in progress for this run.');
    }
    if (existing.applyState?.status === 'applied') {
      throw makeError(409, 'ALREADY_APPLIED', 'This AutoGen run has already been applied.');
    }
    throw makeError(409, 'RUN_NOT_APPLICABLE', `Cannot apply run while status is "${existing.status}".`);
  }

  try {
    const ws = await M.TimetableWorkspace.findById(locked.workspaceId);
    if (!ws) throw makeError(404, 'WORKSPACE_NOT_FOUND', 'Target workspace not found');

    const targetClassIds = (locked.classResults || []).map(cr => cr.classId).filter(Boolean);
    const drafts = await M.WorkspaceClassDraft.find({
      workspaceId: ws._id,
      classId: { $in: targetClassIds }
    }).lean();

    // Enforce SCR-6 submitted-draft lock
    if (typeof assertDraftsEditable === 'function') {
      const lockCheck = await assertDraftsEditable(ws._id, targetClassIds);
      if (lockCheck && !lockCheck.ok) {
        throw makeError(lockCheck.status || 409, lockCheck.code || 'SCR-6', lockCheck.error || 'Draft is submitted and locked.');
      }
    }
    if (drafts.some(d => ['submitted', 'approved', 'committed'].includes(d.state))) {
      throw makeError(409, 'SCR-6', 'Draft is submitted for HoD approval and locked.');
    }

    const validation = await validateSelection({ runId, selections, runDoc: locked });

    if (validation.staleClasses.length > 0 && !confirmStale && !confirmReplaceEdits) {
      throw makeError(409, 'AUTOGEN_STALE', 'Draft or Production changed since this AutoGen run started. Re-run AutoGen or test before applying.', {
        staleClasses: validation.staleClasses
      });
    }

    if (validation.editedClasses.length > 0 && !confirmReplaceEdits) {
      throw makeError(409, 'AUTOGEN_DRAFT_EDITED', 'These workspace drafts were edited after the option was saved. Confirm to replace those edits.', {
        editedClasses: validation.editedClasses
      });
    }

    if (validation.externalClashes.length > 0) {
      throw makeError(409, 'AUTOGEN_CLASH', 'Selected schedule clashes with current external Production or sibling draft occupancy.', {
        externalClashes: validation.externalClashes,
        mixedClashes: validation.mixedClashes
      });
    }

    if (validation.mixedClashes.length > 0 && !confirmMixedClashes) {
      throw makeError(409, 'AUTOGEN_CLASH', 'Mixed Option 1 / Option 2 selection introduces cross-class clashes. Confirm or align options.', {
        mixedClashes: validation.mixedClashes
      });
    }

    // Create pre-apply workspace checkpoint
    const { checkpoint, seq: checkpointSeq } = await createWorkspaceCheckpoint({
      workspaceId: ws._id,
      name: `Before AutoGen Apply (${locked.trackId})`,
      note: `${locked.scope} ${locked.strategy}`,
      kind: 'checkpoint',
      author: { _id: actor._id, name: actor.name || '' }
    });

    // Apply each selected class grid via applyGridToDraft
    const appliedClasses = [];
    const draftStaffMap = new Map();
    for (const [cid, sel] of Object.entries(validation.chosenByClass)) {
      const applyRes = await applyGridToDraft({
        workspaceId: ws._id,
        classId: cid,
        grid: sel.grid,
        actor: { _id: actor._id, name: actor.name || 'Coordinator' },
        label: label || 'autogen',
        actionLabel: `AutoGen ${locked.trackId || ''} applied Option ${sel.option} (${sel.cr?.className || 'Class'})`
      });
      appliedClasses.push({ classId: cid, option: sel.option, opsSent: applyRes.sent, groupId: applyRes.groupId });

      // GEN-8: track draft staffing choices in workspace draftAllocations (never live M.Assignment)
      for (const s of sel.grid || []) {
        if (!s || !s.subjectId || !s.teacherId || s.kind === 'activity' || s.activityId) continue;
        const part = (s.isLab || s.kind === 'lab' || s.part === 'lab') ? 'lab' : 'theory';
        draftStaffMap.set(`${cid}:${s.subjectId}:${part}`, {
          classId: cid,
          subjectId: String(s.subjectId),
          part,
          teacherId: String(s.teacherId),
          roomId: String(s.hallId || s.roomId || '')
        });
      }
    }

    // Save GEN-8 draft allocations onto workspace cleanly
    try {
      const existingAllocs = Array.isArray(ws.draftAllocations) ? ws.draftAllocations : [];
      const touchedSet = new Set(appliedClasses.map(a => a.classId));
      const keptAllocs = existingAllocs.filter(a => !touchedSet.has(String(a?.classId || '')));
      ws.draftAllocations = [...keptAllocs, ...draftStaffMap.values()];
      ws.lastActivityAt = new Date();
      ws.markModified('draftAllocations');
      await ws.save();
    } catch (_) {}

    await syncCombinedAfterActions({ workspaceId: ws._id }, appliedClasses.map(a => a.classId), actor);
    await syncSupportingDeptShares(ws._id, { workspace: ws, actor, ip }).catch(() => {});

    try {
      broadcastToDraft(ws._id, {
        type: 'OP_BROADCAST',
        workspaceId: String(ws._id),
        action: 'AUTOGEN_APPLY',
        runId: String(locked._id),
        appliedClasses: appliedClasses.map(a => a.classId),
        userId: String(actor._id || '')
      });
    } catch (_) {}

    // Persist chosen options and mark applyState applied
    const chosenMap = new Map(appliedClasses.map(a => [a.classId, a.option]));
    const savedDrafts = await M.WorkspaceClassDraft.find({ workspaceId: ws._id, classId: { $in: targetClassIds } }).lean();
    const appliedRevisions = Object.fromEntries((savedDrafts || []).map(d => [String(d.classId), Number(d.revision || 1)]));
    const updatedClassResults = (locked.classResults || []).map(cr => ({
      ...(typeof cr.toObject === 'function' ? cr.toObject() : cr),
      chosenOption: chosenMap.get(String(cr.classId)) ?? cr.chosenOption ?? null
    }));

    await M.AutoGenRun.updateOne(
      { _id: locked._id, 'applyState.lockToken': lockToken },
      {
        $set: {
          classResults: updatedClassResults,
          'applyState.status': 'applied',
          'applyState.lockToken': '',
          'applyState.appliedAt': new Date(),
          'applyState.appliedBy': actor.name || '',
          'applyState.checkpointId': String(checkpoint._id),
          'applyState.appliedRevisions': appliedRevisions,
          'applyState.error': ''
        }
      }
    );

    try {
      await logAction({
        userId: actor.trackId || actor._id || '',
        userName: actor.name || 'Coordinator',
        role: actor.role || 'teacher',
        action: 'AUTOGEN_APPLY',
        details: `Applied AutoGen ${locked.trackId} to ${appliedClasses.length} class(es); checkpoint #${checkpointSeq}`,
        category: 'data',
        severity: 'info',
        ip,
        sessionId,
        opts: { module: 'timetable', subType: 'autogen', trackId: actor.trackId }
      });
    } catch (_) {}

    return {
      runId: String(locked._id),
      trackId: locked.trackId,
      checkpointId: String(checkpoint._id),
      checkpointSeq,
      appliedClasses,
      mixedClashesConfirmed: validation.mixedClashes.length > 0 && Boolean(confirmMixedClashes)
    };
  } catch (err) {
    // Always release apply lock on failure
    await M.AutoGenRun.updateOne(
      { _id: locked._id, 'applyState.lockToken': lockToken },
      {
        $set: {
          'applyState.status': locked.applyState?.appliedAt ? 'applied' : 'failed', // the option saved earlier still stands
          'applyState.lockToken': '',
          'applyState.error': String(err?.message || 'Apply failed').slice(0, 490)
        }
      }
    ).catch(() => {});
    throw err;
  }
}

module.exports = {
  validateSelection,
  applyRun
};
