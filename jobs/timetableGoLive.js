/**
 * jobs/timetableGoLive.js
 *
 * Scheduled Go-Live Worker for EAMS Timetable:
 * - Checks for approved TimetableCommits with goLiveAt in the past/present
 * - Executes the 8-stage deployment pipeline automatically
 * - Idempotent, robust against concurrent executions
 */

'use strict';

const mongoose = require('mongoose');
const M = require('../models');
const { sendNotice } = require('../services/notify/legacy');
const timetableDeploy = require('../services/timetableDeploy');
const maintenanceWindowService = require('../services/maintenanceWindow.service');
const { sendGenericMail } = require('../utils/mailer');
const { todayInInstitutionTz } = require('../utils/institutionTime');
const { skipsDateWait } = require('../public/js/shared/ttEffectiveDate.shared');

let goLiveInterval = null;
let _initialGoLiveTimeout = null;
let isRunning = false;

/**
 * Dispatches go-live failure errors urgently to coordinator and sudo admins (PUB-20, PUB-21)
 */
async function dispatchGoLiveErrors(window, errorMsg) {
  try {
    const errorText = errorMsg || 'Go-live readiness checks failed';
    const commitTrackId = window.commitTrackId || 'Unknown';

    // 1. Notify coordinator
    if (window.coordinatorId) {
      await sendNotice('sys.alert', {
        type: 'timetable-deploy',
        from: 'System Go-Live Worker',
        fromRole: 'System',
        toTeacherId: window.coordinatorId,
        priority: 'Urgent',
        status: 'Delivered',
        dedupeKey: `${commitTrackId}:golive-err:coord:${Date.now()}`,
        message: `[URGENT] Timetable go-live failed for ${commitTrackId}: ${errorText}. Maintenance continues and a force-edit console is open until end of day.`
      }, { reason: 'chosen' }).catch(err => console.warn('[notify] failed', 'timetable-deploy', err.name));
    }

    // 2. Notify sudo and super admins
    const admins = await maintenanceWindowService.findInstitutionAdmins();
    for (const adm of (admins || [])) {
      await sendNotice('sys.alert', {
        type: 'timetable-deploy',
        from: 'System Go-Live Worker',
        fromRole: 'System',
        toTeacherId: adm._id,
        toTeacherTrackId: adm.trackId || '',
        toTeacherName: adm.fullName || adm.name || '',
        priority: 'Urgent',
        status: 'Delivered',
        dedupeKey: `${commitTrackId}:golive-err:admin:${adm._id}:${Date.now()}`,
        message: `[URGENT] Timetable go-live failed for ${commitTrackId}: ${errorText}. Window ${window.trackId} has open errors.`
      }, { reason: 'chosen' }).catch(err => console.warn('[notify] failed', 'timetable-deploy', err.name));

      if (adm.email) {
        const escH = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
        sendGenericMail({
          to: adm.email,
          subject: `[URGENT] Timetable Go-Live Failed (${String(commitTrackId || '').replace(/[\r\n]+/g, ' ')})`,
          text: `Go-live checks failed for commit ${commitTrackId} in maintenance window ${window.trackId}.\n\nError: ${errorText}\n\nMaintenance remains active. A direct force-edit is available to the coordinator until ${window.forceEditAllowedUntil}.`,
          html: `<h3>Timetable Go-Live Failed (${escH(commitTrackId)})</h3><p><b>Error:</b> ${escH(errorText)}</p><p>Maintenance remains active. A direct force-edit is open until ${escH(window.forceEditAllowedUntil)}.</p>`
        }).catch(() => {});
      }
    }
  } catch (err) {
    console.warn('[timetableGoLive] Error dispatching go-live errors:', err.message);
  }
}

/**
 * Checks for due scheduled maintenance windows & commits, and executes the go-live deploy
 */
