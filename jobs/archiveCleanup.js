'use strict';

/** Deletes stored files whose time is over: safety snapshots after 7 days (card A1.5), files of deleted class materials after 10. Runs hourly. */
const M = require('../models');
const { sweepDeletedFiles } = require('../services/materialUpload.service');
const { createDrive } = require('../services/archive/drive');
const jobTimer = require('../utils/jobTimer');

/** Returns how many snapshots were deleted. */
async function cleanup({ drive = createDrive(), now = new Date() } = {}) {
  const over = await M.Archive.find({ kind: 'batch', status: 'active', undoUntil: { $lt: now } }).lean();
  let deleted = 0;
  for (const archive of over) {
    const job = await M.ArchiveJob.findOne({ archiveId: archive.archiveId }).lean();
    const fileId = job && job.snapshotRef && job.snapshotRef.fileId;
    if (!fileId) continue;
    try {
      await drive.trash(fileId);
      await M.ArchiveJob.updateOne({ _id: job._id }, { $set: { 'snapshotRef.fileId': '' } });
      deleted++;
    } catch (err) {
      console.warn('[archive] snapshot cleanup failed for', archive.archiveId);
    }
  }
  return deleted;
}

const timer = jobTimer(() => {
  cleanup().catch(err => console.warn('[archive] cleanup failed', err.name));
  sweepDeletedFiles().catch(err => console.warn('[materials] file cleanup failed', err.name));
}, 60 * 60 * 1000);

module.exports = { cleanup, ...timer };
