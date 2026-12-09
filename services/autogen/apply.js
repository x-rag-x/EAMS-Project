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
const { buildWorkspaceSnapshot } = require('./snapshot');
const { applyGridToDraft } = require('../draftApply');
const { createWorkspaceCheckpoint } = require('../workspaceCheckpoint');
const { syncCombinedAfterActions } = require('../workspaceCombinedSync');
const { syncSupportingDeptShares } = require('../ttShareSync');
const { broadcastToDraft } = require('../timetable.socket');
const { assertDraftsEditable } = require('../submitLock');
const { logAction } = require('../../utils/logAction');
const optionWorkspacesSvc = require('./optionWorkspaces');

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

  const chosenByClass = {};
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
    for (const slot of optObj.grid) {
      chosenAllSlots.push({ ...slot, classId: cid, className: cr.className || cid, option: optNum });
    }
  }

  const freshSnapshot = snapshot || await buildWorkspaceSnapshot({
    workspaceId: String(run.workspaceId),
    scope: run.scope || 'batch',
    targetClassId: run.targetClassId ? String(run.targetClassId) : null,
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
      if (a.teacherId && b.teacherId && String(a.teacherId) === String(b.teacherId)) {
        const tName = a.teacherName || a.teacher || teacherNameById.get(String(a.teacherId)) || b.teacherName || b.teacher || 'Faculty';
        mixedClashes.push({
          ruleId: 'STF-4',
          type: 'teacher',
          day: a.day,
          teacherId: String(a.teacherId),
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
      const hA = String(a.hallId || a.roomId || '');
      const hB = String(b.hallId || b.roomId || '');
      if (hA && hB && hA === hB) {
        const hName = a.room || b.room || hallNameById.get(hA) || 'Room';
        mixedClashes.push({
          ruleId: 'HALL-2',
          type: 'hall',
          day: a.day,
          hallId: hA,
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

  // 3. External Production & sibling draft clashes
  const externalClashes = [];
  for (const a of chosenAllSlots) {
    const intA = slotIntervalForClass(a, classTimingMap);
    const hA = String(a.hallId || a.roomId || '');
    for (const ps of freshSnapshot.productionSlots || []) {
      if (!ps || ps.day !== a.day) continue;
      const intB = slotIntervalForClass(ps, classTimingMap);
      if (!TTTime.overlaps(intA, intB)) continue;
      if (a.teacherId && ps.teacherId && String(a.teacherId) === String(ps.teacherId)) {
        externalClashes.push({
          ruleId: 'STF-4',
          type: 'teacher',
          day: a.day,
          teacherId: String(a.teacherId),
          className: a.className,
          externalClass: ps.className || String(ps.classId || '')
        });
      }
      const hB = String(ps.hallId || ps.roomId || '');
      if (hA && hB && hA === hB) {
        externalClashes.push({
          ruleId: 'HALL-2',
          type: 'hall',
          day: a.day,
          hallId: hA,
          className: a.className,
          externalClass: ps.className || String(ps.classId || '')
        });
      }
    }
  }

  return {
    ok: staleClasses.length === 0 && mixedClashes.length === 0 && externalClashes.length === 0,
    staleClasses,
    editedClasses,
    mixedClashes,
    externalClashes,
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
        label: label || 'autogen'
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
