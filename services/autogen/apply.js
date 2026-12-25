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
const { byId, roomIdOf, isActivity, partOf, partKeyOf, makeError } = require('./slotKit');
const {
  normKey, slotInt, getSlotLabel, slotTeachersMatch, slotRoomsMatch, isSameCombinedSession,
  lookupsOf, eachOverlap, teacherNameOf, hallNameOf, pairClashes
} = require('./slotMatch');

const COMBINED_ROOM_TOLERANCE = 15;
const hasLegacyOptions = (classResults) => classResults.some(cr => (cr.options || []).some(o => o && o.legacy));

/**
 * Compares the drafts and Production now with what the run started from.
 * Once an option was saved into the drafts, the drafts are compared with what was saved then: an edit
 * made since is not stale data, it is work that choosing the other option would replace.
 */
function compareBaseVersions(run, freshVersions) {
  const staleClasses = [];
  const editedClasses = [];
  const applied = run.applyState?.appliedRevisions || null;
  const freshByClass = new Map((freshVersions || []).map(b => [String(b.classId), b]));
  for (const bv of run.baseVersions || []) {
    const classId = String(bv.classId);
    const cur = freshByClass.get(classId);
    if (!cur) continue;
    const className = bv.className || cur.className || classId;
    const currentDraftRevision = Number(cur.draftRevision || 0);
    const expectedDraftRevision = Number(bv.draftRevision || 0);
    const currentProdHead = String(cur.prodHeadTrackId || '');
    const expectedProdHead = String(bv.prodHeadTrackId || '');
    if (applied && applied[classId] !== undefined && currentProdHead === expectedProdHead) {
      if (currentDraftRevision !== Number(applied[classId])) editedClasses.push({ classId, className });
    } else if (currentDraftRevision !== expectedDraftRevision || currentProdHead !== expectedProdHead) {
      staleClasses.push({ classId, className, expectedDraftRevision, currentDraftRevision, expectedProdHead, currentProdHead });
    }
  }
  return { staleClasses, editedClasses };
}

/**
 * Staff and room clashes between the chosen grids (STF-4 / HALL-2).
 * A combined session (one staff, one subject, one classroom for several classes) is not a clash.
 * Only the room is checked: the classes' strengths together must fit the room, give or take a margin.
 */
function findMixedClashes(sides, snapshot, names) {
  const clashes = [];
  const sessions = new Map();
  eachOverlap(sides, (a, b) => {
    if (!isSameCombinedSession(a.slot, b.slot, names.teacherNames, names.hallNames)) {
      clashes.push(...pairClashes(a, b, names));
      return;
    }
    const { day, period, room, hallNo, combinedGroupId } = a.slot;
    const hallId = roomIdOf(a.slot);
    const subject = getSlotLabel(a.slot);
    const key = [day, period, String(combinedGroupId), hallId || normKey(room || hallNo), subject].join('|');
    if (!sessions.has(key)) sessions.set(key, { day, period, hallId, hallName: room || names.hallNames.get(hallId) || 'Room', subject, members: new Map() });
    for (const side of [a, b]) sessions.get(key).members.set(side.classId, side);
  });

  const classById = byId(snapshot.classes);
  const hallById = byId(snapshot.halls);
  for (const { day, period, hallId, hallName, subject, members } of sessions.values()) {
    const [a, b] = members.values();
    const capacity = Number(hallById.get(hallId)?.capacity);
    let total = 0;
    for (const cid of members.keys()) {
      const cls = classById.get(cid) || {};
      total += Number(cls.strength || cls.studentCount || 0) || 60;
    }
    if (!capacity || total <= capacity + COMBINED_ROOM_TOLERANCE) continue;
    clashes.push({
      ruleId: 'HALL-2',
      type: 'hall',
      day,
      hallId,
      hallName,
      classIdA: a.classId,
      classIdB: b.classId,
      classA: a.className,
      classB: b.className,
      optionA: a.option,
      optionB: b.option,
      subjectA: subject,
      subjectB: subject,
      periodA: period,
      periodB: period,
      reason: `Combined session ${subject} (${[...members.values()].map(m => m.className).join(', ')}) has ${total} students but room ${hallName} seats ${capacity} (allowed margin +${COMBINED_ROOM_TOLERANCE}) on ${day} P${period}.`
    });
  }
  return clashes;
}

