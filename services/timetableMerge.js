/**
 * services/timetableMerge.js
 * Three-Way Stale-Base Merge Engine for EAMS Timetable v3 (Section 10.3):
 * - Slot-unit three-way merge keyed by (day, rootPeriod).
 * - Span-aware: multi-period labs treated as single units; differing roots flagged as conflicts.
 * - Merge options:
 *     Auto-merge (clean three-way merge when no overlapping diffs exist).
 *     Resolve one-by-one (slot chooser providing 'mine' | 'theirs' | custom slot).
 *     Keep mine (override production changes; requires reason string).
 *     Take production (discard workspace draft for this class and re-fork).
 * - Automatically saves a 'pre-merge' checkpoint before mutating draft (1-click Undo).
 */

'use strict';

const mongoose = require('mongoose');
const M = require('../models');
const { logAction } = require('../utils/logAction');
const TTBlocks = require('../utils/spanBlocks');

function isModelQueryable(model, method = 'findOne') {
  if (!model || typeof model[method] !== 'function') return false;
  if (mongoose.connection && mongoose.connection.readyState === 1) return true;
  return Object.prototype.hasOwnProperty.call(model, method) ||
    (mongoose.Model && model[method] !== mongoose.Model[method]);
}

/**
 * Checks if two slot objects are substantially equal.
 */
function slotsEqual(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;

  const str = v => (v === undefined || v === null ? '' : String(v).trim().toLowerCase());
  const idStr = v => (v === undefined || v === null ? '' : String(v));

  if (str(a.day) !== str(b.day)) return false;
  if (Number(a.period || 0) !== Number(b.period || 0)) return false;
  if (Number(a.span || 1) !== Number(b.span || 1)) return false;
  if (Boolean(a.isLab) !== Boolean(b.isLab)) return false;
  if (str(a.subject) !== str(b.subject)) return false;
  if (idStr(a.subjectId) !== idStr(b.subjectId)) return false;
  if (str(a.teacher) !== str(b.teacher)) return false;
  if (idStr(a.teacherId) !== idStr(b.teacherId)) return false;
  if (str(a.room) !== str(b.room)) return false;
  if (idStr(a.roomId) !== idStr(b.roomId)) return false;
  if (str(a.type || 'Theory') !== str(b.type || 'Theory')) return false;
  if (idStr(a.combinedGroupId) !== idStr(b.combinedGroupId)) return false;

  return true;
}

/**
 * Builds slot-unit map from a flat grid or slot list.
 * Only root slots (spanIndex === 0 or !isSpanContinuation) are kept as authoritative units.
 */
function buildSlotMap(grid) {
  const map = new Map();
  if (!Array.isArray(grid)) return map;

  for (const slot of grid) {
    if (!slot.day || !slot.period) continue;
    if (slot.isSpanContinuation) continue; // Skip continuation duplicates

    const rootPeriod = slot.spanRootPeriod || slot.period;
    const key = `${String(slot.day).trim().toLowerCase()}_${rootPeriod}`;
    map.set(key, { ...slot, period: rootPeriod });
  }

  return map;
}

/**
 * Three-Way Merge Algorithm (Table 10.3)
 * @param {Array} baseGrid - Base version grid (draft.baseTrackId)
 * @param {Array} mineGrid - Workspace draft grid
 * @param {Array} theirsGrid - Current production Head grid
 * @returns {Object} { clean: Boolean, conflicts: Array, mergedGrid: Array }
 */
