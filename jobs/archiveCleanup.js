'use strict';

/** Deletes safety snapshots once their 7 days are over (card A1.5). Runs hourly. */
const M = require('../models');
const { createDrive } = require('../services/archive/drive');

let timer = null;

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

function startJob(intervalMs = 60 * 60 * 1000) {
  if (timer) return;
  timer = setInterval(() => cleanup().catch(err => console.warn('[archive] cleanup failed', err.name)), intervalMs);
  timer.unref();
}

function stopJob() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { cleanup, startJob, stopJob };