/** Clashes of the chosen grids with slots already live in Production. */
function findExternalClashes(sides, snapshot, { timing, teacherNames, hallNames }) {
  const live = (snapshot.productionSlots || [])
    .filter(ps => ps && !ps.isSpanContinuation)
    .map(ps => ({ ps, interval: slotInt(ps, timing.get(String(ps.classId))) }));
  const clashes = [];
  for (const { slot, classId, className, interval } of sides) {
    for (const { ps, interval: liveInterval } of live) {
      if (ps.day !== slot.day || !TTTime.overlaps(interval, liveInterval)) continue;
      const add = (ruleId, type, resource) => clashes.push({
        ruleId,
        type,
        day: slot.day,
        period: slot.period,
        externalPeriod: ps.period,
        ...resource,
        classId,
        className,
        externalClass: ps.className || String(ps.classId || ''),
        source: 'Production'
      });
      if (slotTeachersMatch(slot, ps, teacherNames)) {
        add('STF-4', 'teacher', { teacherId: String(slot.teacherId || ps.teacherId || ''), teacherName: teacherNameOf(slot, ps, teacherNames) });
      }
      if (slotRoomsMatch(slot, ps, hallNames)) {
        add('HALL-2', 'hall', { hallId: roomIdOf(slot) || roomIdOf(ps), hallName: hallNameOf(slot, ps, hallNames) });
      }
    }
  }
  return clashes;
}

/**
 * Files the Workspace Hub Conflict Engine v2 results: staff and room clashes not found yet join the
 * mixed (L0) or external (L1) list, everything else is returned.
 */
