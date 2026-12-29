const { getSetting } = require('../utils/settingsCache');
const { isSudoAdmin, isSuperAdmin, isSubAdmin, isAdminUser } = require('../utils/access');

function computeRetryAfterSeconds(endTime) {
  if (!endTime) return 300;
  const ms = new Date(endTime).getTime() - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return 60;
  return Math.max(60, Math.min(86400, Math.ceil(ms / 1000)));
}

function isAllowedDuringFreeze(req) {
  const url = String(req.originalUrl || req.url || '').split('?')[0];
  const lowerUrl = url.toLowerCase();
  const method = String(req.method || 'GET').toUpperCase();
  // Read requests allowed for teacher/student pages EXCEPT heavy long-action downloads (exports, backups)
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    if (lowerUrl.startsWith('/api/export') || lowerUrl.startsWith('/api/system/backup')) {
      return false;
    }
    return true;
  }
  // Auth/logout/ping always allowed
  if (url.startsWith('/api/auth/logout') || url === '/api/auth/ping') return true;
  // Already-open live attendance sessions may continue & finish until closing phase (8:55)
  if (
    /^\/api\/quick-pass\/(rotate|mark|extra|end|save-draft)\b/.test(url) ||
    /^\/api\/live-session\/(mark|extra|end)\b/.test(url) ||
    /^\/api\/qr-attendance\/(save-draft|log-loaded|decrypt-params|submit)\b/.test(url) ||
    /^\/api\/rep-share\//.test(url)
  ) {
    return true;
  }
  return false;
}

function matchesMaintenanceRole({ user, access, affected, sudoOnly = false } = {}) {
  if (!user || !Array.isArray(affected) || affected.length === 0) return false;
  if (sudoOnly && user.role !== 'board') return !(access?.flags?.isSudo || isSudoAdmin(user) || user.role === 'sudo');
  if (access?.exempt?.maintenance || access?.flags?.isSudo || isSudoAdmin(user) || user.role === 'sudo') {
    return false;
  }
  const isSuper = Boolean(access?.flags?.isSuper || isSuperAdmin(user));
  if (isSuper) {
    return affected.includes('superadmin') || affected.includes('admin');
  }
  const isSub = Boolean(access?.flags?.isSub || isSubAdmin(user) || user.adminFlag === 'subadmin');
  if (isSub) {
    return affected.includes('subadmin') || affected.includes('admin');
  }
  const role = user.role;
  if (!role) return false;
  if (affected.includes(role)) return true;
  if (role === 'hostel_warden' && affected.includes('warden')) return true;
  if (access?.flags?.isHod && affected.includes('hod')) return true;
  if (isAdminUser({ role }) && affected.includes('admin')) return true;
  return false;
}

function matchesAffectedRole(userRole, affected) {
  if (!userRole || !Array.isArray(affected)) return false;
  if (affected.includes(userRole)) return true;
  if (userRole === 'hostel_warden' && affected.includes('warden')) return true;
  if (isAdminUser({ role: userRole }) && affected.includes('admin')) return true;
  return false;
}

