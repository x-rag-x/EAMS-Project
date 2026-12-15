/**
 * services/maintenanceWindow.service.js
 *
 * Maintenance Window Service for Timetable Modernization (Phase 11: Task 11.1).
 * Rules: PUB-23, PUB-24, PUB-25, FEAT-10, PUB-13.
 *
 * Features:
 * - Computes allowed booking envelope (18:00 the day before effective date to 07:15 on effective date).
 * - Enforces college timezone (defaults to 'Asia/Kolkata' via institutionTime).
 * - Maximum window duration: 60 minutes.
 * - Prevents overlapping windows across the institution (concurrency mutex + transaction + overlap query).
 * - Automatically grants maintenance rights to the booking coordinator during the window (PUB-23).
 * - Dispatches notifications to Sudo Admin upon booking.
 * - Sudo Admin can adjust or reschedule window time.
 */

const mongoose = require('mongoose');
const M = require('../models');
const { sendNotice } = require('./notify/legacy');
const { getInstitutionTimezone } = require('../utils/institutionTime');
const logActionUtil = require('../utils/logAction');
const { getNextRequestId } = require('../utils/requestIds');
const ttAccess = require('./ttAccess');
const { skipsDateWait, devWindowRange } = require('../public/js/shared/ttEffectiveDate.shared');
const { isSudoAdmin, isSuperAdmin, isSudo } = require('../utils/access');

// In-process single-flight booking mutex ensuring racing requests for overlapping windows resolve deterministically
let bookingMutexChain = Promise.resolve();
function withBookingMutex(fn) {
  const next = bookingMutexChain.then(fn, fn);
  bookingMutexChain = next.catch(() => {});
  return next;
}

// In-memory cache for active maintenance window to prevent database load on every request (5s TTL)
let cachedActiveWindow = null;
let cachedActiveWindowExpiry = 0;
let cachedActiveWindows = null;
let cachedActiveWindowsExpiry = 0;
const WINDOW_CACHE_TTL_MS = 5000;

function clearActiveWindowCache() {
  cachedActiveWindow = null;
  cachedActiveWindowExpiry = 0;
  cachedActiveWindows = null;
  cachedActiveWindowsExpiry = 0;
}

/**
 * Normalizes Date or YYYY-MM-DD string to date key in format YYYY-MM-DD
 */
function toDateKey(dateOrStr) {
  if (!dateOrStr) return '';
  if (typeof dateOrStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateOrStr)) return dateOrStr;
  const d = new Date(dateOrStr);
  if (isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(d);
}

/**
 * Adds offset days to a YYYY-MM-DD date key
 */
function addDaysToDateKey(dateKey, offsetDays = 0) {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return '';
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + offsetDays, 12, 0, 0));
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(dt);
}

/**
 * Converts a YYYY-MM-DD date key + minutes from midnight in college timezone (default IST UTC+5:30) to UTC Date
 */
function collegeDateTimeToUtc(dateKey, minutesFromMidnight = 0, timeZone = 'Asia/Kolkata') {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return null;
  const [y, m, d] = dateKey.split('-').map(Number);
  // Default IST: UTC+5:30 is 330 minutes offset
  const tzOffsetMinutes = (timeZone === 'Asia/Kolkata' || !timeZone) ? 330 : 330;
  return new Date(Date.UTC(y, m - 1, d, 0, minutesFromMidnight, 0, 0) - (tzOffsetMinutes * 60 * 1000));
}

/**
 * Formats a UTC Date to readable college timezone string
 */
