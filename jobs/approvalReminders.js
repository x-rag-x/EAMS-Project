/**
 * jobs/approvalReminders.js
 *
 * Daily 09:00 IST background worker enforcing Rule PUB-11:
 *   - Sends at most one daily reminder per pending commit, per approving HOD/department, per IST day.
 *   - Persists lastRemindedDateKey, lastRemindedAt, and reminderCount atomically on approvals[].
 *   - Uses Notification.dedupeKey for strict idempotency.
 *   - Push waits (never auto-rejects or expires).
 *   - Dev server restarts never send immediate reminders; only schedules next 09:00 IST run.
 */

'use strict';

const mongoose = require('mongoose');
const M = require('../models');
const { sendNotice } = require('../services/notify/legacy');
const ttAccess = require('../services/ttAccess');
const { todayIST } = require('../utils/institutionTime');
const { resolveHodTeacher } = require('../utils/timetableResolver');
const { logAction } = require('../utils/logAction');
const { getSettings } = require('../utils/settingsCache');

let timerHandle = null;
let isRunning = false;
let isStopped = true;

async function safeExec(q) {
  if (!q) return null;
  if (typeof q.lean === 'function') q = q.lean();
  if (q && typeof q.exec === 'function') return q.exec();
  return q;
}

function isAtomicCommitQueryable() {
  if (!M.TimetableCommit || typeof M.TimetableCommit.findOneAndUpdate !== 'function') return false;
  if (mongoose.connection && mongoose.connection.readyState === 1) return true;
  return M.TimetableCommit.findOneAndUpdate !== mongoose.Model.findOneAndUpdate;
}

/**
 * Adds whole days to an IST YYYY-MM-DD key safely using calendar UTC date arithmetic.
 */