async function enforceSystemMaintenanceGate({ req, res, user, access, maint: maintOverride = null } = {}) {
  if (!user) return false;
  const sysMaint = require('../services/systemMaintenance.service');
  const rt = await sysMaint.getMaintenanceRuntimeState().catch(() => null);
  if (sysMaint.isUserSpecialAccess(user, access, rt)) {
    return false;
  }

  const maint = maintOverride || (await getSetting('maintenance').catch(() => ({})));
  if (maint?.active) {
    const affected = maint.affectedRoles?.length ? maint.affectedRoles : ['teacher', 'student'];
    if (matchesMaintenanceRole({ user, access, affected, sudoOnly: maint.sudoOnly })) {
      res.set('Retry-After', String(computeRetryAfterSeconds(maint.endTime)));
      res.status(503).json({
        error: maint.message || 'System is under maintenance.',
        code: 'MAINTENANCE',
        maintenance: true,
        message: maint.message || 'System under maintenance.',
        affectedRoles: affected,
        endTime: maint.endTime || null,
        startedAt: maint.startedAt || null,
      });
      return true;
    }
    return false;
  }

  if (rt && rt.phase === 'closing') {
    res.set('Retry-After', String(computeRetryAfterSeconds(rt.endsAt || rt.startsAt)));
    res.status(503).json({
      error: 'Scheduled maintenance starts shortly. Sign-in is closed.',
      code: 'MAINTENANCE',
      maintenance: true,
      phase: 'closing',
      message: rt.message || 'Scheduled maintenance is starting shortly.',
      affectedRoles: rt.affectedRoles || ['teacher', 'student'],
      endTime: rt.endsAt || null,
      startedAt: rt.startsAt || null
    });
    return true;
  }

  if (rt && rt.phase === 'freeze') {
    const isSubOrSuper = Boolean(access?.flags?.isSub || access?.flags?.isSuper || isSubAdmin(user) || isSuperAdmin(user));
    if (isSubOrSuper) {
      res.set('Retry-After', String(computeRetryAfterSeconds(rt.endsAt || rt.startsAt)));
      res.status(503).json({
        error: 'Scheduled maintenance freeze is active. Sub and Super Admin pages are held until maintenance ends.',
        code: 'MAINT_ADMIN_HELD',
        maintenance: true,
        phase: 'freeze',
        message: rt.message || 'Scheduled maintenance starts shortly.',
        affectedRoles: rt.affectedRoles || ['teacher', 'student'],
        endTime: rt.endsAt || null,
        startedAt: rt.startsAt || null
      });
      return true;
    }
    if (!isAllowedDuringFreeze(req)) {
      res.set('Retry-After', String(computeRetryAfterSeconds(rt.startsAt || rt.endsAt)));
      res.status(503).json({
        error: 'Actions are paused before maintenance. Pages are read-only until sign-out.',
        code: 'MAINT_FREEZE',
        freeze: true,
        phase: 'freeze',
        message: rt.message || 'Actions are paused before scheduled maintenance.',
        signOutAt: rt.signOutAt || null,
        startsAt: rt.startsAt || null,
        endTime: rt.endsAt || null
      });
      return true;
    }
  }

  return false;
}

// Check active maintenance mode and restrict access for affected user roles
async function checkMaintenance(req, res, next) {
  const blocked = await enforceSystemMaintenanceGate({
    req,
    res,
    user: req.user,
    access: req.access
  });
  if (blocked) return;
  next();
}

/**
 * While a backup restore runs with "pause sign-ins and edits" on, every non-Sudo-Admin write gets 503.
 * Reads keep working. Called from authMiddleware once the user is known.
 * @returns {boolean} true when the request was answered (blocked)
 */
function blockWritesDuringRestore(req, res) {
  const restoreLock = require('../services/restoreLock');
  if (!restoreLock.isActive()) return false;
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return false;
  if (req.access?.flags?.isSudo || isSudoAdmin(req.user)) return false;
  res.status(503).json({ error: restoreLock.MESSAGE, maintenance: true, restoring: true });
  return true;
}

/**
 * Fetches cached maintenance state across restoreLock, Settings('maintenance'),
 * scheduled SystemMaintenanceWindow phases, and timetable MaintenanceWindow runs.
 * All backing services have in-memory TTL caches, so steady-state overhead is <1ms.
 */
async function getAuthMaintenanceSnapshot() {
  const restoreLock = require('../services/restoreLock');
  const sysMaint = require('../services/systemMaintenance.service');
  const maintWinSvc = require('../services/maintenanceWindow.service');

  const isRestoring = Boolean(restoreLock.isActive());
  const [maint, rtMaint, ttWindows] = await Promise.all([
    getSetting('maintenance').catch(() => ({})),
    typeof sysMaint.getMaintenanceRuntimeState === 'function'
      ? sysMaint.getMaintenanceRuntimeState().catch(() => null)
      : Promise.resolve(null),
    typeof maintWinSvc.getCachedActiveMaintenanceWindows === 'function'
      ? maintWinSvc.getCachedActiveMaintenanceWindows().catch(() => [])
      : (typeof maintWinSvc.getCachedActiveMaintenanceWindow === 'function'
          ? maintWinSvc.getCachedActiveMaintenanceWindow().then(w => (w ? [w] : [])).catch(() => [])
          : Promise.resolve([]))
  ]);

  const ttList = Array.isArray(ttWindows) ? ttWindows : [];
  const hasTtMaint = ttList.some(w => !maintWinSvc.isAfter0815Cutoff(w));
  const hasSysMaint = Boolean(
    maint?.active ||
    (rtMaint && (
      rtMaint.inSignOutClose ||
      rtMaint.inPreLock ||
      rtMaint.phase === 'closing' ||
      rtMaint.phase === 'active' ||
      rtMaint.phase === 'running-late'
    ))
  );

  return {
    isRestoring,
    maint: maint || {},
    rtMaint,
    ttWindows: ttList,
    hasAnyMaintenance: isRestoring || hasSysMaint || hasTtMaint
  };
}

