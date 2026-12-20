const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const cfg = require('../config');
const M = require('../models');
const { getSettings, getSetting } = require('../utils/settingsCache');
const { normalizeIp } = require('../utils/logAction');
const maintenanceWindowService = require('../services/maintenanceWindow.service');
const systemMaintenanceService = require('../services/systemMaintenance.service');
const { enforceSystemMaintenanceGate } = require('./maintenance');
const { writeRateLimiter } = require('./rateLimiter');
const { createPwChangeToken } = require('../utils/passwordService');

// Throttle DB activity writes to at most once per 60 seconds per session
const ACTIVITY_DB_WRITE_INTERVAL_MS = 60 * 1000;
const sessionActivityWriteMap = new Map();
const sessionLocationMap = new Map();
const sessionLocationTs = new Map();
const MAX_SESSION_LOCATION_CACHE = 5000;
const SESSION_LOCATION_TTL_MS = 24 * 60 * 60 * 1000;
const USER_STATUS_CACHE_TTL_MS = 10 * 1000;
const userStatusCache = new Map();

function invalidateUserStatusCache(trackId) {
  if (trackId) userStatusCache.delete(String(trackId));
}

function isShadowStatusAdminBlocked(statusInfo) {
  if (!statusInfo) return false;
  const status = typeof statusInfo === 'string' ? statusInfo : statusInfo.status;
  const lockedUntil = typeof statusInfo === 'object' ? statusInfo.lockedUntil : null;
  if (!status) return false;
  const norm = String(status).toLowerCase();
  if (norm === 'active') return false;
  // A lockout with a lockedUntil timestamp is a temporary login-only lock and must not terminate active sessions
  if (norm === 'locked' && lockedUntil !== null && lockedUntil !== undefined) return false;
  return true;
}

async function getCachedShadowStatus(trackId) {
  if (!trackId) return null;
  const key = String(trackId);
  const hit = userStatusCache.get(key);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.info;
  }
  if (mongoose.connection.readyState !== 1 && (!M.User || M.User.findOne === mongoose.Model.findOne)) {
    return null;
  }
  const doc = await M.User.findOne({ trackId: key }).select('status lockedUntil').lean();
  const info = doc ? { status: doc.status || null, lockedUntil: doc.lockedUntil ?? null } : null;
  userStatusCache.set(key, { info, expiresAt: Date.now() + USER_STATUS_CACHE_TTL_MS });
  return info;
}

function computeSessionPolicy(session, { role, isSudo: isSudoFlag = false, secSettings = {} } = {}) {
  const isStudentDevice = session?.sessionClass === 'student-device';
  const isSessionTimeoutEnabled = secSettings.sessionTimeout !== false;

  let timeoutMins;
  if (isSudoFlag && secSettings.sudoSessionTimeoutMins !== undefined && Number(secSettings.sudoSessionTimeoutMins) > 0) {
    timeoutMins = Number(secSettings.sudoSessionTimeoutMins);
  } else if (role === 'teacher' && secSettings.teacherInactivityMins !== undefined) {
    timeoutMins = Number(secSettings.teacherInactivityMins);
  } else if (secSettings.sessionTimeoutMins !== undefined) {
    timeoutMins = Number(secSettings.sessionTimeoutMins);
  } else {
    timeoutMins = 10;
  }
  if (!Number.isFinite(timeoutMins) || timeoutMins <= 0) {
    timeoutMins = 10;
  }
  const idleTimeoutMs = timeoutMins * 60 * 1000;

  let studentDays = Number(secSettings.studentDeviceSessionLifetimeDays);
  if (!Number.isFinite(studentDays) || studentDays <= 0) studentDays = 15;

  let configuredHours = isSudoFlag
    ? Number(secSettings.sudoMaxSessionLifetimeHours)
    : Number(secSettings.maxSessionLifetimeHours);
  if (!Number.isFinite(configuredHours) || configuredHours <= 0) {
    configuredHours = Number(secSettings.maxSessionLifetimeHours);
  }
  if (!Number.isFinite(configuredHours) || configuredHours <= 0) configuredHours = 24;

  const maxSessionHours = isStudentDevice ? (studentDays * 24) : configuredHours;
  const maxSessionLifetimeMs = maxSessionHours * 60 * 60 * 1000;

  return {
    isStudentDevice,
    isSessionTimeoutEnabled,
    timeoutMins,
    idleTimeoutMs,
    maxSessionHours,
    maxSessionLifetimeMs
  };
}

function setSessionLocation(sessionId, location) {
  if (!sessionId || !location) return;
  if (sessionLocationMap.size >= MAX_SESSION_LOCATION_CACHE) {
    const oldestKey = sessionLocationMap.keys().next().value;
    if (oldestKey) {
      sessionLocationMap.delete(oldestKey);
      sessionLocationTs.delete(oldestKey);
    }
  }
  sessionLocationMap.set(sessionId, location);
  sessionLocationTs.set(sessionId, Date.now());
}

