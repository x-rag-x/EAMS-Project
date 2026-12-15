/**
 * jobs/timetableVersionClose.js
 * 
 * Scheduled worker running every 5 minutes to close expired 30-minute IST DraftVersion buckets
 * and snapshot final class grids (Invariant Z10).
 * Also executes 20-day retention pruning for non-permanent DraftVersions and unpinned DraftOps.
 */

'use strict';

const mongoose = require('mongoose');
const M = require('../models');

const DEFAULT_RETENTION_DAYS = 20;
let _legacyBucketMigrated = false;

async function migrateLegacyBucketMinutes() {
  if (_legacyBucketMigrated) return;
  if (!mongoose.connection || mongoose.connection.readyState !== 1) return;
  if (M.TimetableWorkspace && typeof M.TimetableWorkspace.updateMany === 'function') {
    await M.TimetableWorkspace.updateMany(
      { versionBucketMinutes: 15 },
      { $set: { versionBucketMinutes: 30 } }
    ).catch(() => {});
  }
  _legacyBucketMigrated = true;
}

async function closeExpiredDraftVersions() {
  const now = new Date();
  
  // Find open versions whose 30-minute window has passed
  const expiredVersions = await M.DraftVersion.find({
    status: 'open',
    endedAt: { $lt: now }
  });

  let closedCount = 0;

  for (const version of expiredVersions) {
    try {
      // Compile final endSnapshot for touched classes
      const classDrafts = await M.WorkspaceClassDraft.find({
        workspaceId: version.workspaceId || version.draftId,
        classId: { $in: version.classIds }
      }).lean();

      const snapshot = version.endSnapshot || {};
      for (const cd of classDrafts) {
        snapshot[String(cd.classId)] = cd.grid || [];
      }

      version.endSnapshot = snapshot;
      version.status = 'closed';
      if (!version.pinned && !version.expiresAt) {
        version.expiresAt = new Date((version.endedAt ? new Date(version.endedAt).getTime() : now.getTime()) + DEFAULT_RETENTION_DAYS * 24 * 60 * 60 * 1000);
      }
      version.markModified('endSnapshot');
      await version.save();
      closedCount++;
    } catch (err) {
      console.error(`[timetableVersionClose] Error closing version ${version._id}:`, err);
    }
  }

  return { closedCount };
}

async function pruneOldDraftOps(retentionDays = DEFAULT_RETENTION_DAYS) {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);

  // Find pinned (permanently saved) versions to preserve their ops
  const pinnedVersions = await M.DraftVersion.find({ pinned: true }).select('draftId firstSeq lastSeq').lean();

  const protectQueries = pinnedVersions.map(pv => ({
    draftId: pv.draftId,
    seq: { $gte: pv.firstSeq, $lte: pv.lastSeq }
  }));

  const deleteFilter = {
    receivedAt: { $lt: cutoff }
  };

  if (protectQueries.length) {
    deleteFilter.$nor = protectQueries;
  }

  const res = await M.DraftOp.deleteMany(deleteFilter);
  return { prunedOps: res.deletedCount || 0 };
}

async function pruneExpiredDraftVersions(retentionDays = DEFAULT_RETENTION_DAYS) {
  const now = new Date();
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
  const res = await M.DraftVersion.deleteMany({
    pinned: { $ne: true },
    $or: [
      { expiresAt: { $lte: now } },
      { expiresAt: null, endedAt: { $lt: cutoff } },
      { expiresAt: { $exists: false }, endedAt: { $lt: cutoff } }
    ]
  });
  return { prunedVersions: res.deletedCount || 0 };
}

async function runJob() {
  try {
    await migrateLegacyBucketMinutes();
    const { closedCount } = await closeExpiredDraftVersions();
    const { prunedVersions } = await pruneExpiredDraftVersions(DEFAULT_RETENTION_DAYS);
    const { prunedOps } = await pruneOldDraftOps(DEFAULT_RETENTION_DAYS);
    return { ok: true, closedCount, prunedVersions, prunedOps };
  } catch (err) {
    console.error('[timetableVersionClose] Error:', err);
    return { ok: false, error: err.message };
  }
}

let ttVersionInterval = null;

function startJob(intervalMs = 5 * 60 * 1000) {
  if (ttVersionInterval) return;
  if (mongoose.connection && mongoose.connection.readyState === 1) {
    runJob().catch(err => {
      console.warn('[Timetable Version Close Initial Run Error]:', err.message);
    });
  }
  ttVersionInterval = setInterval(() => {
    if (mongoose.connection && mongoose.connection.readyState === 1) {
      runJob().catch(err => {
        console.warn('[Timetable Version Close Periodic Error]:', err.message);
      });
    }
  }, intervalMs);
  if (ttVersionInterval.unref) ttVersionInterval.unref();
}

function stopJob() {
  if (ttVersionInterval) {
    clearInterval(ttVersionInterval);
    ttVersionInterval = null;
  }
}

module.exports = {
  closeExpiredDraftVersions,
  pruneOldDraftOps,
  pruneExpiredDraftVersions,
  runJob,
  startJob,
  stopJob
};

if (require.main === module) {
  require('dotenv').config();
  const cfg = require('../config');
  mongoose.connect(cfg.MONGO_URI, { dbName: cfg.DB_NAME })
    .then(runJob)
    .then(res => {
      console.log('[timetableVersionClose] Finished:', res);
      process.exit(0);
    })
    .catch(err => {
      console.error('[timetableVersionClose] Fatal:', err);
      process.exit(1);
    });
}
