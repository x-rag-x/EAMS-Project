/**
 * services/workspaceCheckpoint.js
 * Shared service for creating sequential WorkspaceCheckpoint snapshots (Rule HIS-5).
 * Used by both manual checkpoint creation and AutoGen Apply before overwriting drafts.
 */
'use strict';

const M = require('../models');

/**
 * Captures all current class drafts in `workspaceId` as an atomic numbered WorkspaceCheckpoint.
 */
async function createWorkspaceCheckpoint({ workspaceId, name, note = '', kind = 'checkpoint', author = {} }) {
  const ws = await M.TimetableWorkspace.findById(workspaceId);
  if (!ws) {
    const err = new Error('Workspace not found');
    err.status = 404;
    throw err;
  }

  const lastCp = await M.WorkspaceCheckpoint.findOne({ workspaceId: ws._id })
    .sort({ seq: -1 })
    .select('seq')
    .lean();
  const nextSeq = (lastCp?.seq || 0) + 1;

  const drafts = await M.WorkspaceClassDraft.find({ workspaceId: ws._id }).lean();
  const checkpointClasses = (drafts || []).map(d => ({
    classId: d.classId,
    className: d.className || '',
    grid: d.grid || [],
    stats: {
      slots: (d.grid || []).length,
      added: 0,
      modified: 0,
      removed: 0
    }
  }));

  const validKinds = ['checkpoint', 'pre-merge', 'restore', 'submit'];
  const checkpoint = new M.WorkspaceCheckpoint({
    workspaceId: ws._id,
    seq: nextSeq,
    name: String(name || `Checkpoint #${nextSeq}`).trim().slice(0, 120),
    note: note ? String(note).trim().slice(0, 500) : '',
    kind: validKinds.includes(kind) ? kind : 'checkpoint',
    classes: checkpointClasses,
    author: {
      id: author._id || null,
      name: author.name || ''
    },
    createdAt: new Date()
  });

  await checkpoint.save();
  ws.lastActivityAt = new Date();
  await ws.save();

  return { checkpoint, seq: nextSeq, workspace: ws };
}

module.exports = { createWorkspaceCheckpoint };