function getSessionLocation(sessionId) {
  if (!sessionId) return null;
  return sessionLocationMap.get(sessionId) || null;
}

const {
  isAdminUser,
  isSudo,
  isSudoAdmin,
  isSuperAdmin,
  isPrincipalUser,
  isHodUser,
  hasInstitutionReach,
  resolveAccess,
  hasSpecial,
  getPrecomputedAccess
} = require('../utils/access');

// Periodic cleanup to avoid memory growth for stale sessions and cached locations
setInterval(() => {
  const now = Date.now();
  for (const [key, timestamp] of sessionActivityWriteMap.entries()) {
    if (now - timestamp > 2 * 60 * 60 * 1000) {
      sessionActivityWriteMap.delete(key);
    }
  }
  for (const [sid, ts] of sessionLocationTs.entries()) {
    if (now - ts > SESSION_LOCATION_TTL_MS) {
      sessionLocationTs.delete(sid);
      sessionLocationMap.delete(sid);
    }
  }
}, 30 * 60 * 1000).unref();

function getRoleModel(role) {
  switch (role) {
    case 'teacher': return M.Teacher;
    case 'student': return M.Student;
    default:        return null;
  }
}

// Authenticate request using JWT and validate active session
async function authMiddleware(req, res, next) {
  if (req.user) return writeRateLimiter(req, res, next);
  if (req.query && req.query.token) {
    return res.status(401).json({ error: 'Tokens via query parameters are not permitted for security reasons. Use Authorization header.' });
  }

  const header = req.headers.authorization;

  if (!header) { return res.status(401).json({ error: 'No token' }); }

  const parts = header.split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer') {
    return res.status(401).json({ error: 'Invalid Authorization header format' });
  }
  const token = parts[1];

  try {
    const decoded = jwt.verify(token, cfg.JWT_SECRET, { algorithms: ['HS256'] });

    // Reject board tokens (aud: 'board') and pre-login password-change tokens from user authentication
    if (decoded.aud === 'board' || decoded.purpose === 'force_password_change') {
      return res.status(401).json({ error: 'Invalid token type for user session' });
    }

    const model = getRoleModel(decoded.role);
    if (!model) {
      return res.status(401).json({ error: 'Invalid role or stale role token. Please log in again.' });
    }
    const userQuery = decoded.trackId
      ? { trackId: decoded.trackId }
      : (decoded.roleId ? { _id: decoded.roleId } : { _id: decoded._id || decoded.id });
    const user = await model.findOne(userQuery).select('+mustChangePassword +passwordChangedAt');
    if (!user) { return res.status(401).json({ error: 'User not found' }); }
    if (user.active === false) {
      return res.status(401).json({ error: 'Account is deactivated. Please contact administrator.', code: 'ACCOUNT_DEACTIVATED' });
    }
    const shadowInfo = await getCachedShadowStatus(user.trackId || decoded.trackId);
    if (isShadowStatusAdminBlocked(shadowInfo)) {
      const statusCode = shadowInfo && shadowInfo.status
        ? `ACCOUNT_${String(shadowInfo.status).trim().toUpperCase()}`
        : 'ACCOUNT_INACTIVE';
      return res.status(401).json({ error: 'Account is inactive, suspended, or locked. Please contact administrator.', code: statusCode });
    }

    if (!decoded.sessionId) {
      return res.status(401).json({ error: 'Invalid token: session identifier missing' });
    }
    let session = await M.LoginSession.findOne({ sessionId: decoded.sessionId }).lean();
    if (!session) {
      // Graceful fallback for legacy sessions created before migration
      const loginHistory = await M.LoginHistory.findOne(
        { trackId: decoded.trackId, 'history.sessionId': decoded.sessionId },
        { 'history.$': 1 }
      ).lean();
      if (loginHistory && loginHistory.history && loginHistory.history[0]) {
        session = loginHistory.history[0];
      }
    }
    if (!session) {
      return res.status(401).json({ error: 'Session not found' });
    }
    if (session.trackId && decoded.trackId && session.trackId !== decoded.trackId) {
      return res.status(401).json({ error: 'Session owner mismatch' });
    }

    if (session.active === false || (!session.active && !session.valid)) { return res.status(401).json({ error: 'Session expired' }); }
    if (session.logoutAt || session.current === 'Logged Out') { return res.status(401).json({ error: 'Logged out' }); }

    const userObj = typeof user.toObject === 'function' ? user.toObject() : { ...user };
    userObj.role = decoded.role;
    const specials = Array.isArray(userObj.specials) ? userObj.specials : [];
    const access = resolveAccess(decoded.role, userObj, { env: cfg.NODE_ENV });

    // Enforce session timeout & inactivity rules
    const secSettings = (await getSettings(['security'])).security || {};
    const isSudoCaller = Boolean(access?.flags?.isSudo || access?.isSudoAdmin || isSudoAdmin(userObj));
    const {
      isStudentDevice,
      isSessionTimeoutEnabled,
      idleTimeoutMs: IDLE_TIMEOUT_MS,
      maxSessionLifetimeMs: MAX_SESSION_LIFETIME
    } = computeSessionPolicy(session, { role: decoded.role, isSudo: isSudoCaller, secSettings });

    // Inactivity timeout check (when sessionTimeout is true, excluding 15-day student-device)
    if (isSessionTimeoutEnabled && !isStudentDevice) {
      const rawLastAct = session.lastActivity || session.createdAt || session.loginTime || session.time;
      const lastAct = rawLastAct ? new Date(rawLastAct).getTime() : NaN;
      const idleElapsed = Number.isFinite(lastAct) ? (Date.now() - lastAct) : Infinity;
      if (!Number.isFinite(idleElapsed) || idleElapsed > IDLE_TIMEOUT_MS) {
        M.LoginSession.updateOne(
          { sessionId: decoded.sessionId },
          { $set: { active: false, logoutAt: new Date(), logoutMethod: 'auto' } }
        ).catch(() => {});
        M.LoginHistory.updateOne(
          { trackId: decoded.trackId, 'history.sessionId': decoded.sessionId },
          { $set: { 'history.$.active': false, 'history.$.current': 'Logged Out', 'history.$.logoutTime': new Date(), 'history.$.logoutMethod': 'auto' } }
        ).catch(() => {});
        M.User.updateOne({ trackId: decoded.trackId }, { $set: { online: false } }).catch(() => {});
        return res.status(401).json({ error: 'Session expired due to inactivity. Please log in again.' });
      }
    }

    // Absolute maximum lifetime check
    if (isSessionTimeoutEnabled) {
      const rawCreated = session.createdAt || session.loginTime || session.time;
      const createdMs = rawCreated ? new Date(rawCreated).getTime() : NaN;
      const sessionAge = Number.isFinite(createdMs) ? (Date.now() - createdMs) : Infinity;
      if (!Number.isFinite(sessionAge) || sessionAge > MAX_SESSION_LIFETIME) {
        M.LoginSession.updateOne(
          { sessionId: decoded.sessionId },
          { $set: { active: false, logoutAt: new Date(), logoutMethod: 'forced' } }
        ).catch(() => {});
        M.LoginHistory.updateOne(
          { trackId: decoded.trackId, 'history.sessionId': decoded.sessionId },
          { $set: { 'history.$.active': false, 'history.$.current': 'Logged Out', 'history.$.logoutTime': new Date(), 'history.$.logoutMethod': 'forced' } }
        ).catch(() => {});
        M.User.updateOne({ trackId: decoded.trackId }, { $set: { online: false } }).catch(() => {});
        return res.status(401).json({ error: 'Session maximum lifetime exceeded. Please login again due to security reasons.' });
      }
    }

    // Explicit expiresAt hard cutoff (applies to all sessions including expired student-device)
    if (session.expiresAt && new Date(session.expiresAt).getTime() <= Date.now()) {
      M.LoginSession.updateOne(
        { sessionId: decoded.sessionId },
        { $set: { active: false, logoutAt: new Date(), logoutMethod: 'auto' } }
      ).catch(() => {});
      M.LoginHistory.updateOne(
        { trackId: decoded.trackId, 'history.sessionId': decoded.sessionId },
        { $set: { 'history.$.active': false, 'history.$.current': 'Logged Out', 'history.$.logoutTime': new Date(), 'history.$.logoutMethod': 'auto' } }
      ).catch(() => {});
      M.User.updateOne({ trackId: decoded.trackId }, { $set: { online: false } }).catch(() => {});
      return res.status(401).json({ error: 'Session expired. Please log in again.' });
    }

    // Device revocation hook: revoking the device kills the session at next call
    if (isStudentDevice && session.deviceTrackId) {
      const devDoc = await M.StudentDevice.findOne({ deviceTrackId: session.deviceTrackId }).select('status').lean();
      if (!devDoc || devDoc.status !== 'TRUSTED') {
        M.LoginSession.updateOne(
          { sessionId: decoded.sessionId },
          { $set: { active: false, logoutAt: new Date(), logoutMethod: 'forced' } }
        ).catch(() => {});
        return res.status(401).json({ error: 'Device has been revoked or replaced. Please sign in again.', code: 'DEVICE_REVOKED' });
      }
    }

    // Check if this request is an automated background poller (should NOT reset user inactivity)
    const reqPathForBg = String(req.originalUrl || req.url || '').split('?')[0];
    const isBackgroundReq = req.headers['x-background-request'] === 'true' ||
                            reqPathForBg.startsWith('/api/notifications');

    // For user-initiated API calls: extend sliding expiry ONLY for non-device sessions.
    // 15-day student-device sessions must keep their original 15-day expiresAt (F1).
    if (!isBackgroundReq) {
      const nowDate = new Date();
      session.lastActivity = nowDate;
      let headerExpiresAt = session.expiresAt ? new Date(session.expiresAt) : null;

      if (!isStudentDevice) {
        headerExpiresAt = isSessionTimeoutEnabled
          ? new Date(Date.now() + IDLE_TIMEOUT_MS)
          : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
        session.expiresAt = headerExpiresAt;
      }

      const now = Date.now();
      const sessionKey = `${decoded.trackId}_${decoded.sessionId}`;
      const lastDbWrite = sessionActivityWriteMap.get(sessionKey) || 0;

      if (now - lastDbWrite >= 30000) {
        sessionActivityWriteMap.set(sessionKey, now);
        const sessionSet = isStudentDevice
          ? { lastActivity: nowDate }
          : { expiresAt: headerExpiresAt, lastActivity: nowDate };
        const historySet = isStudentDevice
          ? { 'history.$.lastActivity': nowDate }
          : { 'history.$.expiresAt': headerExpiresAt, 'history.$.lastActivity': nowDate };
        M.LoginSession.updateOne(
          { sessionId: decoded.sessionId },
          { $set: sessionSet }
        ).catch(() => {});
        M.LoginHistory.updateOne(
          { trackId: decoded.trackId, 'history.sessionId': decoded.sessionId },
          { $set: historySet }
        ).catch(() => {});
      }

      if (headerExpiresAt) {
        res.setHeader('X-Session-Expires-At', headerExpiresAt.toISOString());
        res.setHeader('X-Session-Remaining-Sec', Math.max(0, Math.round((headerExpiresAt.getTime() - Date.now()) / 1000)));
      }
    }

    req.access = access;

    const fName = (userObj.firstName || '').trim();
    const lName = (userObj.lastName || '').trim();
    const firstLastName = (fName && lName) ? `${fName} ${lName}` : (fName || lName);
    const resolvedName = firstLastName || (userObj.fullName || '').trim() || userObj.username;

    if (session.sessionId && session.location) {
      setSessionLocation(session.sessionId, session.location);
    }

    const isPrincipal = Boolean(access.isPrincipal || specials.some(s => s.option === 'isPrincipal') || userObj.isPrincipal === true);

    req.user = {
      ...userObj,
      name:      resolvedName,
      firstName: fName,
      lastName:  lName,
      fullName:  userObj.fullName || resolvedName,
      role:      decoded.role,
      sessionId: decoded.sessionId,
      location:  session.location || null,
      isAdmin:   access.isAdmin,
      isSudoAdmin: access.isSudoAdmin,
      isSuperAdmin: access.isSuperAdmin,
      isSubAdmin: access.isSubAdmin,
      accessRole: access.tier,
      landing: access.landing,
      redirectTo: access.landing,
      hasInstitutionReach: access.hasInstitutionReach,
      pageRights: access.pageRights,
      rawPageRights: userObj.pageRights,
      adminFlag: access.adminFlag,
      access: access.access,
      pages: access.pages,
      isTimeTableCoordinator: specials.some(s => (s.option === 'isTimeTableCoordinator' || s.option === 'isSecondaryTimeTableCoordinator') && s.value !== false && s.value !== 'false') || userObj.isTimeTableCoordinator === true || access.isTimeTableCoordinator === true,
      TTdeptName: (() => {
        const s = specials.find(x => x.option === 'isTimeTableCoordinator');
        if (!s) return '';
        if (typeof s.value === 'string' && s.value.trim() && s.value !== 'true') return s.value.trim();
        if (typeof s.key === 'string' && s.key.trim() && !s.key.startsWith('isTimeTableCoordinator') && s.key !== 'true') return s.key.trim();
        return (userObj.department || userObj.deptName || '').trim();
      })(),
      isPrincipal:         isPrincipal,
      isHod:               Boolean(userObj.isHod === true || access.isHod === true || specials.some(s => (s.option === 'isHod' || s.option === 'isSecondaryHod') && s.value !== false && s.value !== 'false')),
      isSecondaryHod:      specials.some(s => s.option === 'isSecondaryHod'),
      isClassAdvisor:      specials.some(s => s.option === 'isClassAdvisor' || s.option === 'isSecondaryClassAdvisor'),
      isSecondaryClassAdvisor: specials.some(s => s.option === 'isSecondaryClassAdvisor'),
      isWarden:            specials.some(s => s.option === 'isWarden'),
      isExamCoordinator:   specials.some(s => s.option === 'isExamCoordinator'),
      isPlacementCoordinator: specials.some(s => s.option === 'isPlacementCoordinator'),
      isSecondaryTimeTableCoordinator: specials.some(s => s.option === 'isSecondaryTimeTableCoordinator'),
      actingWithAdminRights: specials.some(s => ['isPrincipal', 'isHod', 'isSecondaryHod', 'isClassAdvisor', 'isSecondaryClassAdvisor', 'isWarden', 'isExamCoordinator', 'isPlacementCoordinator', 'isTimeTableCoordinator', 'isSecondaryTimeTableCoordinator'].includes(s.option)) || access.isAdmin,
      bootstrapPending: Boolean(userObj.bootstrapPending),
      mustChangePassword: (secSettings.forcePasswordChange !== false) && Boolean(userObj.mustChangePassword),
      forcePasswordChange: secSettings.forcePasswordChange !== false,
    };
    req.session = session;

    // L5: Enforce Sudo Admin IP whitelist and password rotation age per request (unless logging out)
    const normalizedLogoutPath = String(req.originalUrl || req.url || '').split('?')[0].replace(/\/+$/, '').toLowerCase();
    const isLogoutEarly = normalizedLogoutPath === '/api/auth/logout' || normalizedLogoutPath === '/api/auth/logout-all';
    if (isSudoCaller && !isLogoutEarly) {
      if (secSettings.sudoAllowedIps && typeof secSettings.sudoAllowedIps === 'string') {
        const sudoIps = secSettings.sudoAllowedIps.split(',').map(s => normalizeIp(s.trim())).filter(Boolean);
        const reqIp = normalizeIp(req.ip || req.socket?.remoteAddress || '127.0.0.1');
        if (sudoIps.length > 0 && !sudoIps.includes(reqIp)) {
          return res.status(403).json({
            error: 'Sudo Admin access is restricted to authorized IP addresses.',
            code: 'SUDO_IP_FORBIDDEN'
          });
        }
      }
      if (!req.user.mustChangePassword && secSettings.sudoForcePasswordChangeDays) {
        const maxDays = Number(secSettings.sudoForcePasswordChangeDays);
        if (Number.isFinite(maxDays) && maxDays > 0) {
          let pwChangedAt = userObj.passwordChangedAt || null;
          if (!pwChangedAt && userObj.trackId && M.Password) {
            try {
              const pwDoc = await M.Password.findOne({ trackId: userObj.trackId }).select('passwordChangedAt').lean();
              if (pwDoc && pwDoc.passwordChangedAt) pwChangedAt = pwDoc.passwordChangedAt;
            } catch (_) {}
          }
          if (pwChangedAt) {
            const pwAgeMs = Date.now() - new Date(pwChangedAt).getTime();
            if (Number.isFinite(pwAgeMs) && pwAgeMs > maxDays * 24 * 60 * 60 * 1000) {
              req.user.mustChangePassword = true;
            }
          }
        }
      }
    }

    // Check bootstrap pending gate
    if (req.user.bootstrapPending) {
      const origUrl = req.originalUrl || req.url || '';
      const isAllowedBootstrapEndpoint =
        origUrl.startsWith('/api/auth') ||
        origUrl.startsWith('/api/bootstrap') ||
        origUrl === '/api/settings/public';

      if (!isAllowedBootstrapEndpoint) {
        return res.status(403).json({
          error: 'Bootstrap required: Please complete the initial setup wizard.',
          code: 'BOOTSTRAP_REQUIRED',
          bootstrapPending: true
        });
      }
    }

    // Check forced password change gate - linked to security.forcePasswordChange setting
    const isForcePwEnabled = secSettings.forcePasswordChange !== false;
    if (isForcePwEnabled && req.user.mustChangePassword) {
      const origUrl = (req.originalUrl || req.url || '').split('?')[0].replace(/\/+$/, '');
      const isAllowedPasswordChangeEndpoint =
        origUrl === '/api/auth/access' ||
        origUrl === '/api/auth/change-password' ||
        origUrl === '/api/auth/logout' ||
        origUrl === '/api/auth/logout-all' ||
        origUrl === '/api/auth/ping' ||
        origUrl === '/api/profile/me' ||
        origUrl === '/api/student/me' ||
        origUrl === '/api/year/current' ||
        origUrl === '/api/settings/public' ||
        origUrl === '/api/settings/teacher-portal' ||
        origUrl === '/api/settings/student-portal' ||
        origUrl.startsWith('/api/settings/public');

      if (!isAllowedPasswordChangeEndpoint) {
        return res.status(403).json({
          error: 'Password change required: You must change your temporary password before accessing system resources.',
          code: 'PASSWORD_CHANGE_REQUIRED',
          mustChangePassword: true,
          pwChangeToken: createPwChangeToken(req.user)
        });
      }
    }

    // Check timetable push maintenance window (Phase 11: Task 11.2, Rules PUB-23 & PUB-24)
    // Runs after JWT verification, session lookup, idle and lifetime timeouts, device revocation,
    // and the bootstrap and forced password-change gates.
    const cleanLogoutPath = String(req.originalUrl || req.url || '').split('?')[0];
    const isLogout = req.path === '/logout' ||
                     req.path === '/logout-all' ||
                     cleanLogoutPath === '/api/auth/logout' ||
                     cleanLogoutPath === '/api/auth/logout-all';

    if (!isLogout) {
      try {
        const activeWindows = typeof maintenanceWindowService.getCachedActiveMaintenanceWindows === 'function'
          ? await maintenanceWindowService.getCachedActiveMaintenanceWindows()
          : [await maintenanceWindowService.getCachedActiveMaintenanceWindow()].filter(Boolean);

        if (activeWindows && activeWindows.length > 0) {
          const reqPath = String(req.originalUrl || req.url || '').split('?')[0];
          const userIdStr = String(user?._id || req.user?._id || '');
          const userIdCandidates = [userIdStr, req.user?.teacherId ? String(req.user.teacherId) : '', req.user?.roleId ? String(req.user.roleId) : ''].filter(Boolean);
          const matchesCoordWindow = (w) => {
            if (!w) return false;
            if (typeof maintenanceWindowService.isUserCoordinatorForWindow === 'function') {
              if (maintenanceWindowService.isUserCoordinatorForWindow({ user: req.user || user, access, win: w })) return true;
            }
            return Boolean(
              userIdCandidates.length && (
                (w.coordinatorId && userIdCandidates.includes(String(w.coordinatorId))) ||
                (Array.isArray(w.allowedUsers) && w.allowedUsers.some(id => userIdCandidates.includes(String(id))))
              )
            );
          };
          let windowAdmitted = false;

          const isSudoUser = Boolean(
            req.user?.isSudoAdmin ||
            access?.isSudoAdmin ||
            access?.flags?.isSudo ||
            isSudoAdmin(req.user) ||
            isSudo(req)
          );

          const isSudoOrSuperAdmin = Boolean(
            isSudoUser ||
            req.user?.isSuperAdmin ||
            access?.isSuperAdmin ||
            access?.flags?.isSuper ||
            isSuperAdmin(req.user)
          );

          // Sudo admin (and Super Admin on stop/cancel/active) allowed through on maintenance management routes
          const isSudoMaintenanceRoute = (isSudoUser && (
            (/\/maintenance-windows\/[^/]+\/(?:end-early|cancel|reschedule|active)(?:\/|$)/.test(reqPath)) ||
            reqPath.endsWith('/maintenance-windows/active')
          )) || (isSudoOrSuperAdmin && (
            (/\/maintenance-windows\/[^/]+\/(?:end-early|cancel)(?:\/|$)/.test(reqPath)) ||
            reqPath.endsWith('/maintenance-windows/active')
          ));

          // Force-edit routes: match pathname only (M9: ignore query string)
          const isForceEditRoute = /\/(?:force-edit|force-edit-slot|force-edit-resolve)(?:\/|$)/.test(reqPath);
          if (isForceEditRoute) {
            const windowId = req.params?.id || req.params?.windowId || (reqPath.match(/maintenance-windows\/([^/]+)/) || [])[1];
            const targetWindow = activeWindows.find(w => w.trackId === windowId || String(w._id) === String(windowId)) ||
                                 activeWindows.find(w => w.hasOpenErrors) ||
                                 activeWindows[0];

            if (targetWindow && targetWindow.hasOpenErrors) {
              const isBookingCoord = Boolean(userIdStr && String(targetWindow.coordinatorId) === userIdStr);
              if (isBookingCoord) {
                // Admitted to force-edit; still run portal, system maintenance, and restore-lock checks below (M9)
                windowAdmitted = true;
              } else {
                // Programme department coordinator for any class in the window
                const teacherDoc = req.user?.role === 'teacher' ? req.user : (user?.role === 'teacher' ? user : null);
                const teacherDeptId = String(teacherDoc?.departmentId || teacherDoc?.deptId || user?.departmentId || user?.deptId || '');
                const isTeacherCoord = Boolean(
                  req.user?.accessRole === 'coordinator' ||
                  req.user?.rawPageRights?.accessRole === 'coordinator' ||
                  req.user?.pageRights?.accessRole === 'coordinator' ||
                  user?.pageRights?.accessRole === 'coordinator' ||
                  req.user?.role === 'coordinator' ||
                  user?.role === 'coordinator' ||
                  teacherDoc?.pageRights?.accessRole === 'coordinator' ||
                  teacherDoc?.role === 'coordinator' ||
                  req.user?.isTimeTableCoordinator === true
                );

                if (teacherDeptId && isTeacherCoord) {
                  let winDeptIds = new Set();
                  if (targetWindow.departmentId) winDeptIds.add(String(targetWindow.departmentId));
                  if (Array.isArray(targetWindow.classIds) && targetWindow.classIds.length > 0) {
                    try {
                      const winClasses = await M.Class.find({ _id: { $in: targetWindow.classIds } }).select('deptId').lean();
                      (winClasses || []).forEach(c => { if (c.deptId) winDeptIds.add(String(c.deptId)); });
                    } catch (_) {}
                  }
                  if (winDeptIds.has(teacherDeptId)) {
                    // Admitted to force-edit; still run portal, system maintenance, and restore-lock checks below (M9)
                    windowAdmitted = true;
                  }
                }
              }

              if (!windowAdmitted) {
                return res.status(503).json({
                  error: 'Only the coordinator of the class\'s programme department can access force-edit during maintenance (Rule PUB-21).',
                  maintenance: true,
                  windowTrackId: targetWindow.trackId
                });
              }
            }
          }

          // PUB-21: 08:15 Reopening Rule on Effective Date
          // If any active window is past its 08:15 cutoff on its effective date:
          // The general app reopens for everyone; only timetable routes for the pushed classes of that window remain closed.
          const past0815Windows = activeWindows.filter(w => maintenanceWindowService.isAfter0815Cutoff(w));
          if (!windowAdmitted && past0815Windows.length > 0) {
            const blockedPushedClassIds = new Set();
            past0815Windows.forEach(w => (w.classIds || []).forEach(cid => blockedPushedClassIds.add(String(cid))));

            const isTimetableRoute = reqPath.includes('/timetable');
            const targetClassId = req.params?.classId || req.query?.classId || req.body?.classId;
            if (isTimetableRoute && targetClassId && blockedPushedClassIds.has(String(targetClassId))) {
              return res.status(503).json({
                error: 'Timetable for this class is temporarily unavailable pending error resolution (Rule PUB-21). Class operates on previous timetable.',
                classBlocked: true,
                windowTrackId: past0815Windows[0].trackId
              });
            }

            const unexpiredWindows = activeWindows.filter(w => !maintenanceWindowService.isAfter0815Cutoff(w));
            if (unexpiredWindows.length === 0) {
              // Past 08:15 reopens timetable maintenance, NOT system maintenance/portal disabled/restore lock (M9)
              windowAdmitted = true;
            }
          }

          // Rule a): If either window is still in its live run, the whole app must stay closed
          // (except for that window's coordinator or sudo on window management routes)
          const liveRunWindow = !windowAdmitted && activeWindows.find(w => !w.runFinishedAt && !w.hasOpenErrors && !maintenanceWindowService.isAfter0815Cutoff(w));
          if (liveRunWindow) {
            const isCoordForLive = matchesCoordWindow(liveRunWindow);
            if (!isCoordForLive && !isSudoMaintenanceRoute) {
              return res.status(503).json({
                error: 'System is undergoing scheduled timetable maintenance.',
                maintenance: true,
                message: 'Timetable push deployment is in progress. System will reopen shortly.',
                windowTrackId: liveRunWindow.trackId,
                endTime: liveRunWindow.endTime,
                startedAt: liveRunWindow.startTime,
                runFinishedAt: null
              });
            }
          }

          // Rule b): If neither is in its live run, but either has open errors (before 08:15):
          // Admit the window's coordinator and Sudo/Super Admin so they can fix errors or stop maintenance.
          const errorWindows = !windowAdmitted ? activeWindows.filter(w => w.hasOpenErrors && !maintenanceWindowService.isAfter0815Cutoff(w)) : [];
          if (!windowAdmitted && errorWindows.length > 0 && !isSudoMaintenanceRoute) {
            const isCoordForError = errorWindows.some(w => matchesCoordWindow(w));
            if (!isCoordForError && !isSudoOrSuperAdmin) {
              return res.status(503).json({
                error: 'System is undergoing scheduled timetable maintenance.',
                maintenance: true,
                message: 'Timetable push encountered errors during go-live. System remains in maintenance mode pending resolution (Rule PUB-21).',
                windowTrackId: errorWindows[0].trackId,
                endTime: errorWindows[0].endTime,
                startedAt: errorWindows[0].startTime,
                hasOpenErrors: true
              });
            }
          }

          // Rule d): Completed / run finished without open errors, holding until endTime (PUB-24)
          // Before endTime: only coordinator, sudo admin and super admin get in.
          if (!windowAdmitted && !liveRunWindow && errorWindows.length === 0 && past0815Windows.length === 0) {
            const isAnyCoordinator = activeWindows.some(w => matchesCoordWindow(w));
            if (!isAnyCoordinator && !isSudoOrSuperAdmin) {
              return res.status(503).json({
                error: 'System is undergoing scheduled timetable maintenance.',
                maintenance: true,
                message: 'Timetable push deployment is in progress. System will reopen shortly.',
                windowTrackId: activeWindows[0].trackId,
                endTime: activeWindows[0].endTime,
                startedAt: activeWindows[0].startTime,
                runFinishedAt: activeWindows[0].runFinishedAt || null
              });
            }
          }
        }
      } catch (err) {
        console.warn('[authMiddleware] Maintenance window check failed:', err.message);
        return res.status(503).json({
          error: 'Database connection temporarily interrupted while checking maintenance window status.',
          dbOffline: true
        });
      }
    }

    // Check system maintenance and portal access permissions
    if (!isLogout) {
      const settings = await getSettings(['pages', 'maintenance']);
      const pages = settings.pages || {};
      const maint = settings.maintenance || {};
      const rtMaint = await systemMaintenanceService.getMaintenanceRuntimeState().catch(() => null);
      const isSpecialMaint = systemMaintenanceService.isUserSpecialAccess(req.user, access, rtMaint);
      if (isSpecialMaint) {
        if (!access.flags) access.flags = {};
        if (!access.exempt) access.exempt = {};
        access.flags.isSpecialMaintenance = Boolean(!access.flags.isSudo);
        access.exempt.maintenance = true;
      }

      const maintBlocked = await enforceSystemMaintenanceGate({
        req,
        res,
        user: req.user,
        access,
        maint
      });
      if (maintBlocked) return;

      if (!access.exempt?.maintenance) {
        // Verify student portal access permissions
        if (decoded.role === 'student') {
          const pageStudents = pages.pageStudents !== undefined ? pages.pageStudents : 'enabled';
          if (pageStudents === 'disabled' || pageStudents === 'hidden' || pageStudents === false) {
            return res.status(403).json({
              error: 'Students Login are paused temporary.',
              code: 'STUDENTS_LOGIN_PAUSED',
              portalDisabled: true,
              portal: 'student'
            });
          }
        }

        // Verify teacher portal access permissions: anyone holding admin grants is exempt
        const hasAdminGrants = access.isAdmin || access.flags?.isSudo || access.flags?.isSuper || access.flags?.isSub;
        if (decoded.role === 'teacher' && !hasAdminGrants) {
          const pageTeachers = pages.pageTeachers !== undefined ? pages.pageTeachers : 'enabled';
          if (pageTeachers === 'disabled' || pageTeachers === 'hidden' || pageTeachers === false) {
            return res.status(403).json({
              error: 'Teacher Portal is currently disabled by administrator.',
              portalDisabled: true,
              portal: 'teacher'
            });
          }
        }
      }
    }

    // Session activity and sliding expiry updated above

    // Backup restore in progress with "pause sign-ins and edits": non-Sudo writes get 503
    if (require('./maintenance').blockWritesDuringRestore(req, res)) return;

    // M7: Enforce per-authenticated-user write rate limit once req.user is populated
    return writeRateLimiter(req, res, next);

  } catch (err) {
    if (err.name === 'MongoServerSelectionError' || err.name === 'MongoNetworkError' || err.name === 'MongooseError' || err.message?.includes('ENOTFOUND') || err.message?.includes('ECONNREFUSED') || err.message?.includes('ECONNRESET')) {
      console.warn('[Muster Auth DB Offline/Transient]:', err.message);
      return res.status(503).json({ error: 'Database connection temporarily interrupted. Please retry in a moment.', dbOffline: true });
    }
    if (err.name !== 'TokenExpiredError' && err.name !== 'JsonWebTokenError') {
      console.error('[Muster Auth Error]:', err);
    }
    return res.status(401).json({ error: 'Invalid token', expired: err.name === 'TokenExpiredError' });
  }
}