function threeWayMerge(baseGrid = [], mineGrid = [], theirsGrid = []) {
  const baseMap = buildSlotMap(baseGrid);
  const mineMap = buildSlotMap(mineGrid);
  const theirsMap = buildSlotMap(theirsGrid);

  const allKeys = new Set([...baseMap.keys(), ...mineMap.keys(), ...theirsMap.keys()]);
  const conflicts = [];
  const mergedMap = new Map();

  for (const key of allKeys) {
    const B = baseMap.get(key) || null;
    const M_slot = mineMap.get(key) || null;
    const T = theirsMap.get(key) || null;

    const bEqualsM = slotsEqual(B, M_slot);
    const bEqualsT = slotsEqual(B, T);
    const mEqualsT = slotsEqual(M_slot, T);

    const [day, periodStr] = key.split('_');
    const period = parseInt(periodStr, 10);

    // Case 1: Untouched everywhere
    if (bEqualsM && bEqualsT) {
      if (B) mergedMap.set(key, B);
      continue;
    }

    // Case 2: Untouched in Mine, changed in Production -> Take Production (T)
    if (bEqualsM && !bEqualsT) {
      if (T) mergedMap.set(key, T);
      continue;
    }

    // Case 3: Changed in Mine, untouched in Production -> Take Mine (M)
    if (!bEqualsM && bEqualsT) {
      if (M_slot) mergedMap.set(key, M_slot);
      continue;
    }

    // Case 4: Both Mine and Production changed identically -> Take either
    if (!bEqualsM && !bEqualsT && mEqualsT) {
      if (M_slot) mergedMap.set(key, M_slot);
      continue;
    }

    // Case 5: Both changed differently -> CONFLICT
    conflicts.push({
      key,
      day: (M_slot || T || B).day || day,
      period: (M_slot || T || B).period || period,
      base: B,
      mine: M_slot,
      theirs: T,
      reason: 'Both workspace draft and production modified this slot differently'
    });
  }

  // Multi-period span overlap detection across different root periods
  // e.g. Mine has Mon P1-P3, Production has Mon P2-P3
  const mineSlots = Array.from(mineMap.values());
  const theirsSlots = Array.from(theirsMap.values());

  for (const mSlot of mineSlots) {
    const mStart = Number(mSlot.period);
    const mEnd = mStart + Math.max(1, Number(mSlot.span || 1)) - 1;

    for (const tSlot of theirsSlots) {
      if (String(mSlot.day).toLowerCase() !== String(tSlot.day).toLowerCase()) continue;
      const tStart = Number(tSlot.period);
      const tEnd = tStart + Math.max(1, Number(tSlot.span || 1)) - 1;

      // Overlapping periods but different roots
      if (mStart !== tStart && mStart <= tEnd && tStart <= mEnd) {
        const overlapKey = `${String(mSlot.day).toLowerCase()}_span_${mStart}_${tStart}`;
        if (!conflicts.some(c => c.key === overlapKey)) {
          conflicts.push({
            key: overlapKey,
            day: mSlot.day,
            period: Math.min(mStart, tStart),
            base: null,
            mine: mSlot,
            theirs: tSlot,
            reason: `Conflicting multi-period spans overlap across periods ${Math.min(mStart, tStart)}–${Math.max(mEnd, tEnd)}`
          });
        }
      }
    }
  }

  if (conflicts.length > 0) {
    return { clean: false, conflicts, mergedGrid: null };
  }

  const mergedGrid = Array.from(mergedMap.values()).sort((a, b) => {
    if (a.day !== b.day) return a.day.localeCompare(b.day);
    return Number(a.period || 0) - Number(b.period || 0);
  });

  return { clean: true, conflicts: [], mergedGrid };
}

// ── Checkpoint Creation Helper ──

async function createPreMergeCheckpoint(workspaceId, classId, draft, currentHeadTrackId, user = {}) {
  try {
    if (!isModelQueryable(M.WorkspaceCheckpoint, 'create') || !isModelQueryable(M.WorkspaceCheckpoint, 'findOne')) {
      return null;
    }

    const lastQ = M.WorkspaceCheckpoint.findOne({ workspaceId }).sort({ seq: -1 });
    const lastCp = await (typeof lastQ?.lean === 'function' ? lastQ.lean() : lastQ);
    const nextSeq = (lastCp?.seq || 0) + 1;

    return await M.WorkspaceCheckpoint.create({
      workspaceId,
      seq: nextSeq,
      name: `Pre-merge backup before updating to ${currentHeadTrackId}`,
      note: `Automatic snapshot before merging class ${draft.className || classId}`,
      classes: [{
        classId: draft.classId,
        className: draft.className,
        grid: draft.grid || []
      }],
      createdBy: user._id || null,
      createdByName: user.name || 'System Auto-Merge'
    });
  } catch (_) {
    return null;
  }
}

// ── Merge Execution Handlers ──

/**
 * Executes automatic 3-way merge on a workspace class draft.
 */
