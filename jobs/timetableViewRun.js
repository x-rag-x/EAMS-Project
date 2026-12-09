/**
 * jobs/timetableViewRun.js
 *
 * Phase 10 Tasks 10.2 & 10.3 (Rules PUB-15, PUB-16):
 * - Runs at the first break of each class's own timing set after coordinator commit (PUB-22).
 * - Marks viewRun.perClass[].status = 'completed' so getTimetable(classId, date) surfaces the push
 *   inside [effectiveDate - 7d ..] with ZERO maintenance and ZERO Production writes (PUB-15).
 * - Cancels pre-existing substitutions on changed slots >= effectiveDate and sends in-app notices
 *   to both the asking teacher and the substitute teacher (PUB-16). Substitutions never hold up a push.
 */
'use strict';

const mongoose = require('mongoose');
const M = require('../models');
const { sendNotice } = require('../services/notify/legacy');
const TTBlocks = require('../utils/spanBlocks');
const { diffGrids } = require('../services/timetableDiff');
const { resolveCommittedMatrixForClass, toIstDateKey } = require('../services/timetableEffective');
const { logAction } = require('../utils/logAction');

let viewRunInterval = null;
let initialSweepTimeout = null;
let isRunning = false;

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ACTIVE_LEAVE_SUB_STATUSES = new Set(['pending', 'requested', 'accepted', 'confirmed']);
const ACTIVE_OVERRIDE_STATUSES = new Set(['tentative', 'confirmed']);
const ACTIVE_SUB_REQ_STATUSES = new Set(['pending', 'approved']);

function isQueryable(model, method = 'find') {
  if (!model || typeof model[method] !== 'function') return false;
  if (mongoose.connection && mongoose.connection.readyState === 1) return true;
  return Object.prototype.hasOwnProperty.call(model, method);
}

async function safeExec(q) {
  if (!q) return null;
  if (typeof q.lean === 'function') q = q.lean();
  if (q && typeof q.exec === 'function') return q.exec();
  return q;
}

function normalizeDayName(rawDay, dateKey = '') {
  const s = String(rawDay || '').trim().toLowerCase();
  const map = {
    sun: 'sunday', sunday: 'sunday',
    mon: 'monday', monday: 'monday',
    tue: 'tuesday', tues: 'tuesday', tuesday: 'tuesday',
    wed: 'wednesday', wednesday: 'wednesday',
    thu: 'thursday', thur: 'thursday', thurs: 'thursday', thursday: 'thursday',
    fri: 'friday', friday: 'friday',
    sat: 'saturday', saturday: 'saturday'
  };
  if (map[s]) return map[s];
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
    const dt = new Date(`${dateKey}T00:00:00.000Z`);
    if (!isNaN(dt.getTime())) return DAY_NAMES[dt.getUTCDay()].toLowerCase();
  }
  return '';
}

function collectChangedCellKeys(prodSlots = {}, committedGrid = []) {
  const prodBlocks = TTBlocks.blocksOf(prodSlots || {});
  const diff = diffGrids(prodBlocks, committedGrid || []);
  const changed = new Set();

  const markBlock = (b) => {
    if (!b || !b.day) return;
    const d = normalizeDayName(b.day);
    const p = Number(b.period) || 1;
    const span = Math.max(1, Number(b.span || 1));
    if (!d) return;
    for (let off = 0; off < span; off++) {
      changed.add(`${d}_${p + off}`);
    }
  };

  for (const s of (diff.added || [])) markBlock(s);
  for (const r of (diff.removed || [])) markBlock(r);
  for (const m of (diff.modified || [])) {
    markBlock(m.before || m);
    markBlock(m.after || m);
  }
  return changed;
}

async function resolveTeacherObjectId(refId, trackId) {
  if (refId && mongoose.isValidObjectId(refId)) return refId;
  if (trackId && isQueryable(M.Teacher, 'findOne')) {
    try {
      const t = await safeExec(M.Teacher.findOne({ trackId: String(trackId).trim() }).select('_id'));
      if (t?._id) return t._id;
    } catch (_) {}
  }
  return null;
}