async function checkAndDeployScheduledCommits() {
  if (isRunning) return;
  const isMocked = (M.MaintenanceWindow && typeof M.MaintenanceWindow.find === 'function' && M.MaintenanceWindow.find !== mongoose.Model.find);
  if (!isMocked && (!mongoose.connection || mongoose.connection.readyState !== 1)) return;
  isRunning = true;

  try {
    const now = new Date();

    // ── Phase 11 Primary Path: MaintenanceWindow-driven Go-Live (11.3) ──
    if (M.MaintenanceWindow && typeof M.MaintenanceWindow.find === 'function') {
      const dueWindows = await M.MaintenanceWindow.find({
        status: { $in: ['scheduled', 'active'] },
        startTime: { $lte: now }
      }).sort({ startTime: 1 });

      for (const window of dueWindows) {
        try {
          // Check if window has open errors and force edit expired at end of day (PUB-21)
          if (window.hasOpenErrors) {
            if (window.forceEditAllowedUntil && now > new Date(window.forceEditAllowedUntil)) {
              console.log(`[Timetable Go-Live] Force edit window expired for ${window.trackId}; reverting to old timetable (PUB-21)...`);
              window.status = 'cancelled';
              window.openErrors = 'Force edit period expired at end of day without resolution';
              if (typeof window.save === 'function') await window.save();
              else await M.MaintenanceWindow.findOneAndUpdate({ trackId: window.trackId }, { status: 'cancelled', openErrors: window.openErrors });

              const commit = await M.TimetableCommit.findOne({ trackId: window.commitTrackId });
              if (commit && commit.windowBooking) {
                commit.windowBooking.status = 'unbooked';
                if (typeof commit.save === 'function') await commit.save();
              }
              maintenanceWindowService.clearActiveWindowCache();
            } else if (window.endTime && now >= new Date(window.endTime)) {
              maintenanceWindowService.clearActiveWindowCache();
              try {
                const boardSocketService = require('../services/board.socket');
                if (typeof boardSocketService.broadcastBoardMaintenance === 'function') {
                  boardSocketService.broadcastBoardMaintenance(null);
                }
              } catch (_) {}
            }
            continue; // While in force-edit, do not auto-run deploy
          }

          // Check if scheduled window missed (endTime passed before starting)
          if (window.status === 'scheduled' && window.endTime && now > new Date(window.endTime)) {
            console.warn(`[Timetable Go-Live] Scheduled window ${window.trackId} missed (endTime ${window.endTime} passed)`);
            window.status = 'cancelled';
            window.openErrors = 'Scheduled window passed without starting (missed window)';
            if (typeof window.save === 'function') await window.save();
            else await M.MaintenanceWindow.findOneAndUpdate({ trackId: window.trackId }, { status: 'cancelled', openErrors: window.openErrors });

            const commit = await M.TimetableCommit.findOne({ trackId: window.commitTrackId });
            if (commit && commit.windowBooking) {
              commit.windowBooking.status = 'unbooked';
              if (typeof commit.save === 'function') await commit.save();
            }
            maintenanceWindowService.clearActiveWindowCache();
            continue;
          }

          // Check if active window timed out / server crashed mid-deployment (Rule PUB-21)
          if (window.status === 'active' && !window.runFinishedAt && window.endTime && now > new Date(window.endTime)) {
            console.warn(`[Timetable Go-Live] Active window ${window.trackId} timed out or server crashed mid-run (endTime passed without runFinishedAt)`);
            // Rule PUB-21: Do NOT auto-revert Production or reset commit status!
            // Enter PUB-21 open errors state:
            window.hasOpenErrors = true;
            window.openErrors = 'Server crashed or timed out mid-deployment before completion';
            window.failedCommitTrackId = window.commitTrackId;
            const todayStr = await todayInInstitutionTz(window.timeZone || 'Asia/Kolkata');
            window.forceEditAllowedUntil = new Date(`${todayStr}T23:59:59.999+05:30`);
            if (typeof window.save === 'function') await window.save();
            else await M.MaintenanceWindow.findOneAndUpdate({ trackId: window.trackId }, {
              hasOpenErrors: true,
              openErrors: window.openErrors,
              failedCommitTrackId: window.failedCommitTrackId,
              forceEditAllowedUntil: window.forceEditAllowedUntil
            });
            maintenanceWindowService.clearActiveWindowCache();
            try {
              const boardSocketService = require('../services/board.socket');
              if (typeof boardSocketService.broadcastBoardMaintenance === 'function') {
                boardSocketService.broadcastBoardMaintenance(null);
              }
            } catch (_) {}
            await dispatchGoLiveErrors(window, window.openErrors);
            continue;
          }

          // Check if active window reached endTime after normal deployment run finished
          if (window.status === 'active' && window.runFinishedAt && !window.hasOpenErrors && window.endTime && now >= new Date(window.endTime)) {
            console.log(`[Timetable Go-Live] Window ${window.trackId} reached endTime; completing maintenance window.`);
            window.status = 'completed';
            if (typeof window.save === 'function') await window.save();
            else await M.MaintenanceWindow.findOneAndUpdate({ trackId: window.trackId }, { status: 'completed' });
            maintenanceWindowService.clearActiveWindowCache();
            try {
              const boardSocketService = require('../services/board.socket');
              if (typeof boardSocketService.broadcastBoardMaintenance === 'function') {
                boardSocketService.broadcastBoardMaintenance(null);
              }
            } catch (_) {}
            continue;
          }

          // Transition scheduled window to active (PUB-23)
          if (window.status === 'scheduled') {
            await maintenanceWindowService.updateWindowStatus(window.trackId, 'active');
            window.status = 'active';
          }

          // If run not yet finished, execute deployment pipeline
          if (!window.runFinishedAt) {
            console.log(`[Timetable Go-Live] Executing go-live deploy for window ${window.trackId} (commit ${window.commitTrackId})...`);
            const result = await timetableDeploy.executeDeployPipeline(window.commitTrackId, {
              window,
              actor: {
                name: 'Scheduled Go-Live Worker',
                trackId: 'SYS-GOLIVE',
                role: 'system'
              }
            });

            if (result.ok) {
              console.log(`[Timetable Go-Live] Successfully deployed commit ${window.commitTrackId} for window ${window.trackId}`);
              await maintenanceWindowService.setWindowRunFinished(window.trackId);
            } else {
              console.warn(`[Timetable Go-Live] Deploy pipeline failed at stage ${result.stage} for window ${window.trackId}: ${result.error}`);
              window.hasOpenErrors = true;
              window.openErrors = result.error || 'Gate checks failed';
              window.failedCommitTrackId = window.commitTrackId;

              // Force edit deadline: end of today in institution timezone (PUB-21)
              const todayStr = await todayInInstitutionTz(window.timeZone || 'Asia/Kolkata');
              window.forceEditAllowedUntil = new Date(`${todayStr}T23:59:59.999+05:30`);
              await window.save();
              maintenanceWindowService.clearActiveWindowCache();

              await dispatchGoLiveErrors(window, result.error);
            }
          }
        } catch (winErr) {
          console.error(`[Timetable Go-Live] Error executing window ${window.trackId}:`, winErr.message || winErr);
        }
      }
    }

    // ── Fallback Sweep: legacy committed pushes with goLiveAt due (Rule PUB-22) ──
    const canQueryCommits = M.TimetableCommit && (mongoose.connection?.readyState === 1);
    const dueCommits = canQueryCommits && typeof M.TimetableCommit.find === 'function'
      ? await M.TimetableCommit.find({
          status: 'committed',
          goLiveAt: { $ne: null, $lte: now }
        }).sort({ goLiveAt: 1 })
      : [];

    for (const commit of dueCommits) {
      // Development: a same-day push is "due" at once, before anyone can book its
      // window. Without this the sweep would log a failed deploy every minute.
      if (skipsDateWait() && commit.windowBooking?.status !== 'booked') continue;
      try {
        console.log(`[Timetable Go-Live] Deploying legacy scheduled commit ${commit.trackId}...`);
        const result = await timetableDeploy.executeDeployPipeline(commit, {
          actor: {
            name: 'Scheduled Go-Live Worker',
            trackId: 'SYS-GOLIVE',
            role: 'system'
          }
        });

        if (result.ok) {
          console.log(`[Timetable Go-Live] Successfully deployed legacy commit ${commit.trackId}`);
        } else {
          console.warn(`[Timetable Go-Live] Stage ${result.stage} warning/failure for legacy commit ${commit.trackId}: ${result.error}`);
        }
      } catch (commitErr) {
        console.error(`[Timetable Go-Live] Error executing deploy for legacy commit ${commit.trackId}:`, commitErr.message || commitErr);
      }
    }
  } catch (err) {
    if (err.name === 'MongoServerSelectionError' || err.name === 'MongoNetworkError' || (err.message && (err.message.includes('buffering timed out') || err.message.includes('closed')))) {
      return;
    }
    console.error('[Timetable Go-Live Job] Sweep error:', err.message || err);
  } finally {
    isRunning = false;
  }
}