function mergeWorkspaceConflicts(conflicts, mixedClashes, externalClashes, chosenByClass) {
  const pairOf = (x, y) => [String(x || ''), String(y || '')].sort().join('|');
  const resourceOf = (c) => normKey(c.type === 'teacher' ? (c.teacherName || c.teacherId) : (c.hallName || c.hallId));
  const seenMixed = new Set(mixedClashes.map(m => [m.type, normKey(m.day), pairOf(m.classIdA, m.classIdB), resourceOf(m), Math.min(Number(m.periodA || 0), Number(m.periodB || 0))].join('|')));
  const seenExternal = new Set(externalClashes.map(c => [c.type, normKey(c.day), normKey(c.className), normKey(c.externalClass), resourceOf(c), Number(c.period || 0)].join('|')));
  const isNew = (seen, parts) => {
    const key = parts.join('|');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
  const idText = (id) => (id ? String(id) : '');

  const others = [];
  for (const c of conflicts || []) {
    if (!c) continue;
    const kind = String(c.kind || c.type || '');
    const layer = c.layer || 'L0';
    const isFac = kind === 'faculty' || kind === 'teacher';
    const type = isFac ? 'teacher' : 'hall';
    const ruleId = isFac ? 'STF-4' : 'HALL-2';
    const name = isFac ? (c.teacherName || c.teacher) : (c.roomName || c.room);
    const resource = isFac
      ? { teacherId: idText(c.teacherId), teacherName: name || 'Faculty' }
      : { hallId: idText(c.roomId), hallName: name || 'Room' };
    const resourceKey = normKey(name || (isFac ? c.teacherId : c.roomId));
    const isStaffOrRoom = isFac || kind === 'room';
    const day = c.day || '';

    if (isStaffOrRoom && layer === 'L0') {
      const classIdA = String(c.classId || '');
      const classIdB = String(c.otherClassId || c.classId || '');
      if (!isNew(seenMixed, [type, normKey(c.day), pairOf(classIdA, classIdB), resourceKey, Number(c.period || 0)])) continue;
      mixedClashes.push({
        ruleId,
        type,
        day,
        ...resource,
        classIdA,
        classIdB,
        classA: c.className || classIdA,
        classB: c.otherClassName || classIdB,
        optionA: Number(chosenByClass[classIdA]?.option || 1),
        optionB: Number(chosenByClass[classIdB]?.option || 1),
        periodA: c.period || 1,
        periodB: c.period || 1,
        reason: c.message || 'Workspace clash detected'
      });
    } else if (isStaffOrRoom && layer === 'L1') {
      if (!isNew(seenExternal, [type, normKey(c.day), normKey(c.className), normKey(c.otherClassName), resourceKey, Number(c.period || 0)])) continue;
      externalClashes.push({
        ruleId,
        type,
        day,
        period: c.period || 1,
        ...resource,
        classId: idText(c.classId),
        className: c.className || '',
        externalClass: c.otherClassName || '',
        source: 'Production'
      });
    } else {
      others.push({
        id: c.dedupeKey || `${kind}-${day}-${c.period || ''}`,
        kind,
        type: c.type || kind,
        severity: c.severity || 'warning',
        layer,
        layerLabel: layer === 'L2' ? (c.otherWorkspaceName ? `Workspace: ${c.otherWorkspaceName}` : 'Other workspace') : 'Within workspace',
        classId: idText(c.classId),
        className: c.className || '',
        otherClassName: c.otherClassName || '',
        teacherName: c.teacherName || c.teacher || '',
        roomName: c.roomName || c.room || '',
        day,
        period: c.period || null,
        message: c.message || 'Timetable issue detected'
      });
    }
  }
  return others;
}

/**
 * Validates selected option grids per class for stale baseVersions, mixed-selection clashes, and external clashes.
 */
async function validateSelection({ runId, selections = [], runDoc = null, snapshot = null }) {
  const rawRun = runDoc || await M.AutoGenRun.findById(runId).lean();
  if (!rawRun) throw makeError(404, 'RUN_NOT_FOUND', 'AutoGen run not found');
  const run = await optionWorkspacesSvc.hydrateRunOptionsFromWorkspaces(rawRun);

  const classResults = Array.isArray(run.classResults) ? run.classResults : [];
  if (run.legacy || hasLegacyOptions(classResults)) {
    throw makeError(409, 'LEGACY_RUN_READONLY', 'Legacy archived AutoGen runs are read-only and cannot be applied.');
  }
  if (!classResults.length) throw makeError(409, 'NO_RESULTS', 'This run does not contain any generated class options.');

  const selected = new Map((selections || []).map(s => [String(s.classId), Number(s.option)]));
  const liveGrids = snapshot ? new Map() : await optionWorkspacesSvc.loadAppliedGrids(run, cr => selected.get(String(cr.classId)));

  const chosenByClass = {};
  const effectiveGrids = new Map();
  for (const cr of classResults) {
    const cid = String(cr.classId);
    const option = selected.get(cid);
    if (option !== 1 && option !== 2) {
      throw makeError(400, 'MISSING_CLASS_SELECTION', `Please choose Option 1 or Option 2 for ${cr.className || cid}.`);
    }
    const opt = (cr.options || []).find(o => Number(o.option) === option);
    if (!opt || opt.state === 'failed' || !Array.isArray(opt.grid)) {
      throw makeError(409, 'OPTION_UNAVAILABLE', `Option ${option} is unavailable for ${cr.className || cid}.`);
    }
    chosenByClass[cid] = { option, grid: opt.grid, cr };
    effectiveGrids.set(cid, liveGrids.get(cid) || TTBlocks.blocksOf(opt.grid));
  }

  const freshSnapshot = snapshot || await buildWorkspaceSnapshot({
    workspaceId: String(run.workspaceId),
    scope: run.scope || 'batch',
    targetClassId: run.targetClassId ? String(run.targetClassId) : null,
    targetClassIds: Array.isArray(run.targetClassIds) && run.targetClassIds.length ? run.targetClassIds.map(String) : null,
    referenceClassIds: Array.isArray(run.referenceClassIds) ? run.referenceClassIds.map(String) : null,
    saturdayMode: run.saturdayMode || 'Mode 1'
  });

  const lookups = lookupsOf(freshSnapshot);
  const sides = [];
  for (const [classId, { option, cr }] of Object.entries(chosenByClass)) {
    for (const slot of effectiveGrids.get(classId)) {
      if (!slot || slot.isSpanContinuation) continue;
      sides.push({ slot, classId, className: cr.className || classId, option, interval: slotInt(slot, lookups.timing.get(classId)) });
    }
  }

  const { staleClasses, editedClasses } = compareBaseVersions(run, freshSnapshot.baseVersions);
  const mixedClashes = findMixedClashes(sides, freshSnapshot, lookups);
  const externalClashes = findExternalClashes(sides, freshSnapshot, lookups);

  // Workspace Hub Conflict Engine v2 parity (catches L0 faculty/room/rule, L1, and L2 clashes)
  let workspaceClashes = [];
  if (!snapshot && run.workspaceId && ttAccess.isModelQueryable(M.TimetableWorkspace, 'findById')) {
    try {
      const conflicts = await detectConflictsV2({
        workspaceId: run.workspaceId,
        ...(liveGrids.size > 0 ? {} : { targetGrids: effectiveGrids })
      });
      workspaceClashes = mergeWorkspaceConflicts(conflicts, mixedClashes, externalClashes, chosenByClass);
    } catch (_) {}
  }

  return {
    ok: !staleClasses.length && !mixedClashes.length && !externalClashes.length && !workspaceClashes.some(c => c.severity === 'hard'),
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
  targetWorkspaceId = null,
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
    if (existing.legacy || hasLegacyOptions(existing.classResults || [])) {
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
    const effectiveWsId = targetWorkspaceId || locked.workspaceId;
    const ws = await M.TimetableWorkspace.findById(effectiveWsId);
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
        if (!s || !s.subjectId || !s.teacherId || isActivity(s)) continue;
        draftStaffMap.set(`${cid}:${partKeyOf(s)}`, {
          classId: cid,
          subjectId: String(s.subjectId),
          part: partOf(s),
          teacherId: String(s.teacherId),
          roomId: roomIdOf(s)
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
          workspaceId: ws._id,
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