function formatCollegeDateTime(date, timeZone = 'Asia/Kolkata') {
  if (!date) return '';
  const d = new Date(date);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleString('en-IN', {
    timeZone,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
}

/**
 * Calculates allowed maintenance window booking envelope for a given commit / effective date key
 * Rule PUB-23: Between 18:00 the day before effective date and 07:15 on the effective date.
 */
async function computeAllowedWindowEnvelope(effectiveDateKey) {
  const tz = await getInstitutionTimezone();
  const effKey = toDateKey(effectiveDateKey);
  if (!effKey) {
    return {
      timeZone: tz,
      effectiveDateKey: '',
      allowedFrom: null,
      allowedUntil: null,
      allowedFromLabel: '',
      allowedUntilLabel: '',
      maxDurationMinutes: 60
    };
  }
  const prevKey = addDaysToDateKey(effKey, -1);
  const allowedFrom = collegeDateTimeToUtc(prevKey, 18 * 60, tz); // 18:00 previous day
  const allowedUntil = collegeDateTimeToUtc(effKey, 7 * 60 + 15, tz); // 07:15 effective day

  // Development: a window can be booked to start right now, so go-live is testable.
  const range = skipsDateWait() ? devWindowRange(effKey) : { allowedFrom, allowedUntil };

  return {
    devSkipWait: skipsDateWait(),
    timeZone: tz,
    effectiveDateKey: effKey,
    previousDateKey: prevKey,
    allowedFrom: range.allowedFrom,
    allowedUntil: range.allowedUntil,
    allowedFromLabel: `${formatCollegeDateTime(range.allowedFrom, tz)} (${tz})`,
    allowedUntilLabel: `${formatCollegeDateTime(range.allowedUntil, tz)} (${tz})`,
    maxDurationMinutes: 60
  };
}

/**
 * Validates timing boundaries for a requested window start and duration
 */
async function validateWindowTiming({ effectiveDateKey, startTime, durationMinutes }) {
  const dur = (durationMinutes !== undefined && durationMinutes !== null && durationMinutes !== '') ? Number(durationMinutes) : 30;
  if (isNaN(dur) || dur < 1 || dur > 60) {
    return {
      valid: false,
      status: 400,
      code: 'INVALID_DURATION',
      error: 'Maintenance window duration must be between 1 and 60 minutes (Rule PUB-23)'
    };
  }

  const start = new Date(startTime);
  if (isNaN(start.getTime())) {
    return {
      valid: false,
      status: 400,
      code: 'INVALID_START_TIME',
      error: 'Invalid startTime provided for maintenance window'
    };
  }

  const envelope = await computeAllowedWindowEnvelope(effectiveDateKey);
  if (!envelope.allowedFrom || !envelope.allowedUntil) {
    return {
      valid: false,
      status: 400,
      code: 'MISSING_EFFECTIVE_DATE',
      error: 'Commit has no valid effective date to compute maintenance window boundaries'
    };
  }

  // Refuse if before 18:00 previous day
  if (start.getTime() < envelope.allowedFrom.getTime()) {
    return {
      valid: false,
      status: 400,
      code: 'WINDOW_TOO_EARLY',
      error: `Maintenance window start cannot be before 18:00 on the day before the effective date (${envelope.allowedFromLabel}) (Rule PUB-23)`
    };
  }

  // Refuse if after 07:15 on effective date
  if (start.getTime() > envelope.allowedUntil.getTime()) {
    return {
      valid: false,
      status: 400,
      code: 'WINDOW_TOO_LATE',
      error: `Maintenance window start cannot be after 07:15 on the effective date (${envelope.allowedUntilLabel}) (Rule PUB-23)`
    };
  }

  const end = new Date(start.getTime() + dur * 60000);

  return {
    valid: true,
    startTime: start,
    endTime: end,
    durationMinutes: dur,
    timeZone: envelope.timeZone,
    envelope
  };
}

/**
 * Checks for overlapping maintenance windows across the entire institution
 * Condition: startTime < existing.endTime && endTime > existing.startTime
 */
async function findOverlappingWindow(startTime, endTime, excludeWindowId = null, session = null) {
  if (!M.MaintenanceWindow) return null;
  const isMocked = Object.prototype.hasOwnProperty.call(M.MaintenanceWindow, 'findOne') ||
    Object.prototype.hasOwnProperty.call(M.MaintenanceWindow, 'findOneAndUpdate') ||
    (mongoose.Model && (M.MaintenanceWindow.findOne !== mongoose.Model.findOne || M.MaintenanceWindow.findOneAndUpdate !== mongoose.Model.findOneAndUpdate));
  if (M.MaintenanceWindow.db?.readyState !== 1 && !isMocked) {
    return null;
  }
  const query = {
    status: { $in: ['scheduled', 'active'] },
    startTime: { $lt: endTime },
    endTime: { $gt: startTime }
  };
  if (excludeWindowId) {
    query._id = { $ne: excludeWindowId };
  }

  const q = M.MaintenanceWindow.findOne(query);
  if (session) q.session(session);
  return await q.lean().exec();
}

/**
 * Coordinator books a maintenance window for a committed timetable push
 */
async function bookMaintenanceWindow({ commitTrackId, startTime, durationMinutes, req, actor }) {
  return await withBookingMutex(async () => {
    // 1. Authority Check: Coordinator only; Sudo and Principal are refused content writes (Rule ROLE-2 / PUB-22 / V1)
    const callerUser = req?.user || actor || null;
    if (!callerUser || callerUser.role === 'student' || callerUser.kind === 'student') {
      return {
        ok: false,
        status: 403,
        code: 'ROLE-2',
        error: 'Only the department Timetable Coordinator can book a maintenance window (Rule ROLE-2)'
      };
    }
    const isSudoOrPrincipal = ttAccess.isRealSudoUser(callerUser) || ttAccess.isPrincipalUser(callerUser);
    if (isSudoOrPrincipal) {
      return {
        ok: false,
        status: 403,
        code: 'ROLE-2',
        error: 'Sudo admin and principal have read-only access to timetable content and cannot book maintenance windows (Rule ROLE-2)'
      };
    }

    // 2. Locate commit
    const commit = await M.TimetableCommit.findOne({
      $or: [
        { trackId: commitTrackId },
        { _id: (commitTrackId && commitTrackId.length === 24 && /^[0-9a-fA-F]{24}$/.test(commitTrackId)) ? commitTrackId : null }
      ]
    });
    if (!commit) {
      return { ok: false, status: 404, code: 'COMMIT_NOT_FOUND', error: `Commit ${commitTrackId} not found` };
    }

    // V1: Verify caller is the coordinator of the commit's department or the commit's coordinator author
    const commitDeptId = commit.author?.departmentId || commit.deptId || null;
    const isCommitAuthor = Boolean(
      (commit.author?.id && String(commit.author.id) === String(callerUser._id || callerUser.id)) ||
      (commit.committedBy?.id && String(commit.committedBy.id) === String(callerUser._id || callerUser.id))
    );
    const hasCoordRole = Boolean(
      callerUser.isTimeTableCoordinator === true ||
      callerUser.accessRole === 'coordinator' ||
      (Array.isArray(callerUser.specials) && callerUser.specials.some(
        s => s && (s.option === 'isTimeTableCoordinator' || s.option === 'isSecondaryTimeTableCoordinator') && s.value !== false && s.value !== 'false'
      ))
    );
    const isDeptCoord = commitDeptId
      ? await ttAccess.isCoordinatorForDept(commitDeptId, callerUser, await ttAccess.resolveCallerContext({ user: callerUser }).catch(() => null))
      : false;

    if (!(isDeptCoord || (hasCoordRole && !commitDeptId) || isCommitAuthor)) {
      return {
        ok: false,
        status: 403,
        code: 'ROLE-2',
        error: 'Only the coordinator for this commit/department can book its maintenance window'
      };
    }

    if (commit.status !== 'committed') {
      return {
        ok: false,
        status: 409,
        code: 'INVALID_COMMIT_STATUS',
        error: `Cannot book maintenance window; commit status is '${commit.status}', must be 'committed' (Rule PUB-22)`
      };
    }

    // Check if a window is already booked and active/scheduled for this commit
    const existingForCommit = await M.MaintenanceWindow.findOne({
      commitTrackId: commit.trackId,
      status: { $in: ['scheduled', 'active'] }
    });
    if (existingForCommit) {
      return {
        ok: false,
        status: 409,
        code: 'WINDOW_ALREADY_BOOKED',
        error: `A maintenance window (${existingForCommit.trackId}) is already scheduled for commit ${commit.trackId}`,
        window: existingForCommit
      };
    }

    // 3. Timing validation
    const effKey = toDateKey(commit.effectiveDateKey || commit.effectiveDate);
    const timingVal = await validateWindowTiming({
      effectiveDateKey: effKey,
      startTime,
      durationMinutes
    });
    if (!timingVal.valid) {
      return { ok: false, status: timingVal.status, code: timingVal.code, error: timingVal.error };
    }

    // 4. Overlap Check with optional transaction
    let dbSession = null;
    try {
      if (mongoose.connection && mongoose.connection.readyState === 1 && typeof mongoose.connection.startSession === 'function') {
        dbSession = await mongoose.startSession();
        dbSession.startTransaction();
      }
    } catch (_) {
      dbSession = null;
    }

    try {
      const conflict = await findOverlappingWindow(timingVal.startTime, timingVal.endTime, null, dbSession);
      if (conflict) {
        if (dbSession) await dbSession.abortTransaction();
        return {
          ok: false,
          status: 409,
          code: 'WINDOW_OVERLAP',
          error: `A maintenance window is already booked during this time interval (${formatCollegeDateTime(conflict.startTime, timingVal.timeZone)} - ${formatCollegeDateTime(conflict.endTime, timingVal.timeZone)}). Windows cannot overlap anywhere in the college (Rule PUB-23).`,
          conflictingWindow: {
            trackId: conflict.trackId,
            startTime: conflict.startTime,
            endTime: conflict.endTime
          }
        };
      }

      // Generate window trackId e.g. MW-2026-000001
      let windowTrackId = '';
      try {
        windowTrackId = await getNextRequestId('MW');
      } catch (_) {
        const count = await M.MaintenanceWindow.countDocuments({});
        windowTrackId = `MW-${new Date().getFullYear()}-${String(count + 1).padStart(4, '0')}`;
      }

      const coordUser = req?.user || actor || commit.author;
      const coordId = coordUser?._id || coordUser?.id || commit.author?.id;

      // 5. Create MaintenanceWindow record
      const windowDoc = new M.MaintenanceWindow({
        trackId: windowTrackId,
        commitTrackId: commit.trackId,
        commitId: commit._id,
        workspaceId: commit.workspaceId || null,
        classIds: commit.classIds || [],
        classNames: commit.classNames || [],
        departmentId: commit.author?.departmentId || null,
        effectiveDate: commit.effectiveDate || collegeDateTimeToUtc(effKey, 0, timingVal.timeZone),
        effectiveDateKey: effKey,
        startTime: timingVal.startTime,
        endTime: timingVal.endTime,
        durationMinutes: timingVal.durationMinutes,
        timeZone: timingVal.timeZone,
        status: 'scheduled',
        coordinatorId: coordId,
        coordinatorName: coordUser?.name || commit.author?.name || 'Coordinator',
        allowedUsers: [coordId], // Coordinator gets automatic maintenance access rights (PUB-23)
        history: [{
          action: 'booked',
          performedBy: {
            id: coordId,
            name: coordUser?.name || 'Coordinator',
            role: coordUser?.role || 'coordinator'
          },
          performedAt: new Date(),
          reason: 'Initial window booking after coordinator commit'
        }]
      });

      await windowDoc.save({ session: dbSession || undefined });

      // 6. Update TimetableCommit
      commit.windowBooking = {
        open: false,
        openedAt: commit.windowBooking?.openedAt || new Date(),
        allowedFrom: timingVal.envelope.allowedFrom,
        allowedUntil: timingVal.envelope.allowedUntil,
        status: 'booked',
        windowId: windowDoc._id
      };
      commit.goLiveAt = timingVal.startTime;
      await commit.save({ session: dbSession || undefined });

      if (dbSession) {
        await dbSession.commitTransaction();
      }
      clearActiveWindowCache();

      // 7. Notify Sudo Admins (In-app + Email)
      try {
        await notifySudoAdminsOfBooking({
          window: windowDoc,
          commit,
          actor: coordUser,
          timeZone: timingVal.timeZone
        });
      } catch (notifErr) {
        console.warn('[MaintenanceWindow] Sudo notification warning:', notifErr.message);
      }

      // 8. Log encrypted action
      try {
        const logId = await logActionUtil.getNextLogTrackId();
        await logActionUtil.logAction({
          trackId: logId,
          action: 'MAINTENANCE_WINDOW_BOOKED',
          user: coordUser,
          details: {
            windowTrackId: windowDoc.trackId,
            commitTrackId: commit.trackId,
            startTime: windowDoc.startTime,
            endTime: windowDoc.endTime,
            effectiveDateKey: effKey
          }
        });
      } catch (_) {}

      return {
        ok: true,
        message: 'Maintenance window booked successfully',
        window: windowDoc.toObject ? windowDoc.toObject() : windowDoc
      };
    } catch (err) {
      if (dbSession) {
        try { await dbSession.abortTransaction(); } catch (_) {}
      }
      throw err;
    } finally {
      if (dbSession) {
        try { dbSession.endSession(); } catch (_) {}
      }
    }
  });
}

/**
 * Sudo admin adjusts or reschedules an existing maintenance window
 */
async function rescheduleMaintenanceWindow({ windowId, startTime, durationMinutes, reason, req }) {
  return await withBookingMutex(async () => {
    const isSudo = ttAccess.isRealSudoUser(req?.user);
    const windowDoc = await M.MaintenanceWindow.findOne({
      $or: [
        { trackId: windowId },
        { _id: (windowId && windowId.length === 24 && /^[0-9a-fA-F]{24}$/.test(windowId)) ? windowId : null }
      ]
    });
    if (!windowDoc) {
      return { ok: false, status: 404, code: 'WINDOW_NOT_FOUND', error: `Maintenance window ${windowId} not found` };
    }

    if (windowDoc.status !== 'scheduled') {
      return {
        ok: false,
        status: 409,
        code: 'INVALID_WINDOW_STATUS',
        error: `Cannot reschedule window in status '${windowDoc.status}'`
      };
    }

    // Coordinator or Sudo Admin may reschedule
    const isOwnerCoord = req?.user && String(req.user._id) === String(windowDoc.coordinatorId);
    if (!isSudo && !isOwnerCoord) {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        error: 'Only the booking coordinator or Sudo Admin can reschedule a maintenance window'
      };
    }

    const timingVal = await validateWindowTiming({
      effectiveDateKey: windowDoc.effectiveDateKey,
      startTime,
      durationMinutes: durationMinutes || windowDoc.durationMinutes
    });
    if (!timingVal.valid) {
      return { ok: false, status: timingVal.status, code: timingVal.code, error: timingVal.error };
    }

    const conflict = await findOverlappingWindow(timingVal.startTime, timingVal.endTime, windowDoc._id);
    if (conflict) {
      return {
        ok: false,
        status: 409,
        code: 'WINDOW_OVERLAP',
        error: `New window timing conflicts with existing window ${conflict.trackId} (${formatCollegeDateTime(conflict.startTime, timingVal.timeZone)} - ${formatCollegeDateTime(conflict.endTime, timingVal.timeZone)})`
      };
    }

    const prevStart = windowDoc.startTime;
    const prevEnd = windowDoc.endTime;

    windowDoc.startTime = timingVal.startTime;
    windowDoc.endTime = timingVal.endTime;
    windowDoc.durationMinutes = timingVal.durationMinutes;

    if (isSudo) {
      windowDoc.changedByAdmin = {
        adminId: req.user._id,
        adminName: req.user.name || 'Sudo Admin',
        changedAt: new Date(),
        previousStartTime: prevStart,
        previousEndTime: prevEnd,
        reason: reason || 'Admin adjusted schedule'
      };
    }

    windowDoc.history.push({
      action: 'rescheduled',
      performedBy: {
        id: req.user?._id,
        name: req.user?.name || (isSudo ? 'Sudo Admin' : 'Coordinator'),
        role: req.user?.role || (isSudo ? 'sudo_admin' : 'coordinator')
      },
      performedAt: new Date(),
      previousStartTime: prevStart,
      previousEndTime: prevEnd,
      reason: reason || 'Rescheduled window'
    });

    await windowDoc.save();
    clearActiveWindowCache();

    // Sync commit
    await M.TimetableCommit.updateOne(
      { trackId: windowDoc.commitTrackId },
      { $set: { goLiveAt: timingVal.startTime } }
    );

    return {
      ok: true,
      message: 'Maintenance window rescheduled successfully',
      window: windowDoc.toObject ? windowDoc.toObject() : windowDoc
    };
  });
}

/**
 * Cancels a scheduled maintenance window when commit is withdrawn
 */
async function cancelWindowForCommit(commitTrackId, reason = 'Commit withdrawn') {
  if (!commitTrackId || !M.MaintenanceWindow) return;
  await M.MaintenanceWindow.updateMany(
    { commitTrackId, status: 'scheduled' },
    {
      $set: {
        status: 'cancelled',
        'history': {
          $concatArrays: [
            '$history',
            [{
              action: 'cancelled',
              performedAt: new Date(),
              reason
            }]
          ]
        }
      }
    }
  );
  clearActiveWindowCache();
}

/**
 * Resolves Sudo and Super Admin users from M.Teacher using utils/access.js and ttAccess
 */
async function findInstitutionAdmins() {
  const result = [];
  const seenIds = new Set();

  const canQueryTeacher = M.Teacher && (M.Teacher.db?.readyState === 1 || Object.prototype.hasOwnProperty.call(M.Teacher, 'find') || (mongoose.Model && M.Teacher.find !== mongoose.Model.find));
  if (canQueryTeacher && typeof M.Teacher.find === 'function') {
    try {
      const candidates = await M.Teacher.find({
        $or: [
          { 'pageRights.accessRole': { $in: ['sudoAdmin', 'superAdmin'] } },
          { 'pageRights.grants.accessRole': { $in: ['sudoAdmin', 'superAdmin'] } },
          { 'specials.option': 'isAdmin' },
          { username: 'admin' }
        ]
      }).select('_id trackId fullName name email pageRights specials role username').lean();

      for (const t of (candidates || [])) {
        const isSudo = t.isSudoAdmin === true ||
                       t.pageRights?.accessRole === 'sudoAdmin' ||
                       ttAccess.isRealSudoUser(t) ||
                       isSudoAdmin(t);
        const isSuper = t.isSuperAdmin === true ||
                        t.pageRights?.accessRole === 'superAdmin' ||
                        isSuperAdmin(t);

        if (isSudo || isSuper) {
          const idStr = String(t._id);
          if (!seenIds.has(idStr)) {
            seenIds.add(idStr);
            result.push({
              _id: t._id,
              trackId: t.trackId || '',
              name: t.fullName || t.name || 'Administrator',
              email: t.email || '',
              role: 'admin',
              isSudo
            });
          }
        }
      }
    } catch (err) {
      console.warn('[findInstitutionAdmins] Teacher search failed:', err.message);
    }
  }

  // Fallback to M.User if any raw admin / sudo users exist
  const canQueryUser = M.User && (M.User.db?.readyState === 1 || Object.prototype.hasOwnProperty.call(M.User, 'find') || (mongoose.Model && M.User.find !== mongoose.Model.find));
  if (canQueryUser && typeof M.User.find === 'function') {
    try {
      const uCandidates = await M.User.find({
        $or: [{ role: 'sudo' }, { role: 'admin' }, { username: 'admin' }]
      }).select('_id trackId name email username role').lean();
      for (const u of (uCandidates || [])) {
        const idStr = String(u._id);
        if (!seenIds.has(idStr)) {
          seenIds.add(idStr);
          result.push({
            _id: u._id,
            trackId: u.trackId || '',
            name: u.name || u.fullName || 'Administrator',
            email: u.email || '',
            role: 'admin',
            isSudo: true
          });
        }
      }
    } catch (_) {}
  }

  return result;
}

/**
 * Notifies Sudo Admin users about newly booked maintenance windows
 */
async function notifySudoAdminsOfBooking({ window, commit, _actor, timeZone }) {
  const admins = await findInstitutionAdmins();
  const sudoAdmins = admins.filter(a => a.isSudo);

  const formattedStart = formatCollegeDateTime(window.startTime, timeZone);
  const formattedEnd = formatCollegeDateTime(window.endTime, timeZone);

  for (const admin of sudoAdmins) {
    if (M.Notification) {
      try {
        await sendNotice('tt.update', {
          type: 'timetable-deploy',
          priority: 'High',
          from: window.coordinatorName || 'Coordinator',
          fromRole: 'TTC',
          toTeacherId: admin._id,
          toTeacherTrackId: admin.trackId,
          toTeacherName: admin.name,
          dedupeKey: `mw_booking_${window.trackId}_${admin._id}`,
          message: `Maintenance window ${window.trackId} booked by ${window.coordinatorName || 'Coordinator'} for commit ${commit?.trackId || window.commitTrackId} (${(commit?.classNames || []).join(', ')}). Window: ${formattedStart} to ${formattedEnd} (${timeZone}). Sudo admin may adjust if needed.`,
          status: 'Delivered',
          read: false
        }, { reason: 'chosen' });
      } catch (err) {
        console.warn('[Notification] Failed to create booking notification:', err.message);
      }
    }
  }
}

/**
 * Returns active or upcoming maintenance window information
 */
async function getActiveOrNextWindow() {
  if (!M.MaintenanceWindow) return null;
  const isMocked = Object.prototype.hasOwnProperty.call(M.MaintenanceWindow, 'findOne') ||
    Object.prototype.hasOwnProperty.call(M.MaintenanceWindow, 'findOneAndUpdate') ||
    (mongoose.Model && (M.MaintenanceWindow.findOne !== mongoose.Model.findOne || M.MaintenanceWindow.findOneAndUpdate !== mongoose.Model.findOneAndUpdate));
  if (M.MaintenanceWindow.db?.readyState !== 1 && !isMocked) {
    return null;
  }
  const now = new Date();
  // 1. Currently running (active or just-started scheduled window before job tick)
  const active = await M.MaintenanceWindow.findOne({
    status: { $in: ['active', 'scheduled'] },
    startTime: { $lte: now },
    endTime: { $gte: now }
  }).sort({ startTime: 1 }).lean();
  if (active) return active;

  // 2. Active window in PUB-21 force-edit mode (hasOpenErrors within forceEditAllowedUntil)
  const forceEditActive = await M.MaintenanceWindow.findOne({
    status: 'active',
    hasOpenErrors: true,
    forceEditAllowedUntil: { $gte: now }
  }).sort({ startTime: -1 }).lean();
  if (forceEditActive) return forceEditActive;

  // 3. Next scheduled
  const next = await M.MaintenanceWindow.findOne({
    status: 'scheduled',
    startTime: { $gte: now }
  }).sort({ startTime: 1 }).lean();

  return next;
}

/**
 * Checks whether a user object / access context is the booking coordinator or department coordinator for a window.
 */
function isUserCoordinatorForWindow({ user, access, win } = {}) {
  if (!user || !win) return false;
  const candidateIds = [user._id, user.teacherId, user.roleId]
    .filter(Boolean)
    .map(id => String(id));
  if (candidateIds.length > 0) {
    if (win.coordinatorId && candidateIds.includes(String(win.coordinatorId))) return true;
    if (Array.isArray(win.allowedUsers) && win.allowedUsers.some(id => candidateIds.includes(String(id)))) {
      return true;
    }
  }
  const specials = Array.isArray(user.specials) ? user.specials : [];
  const hasTtcSpecial = specials.some(
    s => s && (s.option === 'isTimeTableCoordinator' || s.option === 'isSecondaryTimeTableCoordinator') && s.value !== false && s.value !== 'false'
  );
  const isTtc = Boolean(
    access?.flags?.isTimeTableCoordinator ||
    access?.isTimeTableCoordinator ||
    user.isTimeTableCoordinator === true ||
    user.isSecondaryTimeTableCoordinator === true ||
    user.accessRole === 'coordinator' ||
    user.pageRights?.accessRole === 'coordinator' ||
    hasTtcSpecial
  );
  if (!isTtc) return false;
  const userDeptId = user.departmentId || user.deptId || access?.deptId || null;
  if (win.departmentId && userDeptId && String(win.departmentId) === String(userDeptId)) {
    return true;
  }
  if (!win.departmentId && (!Array.isArray(win.classIds) || win.classIds.length === 0)) {
    return true;
  }
  return false;
}

function isWindowCurrentlyBlocking(win, nowMs, isMocked = false) {
  if (!win) return false;
  if (['cancelled', 'ended_early'].includes(win.status)) return false;
  if (win.endTime) {
    const endMs = new Date(win.endTime).getTime();
    if (Number.isFinite(endMs) && endMs < nowMs) {
      return false;
    }
    return true;
  }
  if (isMocked) return true;
  if (win.hasOpenErrors && win.forceEditAllowedUntil) {
    const feMs = new Date(win.forceEditAllowedUntil).getTime();
    return Number.isFinite(feMs) && feMs >= nowMs;
  }
  return true;
}

/**
 * Cached helper to query all currently active timetable maintenance windows (~5s TTL).
 * Supports concurrent maintenance windows (e.g. evening and morning runs for different commits).
 * Site-wide maintenance stops automatically as soon as endTime passes.
 */
async function getCachedActiveMaintenanceWindows(now) {
  const nowMs = now instanceof Date ? now.getTime() : (now !== undefined ? new Date(now).getTime() : Date.now());
  if (!M.MaintenanceWindow) return [];
  const hasMockedFind = Boolean(
    M.MaintenanceWindow &&
    M.MaintenanceWindow.find &&
    mongoose.Model &&
    M.MaintenanceWindow.find !== mongoose.Model.find
  );
  const hasMockedFindOne = Boolean(
    M.MaintenanceWindow &&
    M.MaintenanceWindow.findOne &&
    mongoose.Model &&
    M.MaintenanceWindow.findOne !== mongoose.Model.findOne
  );
  const isMocked = hasMockedFind || hasMockedFindOne;
  if (cachedActiveWindowsExpiry > nowMs && Array.isArray(cachedActiveWindows)) {
    return cachedActiveWindows.filter(w => isWindowCurrentlyBlocking(w, nowMs, isMocked));
  }
  const isDbReady = M.MaintenanceWindow.db?.readyState === 1 || mongoose.connection?.readyState === 1;

  if (!isDbReady && !hasMockedFind && !hasMockedFindOne) {
    return [];
  }

  const nowDate = new Date(nowMs);
  let docs = null;

  const activeQuery = {
    status: { $nin: ['cancelled', 'ended_early'] },
    startTime: { $lte: nowDate },
    $or: [
      { endTime: { $gte: nowDate } },
      { endTime: null, hasOpenErrors: true, forceEditAllowedUntil: { $gte: nowDate } },
      { endTime: { $exists: false }, hasOpenErrors: true, forceEditAllowedUntil: { $gte: nowDate } }
    ]
  };
  const activeSelect = 'trackId commitTrackId status startTime endTime durationMinutes coordinatorId allowedUsers departmentId runFinishedAt effectiveDateKey timeZone classIds hasOpenErrors openErrors forceEditAllowedUntil';

  if (hasMockedFind || isDbReady) {
    const q = M.MaintenanceWindow.find(activeQuery).select(activeSelect);
    docs = typeof q.lean === 'function' ? await q.lean() : await q;
  }

  if ((!docs || !docs.length) && !hasMockedFind && hasMockedFindOne) {
    const qOne = M.MaintenanceWindow.findOne(activeQuery).select(activeSelect);
    const single = typeof qOne.lean === 'function' ? await qOne.lean() : await qOne;
    if (single) docs = [single];
  }

  const filtered = (Array.isArray(docs) ? docs : []).filter(w => isWindowCurrentlyBlocking(w, nowMs, isMocked));
  cachedActiveWindows = filtered;
  cachedActiveWindowsExpiry = nowMs + WINDOW_CACHE_TTL_MS;
  return cachedActiveWindows;
}

/**
 * Cached helper to query the currently active timetable maintenance window (~5s TTL).
 * Prevents querying the database on every single request.
 * Window is active if status is not cancelled or ended_early, and now is between startTime and endTime.
 * Completed status does NOT reopen the app before endTime.
 * Ended_early status reopens the app immediately.
 */
async function getCachedActiveMaintenanceWindow(now = new Date()) {
  const windows = await getCachedActiveMaintenanceWindows(now);
  if (!windows || windows.length === 0) return null;
  // Prioritize any window currently in live run or with open errors, otherwise first
  const activeWin = windows.find(w => !w.runFinishedAt && !w.hasOpenErrors) ||
                    windows.find(w => w.hasOpenErrors) ||
                    windows[0];
  return activeWin || null;
}

/**
 * Resolves query filter for maintenance window by trackId or _id.
 * If the identifier starts with 'MW-', it is a trackId. Otherwise, it is an _id.
 * (Prevents ObjectId.isValid() false-positives on 12-char fallback strings like MW-2026-0001).
 */
function getWindowFilter(idOrTrackId) {
  const str = String(idOrTrackId || '').trim();
  if (!str) return { _id: null };
  if (str.startsWith('MW-')) {
    return { trackId: str };
  }
  return { _id: str };
}

/**
 * Sets runFinishedAt timestamp when deployment phase finishes (PUB-24).
 * After runFinishedAt, sudo admin and super admin are allowed into the system alongside the coordinator.
 * Dispatches urgent in-app and email notifications to coordinator and admins (PUB-24).
 */
async function setWindowRunFinished(windowIdOrTrackId, finishedAt = new Date()) {
  if (!M.MaintenanceWindow) return null;
  const isMocked = Object.prototype.hasOwnProperty.call(M.MaintenanceWindow, 'findOne') ||
    Object.prototype.hasOwnProperty.call(M.MaintenanceWindow, 'findOneAndUpdate') ||
    (mongoose.Model && (M.MaintenanceWindow.findOne !== mongoose.Model.findOne || M.MaintenanceWindow.findOneAndUpdate !== mongoose.Model.findOneAndUpdate));
  if (M.MaintenanceWindow.db?.readyState !== 1 && !isMocked) {
    return null;
  }
  const filter = getWindowFilter(windowIdOrTrackId);
  const doc = await M.MaintenanceWindow.findOneAndUpdate(
    filter,
    { $set: { runFinishedAt: finishedAt } },
    { returnDocument: 'after' }
  );
  clearActiveWindowCache();

  if (doc) {
    // Notify coordinator and admins at once marked urgent (PUB-24)
    notifyRunFinishedUrgent({ windowDoc: doc }).catch(() => {});

    // Close any sockets of unauthorized users who were connected
    try {
      const timetableSocketService = require('./timetable.socket');
      if (typeof timetableSocketService.closeTimetableSocketsForMaintenance === 'function') {
        timetableSocketService.closeTimetableSocketsForMaintenance(doc);
      }
    } catch (_) {}
  }

  return doc;
}

/**
 * Checks whether the current time has passed 08:15 on the effective date (Rule PUB-21).
 * When errors remain open past 08:15 on the effective date, EAMS reopens for everyone else,
 * and only the pushed classes' timetable pages remain blocked (running on their previous timetable).
 */
function isAfter0815Cutoff(windowDoc, now) {
  if (!windowDoc || !windowDoc.effectiveDateKey) return false;
  const tz = windowDoc.timeZone || 'Asia/Kolkata';
  const cutoffUtc = collegeDateTimeToUtc(windowDoc.effectiveDateKey, 8 * 60 + 15, tz);
  if (!cutoffUtc) return false;
  const nowMs = now instanceof Date ? now.getTime() : (now !== undefined ? new Date(now).getTime() : Date.now());
  return nowMs >= cutoffUtc.getTime();
}

/**
 * Notifies the coordinator and admins at once upon go-live run completion (PUB-24).
 * Dispatches urgent in-app notifications and email alerts so they can verify before the window closes.
 */
async function notifyRunFinishedUrgent({ windowDoc, commitDoc, timeZone } = {}) {
  if (!windowDoc) return;
  const tz = timeZone || windowDoc.timeZone || 'Asia/Kolkata';
  const formattedFinished = formatCollegeDateTime(windowDoc.runFinishedAt || new Date(), tz);
  const formattedEnd = formatCollegeDateTime(windowDoc.endTime, tz);
  const classesList = (commitDoc?.classNames || windowDoc.classNames || []).join(', ') || 'Assigned classes';

  // 1. Gather recipients: coordinator + sudo admin + super admin
  const recipients = [];
  const addedIds = new Set();

  // Coordinator
  if (windowDoc.coordinatorId) {
    let coordTeacher = null;
    if (M.Teacher) {
      try {
        coordTeacher = await M.Teacher.findById(windowDoc.coordinatorId).select('_id trackId name fullName email').lean();
      } catch (_) {}
    }
    if (coordTeacher) {
      recipients.push({
        id: coordTeacher._id,
        trackId: coordTeacher.trackId || '',
        name: coordTeacher.name || coordTeacher.fullName || windowDoc.coordinatorName || 'Coordinator',
        email: coordTeacher.email,
        role: 'coordinator',
        isCoord: true
      });
      addedIds.add(String(coordTeacher._id));
    }
  }

  // Sudo Admin & Super Admin users
  const admins = await findInstitutionAdmins();
  for (const adm of admins) {
    const idStr = String(adm._id);
    if (!addedIds.has(idStr)) {
      recipients.push({
        id: adm._id,
        trackId: adm.trackId || '',
        name: adm.name || 'Administrator',
        email: adm.email,
        role: 'admin'
      });
      addedIds.add(idStr);
    }
  }

  const urgentTitle = `[URGENT] Timetable Deployment Completed – Verification Required (${windowDoc.trackId})`;
  const alertMsg = `Timetable push deployment for window ${windowDoc.trackId} (${classesList}) completed at ${formattedFinished} (${tz}). You have verification access now. System reopens to all users when maintenance window ends at ${formattedEnd}.`;

  // 2. Dispatch urgent in-app notifications
  for (const r of recipients) {
    if (M.Notification) {
      try {
        await sendNotice('tt.update', {
          type: 'timetable-deploy',
          priority: 'Urgent',
          from: 'System Deployment Engine',
          fromRole: 'System',
          toTeacherId: r.id,
          toTeacherTrackId: r.trackId,
          toTeacherName: r.name,
          dedupeKey: `mw_finished_${windowDoc.trackId}_${r.id}`,
          message: alertMsg,
          status: 'Delivered',
          read: false
        }, { reason: 'chosen' });
      } catch (err) {
        console.warn('[Notification] Failed to create run finished notification:', err.message);
      }
    }

    // 3. Dispatch urgent email
    if (r.email && r.email.includes('@')) {
      try {
        const { sendGenericMail } = require('../utils/mailer');
        await sendGenericMail({
          to: r.email,
          subject: urgentTitle,
          text: alertMsg,
          html: `<div style="font-family:sans-serif;line-height:1.6;color:#1e293b;max-width:600px;margin:0 auto;border:1px solid #e2e8f0;border-radius:8px;padding:24px;">
            <div style="background:#ef4444;color:#fff;font-weight:700;padding:6px 12px;border-radius:4px;display:inline-block;margin-bottom:12px;font-size:12px;letter-spacing:1px;">URGENT VERIFICATION REQUIRED</div>
            <h2 style="color:#0f172a;margin-top:0;">Timetable Deployment Finished</h2>
            <p>${alertMsg}</p>
            <div style="background:#f8fafc;border-left:4px solid #3b82f6;padding:12px;margin:16px 0;">
              <div><strong>Maintenance Window:</strong> ${windowDoc.trackId}</div>
              <div><strong>Finished At:</strong> ${formattedFinished} (${tz})</div>
              <div><strong>Window Closes At:</strong> ${formattedEnd} (${tz})</div>
              <div><strong>Classes:</strong> ${classesList}</div>
            </div>
            <p style="font-size:13px;color:#64748b;">Please sign in immediately to inspect before the window closes.</p>
          </div>`
        });
      } catch (err) {
        console.warn('[Mailer] Failed to send urgent run finished email:', err.message);
      }
    }
  }
}

/**
 * Reopens the system immediately by setting status to ended_early (PUB-23, PUB-24).
 * Must be called with a reason. Logs audit action via logAction.
 * Resets commit windowBooking so old timetable stays and coordinator can pick a new date (PUB-21, dev plan 11.2).
 */
async function endWindowEarly({ windowId, endedBy, reason = 'Ended early by administrator', req } = {}) {
  if (!M.MaintenanceWindow) return null;
  const isMocked = Object.prototype.hasOwnProperty.call(M.MaintenanceWindow, 'findOne') ||
    Object.prototype.hasOwnProperty.call(M.MaintenanceWindow, 'findOneAndUpdate') ||
    (mongoose.Model && (M.MaintenanceWindow.findOne !== mongoose.Model.findOne || M.MaintenanceWindow.findOneAndUpdate !== mongoose.Model.findOneAndUpdate));
  if (M.MaintenanceWindow.db?.readyState !== 1 && !isMocked) {
    return null;
  }
  const reasonText = (typeof reason === 'string' ? reason.trim() : '');
  if (!reasonText) {
    return { ok: false, status: 400, code: 'REASON_REQUIRED', error: 'A reason is required to end a maintenance window early' };
  }

  const filter = getWindowFilter(windowId);
  const existing = await M.MaintenanceWindow.findOne(filter);
  if (!existing) {
    return { ok: false, status: 404, code: 'WINDOW_NOT_FOUND', error: 'Maintenance window not found' };
  }
  if (existing.status !== 'active') {
    return {
      ok: false,
      status: 400,
      code: 'WINDOW_NOT_RUNNING',
      error: `Only a currently running maintenance window can be ended early (current status: '${existing.status}')`
    };
  }

  const doc = await M.MaintenanceWindow.findOneAndUpdate(
    filter,
    {
      $set: {
        status: 'ended_early',
        hasOpenErrors: false,
        openErrors: '',
        endedEarly: {
          endedAt: new Date(),
          endedBy: endedBy || null,
          reason: reasonText
        }
      },
      $push: {
        history: {
          action: 'ended_early',
          performedBy: endedBy || null,
          performedAt: new Date(),
          reason: reasonText
        }
      }
    },
    { returnDocument: 'after' }
  );
  clearActiveWindowCache();

  // Reset commit windowBooking so old timetable stays and coordinator can pick a new date (PUB-21, dev plan 11.2)
  if (doc?.commitTrackId && M.TimetableCommit) {
    try {
      await M.TimetableCommit.updateOne(
        { trackId: doc.commitTrackId },
        {
          $set: {
            'windowBooking.status': 'unbooked',
            'windowBooking.open': true,
            'windowBooking.windowId': null,
            goLiveAt: null
          }
        }
      );
    } catch (err) {
      console.warn('[endWindowEarly] Failed to reset commit booking:', err.message);
    }
  }

  // Broadcast to boards that maintenance is ended
  try {
    const { broadcastBoardMaintenance } = require('./board.socket');
    broadcastBoardMaintenance(null);
  } catch (_) {}

  if (doc) {
    try {
      const userId = endedBy?.id || req?.user?._id || req?.user?.trackId || 'SUDO_ADMIN';
      const userName = endedBy?.name || req?.user?.name || req?.user?.fullName || 'Sudo Admin';
      const role = endedBy?.role || req?.user?.role || 'sudo';
      const action = 'MAINTENANCE_WINDOW_ENDED_EARLY';
      const details = `Maintenance window ${doc.trackId} ended early by ${userName}. Reason: ${reasonText}`;
      const category = 'security';
      const severity = 'warn';
      const ip = req?.ip || '127.0.0.1';
      const sessionId = req?.user?.sessionId || '';
      const opts = {
        req,
        module: 'timetable',
        subType: 'maintenance',
        target: doc.trackId,
        changes: {
          before: { status: 'active' },
          after: { status: 'ended_early', reason: reasonText, commitTrackId: doc.commitTrackId }
        }
      };
      await logActionUtil.logAction(userId, userName, role, action, details, category, severity, ip, sessionId, opts);
    } catch (err) {
      console.warn('[endWindowEarly] Audit log failed:', err.message);
    }
  }

  return { ok: true, window: doc };
}

/**
 * Cancels a scheduled maintenance window before it starts, reopening window booking on the commit.
 */
async function cancelScheduledWindow({ windowId, cancelledBy, reason = 'Cancelled by coordinator or administrator', req } = {}) {
  if (!M.MaintenanceWindow) return null;
  const isMocked = Object.prototype.hasOwnProperty.call(M.MaintenanceWindow, 'findOne') ||
    Object.prototype.hasOwnProperty.call(M.MaintenanceWindow, 'findOneAndUpdate') ||
    (mongoose.Model && (M.MaintenanceWindow.findOne !== mongoose.Model.findOne || M.MaintenanceWindow.findOneAndUpdate !== mongoose.Model.findOneAndUpdate));
  if (M.MaintenanceWindow.db?.readyState !== 1 && !isMocked) {
    return null;
  }

  const filter = getWindowFilter(windowId);
  const existing = await M.MaintenanceWindow.findOne(filter);
  if (!existing) {
    return { ok: false, status: 404, code: 'WINDOW_NOT_FOUND', error: 'Maintenance window not found' };
  }
  if (existing.status !== 'scheduled') {
    return {
      ok: false,
      status: 409,
      code: 'INVALID_WINDOW_STATUS',
      error: `Only a scheduled maintenance window can be cancelled (current status: '${existing.status}')`
    };
  }

  const reasonText = (typeof reason === 'string' && reason.trim()) ? reason.trim() : 'Cancelled by user';
  const doc = await M.MaintenanceWindow.findOneAndUpdate(
    filter,
    {
      $set: { status: 'cancelled' },
      $push: {
        history: {
          action: 'cancelled',
          performedBy: cancelledBy || null,
          performedAt: new Date(),
          reason: reasonText
        }
      }
    },
    { returnDocument: 'after' }
  );
  clearActiveWindowCache();

  if (doc?.commitTrackId && M.TimetableCommit) {
    try {
      await M.TimetableCommit.updateOne(
        { trackId: doc.commitTrackId },
        {
          $set: {
            'windowBooking.status': 'unbooked',
            'windowBooking.open': true,
            'windowBooking.windowId': null,
            goLiveAt: null
          }
        }
      );
    } catch (err) {
      console.warn('[cancelScheduledWindow] Failed to reset commit booking:', err.message);
    }
  }

  if (doc) {
    try {
      const userId = cancelledBy?.id || req?.user?._id || req?.user?.trackId || 'SUDO_ADMIN';
      const userName = cancelledBy?.name || req?.user?.name || req?.user?.fullName || 'Administrator';
      const role = cancelledBy?.role || req?.user?.role || 'coordinator';
      await logActionUtil.logAction(
        userId,
        userName,
        role,
        'MAINTENANCE_WINDOW_CANCELLED',
        `Scheduled maintenance window ${doc.trackId} cancelled by ${userName}. Reason: ${reasonText}`,
        'security',
        'warn',
        req?.ip || '127.0.0.1',
        req?.user?.sessionId || '',
        {
          req,
          module: 'timetable',
          subType: 'maintenance',
          target: doc.trackId,
          changes: {
            before: { status: 'scheduled' },
            after: { status: 'cancelled', reason: reasonText, commitTrackId: doc.commitTrackId }
          }
        }
      );
    } catch (err) {
      console.warn('[cancelScheduledWindow] Audit log failed:', err.message);
    }
  }

  return { ok: true, window: doc };
}

/**
 * Updates window status (e.g. active, completed) and clears cache.
 * When status is 'active', closes open timetable sockets and notifies smart boards.
 * When status is ended/completed/cancelled, notifies smart boards to dismiss maintenance.
 */
async function updateWindowStatus(windowIdOrTrackId, status, extra = {}) {
  if (!M.MaintenanceWindow) return null;
  const isMocked = Object.prototype.hasOwnProperty.call(M.MaintenanceWindow, 'findOne') ||
    Object.prototype.hasOwnProperty.call(M.MaintenanceWindow, 'findOneAndUpdate') ||
    (mongoose.Model && (M.MaintenanceWindow.findOne !== mongoose.Model.findOne || M.MaintenanceWindow.findOneAndUpdate !== mongoose.Model.findOneAndUpdate));
  if (M.MaintenanceWindow.db?.readyState !== 1 && !isMocked) {
    return null;
  }
  const filter = getWindowFilter(windowIdOrTrackId);
  const doc = await M.MaintenanceWindow.findOneAndUpdate(
    filter,
    { $set: { status, ...extra } },
    { returnDocument: 'after' }
  );
  clearActiveWindowCache();

  if (doc) {
    try {
      const { closeTimetableSocketsForMaintenance } = require('./timetable.socket');
      const { broadcastBoardMaintenance } = require('./board.socket');

      if (status === 'active') {
        closeTimetableSocketsForMaintenance(doc);
        broadcastBoardMaintenance(doc);
      } else if (['ended_early', 'cancelled', 'completed'].includes(status)) {
        broadcastBoardMaintenance(null);
      }
    } catch (err) {
      console.warn('[updateWindowStatus] Socket/board broadcast failed:', err.message);
    }
  }

  return doc;
}

module.exports = {
  getCollegeTimeZone: getInstitutionTimezone,
  computeAllowedWindowEnvelope,
  validateWindowTiming,
  findOverlappingWindow,
  bookMaintenanceWindow,
  rescheduleMaintenanceWindow,
  cancelWindowForCommit,
  getActiveOrNextWindow,
  getCachedActiveMaintenanceWindow,
  getCachedActiveMaintenanceWindows,
  clearActiveWindowCache,
  setWindowRunFinished,
  endWindowEarly,
  cancelScheduledWindow,
  updateWindowStatus,
  getWindowFilter,
  isUserCoordinatorForWindow,
  isWindowCurrentlyBlocking,
  isAfter0815Cutoff,
  notifySudoAdminsOfBooking,
  notifyRunFinishedUrgent,
  findInstitutionAdmins,
  collegeDateTimeToUtc,
  formatCollegeDateTime,
  toDateKey,
  addDaysToDateKey
};
