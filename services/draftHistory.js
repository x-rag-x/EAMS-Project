/**
 * services/draftHistory.js
 * Undo and redo from the action log (plan task 1.4).
 *
 * Every edit is a logged action (DraftOp). Undo and redo are not copies of the grid kept in the
 * page: they are rebuilt from the log, per user and per class, so they survive a reload.
 *
 *   step      the actions that share a groupId (one save in the page = one step); an action with
 *             no groupId is a step of its own
 *   undo      appends the inverse of the user's newest not-yet-undone step, marked kind 'undo'
 *   redo      appends the original actions of the newest undone step again, marked kind 'redo'
 *   a new edit empties the redo stack, as in any editor
 *
 * Nothing is deleted from the log: undo and redo are new actions, so they are logged too.
 */

'use strict';

const sameId = (a, b) => String(a) === String(b);

function stepIdOf(op) {
  return op.groupId ? String(op.groupId) : `seq-${op.seq}`;
}

/** Groups ops (any order) into steps, each with its actions in seq order, steps in seq order. */
function groupOps(ops) {
  const byId = new Map();
  for (const op of [...(ops || [])].sort((a, b) => a.seq - b.seq)) {
    const id = stepIdOf(op);
    if (!byId.has(id)) {
      byId.set(id, { id, kind: op.kind || 'edit', revertsGroup: op.revertsGroup || null, userId: op.userId, classId: op.classId, ops: [] });
    }
    byId.get(id).ops.push(op);
  }
  return [...byId.values()];
}

/**
 * What the user can undo and redo.
 * @param {Array} ops      DraftOp documents of the draft (any user, any class)
 * @param {string} userId  whose history
 * @param {string} [classId] limit to one class
 * @returns {{undo: string[], redo: string[]}} step ids, newest last
 */
const NON_GRID_AUDIT_TYPES = new Set([
  'comment.add',
  'comment.resolve',
  'autogen.option',
  'autogen.clash_resolve'
]);

function historyStacks(ops, userId, classId = null) {
  const mine = (ops || []).filter(op =>
    sameId(op.userId, userId) &&
    (!classId || sameId(op.classId, classId)) &&
    !NON_GRID_AUDIT_TYPES.has(op.type));
  const undo = [];
  const redo = [];
  for (const step of groupOps(mine)) {
    if (step.kind === 'undo') {
      const i = undo.lastIndexOf(step.revertsGroup);
      if (i >= 0) undo.splice(i, 1);
      redo.push(step.revertsGroup);
    } else if (step.kind === 'redo') {
      // A redo re-applies the step the newest undo took off.
      const target = redo.pop();
      if (target) undo.push(target);
    } else {
      undo.push(step.id);
      redo.length = 0;
    }
  }
  return { undo, redo };
}

function dedupe(blocks) {
  const seen = new Set();
  return blocks.filter(b => {
    const k = `${b.day}_${b.period}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** The actions that undo a step: newest action first, each put back as it was. */
function inverseOps(step) {
  const out = [];
  for (const op of [...step.ops].reverse()) {
    if (op.type === 'slot.clear') {
      if (op.before) out.push({ classId: op.classId, slotKey: op.slotKey, type: 'slot.set', after: op.before });
      continue;
    }
    // slot.set (also restore/merge): remove what it placed, then bring back what it displaced.
    out.push({ classId: op.classId, slotKey: op.slotKey, type: 'slot.clear' });
    const displaced = dedupe([...(op.before ? [op.before] : []), ...(Array.isArray(op.replaced) ? op.replaced : [])]);
    for (const b of displaced) {
      out.push({ classId: op.classId, slotKey: `${b.day}_${b.period}`, type: 'slot.set', after: b });
    }
  }
  return out;
}

/** The actions that redo a step: the original ones, in the original order. */
function replayOps(step) {
  return step.ops.map(op => (op.type === 'slot.clear'
    ? { classId: op.classId, slotKey: op.slotKey, type: 'slot.clear' }
    : { classId: op.classId, slotKey: op.slotKey, type: 'slot.set', after: op.after }));
}

/** Stamps a list of actions for the engine: ids, time, the undo/redo mark, and force (no slot revision check). */
function withMarks(list, { kind, revertsGroup, groupId, newId, now }) {
  const nextId = newId || ((i) => `${kind}_${Date.now()}_${i}`);
  const stamp = (now || (() => new Date().toISOString()))();
  return list.map((o, i) => ({ ...o, clientOpId: nextId(i), editedAt: stamp, kind, revertsGroup, groupId, force: true }));
}

// ── Against the action log ──

const crypto = require('crypto');

async function loadMyOps(draftRef, classId, userId) {
  const M = require('../models');
  return M.DraftOp.find({ draftId: draftRef.draftId, classId, userId }).sort({ seq: 1 }).lean();
}

/** What the user can undo and redo on a class right now, rebuilt from the log. */
async function getHistoryState(draftRef, classId, userId) {
  const ops = await loadMyOps(draftRef, classId, userId);
  const { undo, redo } = historyStacks(ops, userId, classId);
  return { canUndo: undo.length > 0, canRedo: redo.length > 0, undoSteps: undo.length, redoSteps: redo.length };
}

function nothingTo(what) {
  const err = new Error(`Nothing to ${what}.`);
  err.statusCode = 409;
  return err;
}

/**
 * Undo or redo the user's newest step on a class by appending actions to the log. Undo and redo are
 * ordinary logged actions (marked kind 'undo' / 'redo'), so they appear in history and can be undone.
 */
async function undoOrRedo(kind, draftRef, classId, actor) {
  const { applyDraftOps } = require('./draftOps');
  const ops = await loadMyOps(draftRef, classId, actor._id);
  const { undo, redo } = historyStacks(ops, actor._id, classId);
  const targetId = (kind === 'undo' ? undo : redo).slice(-1)[0];
  if (!targetId) throw nothingTo(kind);

  const step = groupOps(ops).find(g => g.id === targetId);
  const list = kind === 'undo' ? inverseOps(step) : replayOps(step);
  const run = crypto.randomUUID();
  const marked = withMarks(list, {
    kind, revertsGroup: targetId, groupId: `${kind}-${run}`,
    newId: i => `${kind}-${run}-${i}`
  });
  // The engine applies at most 50 actions per call.
  for (let i = 0; i < marked.length; i += 50) {
    await applyDraftOps(draftRef, marked.slice(i, i + 50), actor);
  }
  return { stepId: targetId, actions: marked.length };
}

module.exports = { groupOps, historyStacks, inverseOps, replayOps, withMarks, stepIdOf, getHistoryState, undoOrRedo };