function addDaysToKey(dateKey, days = 1) {
  const [y, m, d] = String(dateKey).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Returns milliseconds until the next occurrence of targetHour:targetMinute:00 IST (+05:30).
 * Always strictly > 0ms so restarts never fire immediately.
 */
function msUntilNextIstRun(now = new Date(), targetHour = 9, targetMinute = 0) {
  const ref = now instanceof Date ? now : new Date(now);
  const istKey = todayIST(ref);
  const hh = String(targetHour).padStart(2, '0');
  const mm = String(targetMinute).padStart(2, '0');
  const todayTargetMs = Date.parse(`${istKey}T${hh}:${mm}:00+05:30`);
  if (Number.isFinite(todayTargetMs) && todayTargetMs - ref.getTime() > 500) {
    return todayTargetMs - ref.getTime();
  }
  const tomorrowKey = addDaysToKey(istKey, 1);
  const tomorrowTargetMs = Date.parse(`${tomorrowKey}T${hh}:${mm}:00+05:30`);
  if (Number.isFinite(tomorrowTargetMs) && tomorrowTargetMs > ref.getTime()) {
    return tomorrowTargetMs - ref.getTime();
  }
  return 24 * 60 * 60 * 1000;
}

function buildDedupeKey(trackId, deptId, dateKey) {
  return `appr_reminder_${String(trackId)}_${String(deptId)}_${String(dateKey)}`;
}

/**
 * Scans pending_approval commits and dispatches one reminder per pending HOD row per IST day (PUB-11).
 */
async function sendPendingApprovalReminders(now = new Date(), opts = {}) {
  const ttRulebook = require('../services/ttRulebook');
  if (!(await ttRulebook.isRuleEnabled('PUB-11'))) {
    return { sentCount: 0, skippedCount: 0, skipped: true, skippedByRule: 'PUB-11' };
  }
  const refNow = now instanceof Date ? now : new Date(now);
  if (!opts.force && mongoose.connection?.readyState !== 1) {
    return { sentCount: 0, skippedCount: 0, skipped: true };
  }
  if (isRunning) {
    return { sentCount: 0, skippedCount: 0, skipped: true };
  }
  isRunning = true;

  let sentCount = 0;
  let skippedCount = 0;
  const dateKey = todayIST(refNow);

  try {
    if (!ttAccess.isModelQueryable(M.TimetableCommit, 'find')) {
      return { sentCount: 0, skippedCount: 0, dateKey };
    }

    const pendingCommits = (await safeExec(M.TimetableCommit.find({ status: 'pending_approval' }))) || [];
    if (!pendingCommits.length) {
      return { sentCount: 0, skippedCount: 0, dateKey };
    }

    for (const commit of pendingCommits) {
      const approvals = Array.isArray(commit?.approvals) ? commit.approvals : [];
      for (const row of approvals) {
        if (!row || row.status !== 'pending' || !row.deptId) continue;

        if (row.lastRemindedDateKey === dateKey) {
          skippedCount++;
          continue;
        }

        const dedupeKey = buildDedupeKey(commit.trackId, row.deptId, dateKey);

        // Double check notification dedupe first so a manual restart/race never re-notifies
        if (ttAccess.isModelQueryable(M.Notification, 'findOne')) {
          const existingNotif = await safeExec(M.Notification.findOne({ dedupeKey }));
          if (existingNotif) {
            skippedCount++;
            continue;
          }
        }

        let claimed = null;
        if (isAtomicCommitQueryable()) {
          claimed = await safeExec(M.TimetableCommit.findOneAndUpdate(
            {
              _id: commit._id,
              status: 'pending_approval',
              approvals: {
                $elemMatch: {
                  deptId: row.deptId,
                  status: 'pending',
                  lastRemindedDateKey: { $ne: dateKey }
                }
              }
            },
            {
              $set: {
                'approvals.$[row].lastRemindedDateKey': dateKey,
                'approvals.$[row].lastRemindedAt': refNow
              },
              $inc: {
                'approvals.$[row].reminderCount': 1
              }
            },
            {
              arrayFilters: [{
                'row.deptId': row.deptId,
                'row.status': 'pending',
                'row.lastRemindedDateKey': { $ne: dateKey }
              }],
              returnDocument: 'after'
            }
          ));

          if (!claimed) {
            skippedCount++;
            continue;
          }
        } else {
          row.lastRemindedDateKey = dateKey;
          row.lastRemindedAt = refNow;
          row.reminderCount = Number(row.reminderCount || 0) + 1;
          if (typeof commit.save === 'function') await commit.save();
          claimed = commit;
        }

        let targetHodId = row.hodId || null;
        let targetHodName = row.hodName || '';
        if (!targetHodId) {
          try {
            const hod = await resolveHodTeacher(row.deptId);
            if (hod) {
              targetHodId = hod._id || null;
              targetHodName = hod.fullName || hod.name || targetHodName;
            }
          } catch {}
        }

        if (targetHodId && ttAccess.isModelQueryable(M.Notification, 'create')) {
          try {
            await sendNotice('tt.verify', {
              type: 'timetable-approval',
              priority: 'Normal',
              from: 'Muster Scheduler',
              fromRole: 'system',
              toTeacherId: targetHodId,
              toTeacherName: targetHodName,
              dedupeKey,
              message: `Reminder: Commit ${commit.trackId} ("${commit.message || 'Timetable push'}") is still awaiting ${row.deptName || 'department'} HoD approval (Rule PUB-11).`,
              status: 'Delivered',
              read: false
            }, { reason: 'hod_of' });
          } catch {}
        }

        try {
          await logAction(
            'SYSTEM',
            'System',
            'system',
            'Approval Reminder Sent',
            `Sent daily approval reminder for ${commit.trackId} to ${row.deptName || row.deptId} HoD (${targetHodName || targetHodId || 'unassigned'})`,
            'data',
            'info',
            '127.0.0.1',
            '',
            {
              module: 'timetable',
              subType: 'approval-reminder',
              commitTrackId: commit.trackId,
              deptId: String(row.deptId),
              dateKey
            }
          );
        } catch {}

        sentCount++;
      }
    }

    // Sweep student leave & OD approval SLAs using configured settings.approvals thresholds
    if (mongoose.connection?.readyState === 1) {
      try {
        const cfg = (await getSettings(['approvals', 'facultyLeave'])) || {};
        const remindHrs = Math.max(1, Number(cfg.approvals?.remindAfterHours || 24));
        const escalateHrs = Math.max(remindHrs, Number(cfg.approvals?.escalateAfterHours || 48));
        const remindBefore = new Date(refNow.getTime() - remindHrs * 3600 * 1000);
        const escalateBefore = new Date(refNow.getTime() - escalateHrs * 3600 * 1000);

        const StudentLeaveModel = M.StudentLeaveRequest || M.LeaveRequest;
        if (StudentLeaveModel && typeof StudentLeaveModel.find === 'function') {
          const staleLeaves = (await safeExec(StudentLeaveModel.find({
            status: { $in: ['Pending', 'pending', 'pending_advisor', 'pending_hod'] },
            createdAt: { $lte: remindBefore }
          }).limit(25))) || [];
          for (const lv of staleLeaves) {
            const isEscalate = new Date(lv.createdAt) <= escalateBefore;
            const kind = isEscalate ? 'escalate' : 'remind';
            const dedupeKey = `appr_lv_${kind}_${String(lv.requestId || lv._id)}_${dateKey}`;
            if (ttAccess.isModelQueryable(M.Notification, 'findOne') && await safeExec(M.Notification.findOne({ dedupeKey }))) {
              continue;
            }
            if (ttAccess.isModelQueryable(M.Notification, 'create')) {
              await sendNotice('leave.requested', {
                type: 'leave-reminder',
                priority: isEscalate ? 'High' : 'Normal',
                from: 'Muster Scheduler',
                fromRole: 'system',
                toTeacherTrackId: isEscalate ? (lv.hodTrackId || lv.advisorTrackId || '') : (lv.advisorTrackId || ''),
                deptCode: lv.deptCode || undefined,
                dedupeKey,
                message: isEscalate
                  ? `Escalation: Student leave [${lv.requestId || lv._id}] exceeded ${escalateHrs}h pending SLA.`
                  : `Reminder: Student leave [${lv.requestId || lv._id}] awaiting review (> ${remindHrs}h).`,
                status: 'Delivered',
                read: false
              }, { reason: 'approver_sla' }).catch(err => {
                console.warn('[ApprovalReminders] Leave SLA notice warning:', err?.message || err);
              });
              sentCount++;
            }
          }
        }
      } catch (_) {}
    }

    return { sentCount, skippedCount, dateKey };
  } catch (err) {
    console.error('[ApprovalReminders] Sweep error:', err.message);
    return { sentCount, skippedCount, dateKey, error: err.message };
  } finally {
    isRunning = false;
  }
}

function scheduleNextRun(opts = {}) {
  if (isStopped) return null;
  if (timerHandle) clearTimeout(timerHandle);

  const hour = Number.isInteger(opts.hourIst) ? opts.hourIst : 9;
  const minute = Number.isInteger(opts.minuteIst) ? opts.minuteIst : 0;
  const delayMs = msUntilNextIstRun(new Date(), hour, minute);

  timerHandle = setTimeout(async () => {
    if (isStopped) return;
    await sendPendingApprovalReminders(new Date()).catch(() => {});
    scheduleNextRun(opts);
  }, delayMs);

  if (timerHandle && typeof timerHandle.unref === 'function') {
    timerHandle.unref();
  }
  return timerHandle;
}

/**
 * Starts the daily 09:00 IST approval reminder job.
 * Never fires immediately on startup or dev server restart.
 */
function startJob(opts = {}) {
  stopJob();
  isStopped = false;
  return scheduleNextRun(opts);
}

function stopJob() {
  isStopped = true;
  if (timerHandle) {
    clearTimeout(timerHandle);
    timerHandle = null;
  }
}

module.exports = {
  msUntilNextIstRun,
  buildDedupeKey,
  sendPendingApprovalReminders,
  startJob,
  stopJob
};