async function executeAutoMerge({ workspaceId, classId, user = {} } = {}) {
  const ws = await M.TimetableWorkspace.findById(workspaceId);
  if (!ws) throw new Error('Workspace not found');

  const draft = await M.WorkspaceClassDraft.findOne({ workspaceId, classId });
  if (!draft) throw new Error('Class draft not found in workspace');

  const sec = await M.SectionTimetable.findOne({ classId }).lean();
  if (!sec) throw new Error('Production SectionTimetable not found for class');

  const currentHeadTrackId = sec.headTrackId || 'TT-0000-000000';
  const currentHeadSeq = sec.headSeq || 0;

  // Already up to date
  if (draft.baseTrackId === currentHeadTrackId) {
    return { ok: true, clean: true, alreadyUpToDate: true, draft };
  }

  // Load Base Grid from TimetableCommitClass
  let baseGrid = [];
  if (draft.baseTrackId) {
    const commitClass = await M.TimetableCommitClass.findOne({
      commitTrackId: draft.baseTrackId,
      classId
    }).lean();
    if (commitClass && Array.isArray(commitClass.grid)) {
      baseGrid = commitClass.grid;
    }
  }

  const theirsGrid = sec.slots ? (Array.isArray(sec.slots) ? sec.slots : Object.values(sec.slots)) : [];
  const mergeResult = threeWayMerge(baseGrid, draft.grid || [], theirsGrid);

  if (!mergeResult.clean) {
    return {
      ok: true,
      clean: false,
      conflicts: mergeResult.conflicts,
      baseTrackId: draft.baseTrackId,
      currentHeadTrackId,
      draft
    };
  }

  // Clean merge: create pre-merge checkpoint first (Undo is 1-click)
  await createPreMergeCheckpoint(ws._id, classId, draft, currentHeadTrackId, user);

  // Apply clean merged grid to draft
  draft.grid = mergeResult.mergedGrid;
  draft.baseTrackId = currentHeadTrackId;
  draft.baseSeq = currentHeadSeq;
  draft.revision = (draft.revision || 1) + 1;
  draft.updatedBy = user._id || null;
  draft.updatedByName = user.name || 'Auto Merge';
  await draft.save();

  await logAction({
    user,
    userId: user?.trackId || user?._id || null,
    action: 'Timetable Auto-Merge',
    details: `Auto-merged class ${draft.className} to head ${currentHeadTrackId}`,
    category: 'timetable',
    severity: 'info',
    module: 'timetable',
    subType: 'merge-auto',
    status: 'success',
    description: `Auto-merged class ${draft.className} to head ${currentHeadTrackId}`,
    metadata: { workspaceId: ws._id, classId, baseTrackId: draft.baseTrackId, newHeadTrackId: currentHeadTrackId }
  });

  return { ok: true, clean: true, conflicts: [], draft };
}

/**
 * Resolves conflicts slot-by-slot with user choices ('mine' | 'theirs' | custom slot).
 */
async function executeResolveMerge({ workspaceId, classId, resolutions = {}, customSlots = {}, user = {} } = {}) {
  const ws = await M.TimetableWorkspace.findById(workspaceId);
  if (!ws) throw new Error('Workspace not found');

  const draft = await M.WorkspaceClassDraft.findOne({ workspaceId, classId });
  if (!draft) throw new Error('Class draft not found in workspace');

  const sec = await M.SectionTimetable.findOne({ classId }).lean();
  if (!sec) throw new Error('Production SectionTimetable not found for class');

  const currentHeadTrackId = sec.headTrackId || 'TT-0000-000000';
  const currentHeadSeq = sec.headSeq || 0;

  let baseGrid = [];
  if (draft.baseTrackId) {
    const commitClass = await M.TimetableCommitClass.findOne({
      commitTrackId: draft.baseTrackId,
      classId
    }).lean();
    if (commitClass && Array.isArray(commitClass.grid)) {
      baseGrid = commitClass.grid;
    }
  }

  const theirsGrid = sec.slots ? (Array.isArray(sec.slots) ? sec.slots : Object.values(sec.slots)) : [];
  const baseMap = buildSlotMap(baseGrid);
  const mineMap = buildSlotMap(draft.grid || []);
  const theirsMap = buildSlotMap(theirsGrid);

  const allKeys = new Set([...baseMap.keys(), ...mineMap.keys(), ...theirsMap.keys()]);
  const finalMap = new Map();

  for (const key of allKeys) {
    const resolution = resolutions[key];
    const customSlot = customSlots[key];

    if (resolution === 'mine') {
      const m = mineMap.get(key);
      if (m) finalMap.set(key, m);
    } else if (resolution === 'theirs') {
      const t = theirsMap.get(key);
      if (t) finalMap.set(key, t);
    } else if (resolution === 'custom' && customSlot) {
      finalMap.set(key, customSlot);
    } else {
      // Default to standard 3-way evaluation for non-conflicted slots
      const B = baseMap.get(key) || null;
      const M_slot = mineMap.get(key) || null;
      const T = theirsMap.get(key) || null;
      if (slotsEqual(B, M_slot)) {
        if (T) finalMap.set(key, T);
      } else {
        if (M_slot) finalMap.set(key, M_slot);
      }
    }
  }

  const finalGrid = Array.from(finalMap.values()).sort((a, b) => {
    if (a.day !== b.day) return a.day.localeCompare(b.day);
    return Number(a.period || 0) - Number(b.period || 0);
  });

  // Pre-merge checkpoint
  await createPreMergeCheckpoint(ws._id, classId, draft, currentHeadTrackId, user);

  draft.grid = finalGrid;
  draft.baseTrackId = currentHeadTrackId;
  draft.baseSeq = currentHeadSeq;
  draft.revision = (draft.revision || 1) + 1;
  draft.updatedBy = user._id || null;
  draft.updatedByName = user.name || 'Merge Resolver';
  await draft.save();

  await logAction({
    user,
    userId: user?.trackId || user?._id || null,
    action: 'Timetable Manual Merge Resolved',
    details: `Manually resolved merge conflicts for class ${draft.className} to head ${currentHeadTrackId}`,
    category: 'timetable',
    severity: 'info',
    module: 'timetable',
    subType: 'merge-auto',
    status: 'success',
    description: `Manually resolved merge conflicts for class ${draft.className} to head ${currentHeadTrackId}`,
    metadata: { workspaceId: ws._id, classId, newHeadTrackId: currentHeadTrackId }
  });

  return { ok: true, clean: true, draft };
}

