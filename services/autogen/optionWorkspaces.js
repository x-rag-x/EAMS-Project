/**
 * services/autogen/optionWorkspaces.js
 * Manages internal AutoGen-scoped Draft Workspaces (Option 1 and Option 2 per run).
 * Workspaces with `isAutogenOnly: true` stay isolated inside AutoGen Studio (never listed in the
 * main Workspaces Hub or selected as default Dev workspace) while supporting full Timetable Matrix
 * inspection, slot editing, link viewing, undo/redo, and saving prior to final Development apply.
 */
'use strict';

const crypto = require('node:crypto');
const mongoose = require('mongoose');
const M = require('../../models');
const TTBlocks = require('../../public/js/shared/ttBlocks.shared');
const ttAccess = require('../ttAccess');
const { isComing } = require('../terms/target');
const { recordHistoryEvents } = require('../draftOps');
const { isActivity, roomIdOf, partOf, partKeyOf } = require('./slotKit');

const OPTIONS = [1, 2];
const optionOf = (cr, number) => (cr.options || []).find(o => Number(o.option) === Number(number));
/** The option's grid, or null when the solver gave none. */
const gridOf = (cr, number) => {
  const opt = optionOf(cr, number);
  return opt && Array.isArray(opt.grid) ? opt.grid : null;
};
const byClassId = (docs) => new Map((docs || []).map(d => [String(d.classId), d]));

function sanitizeGridSlotForDraft(slot) {
  if (!slot || typeof slot !== 'object' || !slot.day || slot.period === undefined) return null;
  const period = TTBlocks.toPeriod(slot.period) || 1;
  const span = Math.max(1, Number(slot.span || slot.duration || 1) || 1);
  const rawType = String(slot.type || (slot.isLab ? 'Lab' : 'Theory'));
  const kind = ['single', 'double', 'lab', 'combined', 'activity'].includes(slot.kind)
    ? slot.kind
    : (slot.activityId ? 'activity' : (slot.isLab || span >= 3 ? 'lab' : (span === 2 ? 'double' : 'single')));
  const part = ['single', 'theory', 'lab'].includes(slot.part)
    ? slot.part
    : (slot.isLab || kind === 'lab' ? 'lab' : 'theory');
  const oidOrNull = (val) => (val && mongoose.Types.ObjectId.isValid(String(val)) ? val : null);

  const shortLabel = String(slot.shortName || slot.subjectShortName || slot.subjectCode || slot.subject || '');
  return {
    day: String(slot.day),
    period,
    span,
    spanRootPeriod: slot.spanRootPeriod ? Number(slot.spanRootPeriod) : period,
    spanIndex: Number(slot.spanIndex) || 0,
    isSpanContinuation: Boolean(slot.isSpanContinuation),
    subject: shortLabel || String(slot.subjectName || ''),
    subjectId: oidOrNull(slot.subjectId),
    subjectCode: String(slot.subjectCode || shortLabel || ''),
    shortName: shortLabel,
    teacher: String(slot.teacher || slot.teacherName || ''),
    teacherId: oidOrNull(slot.teacherId),
    teacherTrackId: String(slot.teacherTrackId || ''),
    room: String(slot.room || slot.hallNo || ''),
    roomId: oidOrNull(slot.roomId || slot.hallId),
    kind,
    pinned: Boolean(slot.pinned || slot.isPinned),
    part,
    isLab: Boolean(slot.isLab || kind === 'lab' || part === 'lab'),
    type: rawType,
    combinedWith: Array.isArray(slot.combinedWith) ? slot.combinedWith.map(String) : [],
    combinedGroupId: oidOrNull(slot.combinedGroupId),
    reservedForDeptId: oidOrNull(slot.reservedForDeptId),
    reservedLabel: String(slot.reservedLabel || ''),
    state: String(slot.state || ''),
    activityId: oidOrNull(slot.activityId),
    activityLabel: String(slot.activityLabel || ''),
    primaryClassId: oidOrNull(slot.primaryClassId),
    primaryClassName: String(slot.primaryClassName || ''),
    note: String(slot.note || '')
  };
}