function adminOnly(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  if (hasInstitutionReach(req.user)) return next();
  return res.status(403).json({ error: 'Admin access required' });
}

async function logsAdminOnly(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  if (isSudo(req) || isSudoAdmin(req.user)) return next();

  if (isAdminUser(req.user)) {
    const secSettings = await getSetting('security');
    if (secSettings?.allowSubAdminLogs === true) {
      return next();
    }
  }
  return res.status(403).json({ error: 'Access denied. Logs are strictly restricted to system administrators.' });
}

function requireRole(...roles) {
  return function (req, res, next) {
    if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
    if (roles.includes(req.user.role)) return next();
    if (roles.includes('admin') && isAdminUser(req.user)) return next();
    if (roles.includes('sudo') && (isSudo(req) || isSudoAdmin(req.user) || Boolean(req.access?.flags?.isSudo))) return next();
    if (roles.includes('principal') && (isPrincipalUser(req.user) || Boolean(req.access?.flags?.isPrincipal) || isSudo(req))) return next();
    if (roles.includes('hod') && (isHodUser(req.user) || Boolean(req.access?.flags?.isHod) || req.user.isHod)) return next();
    if (roles.includes('super_admin') || roles.includes('superAdmin')) {
      if (isSuperAdmin(req.user) || isSudo(req) || Boolean(req.access?.flags?.isSuper)) return next();
    }
    return res.status(403).json({ error: `Access denied. Required role: ${roles.join(' or ')}` });
  };
}

const { requirePage, scopeFilter, assertInScope } = require('./pageAccess');

module.exports = {
  authMiddleware,
  adminOnly,
  logsAdminOnly,
  requireRole,
  getRoleModel,
  getSessionLocation,
  isSudo,
  requirePage,
  scopeFilter,
  assertInScope,
  invalidateUserStatusCache,
  isShadowStatusAdminBlocked,
  computeSessionPolicy
};