/**
 * 'Keep Mine' strategy: overrides production changes for this class.
 * Requires a reason string (Section 16.8).
 */
async function executeKeepMine({ workspaceId, classId, reason, user = {} } = {}) {
  if (!reason || typeof reason !== 'string' || !reason.trim()) {
    throw new Error('A reason is required to keep workspace version over production (Section 16.8)');
  }

  const ws = await M.TimetableWorkspace.findById(workspaceId);
  if (!ws) throw new Error('Workspace not found');

  const draft = await M.WorkspaceClassDraft.findOne({ workspaceId, classId });
  if (!draft) throw new Error('Class draft not found in workspace');

  const sec = await M.SectionTimetable.findOne({ classId }).lean();
  if (!sec) throw new Error('Production SectionTimetable not found for class');

  const currentHeadTrackId = sec.headTrackId || 'TT-0000-000000';
  const currentHeadSeq = sec.headSeq || 0;

  // Pre-merge checkpoint
  await createPreMergeCheckpoint(ws._id, classId, draft, currentHeadTrackId, user);

  // Keep mine: keep draft grid, move base to current production Head
  draft.baseTrackId = currentHeadTrackId;
  draft.baseSeq = currentHeadSeq;
  draft.revision = (draft.revision || 1) + 1;
  draft.updatedBy = user._id || null;
  draft.updatedByName = user.name || 'Keep Mine';
  await draft.save();

  await logAction({
    user,
    userId: user?.trackId || user?._id || null,
    action: 'Timetable Keep Mine',
    details: `Kept workspace draft over production for class ${draft.className}: ${reason.trim()}`,
    category: 'timetable',
    severity: 'info',
    module: 'timetable',
    subType: 'merge-keep-mine',
    status: 'success',
    description: `Kept workspace draft over production for class ${draft.className}: ${reason.trim()}`,
    metadata: { workspaceId: ws._id, classId, reason: reason.trim(), newHeadTrackId: currentHeadTrackId }
  });

  return { ok: true, clean: true, draft };
}

/**
 * 'Take Production' strategy: discards workspace edits and re-forks from current production Head.
 */
