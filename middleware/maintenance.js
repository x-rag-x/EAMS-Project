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
  const method = String(req.method || 'GET').toUpperCase();
  // Read requests allowed for teacher/student pages EXCEPT heavy long-action downloads (exports, backups)
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    if (url.startsWith('/api/export') || url.startsWith('/api/system/backup')) {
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

function matchesMaintenanceRole({ user, access, affected } = {}) {
  if (!user || !Array.isArray(affected) || affected.length === 0) return false;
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
    if (matchesMaintenanceRole({ user, access, affected })) {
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

module.exports = {
  checkMaintenance,
  enforceSystemMaintenanceGate,
  blockWritesDuringRestore,
  matchesMaintenanceRole,
  matchesAffectedRole,
  computeRetryAfterSeconds,
  isAllowedDuringFreeze
};
