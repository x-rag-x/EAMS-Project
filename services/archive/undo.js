'use strict';

/**
 * Undo (card A1.5): within 7 days the safety snapshot puts everything back with the same ids, the
 * classes are active again and the archive's Drive copies are trashed.
 */
const M = require('../../models');
const { logAction } = require('../../utils/logAction');
const content = require('./content');
const snapshot = require('./snapshot');
const { modelByName } = require('./context');
const { mongoStore } = require('./store');
const { acquireLock, releaseLock } = require('./runner');
const { ArchiveError } = require('./batches');
const countService = require('../countService');

const BATCH = 500;
const UNDOABLE = ['active', 'integrity_failed'];

function createUndo({ drive, store = mongoStore, now = () => new Date() }) {
  async function restore(snap) {
    // Parents first: the reverse of the removal order.
    for (const entry of content.moving().reverse()) {
      const model = modelByName(entry.model);
      const docs = snap.docs[entry.model] || [];
      if (entry.action === 'pull') {
        for (const doc of docs) await store.replace(model, doc);
        continue;
      }
      for (let i = 0; i < docs.length; i += BATCH) await store.insert(model, docs.slice(i, i + BATCH));
      // A duplicate key is skipped on insert, so check each record really is back.
      const found = await model.countDocuments({ _id: { $in: docs.map(d => d._id) } });
      if (found !== docs.length) {
        throw new ArchiveError(409, 'CONFLICT', `Some ${entry.model} records could not be put back because newer ones use their ids or names`);
      }
    }
    for (const was of snap.original.arrears) {
      await M.Student.updateOne({ _id: was._id }, { $set: { arrearOf: was.arrearOf || '', ...(was.trust ? { trust: was.trust } : {}) } });
    }
    await M.StudentAttendance.updateMany({ studentTrackId: { $in: snap.arrearTrackIds } }, { $set: { frozenAt: null } });
    for (const was of snap.original.classes) {
      await M.Class.updateOne({ _id: was._id }, { $set: { status: was.status || 'active', archiveId: '', archivedAt: null, archiveLock: null } });
    }
  }

  async function undo(archiveId, by) {
    const archive = await M.Archive.findOne({ archiveId, kind: 'batch' }).lean();
    if (!archive) throw new ArchiveError(404, 'NOT_FOUND', 'No such archive');
    // A file that went bad does not matter here: undo works from the safety snapshot.
    if (!UNDOABLE.includes(archive.status)) throw new ArchiveError(409, 'NOT_UNDOABLE', 'This archive cannot be undone');
    if (!archive.undoUntil || new Date(archive.undoUntil) < now()) throw new ArchiveError(410, 'UNDO_CLOSED', 'The 7 days to undo are over');
    const job = await M.ArchiveJob.findOne({ archiveId }).lean();
    if (!job || !job.snapshotRef || !job.snapshotRef.fileId) throw new ArchiveError(410, 'UNDO_CLOSED', 'The safety copy is no longer there');

    const snapshotId = job.snapshotRef.fileId;
    await acquireLock(job._id, now());
    try {
      const snap = snapshot.open(await drive.download(snapshotId));
      await restore(snap);
      await M.Archive.updateOne({ archiveId }, { $set: { status: 'undone', undoUntil: null } });
      await M.ArchiveIndex.deleteMany({ archiveId });
      await M.ArchiveJob.updateOne({ _id: job._id }, { $set: { status: 'undone', 'snapshotRef.fileId': '' } });
      if (countService.recountAll) {
        await Promise.resolve(countService.recountAll(by?.id || by?.name || 'archive_undo')).catch(() => {});
      }
      if (countService.invalidateCountCache) countService.invalidateCountCache();
      for (const part of archive.parts || []) await drive.trash(part.driveFileId).catch(() => console.warn('[archive] could not trash a part of', archiveId));
      await drive.trash(snapshotId).catch(() => console.warn('[archive] could not trash the snapshot of', archiveId));
      await M.ArchiveAccess.create({ userId: by.id, userName: by.name, sessionId: by.sessionId, ip: by.ip, action: 'undo', archiveId, at: now() });
      await logAction(by.id, by.name, 'teacher', 'Archive Undone', `${archiveId} batch ${archive.batch}`, 'security', 'warn', by.ip || '', by.sessionId || '', { module: 'control', subType: 'action' });
      return { archiveId };
    } finally {
      await releaseLock(job._id);
    }
  }

  return { undo };
}

module.exports = { createUndo, UNDOABLE };