async function executeTakeProduction({ workspaceId, classId, user = {} } = {}) {
  const ws = await M.TimetableWorkspace.findById(workspaceId);
  if (!ws) throw new Error('Workspace not found');

  const draft = await M.WorkspaceClassDraft.findOne({ workspaceId, classId });
  if (!draft) throw new Error('Class draft not found in workspace');

  const sec = await M.SectionTimetable.findOne({ classId }).lean();
  if (!sec) throw new Error('Production SectionTimetable not found for class');

  const currentHeadTrackId = sec.headTrackId || 'TT-0000-000000';
  const currentHeadSeq = sec.headSeq || 0;

  // Pre-merge checkpoint
  await createPreMergeCheckpoint(ws._id, classId, draft, currentHeadTrackId, user);

  const prodSlots = sec.slots ? (Array.isArray(sec.slots) ? sec.slots : Object.values(sec.slots)) : [];
  draft.grid = prodSlots;
  draft.baseTrackId = currentHeadTrackId;
  draft.baseSeq = currentHeadSeq;
  draft.revision = (draft.revision || 1) + 1;
  draft.updatedBy = user._id || null;
  draft.updatedByName = user.name || 'Take Production';
  await draft.save();

  await logAction({
    user,
    userId: user?.trackId || user?._id || null,
    action: 'Timetable Workspace Fork',
    details: `Took production timetable for class ${draft.className} at head ${currentHeadTrackId}`,
    category: 'timetable',
    severity: 'info',
    module: 'timetable',
    subType: 'workspace-fork',
    status: 'success',
    description: `Took production timetable for class ${draft.className} at head ${currentHeadTrackId}`,
    metadata: { workspaceId: ws._id, classId, newHeadTrackId: currentHeadTrackId }
  });

  return { ok: true, clean: true, draft };
}

/**
 * Phase 8.2 Reload Base (Rule PUB-18):
 * Performs a 3-way merge against current Production (base / theirs(Production now) / mine(draft)):
 * - Pulls non-conflicting Production updates into the draft.
 * - ALWAYS keeps coordinator ('mine') edits on conflicted cells (never silently overwrites).
 * - Reports all cells changed on both sides (`conflicts`).
 * - Advances `baseTrackId` / `baseSeq` once clean (or all conflicts explicitly resolved).
 */
