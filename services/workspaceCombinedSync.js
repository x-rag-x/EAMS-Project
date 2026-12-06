/**
 * services/workspaceCombinedSync.js
 * Keeps combined class sessions identical across all member class drafts in a workspace (Rule PER-6).
 * Shared by workspace routes and AutoGen Apply.
 */
'use strict';

const M = require('../models');
const TTBlocks = require('../public/js/shared/ttBlocks.shared');

function sanitizeCombinedSlot(s) {
  if (!s || typeof s !== 'object') return null;
  return {
    day: String(s.day || ''),
    period: TTBlocks.toPeriod(s.period) || 1,
    span: Number(s.span) || 1,
    spanRootPeriod: s.spanRootPeriod || null,
    spanIndex: Number(s.spanIndex) || 0,
    isSpanContinuation: Boolean(s.isSpanContinuation),
    subject: String(s.subject || ''),
    subjectId: s.subjectId || null,
    subjectCode: String(s.subjectCode || ''),
    teacher: String(s.teacher || ''),
    teacherId: s.teacherId || null,
    teacherTrackId: String(s.teacherTrackId || ''),
    room: String(s.room || ''),
    roomId: s.roomId || null,
    kind: s.kind || null,
    pinned: Boolean(s.pinned),
    part: s.part || null,
    isLab: Boolean(s.isLab),
    type: String(s.type || 'Theory'),
    combinedWith: Array.isArray(s.combinedWith) ? s.combinedWith.map(String) : [],
    combinedGroupId: s.combinedGroupId || null,
    reservedForDeptId: s.reservedForDeptId || null,
    reservedLabel: String(s.reservedLabel || ''),
    state: String(s.state || ''),
    activityId: s.activityId || null,
    activityLabel: String(s.activityLabel || ''),
    primaryClassId: s.primaryClassId || null,
    primaryClassName: String(s.primaryClassName || ''),
    note: String(s.note || '')
  };
}

async function syncWorkspaceCombined(workspaceId, sourceClassId, sourceBlocks, actor = {}) {
  const report = { updated: [], missing: [], replaced: [] };
  try {
    const drafts = await M.WorkspaceClassDraft.find({ workspaceId });
    if (!drafts.length) return report;
    const classIds = drafts.map(d => d.classId).concat([sourceClassId]);
    const classDocs = await M.Class.find({ _id: { $in: classIds } }).select('name').lean();
    const nameById = new Map(classDocs.map(c => [String(c._id), c.name || '']));
    const sourceName = nameById.get(String(sourceClassId)) || '';
    if (!sourceName) return report;

    const draftByName = new Map();
    drafts.forEach(d => {
      const n = (d.className || nameById.get(String(d.classId)) || '').trim().toLowerCase();
      if (n) draftByName.set(n, d);
    });

    const partners = TTBlocks.combinedPartners(sourceBlocks, sourceName, sourceClassId);
    partners.forEach(n => {
      if (!draftByName.has(String(n).trim().toLowerCase())) report.missing.push(n);
    });

    for (const d of drafts) {
      if (String(d.classId) === String(sourceClassId)) continue;
      const targetName = d.className || nameById.get(String(d.classId)) || '';
      const before = TTBlocks.blocksOf(d.grid || []);
      const holdsCopy = before.some(b => !TTBlocks.ownedBy(b, sourceName, sourceClassId));
      const incoming = TTBlocks.combinedBlocksFor(sourceBlocks, sourceName, sourceClassId, targetName);
      if (!incoming.length && !holdsCopy) continue;

      const applied = TTBlocks.applyCombined(before, incoming, sourceName, sourceClassId);
      const sameAsBefore = JSON.stringify(TTBlocks.toCells(before)) === JSON.stringify(TTBlocks.toCells(applied.blocks));
      if (sameAsBefore) continue;

      d.grid = applied.blocks.map(sanitizeCombinedSlot).filter(Boolean);
      d.revision = (d.revision || 1) + 1;
      d.updatedBy = actor._id || d.updatedBy;
      d.updatedByName = actor.name ? `${actor.name} (combined sync)` : d.updatedByName;
      d.updatedAt = new Date();
      d.markModified('grid');
      await d.save();
      report.updated.push(targetName);
      applied.replaced.forEach(r => report.replaced.push({ className: targetName, day: r.day, period: r.period, span: r.span, subject: r.subject || '' }));
    }
  } catch (err) {
    console.warn('[syncWorkspaceCombined error]:', err.message);
  }
  return report;
}

async function syncCombinedAfterActions(draftRef, classIds, user) {
  const ids = [...new Set((classIds || []).filter(Boolean).map(String))];
  if (!ids.length || !draftRef?.workspaceId) return;
  const drafts = await M.WorkspaceClassDraft.find({ workspaceId: draftRef.workspaceId }).lean();
  for (const cId of ids) {
    const d = (drafts || []).find(x => String(x.classId) === cId);
    if (d) await syncWorkspaceCombined(draftRef.workspaceId, cId, TTBlocks.blocksOf(d.grid || []), user);
  }
}

module.exports = {
  sanitizeCombinedSlot,
  syncWorkspaceCombined,
  syncCombinedAfterActions
};