function buildDraftGridBlocks(rawGrid) {
  const clean = (Array.isArray(rawGrid) ? rawGrid : [])
    .map(sanitizeGridSlotForDraft)
    .filter(Boolean);
  return TTBlocks.blocksOf(clean).map(sanitizeGridSlotForDraft).filter(Boolean);
}

function deriveDraftAllocations(classResults, optionNumber) {
  const out = [];
  const seen = new Set();
  for (const cr of classResults || []) {
    const cid = String(cr.classId);
    for (const s of gridOf(cr, optionNumber) || []) {
      if (!s || !s.subjectId || isActivity(s)) continue;
      const key = `${cid}:${partKeyOf(s)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        classId: cid,
        subjectId: String(s.subjectId),
        subject: String(s.subject || s.subjectCode || ''),
        part: partOf(s),
        teacherId: s.teacherId ? String(s.teacherId) : '',
        teacherName: String(s.teacher || ''),
        roomId: roomIdOf(s),
        room: String(s.room || s.hallNo || '')
      });
    }
  }
  return out;
}

async function generateWsTrackId() {
  if (ttAccess.isModelQueryable(M.Counter, 'findByIdAndUpdate')) {
    const { nextTrackId } = require('../../utils/requestIds');
    return await nextTrackId('AGO');
  }
  const yy = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Kolkata', year: '2-digit' }).format(new Date());
  const num = String(crypto.randomInt(100000, 1000000));
  return `AGO-${yy}-${num}`;
}

function canWriteWorkspaces() {
  return Boolean(
    ttAccess.isModelQueryable(M.TimetableWorkspace, 'create') &&
    ttAccess.isModelQueryable(M.TimetableWorkspace, 'findById') &&
    ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'findOneAndUpdate')
  );
}

/**
 * Ensures internal Option 1 and Option 2 AutoGen draft workspaces exist for a run.
 * Called when an AutoGen run is created and idempotently before sync/view.
 */
async function ensureOptionWorkspacesForRun(runInput, snapshot = null) {
  if (!runInput || !canWriteWorkspaces()) return { ok: false, skipped: true };

  let run = typeof runInput === 'object' && runInput._id ? runInput : null;
  if (!run && ttAccess.isModelQueryable(M.AutoGenRun, 'findById')) {
    run = await M.AutoGenRun.findById(runInput).lean();
  }
  if (!run || !run._id || run.legacy) return { ok: false, skipped: true };

  const parentWs = run.workspaceId
    ? await M.TimetableWorkspace.findById(run.workspaceId).lean()
    : null;
  const deptId = parentWs?.deptId || run.deptId;
  if (!deptId) return { ok: false, skipped: true };

  const existingOpt = run.optionWorkspaces || {};
  const result = {
    option1WorkspaceId: String(existingOpt.option1WorkspaceId || ''),
    option2WorkspaceId: String(existingOpt.option2WorkspaceId || ''),
    option1TrackId: existingOpt.option1TrackId || '',
    option2TrackId: existingOpt.option2TrackId || ''
  };

  const targetClassIds = [run.targetClassIds, snapshot?.targetClassIds].find(ids => Array.isArray(ids) && ids.length) || parentWs?.classIds || [];
  const baseByClass = byClassId(run.baseVersions || snapshot?.baseVersions);
  const termIds = new Map(isComing(parentWs) ? (await M.WorkspaceClassDraft.find({ workspaceId: parentWs._id }).select('classId termId').lean()).map(d => [String(d.classId), d.termId]) : []);

  for (const optNum of OPTIONS) {
    const idKey = `option${optNum}WorkspaceId`;
    const trackKey = `option${optNum}TrackId`;
    const existingWs = result[idKey] ? await M.TimetableWorkspace.findById(result[idKey]).lean() : null;
    if (existingWs) {
      result[trackKey] = existingWs.trackId || result[trackKey];
      continue;
    }

    const trackId = await generateWsTrackId();
    const slugBase = String(run.trackId || run._id).toLowerCase().replace(/[^a-z0-9-]+/g, '-');
    const slug = `${slugBase}-opt-${optNum}-${crypto.randomBytes(2).toString('hex')}`.slice(0, 64);

    const createdWs = await M.TimetableWorkspace.create({
      trackId,
      name: `${run.trackId || 'AutoGen'} · Option ${optNum}`,
      slug,
      deptId,
      deptName: parentWs?.deptName || snapshot?.deptName || '',
      ownerId: parentWs?.ownerId || run.startedByUserId || deptId,
      ownerName: run.startedBy || parentWs?.ownerName || 'Coordinator',
      academicYear: parentWs?.academicYear || run.batch || '',
      semester: parentWs?.semester || 'Odd',
      label: `AutoGen Option ${optNum} (${run.strategy || 'overwrite'})`,
      status: 'open',
      isAutogenOnly: true,
      ...(isComing(parentWs) ? { targetTerm: parentWs.targetTerm } : {}), // checked for the same semester
      autogenMeta: {
        runId: run._id,
        runTrackId: run.trackId || '',
        optionNumber: optNum,
        targetWorkspaceId: parentWs?._id || run.workspaceId || null,
        targetWorkspaceName: parentWs?.name || snapshot?.workspaceName || '',
        scope: run.scope || 'batch',
        strategy: run.strategy || 'overwrite'
      },
      classIds: targetClassIds,
      forkedFrom: {
        kind: 'workspace',
        workspaceId: parentWs?._id || run.workspaceId || null,
        atTrackId: parentWs?.trackId || null
      },
      draftAllocations: Array.isArray(parentWs?.draftAllocations) ? parentWs.draftAllocations : [],
      collaborators: [],
      lastActivityAt: new Date(),
      createdBy: run.startedByUserId || parentWs?.createdBy || undefined
    });

    result[idKey] = String(createdWs._id);
    result[trackKey] = createdWs.trackId;

    // Seed initial class draft shells from snapshot / parent workspace before solver finishes
    for (const cid of targetClassIds) {
      const cidStr = String(cid);
      const cfg = snapshot?.classConfigs?.[cidStr];
      const bv = baseByClass.get(cidStr);
      const seedGrid = cfg ? buildDraftGridBlocks(cfg.draftGrid || cfg.prodGrid || []) : [];
      await M.WorkspaceClassDraft.findOneAndUpdate(
        { workspaceId: createdWs._id, classId: cid },
        {
          $setOnInsert: {
            workspaceId: createdWs._id,
            classId: cid,
            className: cfg?.className || bv?.className || '',
            grid: seedGrid,
            baseTrackId: bv?.prodHeadTrackId || null,
            termId: termIds.get(cidStr) || null,
            baseSeq: 0,
            slotRevs: {},
            revision: 1,
            seq: 0,
            state: 'editing',
            updatedByName: `${run.startedBy || 'AutoGen'} (Option ${optNum})`
          }
        },
        { upsert: true, returnDocument: 'after' }
      );
    }
  }

  if (ttAccess.isModelQueryable(M.AutoGenRun, 'updateOne')) {
    await M.AutoGenRun.updateOne(
      { _id: run._id },
      {
        $set: {
          'optionWorkspaces.option1WorkspaceId': result.option1WorkspaceId || null,
          'optionWorkspaces.option2WorkspaceId': result.option2WorkspaceId || null,
          'optionWorkspaces.option1TrackId': result.option1TrackId || '',
          'optionWorkspaces.option2TrackId': result.option2TrackId || ''
        }
      }
    );
  }

  return { ok: true, optionWorkspaces: result };
}

/**
 * Populates Option 1 and Option 2 AutoGen draft workspaces from generated `classResults`.
 * Preserves any class draft already manually edited inside Timetable Matrix (`revision > 1`).
 */
async function syncOptionWorkspacesFromRun(runId, opts = {}) {
  const force = Boolean(opts && opts.force);
  if (!runId || !canWriteWorkspaces() || !ttAccess.isModelQueryable(M.AutoGenRun, 'findById')) {
    return { ok: false, skipped: true };
  }

  const run = await M.AutoGenRun.findById(runId).lean();
  if (!run || run.legacy || !Array.isArray(run.classResults) || !run.classResults.length) {
    return { ok: false, skipped: true };
  }

  const ensured = await ensureOptionWorkspacesForRun(run);
  if (!ensured.ok || !ensured.optionWorkspaces) return ensured;

  const baseByClass = byClassId(run.baseVersions);
  const actor = { _id: run.startedByUserId || run.deptId, name: run.startedBy || 'AutoGen' };

  for (const optNum of OPTIONS) {
    const wsId = ensured.optionWorkspaces[`option${optNum}WorkspaceId`];
    if (!wsId) continue;

    const existingByClass = byClassId(await M.WorkspaceClassDraft.find({ workspaceId: wsId }).lean());

    for (const cr of run.classResults) {
      const cid = String(cr.classId);
      const grid = gridOf(cr, optNum);
      if (!grid) continue;

      const cur = existingByClass.get(cid);
      // Do not clobber edits already made and saved inside Timetable Matrix for this option unless forced (e.g. clash resolver)
      if (!force && cur && Number(cur.revision || 1) > 1 && run.optionWorkspaces?.syncedAt) {
        continue;
      }

      const bv = baseByClass.get(cid);
      await M.WorkspaceClassDraft.findOneAndUpdate(
        { workspaceId: wsId, classId: cr.classId },
        {
          $set: {
            className: cr.className || cur?.className || '',
            grid: buildDraftGridBlocks(grid),
            baseTrackId: bv?.prodHeadTrackId || cur?.baseTrackId || null,
            revision: cur && Number(cur.revision || 1) > 1 ? cur.revision : 1,
            state: 'editing',
            updatedByName: `AutoGen Option ${optNum}`
          }
        },
        { upsert: true, returnDocument: 'after' }
      );
    }

    await M.TimetableWorkspace.updateOne(
      { _id: wsId },
      { $set: { draftAllocations: deriveDraftAllocations(run.classResults, optNum), lastActivityAt: new Date() } }
    );

    const events = run.classResults.filter(cr => gridOf(cr, optNum)).map(cr => ({
      type: 'autogen.option',
      classId: cr.classId,
      slotKey: '',
      actionLabel: `AutoGen ${run.trackId || ''} Option ${optNum} (${cr.className || 'Class'} · ${gridOf(cr, optNum).length} slots)`,
      meta: {
        runId: String(run._id),
        runTrackId: run.trackId || '',
        optionNumber: optNum,
        slotCount: gridOf(cr, optNum).length,
        strategy: run.strategy || 'overwrite'
      }
    }));
    if (events.length) await recordHistoryEvents({ workspaceId: wsId, draftId: wsId }, events, actor).catch(() => {});
  }

  if (run.workspaceId) {
    const summaryEvent = {
      type: 'autogen.option',
      classId: run.targetClassId || run.classResults[0]?.classId || null,
      slotKey: '',
      actionLabel: `AutoGen ${run.trackId || ''} generated Option 1 & Option 2 for ${run.classResults.length} class(es)`,
      meta: {
        runId: String(run._id),
        runTrackId: run.trackId || '',
        strategy: run.strategy || 'overwrite',
        scope: run.scope || 'batch',
        classCount: run.classResults.length
      }
    };
    await recordHistoryEvents({ workspaceId: run.workspaceId, draftId: run.workspaceId }, [summaryEvent], actor).catch(() => {});
  }

  if (ttAccess.isModelQueryable(M.AutoGenRun, 'updateOne')) {
    await M.AutoGenRun.updateOne(
      { _id: run._id },
      { $set: { 'optionWorkspaces.syncedAt': new Date() } }
    );
  }

  return { ok: true, optionWorkspaces: ensured.optionWorkspaces };
}

/**
 * Overlays saved Matrix edits from Option 1 / Option 2 AutoGen draft workspaces onto a run object
 * so both Step 5 preview and final Apply use the latest edited Option grids cleanly.
 */
async function hydrateRunOptionsFromWorkspaces(runInput) {
  if (!runInput) return runInput;
  const run = typeof runInput.toObject === 'function' ? runInput.toObject() : JSON.parse(JSON.stringify(runInput));
  const optMeta = run.optionWorkspaces || {};
  const wsIdOf = { 1: String(optMeta.option1WorkspaceId || ''), 2: String(optMeta.option2WorkspaceId || '') };
  const wsIds = Object.values(wsIdOf).filter(Boolean);
  if (!wsIds.length) return run;
  if (!ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'find')) return run;

  const drafts = await M.WorkspaceClassDraft.find({ workspaceId: { $in: wsIds } }).lean();
  const draftMap = new Map((drafts || []).map(d => [`${String(d.workspaceId)}:${String(d.classId)}`, d]));
  const isEdited = { 1: false, 2: false };

  for (const cr of run.classResults || []) {
    const cid = String(cr.classId);
    for (const optObj of cr.options || []) {
      const optNum = Number(optObj.option);
      const wsId = wsIdOf[optNum];
      if (!wsId) continue;
      optObj.workspaceId = wsId;
      const draft = draftMap.get(`${wsId}:${cid}`);
      if (!draft) continue;
      const edited = Number(draft.revision || 1) > 1;
      optObj.draftRevision = Number(draft.revision || 1);
      optObj.editedInMatrix = edited;
      optObj.updatedAt = draft.updatedAt || null;
      if (edited && Array.isArray(draft.grid)) {
        optObj.grid = draft.grid;
        isEdited[optNum] = true;
      }
    }
  }

  run.optionWorkspaces = {
    ...optMeta,
    option1WorkspaceId: wsIdOf[1] || null,
    option2WorkspaceId: wsIdOf[2] || null,
    option1EditedInMatrix: isEdited[1],
    option2EditedInMatrix: isEdited[2]
  };
  return run;
}

/**
 * Grids now saved in the drafts, by class, when the run was applied with exactly these options; empty otherwise.
 * `optionOf(classResult)` gives the option asked for.
 */
async function loadAppliedGrids(run, optionOf) {
  const grids = new Map();
  const isApplied = Boolean(run.applyState && (run.applyState.appliedAt || run.applyState.status === 'applied'));
  const isSameChoice = (run.classResults || []).every(cr => Number(cr.chosenOption || 0) > 0 && Number(cr.chosenOption) === Number(optionOf(cr)));
  if (!isApplied || !isSameChoice || !run.workspaceId || !ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'find')) return grids;
  try {
    const query = M.WorkspaceClassDraft.find({ workspaceId: run.workspaceId });
    const drafts = (typeof query?.lean === 'function' ? await query.lean() : await query) || [];
    for (const d of drafts) {
      if (d && d.classId && Array.isArray(d.grid) && d.grid.length > 0) grids.set(String(d.classId), TTBlocks.blocksOf(d.grid));
    }
  } catch (_) {}
  return grids;
}

/**
 * Lists AutoGen-only Option 1 & Option 2 draft workspaces for the AutoGen Draft Workspaces tab.
 */
async function listAutogenDraftWorkspaces({ deptId, parentWorkspaceId = null, includeArchived = false } = {}) {
  if (!ttAccess.isModelQueryable(M.TimetableWorkspace, 'find')) return [];
  const filter = {
    isAutogenOnly: true,
    ...(deptId ? { deptId } : {}),
    ...(includeArchived ? {} : { status: 'open' }),
    ...(parentWorkspaceId ? { 'autogenMeta.targetWorkspaceId': parentWorkspaceId } : {})
  };
  const workspaces = await M.TimetableWorkspace.find(filter)
    .sort({ lastActivityAt: -1, createdAt: -1 })
    .limit(60)
    .lean();
  if (!workspaces.length) return [];

  const wsIds = workspaces.map(w => w._id);
  const runIds = [...new Set(workspaces.map(w => w.autogenMeta?.runId).filter(Boolean).map(String))];

  const [drafts, runs] = await Promise.all([
    ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'find')
      ? M.WorkspaceClassDraft.find({ workspaceId: { $in: wsIds } })
        .select('workspaceId classId className revision updatedAt updatedByName grid')
        .lean()
      : [],
    runIds.length && ttAccess.isModelQueryable(M.AutoGenRun, 'find')
      ? M.AutoGenRun.find({ _id: { $in: runIds } })
        .select('trackId status strategy scope applyState completedAt createdAt classResults.classId classResults.className classResults.chosenOption classResults.options.option classResults.options.hardViolationCount classResults.options.unplacedCount classResults.options.prefScore classResults.options.state')
        .lean()
      : []
  ]);

  const draftsByWs = new Map();
  for (const d of drafts || []) {
    const k = String(d.workspaceId);
    if (!draftsByWs.has(k)) draftsByWs.set(k, []);
    draftsByWs.get(k).push({
      classId: String(d.classId),
      className: d.className || '',
      revision: Number(d.revision || 1),
      editedInMatrix: Number(d.revision || 1) > 1,
      slotCount: Array.isArray(d.grid) ? d.grid.length : 0,
      updatedAt: d.updatedAt || null
    });
  }
  const runById = new Map((runs || []).map(r => [String(r._id), r]));

  return workspaces.map(w => {
    const meta = w.autogenMeta || {};
    const runDoc = meta.runId ? runById.get(String(meta.runId)) : null;
    const classDrafts = draftsByWs.get(String(w._id)) || [];
    const optNum = Number(meta.optionNumber || 1);
    const metrics = (runDoc?.classResults || []).map(cr => {
      const o = optionOf(cr, optNum) || {};
      return {
        classId: String(cr.classId),
        className: cr.className || '',
        state: o.state || 'valid',
        hardViolationCount: Number(o.hardViolationCount || 0),
        unplacedCount: Number(o.unplacedCount || 0),
        prefScore: Number(o.prefScore || 0)
      };
    });
    return {
      _id: String(w._id),
      trackId: w.trackId,
      name: w.name,
      status: w.status,
      deptId: String(w.deptId),
      deptName: w.deptName || '',
      academicYear: w.academicYear || '',
      lastActivityAt: w.lastActivityAt || w.updatedAt || w.createdAt,
      autogenMeta: meta,
      run: runDoc ? {
        _id: String(runDoc._id),
        trackId: runDoc.trackId,
        status: runDoc.status,
        strategy: runDoc.strategy,
        scope: runDoc.scope,
        applyState: runDoc.applyState || {},
        createdAt: runDoc.createdAt,
        completedAt: runDoc.completedAt
      } : null,
      classes: classDrafts,
      optionMetrics: metrics,
      editedCount: classDrafts.filter(c => c.editedInMatrix).length
    };
  });
}

module.exports = {
  sanitizeGridSlotForDraft,
  buildDraftGridBlocks,
  ensureOptionWorkspacesForRun,
  syncOptionWorkspacesFromRun,
  hydrateRunOptionsFromWorkspaces,
  loadAppliedGrids,
  listAutogenDraftWorkspaces,
  deriveDraftAllocations
};