async function executeReloadBase({ workspaceId, classId, resolutions = {}, customSlots = {}, user = {} } = {}) {
  const wsQ = M.TimetableWorkspace.findById(workspaceId);
  const ws = await (typeof wsQ?.lean === 'function' ? wsQ.lean() : wsQ);
  if (!ws) {
    const err = new Error('Workspace not found');
    err.statusCode = 404;
    throw err;
  }

  const draft = await M.WorkspaceClassDraft.findOne({ workspaceId, classId });
  if (!draft) {
    const err = new Error('Class draft not found in workspace');
    err.statusCode = 404;
    throw err;
  }
  if (draft.state === 'submitted') {
    const err = new Error('Draft is locked after submit for HoD approval (Rule SCR-6)');
    err.statusCode = 409;
    err.code = 'SCR-6';
    throw err;
  }

  const secQ = M.SectionTimetable.findOne({ classId });
  const sec = await (typeof secQ?.lean === 'function' ? secQ.lean() : secQ);
  const currentHeadTrackId = sec?.headTrackId || 'TT-0000-000000';
  const currentHeadSeq = sec?.headSeq || 0;

  let baseGrid = [];
  if (draft.baseTrackId && isModelQueryable(M.TimetableCommitClass, 'findOne')) {
    const ccQ = M.TimetableCommitClass.findOne({ commitTrackId: draft.baseTrackId, classId });
    const commitClass = await (typeof ccQ?.lean === 'function' ? ccQ.lean() : ccQ);
    if (commitClass && Array.isArray(commitClass.grid)) {
      baseGrid = commitClass.grid;
    }
  }

  const mineGrid = TTBlocks.blocksOf(draft.grid || []);
  const theirsGrid = sec?.slots ? TTBlocks.blocksOf(sec.slots) : [];
  const mergeResult = threeWayMerge(baseGrid, mineGrid, theirsGrid);

  await createPreMergeCheckpoint(ws._id, classId, draft, currentHeadTrackId, user);

  if (mergeResult.clean) {
    draft.grid = mergeResult.mergedGrid;
    draft.baseTrackId = currentHeadTrackId;
    draft.baseSeq = currentHeadSeq;
    draft.revision = (draft.revision || 1) + 1;
    draft.updatedBy = user._id || null;
    draft.updatedByName = user.name || 'Reload Base';
    await draft.save();

    if (isModelQueryable(M.Log, 'create')) {
      await logAction({
        user,
        userId: user?.trackId || user?._id || null,
        action: 'Timetable Reload Base',
        details: `Reloaded base for ${draft.className || classId} cleanly to ${currentHeadTrackId}`,
        category: 'timetable',
        severity: 'info',
        module: 'timetable',
        subType: 'merge-reload-base',
        status: 'success',
        description: `Reloaded base for ${draft.className || classId} cleanly to ${currentHeadTrackId}`,
        metadata: { workspaceId: ws._id, classId, baseTrackId: currentHeadTrackId }
      }).catch(() => {});
    }

    return {
      ok: true,
      clean: true,
      reloaded: true,
      hasConflicts: false,
      conflicts: [],
      baseTrackId: draft.baseTrackId,
      currentHeadTrackId,
      headSeq: currentHeadSeq,
      draft
    };
  }

  // Conflicts present: build merged base map preserving EVERY coordinator ('mine') slot by default,
  // pulling non-conflicting Production ('theirs') updates only where coordinator did not collide.
  const baseMap = buildSlotMap(baseGrid);
  const mineMap = buildSlotMap(mineGrid);
  const theirsMap = buildSlotMap(theirsGrid);
  const resolvedMap = new Map();
  let unresolvedCount = 0;

  // 1. Add non-conflicting slots cleanly (Cases 1..4)
  const conflictKeys = new Set(mergeResult.conflicts.map(c => c.key));
  for (const key of new Set([...baseMap.keys(), ...mineMap.keys(), ...theirsMap.keys()])) {
    if (conflictKeys.has(key)) continue;
    const B = baseMap.get(key) || null;
    const M_slot = mineMap.get(key) || null;
    const T = theirsMap.get(key) || null;
    const bEqM = slotsEqual(B, M_slot);
    const bEqT = slotsEqual(B, T);
    if (bEqM && bEqT) { if (B) resolvedMap.set(key, B); }
    else if (bEqM && !bEqT) { if (T) resolvedMap.set(key, T); }
    else if (!bEqM && bEqT) { if (M_slot) resolvedMap.set(key, M_slot); }
    else if (slotsEqual(M_slot, T)) { if (M_slot) resolvedMap.set(key, M_slot); }
  }

  // 2. Apply explicit resolution or keep coordinator ('mine') untouched (never silently overwrite mine!)
  for (const c of mergeResult.conflicts) {
    const choice = resolutions && resolutions[c.key];
    if (choice === 'theirs') {
      if (c.theirs) resolvedMap.set(c.key, c.theirs);
    } else if (choice === 'custom' && customSlots && customSlots[c.key]) {
      resolvedMap.set(c.key, customSlots[c.key]);
    } else if (choice === 'mine') {
      if (c.mine) resolvedMap.set(c.key, c.mine);
    } else {
      // Unresolved conflict -> keep coordinator's slot intact!
      unresolvedCount++;
      if (c.mine) resolvedMap.set(c.key, c.mine);
    }
  }

  // Filter overlapping multi-period slots keeping mine on collision
  let finalGrid = [];
  for (const slot of resolvedMap.values()) {
    if (!slot || !slot.day || !slot.period) continue;
    if (!finalGrid.some(existing => TTBlocks.overlaps(existing, slot))) {
      finalGrid.push(slot);
    }
  }
  finalGrid.sort((a, b) => (a.day !== b.day ? String(a.day).localeCompare(String(b.day)) : Number(a.period) - Number(b.period)));

  draft.grid = finalGrid;
  if (unresolvedCount === 0) {
    draft.baseTrackId = currentHeadTrackId;
    draft.baseSeq = currentHeadSeq;
  }
  draft.revision = (draft.revision || 1) + 1;
  draft.updatedBy = user._id || null;
  draft.updatedByName = user.name || 'Reload Base';
  await draft.save();

  if (isModelQueryable(M.Log, 'create')) {
    await logAction({
      user,
      userId: user?.trackId || user?._id || null,
      action: 'Timetable Reload Base (Keep Mine)',
      details: `Reloaded base for ${draft.className || classId} keeping mine edits (${mergeResult.conflicts.length} conflict(s))`,
      category: 'timetable',
      severity: 'info',
      module: 'timetable',
      subType: 'merge-reload-base',
      status: 'success',
      description: `Reloaded base for ${draft.className || classId} keeping mine edits (${mergeResult.conflicts.length} conflict(s))`,
      metadata: { workspaceId: ws._id, classId, conflictCount: mergeResult.conflicts.length }
    }).catch(() => {});
  }

  return {
    ok: true,
    clean: unresolvedCount === 0,
    reloaded: true,
    hasConflicts: unresolvedCount > 0,
    conflicts: mergeResult.conflicts,
    baseTrackId: draft.baseTrackId,
    currentHeadTrackId,
    headSeq: currentHeadSeq,
    draft
  };
}

module.exports = {
  threeWayMerge,
  slotsEqual,
  buildSlotMap,
  executeAutoMerge,
  executeResolveMerge,
  executeKeepMine,
  executeTakeProduction,
  executeReloadBase
};
