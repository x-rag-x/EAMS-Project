'use strict';

const mongoose = require('mongoose');
const M = require('../models');
const systemMaint = require('../services/systemMaintenance.service');
const { sendNotices } = require('../services/notify/legacy');

let _timer = null;
let _running = false;

async function tick(now = new Date()) {
  if (_running) return;
  if (!mongoose.connection || mongoose.connection.readyState !== 1) return;
  if (!M.SystemMaintenanceWindow) return;
  _running = true;

  try {
    const nowDate = now instanceof Date ? now : new Date(now);
    const nowMs = nowDate.getTime();

    // 1. Complete active scheduled windows whose endTime has passed
    const dueToEnd = await M.SystemMaintenanceWindow.find({
      status: 'active',
      endTime: { $lte: nowDate }
    });
    for (const win of dueToEnd || []) {
      win.status = 'completed';
      win.completedAt = nowDate;
      await win.save();
      systemMaint.clearScheduledCache();
      await systemMaint.completeMaintenanceFromWindow(win);
    }

    // 2. Process upcoming scheduled windows
    const upcoming = await M.SystemMaintenanceWindow.find({
      status: 'scheduled'
    }).sort({ startTime: 1 }).limit(10);

    for (const win of upcoming || []) {
      const startMs = new Date(win.startTime).getTime();
      const endMs = new Date(win.endTime).getTime();

      // Missed window entirely
      if (nowMs >= endMs) {
        win.status = 'completed';
        win.completedAt = nowDate;
        await win.save();
        systemMaint.clearScheduledCache();
        continue;
      }

      // Start window (catch up missed freeze/closing steps if server restarted right before start)
      if (nowMs >= startMs) {
        if (!win.signOutTriggeredAt) {
          const closedStats = await systemMaint.forceSaveAndCloseOpenAttendanceAndJobs(win.trackId, nowDate);
          const signOutCount = await systemMaint.signOutNonSudoSessions(win.specialUsers).catch(() => 0);
          win.freezeFlags = {
            autoClosedAttendanceCount: closedStats.autoClosedAttendanceCount,
            autoClosedJobCount: closedStats.autoClosedJobCount,
            signOutCount,
            signedOutAt: nowDate
          };
          win.freezeTriggeredAt = win.freezeTriggeredAt || nowDate;
          win.signOutTriggeredAt = nowDate;
        }
        win.status = 'active';
        win.startedAt = nowDate;
        await win.save();
        systemMaint.clearScheduledCache();
        await systemMaint.activateMaintenanceFromWindow(win);
        continue;
      }

      const leads = systemMaint.normalizePhaseLeads(win);
      const msUntilStart = startMs - nowMs;
      const headsUpMs = leads.headsUpMinutes * 60 * 1000;
      const freezeMs = leads.freezeMinutes * 60 * 1000;
      const signOutMs = leads.signOutMinutes * 60 * 1000;

      // 3. In-app heads-up notice (no email)
      if (!win.preNoticeSentAt && msUntilStart <= headsUpMs) {
        win.preNoticeSentAt = nowDate;
        await win.save();
        systemMaint.clearScheduledCache();
        try {
          const startLabel = new Date(win.startTime).toLocaleTimeString('en-IN', {
            timeZone: 'Asia/Kolkata',
            hour: '2-digit',
            minute: '2-digit',
            hour12: true
          });
          const endLabel = new Date(win.endTime).toLocaleTimeString('en-IN', {
            timeZone: 'Asia/Kolkata',
            hour: '2-digit',
            minute: '2-digit',
            hour12: true
          });
          const msg = `Scheduled maintenance starts at ${startLabel} (until ${endLabel}). Please save your work beforehand.`;
          const [teachers, students] = await Promise.all([
            M.Teacher.find({ status: { $ne: 'Inactive' } }).select('_id trackId fullName name').limit(500).lean(),
            M.Student.find({ status: { $ne: 'Inactive' } }).select('_id trackId fullName name').limit(1500).lean()
          ]);
          const docs = [];
          for (const t of teachers || []) {
            docs.push({
              type: 'system-alert',
              from: 'System Maintenance',
              fromRole: 'System',
              toTeacherId: t._id,
              toTeacherTrackId: t.trackId || '',
              toTeacherName: t.fullName || t.name || '',
              priority: 'High',
              status: 'Delivered',
              dedupeKey: `smw_headsup_${win.trackId}_${t._id}`,
              message: msg
            });
          }
          for (const s of students || []) {
            docs.push({
              type: 'system-alert',
              from: 'System Maintenance',
              fromRole: 'System',
              toStudentId: s._id,
              toStudentTrackId: s.trackId || '',
              toStudentName: s.fullName || s.name || '',
              priority: 'High',
              status: 'Delivered',
              dedupeKey: `smw_headsup_${win.trackId}_${s._id}`,
              message: msg
            });
          }
          if (docs.length) {
            await sendNotices('sys.alert', docs, { reason: 'broadcast' });
          }
        } catch (nErr) {
          console.warn('[SystemMaintenanceJob] heads-up notice failed:', nErr.message);
        }
      }

      // 4. Freeze milestone (e.g., 15 min before start): mark freeze triggered & refresh cache
      if (!win.freezeTriggeredAt && msUntilStart <= freezeMs) {
        win.freezeTriggeredAt = nowDate;
        await win.save();
        systemMaint.clearScheduledCache();
      }

      // 5. Sign-out milestone (e.g., 5 min before start): force-save/stop open sessions & jobs, sign everyone out except Sudo & special users
      if (!win.signOutTriggeredAt && msUntilStart <= signOutMs) {
        const closedStats = await systemMaint.forceSaveAndCloseOpenAttendanceAndJobs(win.trackId, nowDate);
        const signOutCount = await systemMaint.signOutNonSudoSessions(win.specialUsers).catch(() => 0);
        win.freezeFlags = {
          autoClosedAttendanceCount: closedStats.autoClosedAttendanceCount,
          autoClosedJobCount: closedStats.autoClosedJobCount,
          signOutCount,
          signedOutAt: nowDate
        };
        win.signOutTriggeredAt = nowDate;
        await win.save();
        systemMaint.clearScheduledCache();
      }
    }
  } catch (err) {
    console.warn('[SystemMaintenanceJob] tick error:', err.message);
  } finally {
    _running = false;
  }
}

function startJob(intervalMs = 20 * 1000) {
  if (_timer) return;
  _timer = setInterval(() => { tick().catch(() => {}); }, intervalMs);
  if (typeof _timer.unref === 'function') _timer.unref();
}

function stopJob() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  _running = false;
}

module.exports = { tick, startJob, stopJob };
