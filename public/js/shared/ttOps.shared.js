/**
 * public/js/shared/ttOps.shared.js
 * Turns a change to a class grid into the logged actions the server applies (plan task 1.3).
 * UMD module: runs in the browser (<script>, window.TTOps) and on the server (require), like
 * ttBlocks.shared.js.
 *
 * Why this exists
 * ---------------
 * The page used to save the whole grid every time (PUT of the full grid). Every edit path
 * (dialog, drag, swap, duplicate day, paste, ...) ends in one save, so the page compares the grid it
 * last saved with the grid it now has and sends one action per changed session:
 *   slot.clear  a session that is gone
 *   slot.set    a session that is new or changed (place, teacher, room, note, length, type)
 * All actions of one save share a groupId: one save is one step for undo and redo (task 1.4), so a
 * moved session (a clear plus a set) is never half undone.
 * Each action is keyed by the session's first period ("Monday_3") and carries the revision of that
 * slot the client last saw, so a concurrent edit is refused instead of silently overwritten.
 */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TTOps = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_BATCH = 50; // the server applies at most 50 actions per request

  // The fields that make two sessions "the same". Anything else (ids the server assigns, span
  // bookkeeping fields) does not count as a change.
  const COMPARED = ['subject', 'subjectId', 'teacher', 'teacherId', 'teacherTrackId', 'room', 'roomId',
    'span', 'isLab', 'type', 'primaryClassId', 'primaryClassName', 'state', 'kind', 'pinned', 'part',
    'combinedGroupId', 'activityId', 'activityLabel'];

  const keyOf = b => `${b.day}_${Number(b.period)}`;

  function norm(v) {
    if (v === undefined || v === null || v === '') return '';
    return String(v);
  }

  function fingerprint(b) {
    const parts = COMPARED.map(f => {
      if (f === 'span') return String(Math.max(1, Number(b.span || b.duration || 1)));
      if (f === 'isLab') return b.isLab || b.type === 'Lab' ? '1' : '0';
      if (f === 'pinned') return b.pinned ? '1' : '0';
      if (f === 'state') return norm(b.state !== undefined ? b.state : b.comment);
      return norm(b[f]);
    });
    const combined = Array.isArray(b.combinedWith) ? b.combinedWith.filter(Boolean).map(String).sort().join(',') : norm(b.combinedWith);
    parts.push(combined);
    return parts.join('\u0001');
  }


  function defaultId() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    return 'op-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  /**
   * @param {Array} baseGrid  blocks the server has (one entry per session)
   * @param {Array} nextGrid  blocks the user now has
   * @param {Object} o        { classId, slotRevs, force, newId, now }
   * @returns {Array} actions, clears first
   */
  function diffToOps(baseGrid, nextGrid, o = {}) {
    const newId = o.newId || defaultId;
    const now = o.now || (() => new Date().toISOString());
    const slotRevs = o.slotRevs || {};
    const base = new Map((baseGrid || []).filter(Boolean).map(b => [keyOf(b), b]));
    const next = new Map((nextGrid || []).filter(Boolean).map(b => [keyOf(b), b]));

    const clears = [];
    const sets = [];
    for (const [k, b] of base) if (!next.has(k)) clears.push([k, b]);
    for (const [k, b] of next) {
      const before = base.get(k);
      if (!before || fingerprint(before) !== fingerprint(b)) sets.push([k, b]);
    }

    // Every action of one save shares a groupId: one save is one step for undo and redo, and a move
    // (a clear plus a set) can never be half undone.
    const groupId = o.groupId || 'save-' + newId();

    const stamp = (k, extra) => {
      const op = { clientOpId: newId(), classId: o.classId, slotKey: k, editedAt: now(), groupId, ...extra };
      if (slotRevs[k] !== undefined && slotRevs[k] !== null && !o.force) op.baseRev = Number(slotRevs[k]);
      if (o.force) op.force = true;
      return op;
    };

    return [
      ...clears.map(([k]) => stamp(k, { type: 'slot.clear' })),
      ...sets.map(([k, b]) => stamp(k, { type: 'slot.set', after: b }))
    ];
  }

  function chunk(list, size = MAX_BATCH) {
    const out = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
  }

  /**
   * Folds the server's per-action results back into the revisions the client tracks.
   * @returns {{applied:number, duplicates:number, conflicts:Array}}
   */
  function applyResults(slotRevs, sentOps, results) {
    const keyById = new Map((sentOps || []).map(op => [op.clientOpId, op.slotKey]));
    const out = { applied: 0, duplicates: 0, conflicts: [] };
    for (const r of (results || [])) {
      const key = keyById.get(r.clientOpId);
      if (r.status === 'applied') {
        out.applied++;
        if (key && r.rev !== undefined) slotRevs[key] = r.rev;
      } else if (r.status === 'duplicate') {
        out.duplicates++;
      } else if (r.status === 'conflict') {
        out.conflicts.push({ slotKey: key, error: r.error || 'Revision conflict', currentRev: r.currentRev });
        if (key && r.currentRev !== undefined) slotRevs[key] = r.currentRev;
      }
    }
    return out;
  }

  return { diffToOps, chunk, applyResults, keyOf, fingerprint, MAX_BATCH };
}));
