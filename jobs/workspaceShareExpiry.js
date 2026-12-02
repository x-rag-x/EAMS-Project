/**
 * jobs/workspaceShareExpiry.js
 *
 * Nightly background worker enforcing Rule SHR-4 / SHR-10:
 *   - Marks expired manual WorkspaceShare documents as status='expired'
 *   - Never touches kind='auto-supporting' (which ends via endAutoSharesForWorkspace)
 *   - Emits ACCESS_REVOKED to drop active WebSocket sessions immediately
 *   - Writes encrypted audit log entries via logAction
 */

'use strict';

const mongoose = require('mongoose');
const M = require('../models');
const { logAction } = require('../utils/logAction');
const { emitAccessRevoked } = require('../services/timetable.socket');

const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;
let intervalHandle = null;
let isRunning = false;

async function expireWorkspaceShares(now = new Date(), opts = {}) {
  if (!opts.force && mongoose.connection.readyState !== 1) return { expiredCount: 0, skipped: true };
  if (isRunning) return { expiredCount: 0, skipped: true };
  isRunning = true;

  try {
    const cutoff90d = new Date(now.getTime() - NINETY_DAYS_MS);
    const expiredShares = await M.WorkspaceShare.find({
      status: 'active',
      kind: { $ne: 'auto-supporting' },
      $or: [
        { expiresAt: { $lte: now } },
        { endsAt: { $lte: now } },
        { expiresAt: null, endsAt: null, sharedAt: { $lte: cutoff90d } }
      ]
    }).lean();

    if (!expiredShares.length) {
      return { expiredCount: 0 };
    }

    const ids = expiredShares.map(s => s._id);
    await M.WorkspaceShare.updateMany(
      { _id: { $in: ids } },
      { $set: { status: 'expired' } }
    );

    for (const share of expiredShares) {
      if (share.userId) {
        emitAccessRevoked(share.userId, share.workspaceId);
      }
      try {
        await logAction(
          'SYSTEM',
          'System',
          'system',
          'Workspace Share Expired',
          `Expired share ${share._id} for ${share.userName || share.userId || share.toDeptName || 'collaborator'} on workspace ${share.workspaceId}`,
          'data',
          'info',
          '127.0.0.1',
          '',
          { module: 'timetable', subType: 'share-expired', shareId: String(share._id), workspaceId: String(share.workspaceId) }
        );
      } catch (_) {}
    }

    return { expiredCount: expiredShares.length };
  } catch (err) {
    console.error('[WorkspaceShareExpiry] Error checking expired shares:', err.message);
    return { expiredCount: 0, error: err.message };
  } finally {
    isRunning = false;
  }
}

function startJob(intervalMs = 6 * 60 * 60 * 1000) {
  if (intervalHandle) clearInterval(intervalHandle);

  if (mongoose.connection.readyState === 1) {
    expireWorkspaceShares().catch(() => {});
  } else {
    mongoose.connection.once('connected', () => {
      expireWorkspaceShares().catch(() => {});
    });
  }

  intervalHandle = setInterval(() => {
    expireWorkspaceShares().catch(() => {});
  }, intervalMs);

  if (intervalHandle.unref) intervalHandle.unref();
  return intervalHandle;
}

function stopJob() {
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
}

module.exports = {
  expireWorkspaceShares,
  startJob,
  stopJob
};