/**
 * Evaluates whether a sign-in / refresh attempt is blocked by any active maintenance gate.
 * Matches both system maintenance gates and timetable push maintenance window gates in authMiddleware.
 * @returns {{ blocked: boolean, status?: number, retryAfter?: number, body?: object }}
 */
function evaluateAuthMaintenanceBlock({ user, access, snapshot } = {}) {
  if (!snapshot || !snapshot.hasAnyMaintenance) {
    return { blocked: false };
  }

  const restoreLock = require('../services/restoreLock');
  const sysMaint = require('../services/systemMaintenance.service');
  const maintWinSvc = require('../services/maintenanceWindow.service');

  const isSudoUser = Boolean(access?.flags?.isSudo || isSudoAdmin(user) || user?.role === 'sudo');
  const isSudoOrSuperAdmin = Boolean(isSudoUser || access?.flags?.isSuper || isSuperAdmin(user));

  if (snapshot.isRestoring && !isSudoUser) {
    return {
      blocked: true,
      status: 503,
      body: {
        error: restoreLock.MESSAGE,
        code: 'MAINTENANCE',
        maintenance: true,
        restoring: true
      }
    };
  }

  const maint = snapshot.maint || {};
  const rtMaint = snapshot.rtMaint;
  const isSpecialMaintUser = user ? sysMaint.isUserSpecialAccess(user, access, rtMaint) : false;

  if (!isSpecialMaintUser && user) {
    if (maint.active) {
      const affected = maint.affectedRoles?.length ? maint.affectedRoles : ['teacher', 'student'];
      if (matchesMaintenanceRole({ user, access, affected, sudoOnly: maint.sudoOnly })) {
        return {
          blocked: true,
          status: 503,
          retryAfter: computeRetryAfterSeconds(maint.endTime),
          body: {
            error: maint.message || 'System under maintenance.',
            code: 'MAINTENANCE',
            maintenance: true,
            message: maint.message || 'System under maintenance.',
            affectedRoles: affected,
            endTime: maint.endTime || null,
            startedAt: maint.startedAt || null
          }
        };
      }
    } else if (rtMaint && (rtMaint.inSignOutClose || rtMaint.phase === 'closing')) {
      return {
        blocked: true,
        status: 503,
        retryAfter: computeRetryAfterSeconds(rtMaint.endsAt || rtMaint.startsAt),
        body: {
          error: 'Scheduled maintenance starts soon. Sign-in is closed.',
          code: 'MAINTENANCE',
          maintenance: true,
          phase: 'closing',
          message: rtMaint.message || 'Scheduled maintenance is starting shortly.',
          affectedRoles: rtMaint.affectedRoles || ['teacher', 'student'],
          endTime: rtMaint.endsAt || null,
          startedAt: rtMaint.startsAt || null
        }
      };
    } else if (rtMaint && (rtMaint.phase === 'active' || rtMaint.phase === 'running-late')) {
      const affected = rtMaint.affectedRoles?.length ? rtMaint.affectedRoles : ['teacher', 'student'];
      if (matchesMaintenanceRole({ user, access, affected, sudoOnly: rtMaint.sudoOnly })) {
        return {
          blocked: true,
          status: 503,
          retryAfter: computeRetryAfterSeconds(rtMaint.endsAt),
          body: {
            error: rtMaint.message || 'System under maintenance.',
            code: 'MAINTENANCE',
            maintenance: true,
            phase: rtMaint.phase,
            message: rtMaint.message || 'System under maintenance.',
            affectedRoles: affected,
            endTime: rtMaint.endsAt || null,
            startedAt: rtMaint.startsAt || null
          }
        };
      }
    } else if (rtMaint && rtMaint.inPreLock && (access?.flags?.isSub || access?.flags?.isSuper)) {
      return {
        blocked: true,
        status: 503,
        retryAfter: computeRetryAfterSeconds(rtMaint.endsAt || rtMaint.startsAt),
        body: {
          error: 'Scheduled maintenance freeze is active. Admin sign-in is on hold.',
          code: 'MAINT_ADMIN_HELD',
          maintenance: true,
          phase: 'freeze',
          message: rtMaint.message || 'Scheduled maintenance starts within 15 minutes.',
          affectedRoles: rtMaint.affectedRoles || ['teacher', 'student'],
          endTime: rtMaint.endsAt || null,
          startedAt: rtMaint.startsAt || null
        }
      };
    }
  }

  // Timetable push maintenance windows (Rules PUB-21, PUB-23, PUB-24)
  const nowMs = Date.now();
  const unexpiredWindows = (snapshot.ttWindows || []).filter(w => {
    if (!w || maintWinSvc.isAfter0815Cutoff(w)) return false;
    if (w.endTime && new Date(w.endTime).getTime() < nowMs) return false;
    return true;
  });
  if (unexpiredWindows.length > 0 && user) {
    const isCoordForWin = (w) => {
      if (typeof maintWinSvc.isUserCoordinatorForWindow === 'function') {
        return maintWinSvc.isUserCoordinatorForWindow({ user, access, win: w });
      }
      const ids = [user._id, user.teacherId, user.roleId].filter(Boolean).map(String);
      return Boolean(
        ids.length && (
          (w.coordinatorId && ids.includes(String(w.coordinatorId))) ||
          (Array.isArray(w.allowedUsers) && w.allowedUsers.some(id => ids.includes(String(id))))
        )
      );
    };

    const liveRunWindow = unexpiredWindows.find(w => !w.runFinishedAt && !w.hasOpenErrors);
    if (liveRunWindow) {
      if (!isCoordForWin(liveRunWindow) && !isSudoUser) {
        return {
          blocked: true,
          status: 503,
          retryAfter: computeRetryAfterSeconds(liveRunWindow.endTime),
          body: {
            error: 'System is undergoing scheduled timetable maintenance.',
            code: 'MAINTENANCE',
            maintenance: true,
            timetableActive: true,
            message: 'Timetable push deployment is in progress. System will reopen shortly.',
            windowTrackId: liveRunWindow.trackId,
            endTime: liveRunWindow.endTime,
            startedAt: liveRunWindow.startTime,
            runFinishedAt: null
          }
        };
      }
    }

    const errorWindows = unexpiredWindows.filter(w => w.hasOpenErrors);
    if (!liveRunWindow && errorWindows.length > 0) {
      const isCoordForAnyError = errorWindows.some(w => isCoordForWin(w));
      if (!isCoordForAnyError && !isSudoOrSuperAdmin) {
        return {
          blocked: true,
          status: 503,
          retryAfter: computeRetryAfterSeconds(errorWindows[0].endTime),
          body: {
            error: 'System is undergoing scheduled timetable maintenance.',
            code: 'MAINTENANCE',
            maintenance: true,
            timetableActive: true,
            message: 'Timetable push encountered errors during go-live. System remains in maintenance mode pending resolution (Rule PUB-21).',
            windowTrackId: errorWindows[0].trackId,
            endTime: errorWindows[0].endTime,
            startedAt: errorWindows[0].startTime,
            hasOpenErrors: true
          }
        };
      }
    }

    if (!liveRunWindow && errorWindows.length === 0) {
      const isAnyCoordinator = unexpiredWindows.some(w => isCoordForWin(w));
      if (!isAnyCoordinator && !isSudoOrSuperAdmin) {
        return {
          blocked: true,
          status: 503,
          retryAfter: computeRetryAfterSeconds(unexpiredWindows[0].endTime),
          body: {
            error: 'System is undergoing scheduled timetable maintenance.',
            code: 'MAINTENANCE',
            maintenance: true,
            timetableActive: true,
            message: 'Timetable push deployment is in progress. System will reopen shortly.',
            windowTrackId: unexpiredWindows[0].trackId,
            endTime: unexpiredWindows[0].endTime,
            startedAt: unexpiredWindows[0].startTime,
            runFinishedAt: unexpiredWindows[0].runFinishedAt || null
          }
        };
      }
    }
  }

  return { blocked: false };
}

module.exports = {
  checkMaintenance,
  enforceSystemMaintenanceGate,
  blockWritesDuringRestore,
  getAuthMaintenanceSnapshot,
  evaluateAuthMaintenanceBlock,
  matchesMaintenanceRole,
  matchesAffectedRole,
  computeRetryAfterSeconds,
  isAllowedDuringFreeze
};
