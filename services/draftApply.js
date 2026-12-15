/**
 * services/draftApply.js
 * Puts a whole grid into a class's workspace draft as logged actions (plan task 1.6).
 *
 * Server-side writers (Autogen "Keep", ...) used to write a SemesterTemplate. The Development
 * store is the workspace draft now, and every change to it is a logged action, so they call this
 * instead: it compares the grid with what the draft holds (or, for a class with no draft yet, with
 * its Production) and sends only the differences, as one step, so one Undo takes it back.
 */

'use strict';

const crypto = require('crypto');
const M = require('../models');
const TTBlocks = require('../utils/spanBlocks');
const TTOps = require('../public/js/shared/ttOps.shared');
const { applyDraftOps } = require('./draftOps');

/**
 * @param {Object} o
 * @param {string|ObjectId} o.workspaceId
 * @param {string|ObjectId} o.classId
 * @param {Array} o.grid        the grid the class should have (blocks or cells)
 * @param {Object} o.actor      { _id, name }
 * @param {string} [o.label]    prefix of the step id, e.g. 'autogen'
 * @returns {Promise<{sent: number, groupId: string}>}
 */
async function applyGridToDraft({ workspaceId, classId, grid, actor = {}, label = 'apply', actionLabel = '' }) {
  const wanted = TTBlocks.blocksOf(grid || []);

  const draft = await M.WorkspaceClassDraft.findOne({ workspaceId, classId }).lean();
  let current;
  if (draft) {
    current = TTBlocks.blocksOf(draft.grid || []);
  } else {
    const sec = await M.SectionTimetable.findOne({ classId }).select('slots').lean();
    current = TTBlocks.blocksOf((sec && sec.slots) || {});
  }

  const groupId = `${label}-${crypto.randomUUID()}`;
  const isAutogen = label === 'autogen' || String(label || '').startsWith('autogen');
  const resolvedActionLabel = actionLabel || (isAutogen ? 'AutoGen applied schedule changes' : '');
  const ops = TTOps.diffToOps(current, wanted, {
    classId: String(classId),
    force: true,
    groupId,
    opType: isAutogen ? 'autogen' : undefined,
    actionLabel: resolvedActionLabel,
    meta: isAutogen ? { source: 'autogen', label } : null
  });

  // The same draft reference the routes use: the workspace's draft, or the workspace itself.
  const scenario = await M.TimetableDraft.findOne({ workspaceId }).lean();
  const draftRef = { workspaceId, draftId: scenario ? scenario._id : workspaceId };

  for (const batch of TTOps.chunk(ops)) {
    await applyDraftOps(draftRef, batch, actor);
  }
  return { sent: ops.length, groupId };
}

module.exports = { applyGridToDraft };