async function sendCancellationNotice({ teacherId, trackId, dedupeKey, title, message, link, meta }) {
  if (!isQueryable(M.Notification, 'create')) return false;
  try {
    const resolvedTeacherId = await resolveTeacherObjectId(teacherId, trackId);
    if (!resolvedTeacherId) return false;
    if (dedupeKey && isQueryable(M.Notification, 'findOne')) {
      const existing = await safeExec(M.Notification.findOne({ dedupeKey }));
      if (existing) return false;
    }
    await sendNotice('sub.cancelled', {
      toTeacherId: resolvedTeacherId,
      role: 'teacher',
      type: 'substitution_cancelled',
      title,
      message,
      link: link || '/teacher/schedule',
      priority: 'high',
      dedupeKey,
      meta: meta || {}
    }, { reason: 'chosen' });
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Cancels active substitutions on changed slots >= effectiveDate for a single class at view run (PUB-16),
 * notifying both the asking teacher and the substitute teacher in-app.
 */
async function cancelConflictingSubstitutionsForClass({ commit, classId, className = '', now = new Date() }) {
  const cidStr = String(classId);
  const effKey = commit.effectiveDateKey || toIstDateKey(commit.effectiveDate, now);
  if (!effKey) return { cancelledCount: 0, noticesSent: 0 };

  let prodDoc = null;
  if (isQueryable(M.SectionTimetable, 'findOne')) {
    prodDoc = await safeExec(M.SectionTimetable.findOne({ classId }));
  }
  const { grid: committedGrid } = await resolveCommittedMatrixForClass(
    commit,
    classId,
    className || prodDoc?.className || '',
    prodDoc?.slots || {}
  );
  const changedKeys = collectChangedCellKeys(prodDoc?.slots || {}, committedGrid);
  if (changedKeys.size === 0) return { cancelledCount: 0, noticesSent: 0 };

  let cancelledCount = 0;
  let noticesSent = 0;
  const effStartUtc = new Date(Date.parse(`${effKey}T00:00:00+05:30`));
  const reasonText = `Cancelled automatically at view run for timetable ${commit.trackId} (effective ${effKey}) (Rule PUB-16)`;

  // 1. TeacherLeaveRequest.substitutions[]
  if (isQueryable(M.TeacherLeaveRequest, 'find')) {
    try {
      const leaves = await M.TeacherLeaveRequest.find({
        status: { $nin: ['rejected', 'withdrawn', 'cancelled', 'Rejected', 'Cancelled', 'Withdrawn'] },
        'substitutions.classId': classId
      });
      for (const lv of (leaves || [])) {
        let modified = false;
        for (const sub of (lv.substitutions || [])) {
          if (!sub || String(sub.classId || '') !== cidStr) continue;
          if (!ACTIVE_LEAVE_SUB_STATUSES.has(sub.status)) continue;
          const subDate = String(sub.date || '').trim();
          if (!subDate || subDate < effKey) continue;
          const subDay = normalizeDayName(sub.day, subDate);
          const pNum = Number(sub.periodNumber || sub.period || 1);
          if (!changedKeys.has(`${subDay}_${pNum}`)) continue;

          sub.status = 'cancelled';
          sub.isUnresolved = true;
          sub.rejectionReason = reasonText;
          modified = true;
          cancelledCount++;

          const slotDesc = `${sub.className || className || 'Class'} · ${subDate} P${pNum}`;
          const askSent = await sendCancellationNotice({
            teacherId: lv.teacherId,
            trackId: lv.teacherTrackId,
            dedupeKey: `pub16_cancel_ask_${commit.trackId}_${lv._id}_${subDate}_${pNum}`,
            title: 'Substitution Cancelled Due to New Timetable',
            message: `Your substitution request for ${slotDesc} was cancelled because timetable ${commit.trackId} changed that slot from ${effKey}.`,
            meta: { commitTrackId: commit.trackId, classId: cidStr, date: subDate, period: pNum, role: 'requester' }
          });
          if (askSent) noticesSent++;

          const subSent = await sendCancellationNotice({
            teacherId: sub.substituteTeacherId,
            trackId: sub.substituteTeacherTrackId,
            dedupeKey: `pub16_cancel_sub_${commit.trackId}_${lv._id}_${subDate}_${pNum}_${sub.substituteTeacherTrackId || sub.substituteTeacherId || ''}`,
            title: 'Assigned Substitution Cancelled',
            message: `Your substitution for ${lv.teacherName || 'a colleague'} (${slotDesc}) was cancelled because timetable ${commit.trackId} changed that slot from ${effKey}.`,
            meta: { commitTrackId: commit.trackId, classId: cidStr, date: subDate, period: pNum, role: 'substitute' }
          });
          if (subSent) noticesSent++;
        }
        if (modified && typeof lv.save === 'function') {
          await lv.save();
        }
      }
    } catch (_) {}
  }

  // 2. Override (type: 'substitute')
  if (isQueryable(M.Override, 'find')) {
    try {
      const ovs = await M.Override.find({
        type: 'substitute',
        classId,
        status: { $in: Array.from(ACTIVE_OVERRIDE_STATUSES) },
        date: { $gte: effStartUtc }
      });
      for (const ov of (ovs || [])) {
        const ovDateKey = toIstDateKey(ov.date, now);
        if (!ovDateKey || ovDateKey < effKey) continue;
        const ovDay = normalizeDayName('', ovDateKey);
        const pNum = Number(ov.period || ov.periodNumber || 1);
        if (!changedKeys.has(`${ovDay}_${pNum}`)) continue;

        ov.status = 'cancelled';
        ov.reason = reasonText;
        if (typeof ov.save === 'function') await ov.save();
        cancelledCount++;

        const slotDesc = `${className || 'Class'} · ${ovDateKey} P${pNum}`;
        const origTeacherId = ov.originalSlot?.teacherId || null;
        const origTrackId = ov.originalTeacher?.trackId || ov.originalSlot?.teacherTrackId || '';
        const subTeacherId = ov.newSlot?.teacherId || null;
        const subTrackId = ov.substituteTeacher?.trackId || ov.newSlot?.teacherTrackId || '';

        if (origTeacherId || origTrackId) {
          if (await sendCancellationNotice({
            teacherId: origTeacherId,
            trackId: origTrackId,
            dedupeKey: `pub16_ov_ask_${commit.trackId}_${ov._id}`,
            title: 'Substitution Cancelled Due to New Timetable',
            message: `The substitution for ${slotDesc} was cancelled because timetable ${commit.trackId} changed that slot from ${effKey}.`,
            meta: { commitTrackId: commit.trackId, overrideId: String(ov._id), classId: cidStr, date: ovDateKey, period: pNum, role: 'requester' }
          })) noticesSent++;
        }
        if (subTeacherId || subTrackId) {
          if (await sendCancellationNotice({
            teacherId: subTeacherId,
            trackId: subTrackId,
            dedupeKey: `pub16_ov_sub_${commit.trackId}_${ov._id}`,
            title: 'Assigned Substitution Cancelled',
            message: `Your substitution assignment for ${slotDesc} was cancelled because timetable ${commit.trackId} changed that slot from ${effKey}.`,
            meta: { commitTrackId: commit.trackId, overrideId: String(ov._id), classId: cidStr, date: ovDateKey, period: pNum, role: 'substitute' }
          })) noticesSent++;
        }
      }
    } catch (_) {}
  }

  // 3. SubstitutionRequest
  if (isQueryable(M.SubstitutionRequest, 'find')) {
    try {
      const subReqs = await M.SubstitutionRequest.find({
        status: { $in: Array.from(ACTIVE_SUB_REQ_STATUSES) },
        date: { $gte: effStartUtc }
      });
      for (const sr of (subReqs || [])) {
        const srDateKey = toIstDateKey(sr.date, now);
        if (!srDateKey || srDateKey < effKey) continue;
        const srDay = normalizeDayName('', srDateKey);
        const affected = Array.isArray(sr.affectedSlots) ? sr.affectedSlots : [];
        const matchesSlot = affected.some(as => {
          if (!as) return false;
          if (as.classId && String(as.classId) !== cidStr) return false;
          const pNum = Number(as.period || as.periodNumber || 1);
          const d = normalizeDayName(as.day || srDay, srDateKey);
          return changedKeys.has(`${d}_${pNum}`);
        });
        if (!matchesSlot) continue;

        sr.status = 'cancelled';
        sr.reason = reasonText;
        if (typeof sr.save === 'function') await sr.save();
        cancelledCount++;

        if (sr.teacherId) {
          if (await sendCancellationNotice({
            teacherId: sr.teacherId,
            trackId: '',
            dedupeKey: `pub16_sr_ask_${commit.trackId}_${sr._id}`,
            title: 'Substitution Request Cancelled',
            message: `Your substitution request on ${srDateKey} was cancelled because timetable ${commit.trackId} changed that slot from ${effKey}.`
          })) noticesSent++;
        }
        for (const asg of (sr.assignedSubstitutes || [])) {
          const subId = asg?.teacherId || asg?.substituteTeacherId || null;
          const subTrack = asg?.teacherTrackId || asg?.trackId || '';
          if (subId || subTrack) {
            if (await sendCancellationNotice({
              teacherId: subId,
              trackId: subTrack,
              dedupeKey: `pub16_sr_sub_${commit.trackId}_${sr._id}_${subTrack || subId}`,
              title: 'Substitution Assignment Cancelled',
              message: `Your substitution assignment on ${srDateKey} was cancelled because timetable ${commit.trackId} changed that slot from ${effKey}.`
            })) noticesSent++;
          }
        }
      }
    } catch (_) {}
  }

  return { cancelledCount, noticesSent };
}

/**
 * Sweeps committed pushes whose per-class viewRun first break has arrived (PUB-15, PUB-16).
 * Marks each due class's viewRun.perClass entry completed without writing Production or triggering maintenance.
 */
async function checkAndRunViewRuns(now = new Date(), opts = {}) {
  const refNow = now instanceof Date ? now : new Date(now);
  if (!opts.force && (!mongoose.connection || mongoose.connection.readyState !== 1)) {
    return { processedCommits: 0, completedClasses: 0, cancelledSubstitutions: 0, noticesSent: 0, skipped: true };
  }
  if (isRunning && !opts.force) {
    return { processedCommits: 0, completedClasses: 0, cancelledSubstitutions: 0, noticesSent: 0, skipped: true };
  }
  isRunning = true;

  let processedCommits = 0;
  let completedClasses = 0;
  let cancelledSubstitutions = 0;
  let noticesSent = 0;

  try {
    if (!isQueryable(M.TimetableCommit, 'find')) {
      return { processedCommits, completedClasses, cancelledSubstitutions, noticesSent };
    }

    const commits = await M.TimetableCommit.find({
      status: 'committed',
      $or: [
        { 'viewRun.status': 'scheduled' },
        { 'viewRun.perClass.status': 'scheduled' }
      ]
    });

    const nowMs = refNow.getTime();
    for (const commit of (commits || [])) {
      if (!commit) continue;
      const perClass = Array.isArray(commit.viewRun?.perClass) ? commit.viewRun.perClass : [];
      const dueEntries = perClass.filter(pc =>
        pc &&
        pc.status === 'scheduled' &&
        pc.scheduledAt &&
        new Date(pc.scheduledAt).getTime() <= nowMs
      );

      let commitTouched = false;

      if (dueEntries.length > 0) {
        processedCommits++;
        for (const pc of dueEntries) {
          let claimed = false;
          if (typeof M.TimetableCommit.findOneAndUpdate === 'function' && isQueryable(M.TimetableCommit, 'findOneAndUpdate')) {
            const updated = await safeExec(M.TimetableCommit.findOneAndUpdate(
              {
                _id: commit._id,
                status: 'committed',
                viewRun: { $exists: true }
              },
              {
                $set: {
                  'viewRun.perClass.$[el].status': 'completed',
                  'viewRun.perClass.$[el].completedAt': refNow
                }
              },
              {
                arrayFilters: [{ 'el.classId': pc.classId, 'el.status': 'scheduled' }],
                returnDocument: 'after'
              }
            ));
            if (updated) {
              claimed = true;
              const match = (updated.viewRun?.perClass || []).find(x => String(x.classId) === String(pc.classId));
              if (match) {
                pc.status = match.status;
                pc.completedAt = match.completedAt;
              } else {
                pc.status = 'completed';
                pc.completedAt = refNow;
              }
            }
          } else {
            pc.status = 'completed';
            pc.completedAt = refNow;
            claimed = true;
          }

          if (!claimed) continue;
          completedClasses++;
          commitTouched = true;

          // Rule PUB-16: Cancel conflicting substitutions >= effectiveDate and notify requester + substitute
          const cancelRes = await cancelConflictingSubstitutionsForClass({
            commit,
            classId: pc.classId,
            className: pc.className || '',
            now: refNow
          });
          cancelledSubstitutions += cancelRes.cancelledCount;
          noticesSent += cancelRes.noticesSent;
        }
      }

      // Check if all per-class view runs are now finished (or commit has no perClass breakdown and root scheduledAt is due)
      const allDone = perClass.length > 0
        ? perClass.every(pc => pc && (pc.status === 'completed' || pc.status === 'cancelled'))
        : Boolean(commit.viewRun?.scheduledAt && new Date(commit.viewRun.scheduledAt).getTime() <= nowMs);

      if (allDone && commit.viewRun?.status === 'scheduled') {
        if (isQueryable(M.TimetableCommit, 'findOneAndUpdate')) {
          await safeExec(M.TimetableCommit.findOneAndUpdate(
            { _id: commit._id, 'viewRun.status': 'scheduled' },
            { $set: { 'viewRun.status': 'completed', 'viewRun.completedAt': refNow } },
            { returnDocument: 'after' }
          ));
        }
        commit.viewRun.status = 'completed';
        commit.viewRun.completedAt = refNow;
        if (!dueEntries.length) {
          processedCommits++;
          commitTouched = true;
          for (const cid of (commit.classIds || [])) {
            const cancelRes = await cancelConflictingSubstitutionsForClass({
              commit,
              classId: cid,
              now: refNow
            });
            cancelledSubstitutions += cancelRes.cancelledCount;
            noticesSent += cancelRes.noticesSent;
          }
        }
      }

      if (commitTouched && typeof commit.save === 'function' && !isQueryable(M.TimetableCommit, 'findOneAndUpdate')) {
        await commit.save();
      }

      if (commitTouched) {
        try {
          await logAction(
            'SYS-VIEWRUN',
            'Timetable View-Run Worker',
            'system',
            'Timetable View Run Executed',
            `View run activated for commit ${commit.trackId} (${completedClasses} class(es); ${cancelledSubstitutions} substitution(s) cancelled)`,
            'data',
            'info',
            '127.0.0.1',
            '',
            { module: 'timetable', subType: 'view-run', commitTrackId: commit.trackId, cancelledSubstitutions }
          );
        } catch (_) {}
      }
    }

    return { processedCommits, completedClasses, cancelledSubstitutions, noticesSent };
  } catch (err) {
    if (err.name === 'MongoServerSelectionError' || err.name === 'MongoNetworkError' || (err.message && (err.message.includes('buffering timed out') || err.message.includes('closed')))) {
      return { processedCommits, completedClasses, cancelledSubstitutions, noticesSent, skipped: true };
    }
    console.error('[Timetable View-Run Job] Sweep error:', err.message || err);
    return { processedCommits, completedClasses, cancelledSubstitutions, noticesSent, error: err.message };
  } finally {
    isRunning = false;
  }
}

function startJob(intervalMs = 60 * 1000) {
  if (viewRunInterval) return;

  const scheduleInitialSweep = () => {
    if (initialSweepTimeout) clearTimeout(initialSweepTimeout);
    initialSweepTimeout = setTimeout(() => {
      checkAndRunViewRuns().catch(() => {});
    }, 3000);
    if (typeof initialSweepTimeout.unref === 'function') initialSweepTimeout.unref();
  };

  if (mongoose.connection && mongoose.connection.readyState === 1) {
    scheduleInitialSweep();
  } else if (mongoose.connection) {
    mongoose.connection.once('connected', scheduleInitialSweep);
  }

  viewRunInterval = setInterval(() => {
    checkAndRunViewRuns().catch(() => {});
  }, intervalMs);
  if (viewRunInterval && typeof viewRunInterval.unref === 'function') {
    viewRunInterval.unref();
  }
}

function stopJob() {
  if (viewRunInterval) {
    clearInterval(viewRunInterval);
    viewRunInterval = null;
  }
  if (initialSweepTimeout) {
    clearTimeout(initialSweepTimeout);
    initialSweepTimeout = null;
  }
  isRunning = false;
}

module.exports = {
  checkAndRunViewRuns,
  cancelConflictingSubstitutionsForClass,
  startJob,
  stopJob
};
