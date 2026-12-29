'use strict';

/**
 * Timetable pushes around a semester switch. One push can hold classes of several batches, and a batch moves on its own,
 * so a push is split when only a part of it is concerned. The parts keep the approvals and the history of the whole.
 */
const mongoose = require('mongoose');
const M = require('../../models');
const { nextTrackId } = require('../../utils/requestIds');
const { toRoman } = require('../../utils/semester');

const OPEN = ['pending_approval', 'approved', 'committed'];
const has = ids => { const set = new Set(ids.map(String)); return id => set.has(String(id)); };

/** The part of a push with these classes, as a push of its own. The push itself when it holds no other class. */
async function partOf(commit, classIds) {
  const inside = has(classIds);
  const mine = commit.classIds.filter(inside);
  if (!mine.length || mine.length === commit.classIds.length) return mine.length ? commit : null;
  const names = new Map((await M.Class.find({ _id: { $in: commit.classIds } }).select('name').lean()).map(c => [String(c._id), c.name]));
  const share = test => ({
    classIds: commit.classIds.filter(test),
    classNames: commit.classIds.filter(test).map(id => names.get(String(id)) || ''),
    classes: (commit.classes || []).filter(c => test(c.classId)),
    addedCombinedClassIds: (commit.addedCombinedClassIds || []).filter(test),
    'viewRun.perClass': ((commit.viewRun || {}).perClass || []).filter(c => test(c.classId))
  });
  const own = share(inside);
  const rest = share(id => !inside(id));
  const trackId = await nextTrackId('TTC');
  const rows = await M.TimetableCommitClass.find({ commitTrackId: commit.trackId, classId: { $in: mine } }).select('termId').lean();
  const terms = [...new Set(rows.map(r => r.termId).filter(Boolean))];
  const { _id, createdAt, updatedAt, __v, ...copy } = commit;
  const part = {
    ...copy, trackId, classIds: own.classIds, classNames: own.classNames, classes: own.classes, addedCombinedClassIds: own.addedCombinedClassIds,
    viewRun: { ...copy.viewRun, perClass: own['viewRun.perClass'] }, termId: terms.length === 1 ? terms[0] : null,
    notes: [copy.notes, `Part of ${commit.trackId}`].filter(Boolean).join('\n').slice(0, 2000)
  };
  await mongoose.connection.transaction(async session => {
    await M.TimetableCommit.create([part], { session });
    await M.TimetableCommit.updateOne({ trackId: commit.trackId }, { $set: rest }, { session });
    await M.TimetableCommitClass.updateMany({ commitTrackId: commit.trackId, classId: { $in: mine } }, { $set: { commitTrackId: trackId } }, { session });
    await M.WorkspaceClassDraft.updateMany({ submittedTrackId: commit.trackId, classId: { $in: mine } }, { $set: { submittedTrackId: trackId } }, { session });
  });
  return M.TimetableCommit.findOne({ trackId }).lean();
}

/** Pushes for the semester that ends never go live. They are withdrawn, and their drafts can be edited again. */
async function withdrawOld(classIds, newTermId, reason) {
  const commits = await M.TimetableCommit.find({ classIds: { $in: classIds }, status: { $in: OPEN }, forNewTerm: { $ne: true } }).lean();
  const done = [];
  for (const commit of commits) {
    const rows = await M.TimetableCommitClass.find({ commitTrackId: commit.trackId, classId: { $in: classIds } }).select('termId').lean();
    if (rows.length && rows.every(r => r.termId === newTermId)) continue;
    const part = await partOf(commit, classIds);
    await M.TimetableCommit.updateOne({ trackId: part.trackId }, { $set: { status: 'withdrawn', notes: [part.notes, reason].filter(Boolean).join('\n').slice(0, 2000) } });
    await M.WorkspaceClassDraft.updateMany({ submittedTrackId: part.trackId }, { $set: { state: 'editing', submittedTrackId: null } });
    if (part.trackId === commit.trackId) await M.MaintenanceWindow.updateMany({ commitTrackId: commit.trackId, status: 'scheduled' }, { $set: { status: 'cancelled' } });
    done.push(part.trackId);
  }
  return done;
}

/** Gives the open pushes for a semester its new first day. */
async function moveToDate(term) {
  const rows = await M.TimetableCommitClass.find({ termId: term.trackId }).select('commitTrackId classId').lean();
  const commits = await M.TimetableCommit.find({ trackId: { $in: [...new Set(rows.map(r => r.commitTrackId))] }, forNewTerm: true, status: { $in: OPEN }, effectiveDateKey: { $ne: term.startDate } }).lean();
  const at = new Date(`${term.startDate}T00:00:00+05:30`);
  for (const commit of commits) {
    const part = await partOf(commit, rows.filter(r => r.commitTrackId === commit.trackId).map(r => r.classId));
    await M.TimetableCommit.updateOne({ trackId: part.trackId }, { $set: { effectiveDate: at, effectiveDateKey: term.startDate, goLiveAt: at, needsNewEffectiveDate: false } });
  }
  return commits.length;
}

const nameOf = term => `Sem ${toRoman(term.semester)}`;

module.exports = { partOf, withdrawOld, moveToDate, nameOf };