/**
 * Starts the periodic scheduled go-live worker
 * @param {number} intervalMs - Poll interval in milliseconds (defaults to 20s)
 */
function startTimetableGoLiveJob(intervalMs = 20 * 1000) {
  if (goLiveInterval) return;

  const scheduleInitialSweep = () => {
    if (_initialGoLiveTimeout) clearTimeout(_initialGoLiveTimeout);
    _initialGoLiveTimeout = setTimeout(() => {
      checkAndDeployScheduledCommits().catch(() => {});
    }, 2000);
  };

  if (mongoose.connection && mongoose.connection.readyState === 1) {
    scheduleInitialSweep();
  } else if (mongoose.connection) {
    mongoose.connection.once('connected', scheduleInitialSweep);
  }

  goLiveInterval = setInterval(() => {
    checkAndDeployScheduledCommits().catch(() => {});
  }, intervalMs);

  if (goLiveInterval && typeof goLiveInterval.unref === 'function') {
    goLiveInterval.unref();
  }
}

/**
 * Stops the periodic scheduled go-live worker
 */
function stopTimetableGoLiveJob() {
  if (goLiveInterval) {
    clearInterval(goLiveInterval);
    goLiveInterval = null;
  }
  if (_initialGoLiveTimeout) {
    clearTimeout(_initialGoLiveTimeout);
    _initialGoLiveTimeout = null;
  }
  isRunning = false;
}

module.exports = {
  checkAndDeployScheduledCommits,
  startTimetableGoLiveJob,
  stopTimetableGoLiveJob
};
