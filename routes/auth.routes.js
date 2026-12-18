const express = require('express');
const mongoose = require('mongoose');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const bcrypt = require('@node-rs/bcrypt');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const cfg = require('../config');
const M = require('../models');
const { authMiddleware, getRoleModel, isShadowStatusAdminBlocked, computeSessionPolicy, invalidateUserStatusCache } = require('../middleware/auth');
const { verifyBoardApiKey } = require('../utils/boardKey');
const { validate } = require('../middleware/validate');
const S = require('../validation/auth.schema');
const { logAction, parseUserAgent, normalizeIp, sanitizeLogField } = require('../utils/logAction');
const { authLimiter, loginLimiter, loginUsernameLimiter } = require('../utils/rateLimiters');
const { validatePassword } = require('../utils/passwordValidator');
const { setPassword, createPwChangeToken, verifyPwChangeToken, consumePwChangeToken } = require('../utils/passwordService');
const { sendGenericMail } = require('../utils/mailer');

const { reverseGeocode } = require('../utils/reverseGeocode');
const { getSettings, getSettingsVersion } = require('../utils/settingsCache');
const { hasSpecial, isAdminUser, resolveAccess } = require('../utils/access');
const { resolvePreferredLandingFile } = require('../utils/staffPages');
const { buildPagesDictionary } = require('../config/pageRegistry');
const ttAccess = require('../services/ttAccess');
const { getAuthMaintenanceSnapshot, evaluateAuthMaintenanceBlock } = require('../middleware/maintenance');
const systemMaintenanceService = require('../services/systemMaintenance.service');

const LANDING_PAGE_SETTING_MAP = {
  'selector.html': 'pageSelector',
  'student.html': 'pageStudents',
  'teacher.html': 'pageTeachers',
  'controller.html': 'pageController',
  'rooms.html': 'pageRooms',
  'manage.html': 'pageManage',
  'bulk.html': 'pageBulk',
  'timetable.html': 'pageTimeTable',
  'hostel.html': 'pageHostel',
  'export.html': 'pageExport',
  'control.html': 'pageControl',
  'logs.html': 'pageLogs'
};

function isPageStateHidden(pages, key) {
  if (!pages || !key) return false;
  const val = pages[key];
  return val === false || String(val || '').toLowerCase() === 'hidden';
}

function resolveSafeLanding({ isAnyAdmin, isBootstrapPending, isDev, access, pages, userRole, userDoc }) {
  if (!isDev && isBootstrapPending) return 'index.html';
  if (userRole !== 'student' && userDoc && userDoc.preferences && userDoc.preferences.defaultLandingPage) {
    const preferred = resolvePreferredLandingFile(userDoc.preferences.defaultLandingPage, userDoc, access, pages);
    if (preferred) return preferred;
  }
  const selectorHidden = isPageStateHidden(pages, 'pageSelector');
  if (isAnyAdmin && !selectorHidden) return 'selector.html';
  const accessLanding = access && access.landing ? String(access.landing) : '';
  const accessKey = LANDING_PAGE_SETTING_MAP[accessLanding];
  if (accessLanding && accessLanding !== 'selector.html' && !isPageStateHidden(pages, accessKey)) {
    return accessLanding;
  }
  if (isAnyAdmin) return 'admin.html';
  if (userRole === 'student') {
    return isPageStateHidden(pages, 'pageStudents') ? 'index.html' : 'student.html';
  }
  if (!isPageStateHidden(pages, 'pageTeachers')) return 'teacher.html';
  return 'index.html';
}

// ── Unified Sign-In services ──
const { resolveIdentity } = require('../utils/userResolver');
const { checkBlock, recordFailedAttempt, clearBlocksForUser } = require('../utils/securityBlockService');

// ── Short-lived in-memory verified credentials cache (accelerates two-step login) ──
const verifiedCredentialsCache = new Map();
function isCredVerified(key) {
  const expiresAt = verifiedCredentialsCache.get(key);
  if (!expiresAt) return false;
  if (Date.now() > expiresAt) {
    verifiedCredentialsCache.delete(key);
    return false;
  }
  return true;
}
function setCredVerified(key) {
  if (verifiedCredentialsCache.size > 500) {
    const oldestKey = verifiedCredentialsCache.keys().next().value;
    verifiedCredentialsCache.delete(oldestKey);
  }
  verifiedCredentialsCache.set(key, Date.now() + 60000); // valid window
}

function getClientDetails(req) {
  const headers = req.headers || {};
  const rawIp = req.ip || req.socket?.remoteAddress || '127.0.0.1';
  const ip = normalizeIp(rawIp);
  const userAgent = headers['user-agent'] || '';
  const { deviceType, browser, os } = parseUserAgent(userAgent);
  return { ip, userAgent, deviceType, browser, os };
}

const isDev = cfg.NODE_ENV === 'development' || process.env.NODE_ENV === 'development';


function createServerTimer() {
  const start = process.hrtime.bigint();
  const marks = [];

  return {
    mark(name, desc, durMs) {
      marks.push({ name, desc, dur: durMs });
    },
    setHeaders(res, isDebugMode) {
      if (!isDebugMode || res.headersSent) return;
      const totalDur = Number(process.hrtime.bigint() - start) / 1e6;
      const allMarks = [...marks, { name: 'total', desc: 'Total Server Time', dur: totalDur }];
      const val = allMarks
        .map(m => `${m.name};dur=${m.dur.toFixed(1)}${m.desc ? `;desc="${m.desc}"` : ''}`)
        .join(', ');
      res.setHeader('Server-Timing', val);
    }
  };
}

// ══════════════════════════════════════════════════════
//  UNIFIED LOGIN ENDPOINT
// ══════════════════════════════════════════════════════

// Timing pad dummy hash created once at boot
const DUMMY_HASH = bcrypt.hashSync('eams_dummy_password_timing_pad_2026', cfg.BCRYPT_ROUNDS || 10);

/**
 * Validates login location coordinates, freshness, and accuracy against system security settings.
 * Rules:
 * - In development mode (NODE_ENV === 'development'), location is optional, accuracy restriction
 *   is removed completely, and stale location checks are bypassed.
 * - In production, behavior is driven by settings.security:
 *   * security.loginLocationRequired (default true, can be toggled off)
 *   * security.loginLocationAccuracyCheck (default true, can be toggled off)
 *   * security.loginLocationMaxAccuracyM (default 2000m, 0 disables limit)
 *   * security.loginLocationMaxAgeSec (default 300s)
 * @param {object} location - { latitude, longitude, accuracy, ageMs }
 * @param {object} security - security settings map
 * @param {object} options - { required: boolean }
 * @returns {{ ok: boolean, code?: string, reason?: string, value?: object, skipped?: boolean }}
 */
function validateLocation(location, security = {}, options = { required: true }) {
  const isDevMode = cfg.NODE_ENV === 'development' || process.env.NODE_ENV === 'development';
  const isLocEnforced = !isDevMode && security.loginLocationRequired !== false && options.required !== false;

  if (!location || (location.latitude === undefined && location.longitude === undefined)) {
    if (!isLocEnforced) {
      return { ok: true, value: null, skipped: true };
    }
    return {
      ok: false,
      code: 'LOCATION_REQUIRED',
      reason: 'Location coordinates are required to sign in'
    };
  }

  const lat = Number(location.latitude);
  const lng = Number(location.longitude);
  const acc = location.accuracy !== undefined && location.accuracy !== null ? Number(location.accuracy) : null;
  const age = location.ageMs !== undefined && location.ageMs !== null ? Number(location.ageMs) : null;

  // Validate finite and ranges
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    if (!isLocEnforced) {
      return { ok: true, value: null, skipped: true };
    }
    return {
      ok: false,
      code: 'LOCATION_INVALID',
      reason: 'Invalid coordinates provided'
    };
  }

  // Reject (0, 0)
  if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) {
    if (!isLocEnforced) {
      return { ok: true, value: null, skipped: true };
    }
    return {
      ok: false,
      code: 'LOCATION_INVALID',
      reason: 'Zero coordinates are invalid'
    };
  }

  // Freshness check: default max 300 seconds (5 min) - skipped in dev
  const maxAgeSec = security.loginLocationMaxAgeSec !== undefined ? Number(security.loginLocationMaxAgeSec) : 300;
  if (!isDevMode && maxAgeSec > 0 && age !== null && Number.isFinite(age)) {
    if (age < 0 || age > maxAgeSec * 1000) {
      return {
        ok: false,
        code: 'LOCATION_INVALID',
        reason: 'Location fix is stale. Please refresh your location.'
      };
    }
  }

  // Accuracy check: default max 2000 meters - REMOVED / BYPASSED IN DEV
  // Also configurable via security.loginLocationAccuracyCheck and security.loginLocationMaxAccuracyM
  const checkAccuracy = !isDevMode && security.loginLocationAccuracyCheck !== false;
  const maxAccuracyM = security.loginLocationMaxAccuracyM !== undefined ? Number(security.loginLocationMaxAccuracyM) : 2000;
  if (checkAccuracy && maxAccuracyM > 0 && acc !== null && Number.isFinite(acc)) {
    if (acc < 0 || acc > maxAccuracyM) {
      return {
        ok: false,
        code: 'LOCATION_INVALID',
        reason: `Location accuracy (${Math.round(acc)}m) exceeds allowed limit (${maxAccuracyM}m)`
      };
    }
  }

  return {
    ok: true,
    value: {
      latitude: lat,
      longitude: lng,
      accuracy: acc !== null ? acc : undefined,
      ageMs: age !== null ? age : undefined
    }
  };
}

/**
 * Shared helper to enforce 1-hour account lockout on location denial or prompt timeout
 */
async function lockForLocation(shadowUser, settingsMap, req, res, reason) {
  const lockoutMins = 60;
  const lockedUntil = new Date(Date.now() + lockoutMins * 60 * 1000);

  if (shadowUser.trackId) invalidateUserStatusCache(shadowUser.trackId);
  await Promise.all([
    M.User.updateOne({ _id: shadowUser._id }, { $set: { status: 'locked', lockedUntil, failedLogins: 1 } }),
    M.LoginHistory.updateOne(
      { trackId: shadowUser.trackId },
      { $set: { lockedUntil, username: shadowUser.username, role: shadowUser.role, failedLogins: 1 } },
      { upsert: true }
    ),
    logAction(
      shadowUser.trackId || shadowUser._id,
      shadowUser.username,
      shadowUser.role || 'user',
      'Location Access Denied / Timed Out (Account Locked)',
      `User failed to grant location access (${reason || 'Permission denied or timed out'}). Account locked for 1 hour.`,
      'security',
      'error',
      req.ip,
      '',
      { module: 'system', subType: 'security-lock', trackId: shadowUser.trackId }
    )
  ]);

  return res.status(423).json({
    error: 'Account locked for 1 hour due to denied location permission or timeout.',
    code: 'LOCATION_LOCKED',
    locationLocked: true,
    lockedUntil
  });
}

const runQueryWithTimeout = (q, ms = 2000) => (q && typeof q.maxTimeMS === 'function' ? q.maxTimeMS(ms) : q);

// Fast pre-auth maintenance check (runs before geolocation/deviceProof/bcrypt on Sign In click)
router.post('/maintenance-check', validate(S['POST /maintenance-check']), loginLimiter, async (req, res) => {
  try {
    const restoreLock = require('../services/restoreLock');
    if (restoreLock.isActive()) {
      return res.status(503).json({
        ok: false,
        blocked: true,
        error: restoreLock.MESSAGE,
        code: 'MAINTENANCE',
        maintenance: true,
        restoring: true
      });
    }

    const snapshot = await getAuthMaintenanceSnapshot();
    if (!snapshot.hasAnyMaintenance) {
      return res.json({ ok: true, maintenance: false, blocked: false });
    }

    const rawIdentifier = (req.body.identifier || req.body.username || '').toLowerCase().trim();
    const identifier = sanitizeLogField(rawIdentifier, 100);
    if (!identifier) {
      return res.json({ ok: true, maintenance: true, blocked: false });
    }

    const [shadowUser, teacherDoc] = await Promise.all([
      runQueryWithTimeout(
        M.User.findOne({ username: identifier }, null, { sanitizeFilter: true })
          .select('username role trackId status')
          .lean(),
        2000
      ),
      runQueryWithTimeout(
        M.Teacher.findOne({ username: identifier }, null, { sanitizeFilter: true })
          .select('username role trackId departmentId deptId isTimeTableCoordinator specials pageRights adminFlag isAdmin isSudoAdmin isSuperAdmin isSubAdmin isHod isPrincipal')
          .lean(),
        2000
      )
    ]);

    if (!shadowUser || String(shadowUser.status || '').toLowerCase() !== 'active') {
      return res.json({ ok: true, maintenance: true, blocked: false });
    }

    const role = shadowUser.role;
    let userDoc = null;
    if (role === 'teacher' || role === 'admin' || role === 'sudo') {
      userDoc = teacherDoc;
    } else if (role === 'student') {
      userDoc = shadowUser.trackId
        ? { _id: shadowUser._id, username: shadowUser.username, role: 'student', trackId: shadowUser.trackId }
        : await runQueryWithTimeout(
            M.Student.findOne({ username: identifier }, null, { sanitizeFilter: true })
              .select('username trackId')
              .lean(),
            2000
          );
    }

    if (!userDoc) {
      return res.json({ ok: true, maintenance: true, blocked: false });
    }

    const access = resolveAccess(role, userDoc, { env: cfg.NODE_ENV, now: new Date() });
    const checkUser = {
      ...userDoc,
      _id: userDoc._id || shadowUser._id,
      role,
      trackId: userDoc.trackId || shadowUser.trackId
    };
    const gate = evaluateAuthMaintenanceBlock({ user: checkUser, access, snapshot });
    if (gate.blocked) {
      if (gate.retryAfter) res.set('Retry-After', String(gate.retryAfter));
      return res.status(gate.status || 503).json({ ...gate.body, blocked: true });
    }

    return res.json({ ok: true, maintenance: true, blocked: false });
  } catch (err) {
    return res.json({ ok: true, maintenance: false, blocked: false });
  }
});

// Unified authenticate: resolve identity, verify credentials, create session (S6.3: protected by IP and per-username limiters)
router.post('/login', validate(S['POST /login']), loginLimiter, loginUsernameLimiter, async (req, res) => {
  // Backup restore in progress with "pause sign-ins and edits": no new sign-ins until it finishes
  const restoreLock = require('../services/restoreLock');
  if (restoreLock.isActive()) {
    return res.status(503).json({ error: restoreLock.MESSAGE, maintenance: true, restoring: true });
  }
  const timer = createServerTimer();
  let isDebug = false;
  const origJson = res.json.bind(res);
  res.json = (data) => {
    timer.setHeaders(res, isDebug);
    return origJson(data);
  };

  try {
    // ── Accept both unified format and legacy format ──
    const rawIdentifier = (req.body.identifier || req.body.username || '').toLowerCase().trim();
    const identifier = sanitizeLogField(rawIdentifier, 100);
    const password = req.body.password || '';
    const legacyRole = sanitizeLogField(req.body.role || '', 50);

    // Client device context (new unified format)
    const clientDevice = (req.body.device && typeof req.body.device === 'object') ? req.body.device : {};
    const clientLocation = req.body.location || null;
    const locationError = req.body.locationError || null;
    const deviceProof = req.body.deviceProof || null;
    // Pre-initialize coords and initialLocationAddress to avoid temporal dead zone in early-exit logs
    let coords = (clientLocation && typeof clientLocation === 'object' && clientLocation.latitude !== undefined && clientLocation.longitude !== undefined)
      ? clientLocation
      : null;
    let hasCoords = !!coords;
    let initialLocationAddress = hasCoords ? `${Number(coords.latitude).toFixed(4)}, ${Number(coords.longitude).toFixed(4)}` : '';

    if (!identifier || !password)
      return res.status(400).json({ error: 'Username and password are required', code: 'BAD_REQUEST' });

    // ── Determine / normalize IP & device details ──
    const clientDetails = getClientDetails(req);
    const rawDeviceInstallId = clientDevice.installId || clientDevice.deviceInstallId || '';
    const rawDeviceId = clientDevice.deviceId || rawDeviceInstallId || '';
    const rawDeviceName = clientDevice.deviceName || '';

    const deviceInstallId = sanitizeLogField(rawDeviceInstallId, 100);
    const deviceId = sanitizeLogField(rawDeviceId, 100);
    const deviceName = sanitizeLogField(rawDeviceName, 100) || `${clientDetails.browser} on ${clientDetails.os}`;

    clientDevice.deviceId = deviceId;
    clientDevice.installId = deviceInstallId;
    clientDevice.deviceInstallId = deviceInstallId;
    clientDevice.deviceName = deviceName;
    if (clientDevice.deviceType) clientDevice.deviceType = sanitizeLogField(clientDevice.deviceType, 50);

    // ═══════════════════════════════════════════
    //  SMART BOARD HARDWARE PATH
    // ═══════════════════════════════════════════
    if (identifier.startsWith('sb-') || identifier.startsWith('tr-')) {
      const bQuery = M.SmartBoard.findOne({
        deviceId: req.body.identifier?.trim().toUpperCase() || req.body.username?.trim().toUpperCase() || identifier.toUpperCase(),
      }, null, { sanitizeFilter: true });
      if (bQuery && typeof bQuery.select === 'function') bQuery.select('+boardApiKey +boardApiKeyHash');
      const boardDoc = await bQuery.lean().maxTimeMS(4000);

      // Only authenticate as board if record exists and API key matches;
      // otherwise fall through to human identity path so accounts starting with tr- or sb- can log in (Checklist B6)
      if (boardDoc && verifyBoardApiKey(boardDoc, password)) {

      const settingsMap = await getSettings(['models']);
      if (settingsMap?.models?.modelSmartBoards === false) {
        return res.status(403).json({ error: 'Smart Board feature is currently disabled by administrator.' });
      }

      if (boardDoc.status !== 'Active') {
        return res.status(403).json({ error: `Smart Board is currently ${boardDoc.status}. Contact administrator.` });
      }

      const now = new Date();
      const boardSessionId = crypto.randomBytes(16).toString('hex');

      const boardSessionToken = jwt.sign(
        {
          role: 'board',
          identityType: 'board',
          boardId: boardDoc._id,
          deviceId: boardDoc.deviceId,
          boardName: boardDoc.boardName,
          roomId: boardDoc.roomId,
          aud: 'board'
        },
        cfg.BOARD_JWT_SECRET,
        { expiresIn: '24h' }
      );

      const boardDbStart = process.hrtime.bigint();
      await Promise.all([
        M.SmartBoard.updateOne(
          { _id: boardDoc._id },
          {
            $set: {
              connectionStatus: 'Connected',
              networkStatus: 'online',
              currentIp: clientDetails.ip,
              lastConnectedAt: now,
              lastSeenAt: now,
              lastHeartbeatAt: now,
            }
          }
        ),
        M.LoginHistory.updateOne(
          { username: boardDoc.deviceId.toLowerCase() },
          {
            $inc: { totalLogins: 1 },
            $set: {
              role: 'board',
              identityType: 'board',
              boardId: String(boardDoc._id),
              lastLogin: now,
              failedLogins: 0,
              lockedUntil: null,
            },
            $setOnInsert: { firstLogin: now, trackId: String(boardDoc._id) },
            $push: {
              history: {
                $each: [{
                  sessionId: boardSessionId,
                  time: now,
                  current: 'Logged In',
                  ip: clientDetails.ip,
                  userAgent: clientDetails.userAgent,
                  loginTime: now,
                  deviceType: clientDevice.deviceType || 'Desktop',
                  browser: clientDetails.browser,
                  os: clientDetails.os,
                  status: 'success',
                  deviceId,
                  deviceName: boardDoc.boardName || deviceName,
                  deviceInstallId,
                  deviceInfo: {
                    installId: deviceInstallId,
                    screen: clientDevice.screen || null,
                    platform: clientDevice.platform || clientDetails.os
                  },
                  identityType: 'board',
                  active: true,
                  createdAt: now,
                  lastActivity: now,
                }],
                $slice: -50,
              },
            },
          },
          { upsert: true }
        )
      ]);
      M.LoginSession.create({
        trackId: String(boardDoc._id),
        username: boardDoc.deviceId.toLowerCase(),
        sessionId: boardSessionId,
        role: 'board',
        identityType: 'board',
        sessionClass: 'board',
        deviceId,
        deviceName: boardDoc.boardName || deviceName,
        deviceInstallId,
        deviceInfo: {
          installId: deviceInstallId,
          screen: clientDevice.screen || null,
          platform: clientDevice.platform || clientDetails.os
        },
        ip: clientDetails.ip,
        ua: clientDetails.userAgent,
        userAgent: clientDetails.userAgent,
        createdAt: now,
        loginTime: now,
        lastActivity: now,
        expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
        active: true,
        authToken: crypto.createHash('sha256').update(boardSessionToken).digest('hex')
      }).catch(err => console.error('[board LoginSession create error]', err));
      timer.mark('db_write', 'Board State Write', Number(process.hrtime.bigint() - boardDbStart) / 1e6);

      setImmediate(() => {
        if (!isDev) clearBlocksForUser(boardDoc.deviceId.toLowerCase()).catch(() => {});
        logAction(
          'SYSTEM',
          boardDoc.boardName || boardDoc.deviceId,
          'board',
          'Smart Board Login',
          `Smart Board "${boardDoc.deviceId}" (${boardDoc.boardName || 'Board'}) authenticated via unified sign-in`,
          'security',
          'info',
          clientDetails.ip,
          boardSessionId,
          {
            module: 'system',
            subType: 'session',
            trackId: `TR-BOARD-${boardDoc.deviceId.toUpperCase()}`,
            deviceId: boardDoc.deviceId,
            deviceName: boardDoc.boardName || boardDoc.deviceId,
            deviceType: 'smartboard'
          }
        ).catch(() => {});
      });

      return res.json({
        ok: true,
        identityType: 'board',
        role: 'board',
        redirectTo: 'board.html',
        redirectUrl: 'board.html',
        token: boardSessionToken,
        sessionId: boardSessionId,
        board: {
          id: boardDoc._id,
          deviceId: boardDoc.deviceId,
          boardName: boardDoc.boardName,
          roomId: boardDoc.roomId,
        },
      });
      }
    }

    // ═══════════════════════════════════════════
    //  HUMAN IDENTITY PATH (student/teacher/admin)
    // ═══════════════════════════════════════════

    // ── Parallel Batch 1: SecurityBlock, User, Roles, Password, Settings (S6.2: 1 Round Trip, no LoginHistory read) ──
    const initReadStart = process.hrtime.bigint();
    const [blockResult, shadowUser, teacherDoc, studentDoc, passwordDoc, settingsMap, maintSnapshot] = await Promise.all([
      isDev ? Promise.resolve({ blocked: false }) : checkBlock(identifier, deviceId, clientDetails.ip),
      M.User.findOne({ username: identifier }, null, { sanitizeFilter: true }).select('username role trackId status failedLogins lockedUntil bootstrapPending').lean().maxTimeMS(4000),
      M.Teacher.findOne({ username: identifier }, null, { sanitizeFilter: true }).select('+password active username firstName lastName fullName name department deptName employeeNo designation specials pageRights accessVersion trackId bootstrapPending mustChangePassword isDefaultPassword firstBootAt email +passwordChangedAt preferences').lean().maxTimeMS(4000),
      M.Student.findOne({ username: identifier }, null, { sanitizeFilter: true }).select('+password active fullName name department deptName registerNo rollNo trackId mustChangePassword email').lean().maxTimeMS(4000),
      M.Password ? M.Password.findOne({ username: identifier }, null, { sanitizeFilter: true }).lean().maxTimeMS(4000) : Promise.resolve(null),
      getSettings(['security', 'pages', 'advanced', 'maintenance', 'device']),
      getAuthMaintenanceSnapshot(),
    ]);
    timer.mark('db_read', 'DB Read Batch (1 Round Trip)', Number(process.hrtime.bigint() - initReadStart) / 1e6);
    isDebug = !!(settingsMap?.advanced?.debugMode);

    if (!isDev && blockResult.blocked) {
      return res.status(429).json({ error: blockResult.message, code: 'TOO_MANY_REQUESTS' });
    }

    const userDoc = shadowUser?.role === 'teacher' ? teacherDoc : shadowUser?.role === 'student' ? studentDoc : null;

    // Unknown user → spend identical bcrypt time, return identical 401
    if (!shadowUser || !userDoc) {
      const bcryptStart = process.hrtime.bigint();
      await bcrypt.compare(password, DUMMY_HASH);
      timer.mark('bcrypt', 'Password Compare (Timing Pad)', Number(process.hrtime.bigint() - bcryptStart) / 1e6);

      setImmediate(() => {
        if (!isDev) recordFailedAttempt(identifier, deviceId, clientDetails.ip).catch(() => {});
        logAction(
          null,
          identifier,
          legacyRole || 'unknown',
          'Login Failed',
          `Login failed: User "${identifier}" not found [Device: ${deviceName} (${deviceId || 'N/A'})]`,
          'security',
          'warning',
          clientDetails.ip,
          '',
          {
            module: 'system',
            subType: 'auth-fail',
            deviceId,
            deviceInstallId,
            deviceName,
            deviceInfo: clientDevice,
            location: coords ? { latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy, address: initialLocationAddress } : null
          }
        ).catch(() => {});
      });
      return res.status(401).json({ error: 'Invalid credentials', code: 'INVALID_CREDENTIALS' });
    }

    const role = shadowUser.role;
    const access = resolveAccess(role, userDoc, { env: cfg.NODE_ENV, now: new Date() });
    const security = settingsMap?.security || {};
    const pages = settingsMap?.pages || {};
    const advanced = settingsMap?.advanced || {};

    const maxAttempts = security.maxLoginAttempts || 3;
    const lockoutMins = security.lockoutDurationMins || 15;
    const lockedUntil = shadowUser.lockedUntil;

    const isAdminTarget = Boolean(
      access && (
        access.isAdmin ||
        access.isSudoAdmin ||
        access.isSuperAdmin ||
        access.isSubAdmin ||
        (access.flags && (access.flags.isSudo || access.flags.isSuper || access.flags.isSub))
      )
    );

    // Dev auto-unlock
    if (isDev && (shadowUser.status === 'locked' || (lockedUntil && new Date(lockedUntil) > new Date()))) {
      const prevLockStatus = shadowUser.status || 'locked';
      shadowUser.status = 'active';
      if (shadowUser.trackId) invalidateUserStatusCache(shadowUser.trackId);
      Promise.all([
        M.User.updateOne({ _id: shadowUser._id }, { $set: { status: 'active', failedLogins: 0, lockedUntil: null } }),
        M.LoginHistory.updateOne({ trackId: shadowUser.trackId }, { $set: { failedLogins: 0, lockedUntil: null } }),
        logAction(
          shadowUser.trackId || shadowUser._id,
          'System (Dev Login)',
          'system',
          'Account Unlocked',
          `Auto-unlocked account for user: ${shadowUser.username} · Auto-unlocked on dev login`,
          'security',
          'info',
          clientDetails.ip,
          '',
          {
            module: 'system',
            subType: 'auto-unlock',
            trackId: shadowUser.trackId,
            targetTrackId: shadowUser.trackId || '',
            targetUsername: shadowUser.username,
            targetName: userDoc?.fullName || shadowUser.username,
            targetRole: role,
            reason: 'Auto-unlocked on dev login',
            changes: { before: { status: prevLockStatus }, after: { status: 'active' } }
          }
        )
      ]).catch(() => {});
    }

    // Account lockout check (H4: manual admin lock without lockedUntil must NOT auto-unlock;
    // L6: spend identical bcrypt timing and return generic reply so lockout status does not enumerate usernames)
    if (!isDev && (shadowUser.status === 'locked' || (lockedUntil && new Date(lockedUntil) > new Date()))) {
      if (lockedUntil && new Date(lockedUntil) > new Date()) {
        await bcrypt.compare(password, DUMMY_HASH);
        return res.status(401).json({ error: 'Invalid credentials', code: 'INVALID_CREDENTIALS' });
      } else if (lockedUntil && new Date(lockedUntil) <= new Date()) {
        const prevLockStatus = shadowUser.status || 'locked';
        if (shadowUser.trackId) invalidateUserStatusCache(shadowUser.trackId);
        Promise.all([
          M.User.updateOne({ _id: shadowUser._id }, { $set: { status: 'active', failedLogins: 0, lockedUntil: null } }),
          M.LoginHistory.updateOne({ trackId: shadowUser.trackId }, { $set: { failedLogins: 0, lockedUntil: null } }),
          logAction(
            shadowUser.trackId || shadowUser._id,
            'System (Login Guard)',
            'system',
            'Account Unlocked',
            `Auto-unlocked account for user: ${shadowUser.username} · Lockout window expired`,
            'security',
            'info',
            clientDetails.ip,
            '',
            {
              module: 'system',
              subType: 'auto-unlock',
              trackId: shadowUser.trackId,
              targetTrackId: shadowUser.trackId || '',
              targetUsername: shadowUser.username,
              targetName: userDoc?.fullName || shadowUser.username,
              targetRole: role,
              reason: 'Lockout window expired (auto-unlocked)',
              changes: { before: { status: prevLockStatus }, after: { status: 'active' } }
            }
          )
        ]).catch(() => {});
        shadowUser.status = 'active';
      }
    }

    const loginShadowStatus = String(shadowUser.status || '').toLowerCase();
    if ((loginShadowStatus !== 'active' && loginShadowStatus !== 'restricted') || userDoc.active === false) {
      await bcrypt.compare(password, DUMMY_HASH);
      setImmediate(() => {
        logAction(
          shadowUser.trackId || shadowUser._id,
          shadowUser.username,
          role,
          'Login Failed',
          `Login failed: User "${shadowUser.username}" is ${userDoc.active === false ? 'deactivated' : shadowUser.status} [Device: ${deviceName} (${deviceId || 'N/A'})]`,
          'security',
          'warning',
          clientDetails.ip,
          '',
          {
            module: 'system',
            subType: 'auth-fail',
            trackId: shadowUser.trackId,
            deviceId,
            deviceInstallId,
            deviceName,
            deviceInfo: clientDevice,
            location: coords ? { latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy, address: initialLocationAddress } : null
          }
        ).catch(() => {});
      });
      return res.status(401).json({ error: 'Invalid credentials', code: 'INVALID_CREDENTIALS' });
    }

    // Maintenance & phase gates (system maintenance, scheduled phases, and timetable push windows)
    const loginUserObj = userDoc
      ? { ...userDoc, _id: userDoc._id || shadowUser?._id, role, trackId: userDoc.trackId || shadowUser?.trackId }
      : { _id: shadowUser?._id, role, trackId: shadowUser?.trackId };
    const loginMaintGate = evaluateAuthMaintenanceBlock({
      user: loginUserObj,
      access,
      snapshot: maintSnapshot
    });
    if (loginMaintGate.blocked) {
      if (loginMaintGate.retryAfter) res.set('Retry-After', String(loginMaintGate.retryAfter));
      return res.status(loginMaintGate.status || 503).json(loginMaintGate.body);
    }
    // ── Verify password (bcrypt) (B13: verify M.Password belongs to same trackId) ──
    const validPasswordDoc = (passwordDoc && passwordDoc.trackId && shadowUser.trackId && passwordDoc.trackId === shadowUser.trackId)
      ? passwordDoc
      : null;
    const passwordHash = validPasswordDoc?.hash || userDoc.password;

    let match = false;

    if (!match) {
      const credCacheKey = crypto.createHash('sha256').update(`${identifier}:${passwordHash}:${password}`).digest('hex');
      match = isCredVerified(credCacheKey);

      const bcryptStart = process.hrtime.bigint();
      if (!match && passwordHash) {
        match = await bcrypt.compare(password, passwordHash);
        if (match) {
          setCredVerified(credCacheKey);
        }
      }
      timer.mark('bcrypt', 'Password Compare', Number(process.hrtime.bigint() - bcryptStart) / 1e6);
    }

    if (!match) {
      // ── Device Registration Branch ──
      // If student enters their 12-char registration credential, claim ticket and enter registration mode
      if (role === 'student' && studentDoc) {
        const cleanCandidate = String(password || '').replace(/[\s-]/g, '').toUpperCase();
        const candidateHash = crypto.createHash('sha256').update(cleanCandidate).digest('hex');

        const activeTicket = await M.DeviceRegistrationTicket.findOne({
          studentId: studentDoc._id,
          stage: mongoose.trusted({ $in: ['ISSUED', 'CLAIMED', 'CODE_SHOWN'] }),
          expiresAt: mongoose.trusted({ $gt: new Date() })
        }, null, { sanitizeFilter: true });

        if (activeTicket) {
          if (activeTicket.attempts >= activeTicket.maxAttempts) {
            if (activeTicket.stage !== 'LOCKED') {
              activeTicket.stage = 'LOCKED';
              await activeTicket.save();
            }
            return res.status(401).json({
              error: 'Registration ticket locked due to too many failed attempts.',
              code: 'TICKET_LOCKED'
            });
          }

          const _tHashA = Buffer.from(String(activeTicket.credentialHash || ''), 'utf8');
          const _tHashB = Buffer.from(String(candidateHash || ''), 'utf8');
          if (_tHashA.length === _tHashB.length && crypto.timingSafeEqual(_tHashA, _tHashB)) {
            // Valid registration credential! Claim ticket
            activeTicket.stage = 'CLAIMED';
            activeTicket.claimedFrom = {
              ip: clientDetails.ip,
              installId: deviceInstallId,
              fingerprintHash: clientDevice.fingerprintHash || ''
            };
            await activeTicket.save();

            // Short-lived registration token (10m)
            const regToken = jwt.sign(
              {
                ticketId: activeTicket.ticketId,
                studentId: String(studentDoc._id),
                studentTrackId: studentDoc.trackId,
                deptId: studentDoc.deptId,
                classId: studentDoc.classId,
                type: 'device_registration'
              },
              cfg.JWT_SECRET,
              { expiresIn: '10m' }
            );

            setImmediate(() => {
              logAction(
                studentDoc.trackId,
                studentDoc.fullName || studentDoc.username,
                'student',
                'Registration Ticket Claimed',
                `Device registration ticket "${activeTicket.ticketId}" claimed from IP ${clientDetails.ip}`,
                'device',
                'info',
                clientDetails.ip,
                '',
                { module: 'device', subType: 'ticket-claimed', ticketId: activeTicket.ticketId }
              ).catch(() => {});
            });

            return res.json({
              ok: true,
              registration: true,
              regToken,
              ticketId: activeTicket.ticketId,
              student: {
                trackId: studentDoc.trackId,
                fullName: studentDoc.fullName,
                username: studentDoc.username,
                registerNo: studentDoc.registerNo
              }
            });
          } else {
            // Live ticket exists, but credential was wrong: count attempt against TICKET, not password lockout
            activeTicket.attempts = (activeTicket.attempts || 0) + 1;
            if (activeTicket.attempts >= activeTicket.maxAttempts) {
              activeTicket.stage = 'LOCKED';
            }
            await activeTicket.save();

            setImmediate(() => {
              logAction(
                studentDoc.trackId,
                studentDoc.fullName || studentDoc.username,
                'student',
                'Registration Ticket Attempt Failed',
                `Invalid credential attempt for ticket "${activeTicket.ticketId}" (${activeTicket.attempts}/${activeTicket.maxAttempts})`,
                'device',
                'warning',
                clientDetails.ip,
                '',
                { module: 'device', subType: 'ticket-attempt-failed', ticketId: activeTicket.ticketId }
              ).catch(() => {});
            });

            return res.status(401).json({
              error: 'Invalid credentials or registration code',
              code: 'INVALID_CREDENTIALS',
              attemptsRemaining: Math.max(0, activeTicket.maxAttempts - activeTicket.attempts)
            });
          }
        }
      }

      let currentFailed = 1;
      if (!isDev) {
        const updatedUser = await M.User.findOneAndUpdate(
          { _id: shadowUser._id },
          { $inc: { failedLogins: 1 } },
          { returnDocument: 'after', projection: { failedLogins: 1, lockedUntil: 1 } }
        );
        currentFailed = updatedUser ? updatedUser.failedLogins : 1;
      }

      if (!isDev && !isAdminTarget && currentFailed >= maxAttempts) {
        const lockDuration = new Date(Date.now() + lockoutMins * 60 * 1000);
        await M.User.updateOne({ _id: shadowUser._id }, { $set: { status: 'locked', lockedUntil: lockDuration } });

        setImmediate(() => {
          M.LoginHistory.updateOne(
            { trackId: shadowUser.trackId },
            { $set: { failedLogins: currentFailed, lockedUntil: lockDuration, username: shadowUser.username, role } },
            { upsert: true }
          ).catch(() => {});
          recordFailedAttempt(identifier, deviceId, clientDetails.ip).catch(() => {});
          logAction(
            shadowUser.trackId || shadowUser._id,
            shadowUser.username,
            role,
            'Login Failed (Locked)',
            `Login failed: Account locked due to ${currentFailed} failed attempts [Device: ${deviceName} (${deviceId || 'N/A'})]`,
            'security',
            'warning',
            clientDetails.ip,
            '',
            {
              module: 'system',
              subType: 'auth-fail',
              trackId: shadowUser.trackId,
              deviceId,
              deviceInstallId,
              deviceName,
              deviceInfo: clientDevice,
              location: coords ? { latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy, address: initialLocationAddress } : null
            }
          ).catch(() => {});
        });

        // L6: Return generic reply so lockout timing/messages do not reveal valid usernames
        return res.status(401).json({
          error: 'Invalid credentials',
          code: 'INVALID_CREDENTIALS'
        });
      }

      setImmediate(() => {
        M.LoginHistory.updateOne(
          { trackId: shadowUser.trackId },
          { $inc: { failedLogins: 1 }, $set: { role, lastFailedAt: new Date(), username: shadowUser.username } },
          { upsert: true }
        ).catch(() => {});
        if (!isDev) recordFailedAttempt(identifier, deviceId, clientDetails.ip).catch(() => {});
        logAction(
          shadowUser.trackId || shadowUser._id,
          shadowUser.username,
          role,
          'Login Failed',
          `Login failed: Incorrect password attempt [Device: ${deviceName} (${deviceId || 'N/A'})]`,
          'security',
          'warning',
          clientDetails.ip,
          '',
          {
            module: 'system',
            subType: 'auth-fail',
            trackId: shadowUser.trackId,
            deviceId,
            deviceInstallId,
            deviceName,
            deviceInfo: clientDevice,
            location: coords ? { latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy, address: initialLocationAddress } : null
          }
        ).catch(() => {});
      });

      return res.status(401).json({
        error: 'Invalid credentials',
        code: 'INVALID_CREDENTIALS'
      });
    }

    if (loginShadowStatus === 'restricted') {
      setImmediate(() => {
        logAction(
          shadowUser.trackId || shadowUser._id,
          shadowUser.username,
          role,
          'Login Blocked (Restricted)',
          `Login blocked: User "${shadowUser.username}" is restricted [Device: ${deviceName} (${deviceId || 'N/A'})]`,
          'security',
          'warning',
          clientDetails.ip,
          '',
          {
            module: 'system',
            subType: 'auth-block',
            trackId: shadowUser.trackId,
            deviceId,
            deviceInstallId,
            deviceName,
            deviceInfo: clientDevice
          }
        ).catch(() => {});
      });
      return res.status(403).json({
        error: 'Your account is restricted. Please contact an administrator.',
        code: 'ACCOUNT_RESTRICTED'
      });
    }

    // ── Post-Password Student Access Guard ──
    if (role === 'student') {
      const pageStudents = pages.pageStudents !== undefined ? pages.pageStudents : 'enabled';
      const isStudentsDisabled = String(pageStudents).toLowerCase() === 'disabled' || String(pageStudents).toLowerCase() === 'hidden' || pageStudents === false;
      if (isStudentsDisabled) {
        setImmediate(() => {
          logAction(
            shadowUser.trackId || shadowUser._id,
            shadowUser.username,
            role,
            'Student Login Blocked (Paused)',
            `Student login blocked: Students portal is disabled by administrator [Device: ${deviceName} (${deviceId || 'N/A'})]`,
            'security',
            'warning',
            clientDetails.ip,
            '',
            {
              module: 'student',
              subType: 'auth-block',
              trackId: shadowUser.trackId,
              deviceId,
              deviceInstallId,
              deviceName,
              deviceInfo: clientDevice,
              location: coords ? { latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy, address: initialLocationAddress } : null
            }
          ).catch(() => {});
        });
        return res.status(403).json({
          error: 'Students Login are paused temporary.',
          code: 'STUDENTS_LOGIN_PAUSED',
          portalDisabled: true,
          portal: 'student'
        });
      }
    }

    // ── Post-Password Teacher Access Guard ──
    const hasAdminGrants = Boolean(access.isAdmin || access.flags?.isSudo || access.flags?.isSuper || access.flags?.isSub);
    if (role === 'teacher' && !hasAdminGrants) {
      const pageTeachers = pages.pageTeachers !== undefined ? pages.pageTeachers : 'enabled';
      const isTeachersDisabled = String(pageTeachers).toLowerCase() === 'disabled' || String(pageTeachers).toLowerCase() === 'hidden' || pageTeachers === false;
      if (isTeachersDisabled) {
        setImmediate(() => {
          logAction(
            shadowUser.trackId || shadowUser._id,
            shadowUser.username,
            role,
            'Teacher Login Blocked (Disabled)',
            `Teacher login blocked: Teacher portal is disabled by administrator [Device: ${deviceName} (${deviceId || 'N/A'})]`,
            'security',
            'warning',
            clientDetails.ip,
            '',
            {
              module: 'teacher',
              subType: 'auth-block',
              trackId: shadowUser.trackId,
              deviceId,
              deviceInstallId,
              deviceName,
              deviceInfo: clientDevice,
              location: coords ? { latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy, address: initialLocationAddress } : null
            }
          ).catch(() => {});
        });
        return res.status(403).json({
          error: 'Teacher Portal is currently disabled by administrator.',
          code: 'PORTAL_DISABLED',
          portalDisabled: true,
          portal: 'teacher'
        });
      }
    }

    // ── First-run password guards for Sudo Admin bootstrap ──
    if (userDoc.bootstrapPending || shadowUser.bootstrapPending) {
      if (process.env.BOOTSTRAP_ALLOWED_IPS) {
        const allowedIps = process.env.BOOTSTRAP_ALLOWED_IPS.split(',').map(s => s.trim()).filter(Boolean);
        if (allowedIps.length > 0 && !allowedIps.includes(clientDetails.ip)) {
          return res.status(403).json({
            error: 'Bootstrap login is restricted to authorized IP addresses.',
            code: 'BOOTSTRAP_IP_FORBIDDEN'
          });
        }
      }

      if (userDoc.isDefaultPassword && userDoc.firstBootAt) {
        const elapsedMs = Date.now() - new Date(userDoc.firstBootAt).getTime();
        const maxValidMs = 24 * 60 * 60 * 1000;
        if (elapsedMs > maxValidMs) {
          return res.status(403).json({
            error: 'Default bootstrap password has expired (24-hour limit). Please configure ADMIN_PASSWORD in environment.',
            code: 'DEFAULT_PASSWORD_EXPIRED'
          });
        }
      }
    }

    // ── Sudo Admin IP Whitelist & Security Policy ──
    const isSudo = Boolean(access && (access.flags?.isSudo || access.isSudoAdmin || role === 'sudo'));
    if (isSudo && security.sudoAllowedIps && typeof security.sudoAllowedIps === 'string') {
      const sudoIps = security.sudoAllowedIps.split(',').map(s => s.trim()).filter(Boolean);
      if (sudoIps.length > 0 && !sudoIps.includes(clientDetails.ip)) {
        setImmediate(() => {
          logAction(
            shadowUser.trackId || shadowUser._id,
            shadowUser.username,
            role,
            'Sudo Login Blocked (Unauthorized IP)',
            `Sudo login blocked: Client IP ${clientDetails.ip} is not in authorized whitelist [${security.sudoAllowedIps}]`,
            'security',
            'warning',
            clientDetails.ip,
            '',
            { module: 'admin', subType: 'auth-block', ip: clientDetails.ip }
          ).catch(() => {});
        });
        return res.status(403).json({
          error: 'Sudo Admin access is restricted to authorized IP addresses.',
          code: 'SUDO_IP_FORBIDDEN'
        });
      }
    }

    // ── Location validation — AFTER password check ──
    const isLocRequired = !isDev && security.loginLocationRequired !== false && !access.exempt.location;
    const loc = validateLocation(clientLocation, security, { required: isLocRequired });
    if (!loc.ok) {
      if (!isDev && (locationError === 'PERMISSION_DENIED' || locationError === 'PROMPT_TIMEOUT')) {
        return lockForLocation(shadowUser, settingsMap, req, res, locationError);
      }
      return res.status(403).json({ error: loc.reason || 'Location is required to sign in', code: loc.code });
    }

    // ── Forced Password Change Gate — BEFORE creating any session (sub-millisecond check on already-loaded docs) ──
    const mustChangeCheckStart = process.hrtime.bigint();
    const secSettings = settingsMap?.security || {};
    const isForcePwEnabled = secSettings.forcePasswordChange !== false;
    const isBootstrapPending = Boolean(userDoc.bootstrapPending || shadowUser.bootstrapPending);
    let effectiveMustChangePw = Boolean(isForcePwEnabled && userDoc.mustChangePassword);
    if (isForcePwEnabled && !effectiveMustChangePw && isSudo && secSettings.sudoForcePasswordChangeDays && userDoc.passwordChangedAt) {
      const pwAgeMs = Date.now() - new Date(userDoc.passwordChangedAt).getTime();
      const maxAgeMs = Number(secSettings.sudoForcePasswordChangeDays) * 24 * 60 * 60 * 1000;
      if (pwAgeMs > maxAgeMs) {
        effectiveMustChangePw = true;
      }
    }
    timer.mark('must_change_check', 'Must Change Password Check', Number(process.hrtime.bigint() - mustChangeCheckStart) / 1e6);

    const userFirstLastName = (userDoc.firstName && userDoc.lastName)
      ? `${userDoc.firstName} ${userDoc.lastName}`.trim()
      : (userDoc.fullName || userDoc.name || userDoc.username);

    if (!(!isDev && isBootstrapPending) && effectiveMustChangePw) {
      const pwChangeToken = createPwChangeToken({
        _id: shadowUser._id,
        roleId: userDoc._id,
        username: userDoc.username,
        role,
        trackId: userDoc.trackId || shadowUser.trackId
      });

      setImmediate(() => {
        logAction(
          shadowUser.trackId || userDoc.trackId || shadowUser._id,
          userFirstLastName,
          role,
          'Login Restricted (Password Change Required)',
          `Sign-in blocked for ${userFirstLastName} (@${userDoc.username}) until temporary password is changed [Device: ${deviceName}]`,
          'security',
          'info',
          clientDetails.ip,
          '',
          {
            module: isSudo ? 'admin' : (role === 'teacher' ? 'teacher' : 'student'),
            subType: 'auth-force-pw',
            trackId: userDoc.trackId || shadowUser.trackId,
            deviceId,
            deviceInstallId,
            deviceName
          }
        ).catch(() => {});
      });

      return res.status(403).json({
        ok: false,
        requiresPasswordChange: true,
        mustChangePassword: true,
        code: 'PASSWORD_CHANGE_REQUIRED',
        error: 'Password change required: You must change your temporary password before signing in.',
        pwChangeToken,
        user: {
          name: userFirstLastName,
          username: userDoc.username,
          role,
          accessRole: access.tier,
          hasEmail: Boolean(userDoc.email && String(userDoc.email).includes('@'))
        }
      });
    }

    // ── Session and JWT generation ──
    let sessionClass = role === 'student' ? 'student' : 'staff';
    let durationMins = (security.sessionTimeout !== false)
      ? (isSudo && security.sudoSessionTimeoutMins !== undefined
          ? Number(security.sudoSessionTimeoutMins)
          : (role === 'teacher' && security.teacherInactivityMins !== undefined
              ? Number(security.teacherInactivityMins)
              : (security.sessionTimeoutMins !== undefined ? Number(security.sessionTimeoutMins) : 10)))
      : (365 * 24 * 60);
    let trustedDeviceDoc = null;
    let refreshToken = null;
    let refreshHash = null;

    if (role === 'student' && studentDoc) {
      trustedDeviceDoc = await M.StudentDevice.findOne({
        studentId: studentDoc._id,
        status: 'TRUSTED'
      }, null, { sanitizeFilter: true }).lean();

      const candidateInstallId = (deviceInstallId || clientDevice?.installId || '').trim();
      let proofVerified = false;
      if (
        trustedDeviceDoc &&
        candidateInstallId &&
        trustedDeviceDoc.installId === candidateInstallId &&
        trustedDeviceDoc.publicKeyJwk &&
        deviceProof &&
        typeof deviceProof.signature === 'string' &&
        deviceProof.ts
      ) {
        const proofTs = Number(deviceProof.ts);
        const proofInstall = String(deviceProof.installId || candidateInstallId).trim();
        if (proofInstall === candidateInstallId && Number.isFinite(proofTs) && Math.abs(Date.now() - proofTs) <= 60000) {
          try {
            const pubKey = crypto.createPublicKey({ key: trustedDeviceDoc.publicKeyJwk, format: 'jwk' });
            const signedPayload = JSON.stringify({ username: identifier, installId: candidateInstallId });
            const verifier = crypto.createVerify('SHA256');
            verifier.update(`${signedPayload}:${proofTs}`);
            proofVerified = verifier.verify({ key: pubKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(deviceProof.signature, 'hex'));
          } catch (_) {
            proofVerified = false;
          }
        }
      }

      if (proofVerified) {
        // Registered trusted phone with verified ECDSA device proof (M10): 15-day session
        sessionClass = 'student-device';
        const studentDays = settingsMap?.device?.studentSessionDays || 15;
        durationMins = studentDays * 24 * 60;

        // Generate refresh cookie token and hash
        refreshToken = crypto.randomBytes(32).toString('hex');
        refreshHash = crypto.createHash('sha256').update(refreshToken).digest('hex');

        res.cookie('eams_refresh', refreshToken, {
          httpOnly: true,
          secure: cfg.NODE_ENV === 'production',
          sameSite: 'strict',
          path: '/api/auth/refresh',
          maxAge: studentDays * 24 * 60 * 60 * 1000
        });
      }
    }

    const expiresAt = new Date(Date.now() + durationMins * 60 * 1000);
    const sessionId = crypto.randomBytes(16).toString('hex');

    const jwtStart = process.hrtime.bigint();
    const token = jwt.sign(
      {
        _id: shadowUser._id,
        roleId: userDoc._id,
        name: userDoc.fullName || userDoc.name || '',
        username: userDoc.username,
        role: role,
        trackId: userDoc.trackId || shadowUser.trackId,
        dept: userDoc.department || userDoc.deptName || '',
        empId: userDoc.employeeNo || '',
        desig: userDoc.designation || '',
        regNo: userDoc.registerNo || '',
        sessionId,
        sessionClass,
        av: access.version
      },
      cfg.JWT_SECRET,
      { expiresIn: cfg.JWT_EXPIRES_IN || '24h' }
    );
    timer.mark('jwt', 'Token Signing', Number(process.hrtime.bigint() - jwtStart) / 1e6);
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

    coords = loc.value || coords;
    hasCoords = coords && coords.latitude !== undefined && coords.longitude !== undefined;
    initialLocationAddress = hasCoords ? `${Number(coords.latitude).toFixed(4)}, ${Number(coords.longitude).toFixed(4)}` : '';

    const historyObj = {
      sessionId: sessionId,
      time: new Date(),
      current: 'Logged In',
      ip: clientDetails.ip,
      userAgent: clientDetails.userAgent,
      loginTime: new Date(),
      logoutTime: null,
      logoutMethod: null,
      deviceType: clientDevice.deviceType || clientDetails.deviceType,
      browser: clientDetails.browser,
      os: clientDetails.os,
      status: 'success',
      deviceId,
      deviceName,
      deviceInstallId,
      deviceInfo: {
        installId: deviceInstallId,
        deviceId: deviceId,
        deviceName: deviceName,
        deviceType: clientDevice.deviceType || clientDetails.deviceType,
        browser: clientDevice.browser || clientDetails.browser,
        os: clientDevice.os || clientDetails.os,
        platform: clientDevice.platform || clientDetails.os,
        screen: clientDevice.screen || null,
        pixelRatio: clientDevice.pixelRatio || null,
        language: clientDevice.language || null,
        timezone: clientDevice.timezone || null,
        touchSupport: clientDevice.touchSupport !== undefined ? clientDevice.touchSupport : null,
        hardwareConcurrency: clientDevice.hardwareConcurrency || null,
        brand: clientDevice.brand || null,
        model: clientDevice.model || null
      },
      identityType: 'human',
      location: {
        latitude: coords?.latitude,
        longitude: coords?.longitude,
        accuracy: coords?.accuracy,
        address: initialLocationAddress
      },
      authToken: tokenHash,
      createdAt: new Date(),
      active: true,
      expiresAt: expiresAt,
      lastActivity: new Date()
    };

    const isMultiAdmin = Boolean(access.exempt.multiSession && advanced.multiAdminSession !== false);

    // ── ONE parallel write batch (S7.2: includes standalone LoginSession) ──
    const dbWriteStart = process.hrtime.bigint();
    const terminatePriorPromise = isMultiAdmin ? Promise.resolve() : M.LoginHistory.updateOne(
      { trackId: shadowUser.trackId },
      {
        $set: {
          "history.$[h].active": false,
          "history.$[h].current": "Logged Out",
          "history.$[h].logoutTime": new Date(),
          "history.$[h].logoutMethod": "forced"
        }
      },
      { arrayFilters: [{ "h.active": true, "h.sessionId": { $ne: sessionId } }] }
    );

    const terminatePriorLoginSessionPromise = isMultiAdmin ? Promise.resolve() : M.LoginSession.updateMany(
      { trackId: shadowUser.trackId, active: true, sessionId: { $ne: sessionId } },
      { $set: { active: false, logoutAt: new Date(), logoutMethod: 'forced' } }
    );

    const saveLoginSessionDocPromise = M.LoginSession.create({
      trackId: shadowUser.trackId,
      username: shadowUser.username,
      sessionId: sessionId,
      role: role,
      identityType: 'human',
      sessionClass: sessionClass,
      deviceTrackId: trustedDeviceDoc ? trustedDeviceDoc.deviceTrackId : '',
      deviceId: deviceId,
      deviceInstallId: deviceInstallId,
      deviceName: deviceName,
      deviceInfo: historyObj.deviceInfo,
      ip: clientDetails.ip,
      ua: clientDetails.userAgent,
      userAgent: clientDetails.userAgent,
      location: historyObj.location,
      createdAt: historyObj.createdAt,
      loginTime: historyObj.loginTime,
      lastActivity: historyObj.lastActivity,
      expiresAt: expiresAt,
      active: true,
      refreshHash: refreshHash,
      authToken: tokenHash,
    });

    const saveSessionPromise = M.LoginHistory.updateOne(
      { trackId: shadowUser.trackId },
      {
        $inc: { totalLogins: 1 },
        $set: {
          username: shadowUser.username,
          role: role,
          identityType: 'human',
          lastLogin: new Date(),
          failedLogins: 0,
          lockedUntil: null
        },
        $setOnInsert: { firstLogin: new Date() },
        $push: {
          history: {
            $each: [historyObj],
            $slice: -100
          }
        }
      },
      { upsert: true }
    );

    const updateUserPromise = M.User.updateOne(
      { _id: shadowUser._id },
      { $set: { online: true, failedLogins: 0, lockedUntil: null } }
    );

    await Promise.all([
      terminatePriorPromise,
      terminatePriorLoginSessionPromise,
      saveLoginSessionDocPromise,
      saveSessionPromise,
      updateUserPromise,
    ]);
    timer.mark('db_write', 'Session & User Write (1 Round Trip)', Number(process.hrtime.bigint() - dbWriteStart) / 1e6);

    // ── Respond ──
    const isAnyAdmin = Boolean(
      access.isAdmin ||
      access.isSudoAdmin ||
      access.isSuperAdmin ||
      access.isSubAdmin ||
      (access.flags && (access.flags.isSudo || access.flags.isSuper || access.flags.isSub || access.flags.isAdmin)) ||
      role === 'admin' ||
      role === 'sudo'
    );
    const bypassSelector = isPageStateHidden(pages, 'pageSelector') || (!isAnyAdmin && pages.pageSelector === 'disabled');
    const finalLanding = resolveSafeLanding({
      isAnyAdmin,
      isBootstrapPending,
      isDev,
      access,
      pages,
      userRole: role,
      userDoc
    });
    const redirectTo = finalLanding;
    const redirectUrl = finalLanding.startsWith('/') ? finalLanding : `/${finalLanding}`;

    const specialsArr = Array.isArray(userDoc.specials) ? userDoc.specials : [];
    const isHod = access.flags.isHod;
    const isPrincipal = access.flags.isPrincipal;
    const ttSpecial = specialsArr.find(s => s.option === 'isTimeTableCoordinator');
    const isTimeTableCoordinator = role === 'teacher' ? !!ttSpecial : false;
    let TTdeptName = '';
    if (ttSpecial) {
      if (typeof ttSpecial.value === 'string' && ttSpecial.value.trim() && ttSpecial.value !== 'true') {
        TTdeptName = ttSpecial.value.trim();
      } else if (typeof ttSpecial.key === 'string' && ttSpecial.key.trim() && !ttSpecial.key.startsWith('isTimeTableCoordinator') && ttSpecial.key !== 'true') {
        TTdeptName = ttSpecial.key.trim();
      } else {
        TTdeptName = (userDoc.department || userDoc.deptName || '').trim();
      }
    }

    res.json({
      ok: true,
      token,
      sessionId,
      mustChangePassword: effectiveMustChangePw,
      bootstrapPending: isDev ? false : isBootstrapPending,
      redirectTo,
      redirectUrl,
      sessionClass,
      role,
      identityType: 'human',
      bypassSelector,
      user: {
        _id: shadowUser._id,
        name: userDoc.fullName || userDoc.name || '',
        username: userDoc.username,
        role,
        active: true,
        dept: userDoc.department || userDoc.deptName || '',
        deptId: userDoc.deptId || null,
        deptCode: userDoc.deptCode || '',
        mustChangePassword: effectiveMustChangePw,
        bootstrapPending: isDev ? false : isBootstrapPending,
        isAdmin: access.isAdmin,
        isSudoAdmin: access.isSudoAdmin,
        isSuperAdmin: access.isSuperAdmin,
        isSubAdmin: access.isSubAdmin,
        accessRole: access.tier,
        landing: finalLanding,
        redirectTo: finalLanding,
        pageRights: access.pageRights,
        pages: access.pages || {},
        adminFlag: access.adminFlag,
        access: access.access,
        isHod,
        isPrincipal,
        isTimeTableCoordinator,
        TTdeptName,
        specials: specialsArr,
        preferences: userDoc.preferences || {},
      }
    });

    // ── Non-blocking post-response background work ──
    setImmediate(() => {
      const isSudo = Boolean(access && access.flags && access.flags.isSudo);
      const isAnyAdmin = Boolean(access.isAdmin || access.isSudoAdmin || access.isSuperAdmin || access.isSubAdmin || role === 'admin' || role === 'sudo');
      const actionName = role === 'student' ? 'Student Login' : (isSudo ? 'Sudo Admin Login' : (isAnyAdmin ? 'Admin Login' : 'Teacher Login'));
      const userRefId = userDoc.registerNo || userDoc.rollNo || userDoc.employeeNo || shadowUser.username;
      const deviceSummary = `${deviceName || 'Device'} (ID: ${deviceId || 'N/A'})`;
      const locationSummary = initialLocationAddress
        ? `from ${initialLocationAddress}`
        : (coords ? `at coordinates (${coords.latitude.toFixed(4)}, ${coords.longitude.toFixed(4)})` : 'without coordinates');

      Promise.allSettled([
        isDev ? Promise.resolve() : clearBlocksForUser(identifier),
        (isSudo && secSettings.sudoNotifyOnLogin !== false && (userDoc.email || settingsMap?.institution?.institutionEmail))
          ? sendGenericMail({
              to: userDoc.email || settingsMap.institution.institutionEmail,
              subject: `[Muster Security] Sudo Admin Sign-In Alert (@${userDoc.username})`,
              text: `Sudo Administrator ${userFirstLastName} (@${userDoc.username}) signed in ${locationSummary} via ${deviceSummary} (IP: ${clientDetails.ip}).`,
              eventKey: 'notifyOnSudoLogin'
            })
          : Promise.resolve(),
        logAction(
          shadowUser.trackId || userDoc.trackId || shadowUser._id,
          userFirstLastName,
          role,
          actionName,
          access.exempt.location && !hasCoords
            ? `${actionName} successful: ${userFirstLastName} [${userRefId}] logged in without location (exemption granted) via ${deviceSummary}`
            : `${actionName} successful: ${userFirstLastName} [${userRefId}] logged in ${locationSummary} via ${deviceSummary}`,
          'security',
          'info',
          clientDetails.ip,
          sessionId,
          {
            module: isSudo ? 'admin' : (role === 'teacher' ? 'teacher' : 'student'),
            subType: 'session',
            trackId: userDoc.trackId || shadowUser.trackId,
            deviceId,
            deviceInstallId,
            deviceName,
            deviceType: clientDevice.deviceType || clientDetails.deviceType,
            browser: clientDevice.browser || clientDetails.browser,
            os: clientDevice.os || clientDetails.os,
            deviceInfo: historyObj.deviceInfo,
            location: historyObj.location
          }
        ),
        hasCoords ? reverseGeocode(coords.latitude, coords.longitude).then(async (resolvedAddress) => {
          if (resolvedAddress && resolvedAddress !== initialLocationAddress) {
            await Promise.all([
              M.LoginHistory.updateOne(
                { trackId: shadowUser.trackId, "history.sessionId": sessionId },
                { $set: { "history.$.location.address": resolvedAddress } }
              ),
              M.LoginSession.updateOne(
                { sessionId: sessionId },
                { $set: { "location.address": resolvedAddress } }
              ),
              M.Log.updateOne(
                { sessionId: sessionId, action: { $regex: /login/i } },
                {
                  $set: {
                    "location.address": resolvedAddress,
                    details: `${actionName} successful: ${userFirstLastName} [${userRefId}] logged in from ${resolvedAddress} via ${deviceSummary}`
                  }
                }
              )
            ]).catch(() => {});
          }
        }) : Promise.resolve(),
        // S6.6: Advisory notices for new device and new location
        (async () => {
          try {
            const priorDoc = await M.LoginHistory.findOne(
              { trackId: shadowUser.trackId },
              { history: { $slice: -25 } }
            ).lean();
            const pastSessions = (priorDoc?.history || []).filter(h => h.sessionId !== sessionId && h.status === 'success');
            if (pastSessions.length > 0) {
              const knownInstallId = deviceInstallId && pastSessions.some(h => (h.deviceInstallId === deviceInstallId || h.deviceId === deviceId));
              const knownIp = pastSessions.some(h => h.ip === clientDetails.ip);

              if (deviceInstallId && !knownInstallId) {
                await logAction(
                  shadowUser.trackId || shadowUser._id,
                  userFirstLastName,
                  role,
                  'New Device Sign-In Notice',
                  `User signed in from an unrecognized device (${deviceName}) [Device ID: ${deviceId || 'N/A'}]`,
                  'security',
                  'info',
                  clientDetails.ip,
                  sessionId,
                  { module: 'system', subType: 'security-advisory', isNewDevice: true, trackId: userDoc.trackId || shadowUser.trackId, deviceId, deviceInstallId, deviceName, deviceInfo: historyObj.deviceInfo }
                );
              }

              if (!knownIp) {
                await logAction(
                  shadowUser.trackId || shadowUser._id,
                  userFirstLastName,
                  role,
                  'New Location Sign-In Notice',
                  `User signed in from an unfamiliar IP/location (${clientDetails.ip}${initialLocationAddress ? ` at ${initialLocationAddress}` : ''})`,
                  'security',
                  'info',
                  clientDetails.ip,
                  sessionId,
                  { module: 'system', subType: 'security-advisory', isNewLocation: true, trackId: userDoc.trackId || shadowUser.trackId, location: historyObj.location }
                );
              }
            }
          } catch (e) {
            console.error('[new-device advisory notice error]', e.message);
          }
        })()
      ]).catch(err => console.error('[login post]', err));
    });
  } catch (err) {
    console.error('[Muster Login Exception]:', err);
    res.status(500).json({ error: 'Login failed, try again' });
  }
});

// ══════════════════════════════════════════════════════
//  DEVELOPMENT QUICK-LOGIN ENDPOINTS (DEV MODE ONLY)
// ══════════════════════════════════════════════════════

router.get('/dev-users', validate(S['GET /dev-users']), async (req, res) => {
  if (!isDev) {
    return res.status(403).json({ error: 'Available only in development mode' });
  }
  try {
    const [teachers, students] = await Promise.all([
      M.Teacher.find({ active: { $ne: false } })
        .select('username firstName lastName fullName name role department deptName specials adminFlag pageRights trackId')
        .lean(),
      M.Student.find({ active: { $ne: false } })
        .select('username firstName lastName fullName name role department deptName registerNo rollNo class className batch trackId isRep')
        .lean()
    ]);

    const users = [];

    teachers.forEach(t => {
      const isRootAdmin = t.username === 'admin';
      const specials = Array.isArray(t.specials) ? t.specials : [];
      const isHod = specials.some(s => s.option === 'isHod');
      const isPrincipal = specials.some(s => s.option === 'isPrincipal');
      const isTt = specials.some(s => s.option === 'isTimeTableCoordinator');
      const hasAdminSpecial = specials.some(s => s.option === 'isAdmin');
      const hasSudoPageRight = Array.isArray(t.pageRights) && t.pageRights.some(pr => pr.accessRole === 'sudoAdmin' || pr.accessRole === 'sudo');
      const isSudo = isRootAdmin || t.role === 'sudo' || hasSudoPageRight || (t.adminFlag && t.adminFlag.isSudo);
      const isAdmin = isRootAdmin || isSudo || t.role === 'admin' || hasAdminSpecial || (t.adminFlag && (t.adminFlag.isSuper || t.adminFlag.isSub || t.adminFlag.isAdmin));

      let badge = 'Faculty';
      if (isRootAdmin) badge = 'Root Admin';
      else if (isSudo) badge = 'Sudo Admin';
      else if (isPrincipal) badge = 'Principal';
      else if (isHod) badge = 'HOD';
      else if (isTt) badge = 'TT Coord';
      else if (isAdmin) badge = 'Admin';

      users.push({
        username: t.username,
        name: isRootAdmin ? 'System Administrator' : ((t.firstName && t.lastName) ? `${t.firstName} ${t.lastName}`.trim() : (t.fullName || t.name || t.username)),
        role: t.role || (isRootAdmin ? 'admin' : 'teacher'),
        category: 'Faculty',
        badge,
        dept: isRootAdmin ? 'IT Administration' : (t.department || t.deptName || ''),
        trackId: t.trackId || '',
        isRootAdmin,
        isSudo,
        isAdmin,
        isHod,
        isPrincipal
      });
    });

    students.forEach(s => {
      users.push({
        username: s.username,
        name: (s.firstName && s.lastName) ? `${s.firstName} ${s.lastName}`.trim() : (s.fullName || s.name || s.username),
        role: 'student',
        category: 'Student',
        badge: s.isRep ? 'Class Rep' : 'Student',
        dept: s.department || s.deptName || '',
        class: s.class || s.className || '',
        batch: s.batch || '',
        regNo: s.registerNo || s.rollNo || '',
        trackId: s.trackId || ''
      });
    });

    // Ensure @admin is unconditionally present in dev users list
    if (!users.some(u => u.username === 'admin')) {
      users.unshift({
        username: 'admin',
        name: 'System Administrator',
        role: 'admin',
        category: 'Faculty',
        badge: 'Root Admin',
        dept: 'IT Administration',
        trackId: 'TR-ADMIN001',
        isRootAdmin: true,
        isSudo: true,
        isAdmin: true
      });
    }

    const roleRank = {
      'Root Admin': 0,
      'Sudo Admin': 1,
      'Principal': 2,
      'Admin': 3,
      'HOD': 4,
      'TT Coord': 5,
      'Faculty': 6,
      'Class Rep': 7,
      'Student': 8
    };

    users.sort((a, b) => {
      // @admin ALWAYS at the absolute top
      if (a.username === 'admin') return -1;
      if (b.username === 'admin') return 1;

      const rankDiff = (roleRank[a.badge] || 99) - (roleRank[b.badge] || 99);
      if (rankDiff !== 0) return rankDiff;
      if (a.category === 'Student' && b.category === 'Student') {
        const classDiff = (a.class || '').localeCompare(b.class || '');
        if (classDiff !== 0) return classDiff;
        const regDiff = (a.regNo || '').localeCompare(b.regNo || '');
        if (regDiff !== 0) return regDiff;
      }
      return (a.name || a.username).localeCompare(b.name || b.username);
    });

    res.json({ ok: true, users });
  } catch (err) {
    console.error('[dev-users error]:', err);
    res.status(500).json({ error: 'Failed to load dev users' });
  }
});

router.post('/dev-login', validate(S['POST /dev-login']), async (req, res) => {
  if (!isDev) {
    return res.status(403).json({ error: 'Available only in development mode' });
  }
  const restoreLock = require('../services/restoreLock');
  if (restoreLock.isActive()) {
    return res.status(503).json({ error: restoreLock.MESSAGE, code: 'MAINTENANCE', maintenance: true, restoring: true });
  }
  try {
    const rawIdentifier = (req.body.identifier || req.body.username || '').toLowerCase().trim();
    const identifier = sanitizeLogField(rawIdentifier, 100);
    if (!identifier) {
      return res.status(400).json({ error: 'Username is required' });
    }

    const clientDetails = getClientDetails(req);
    const clientDevice = (req.body.device && typeof req.body.device === 'object') ? req.body.device : {};
    const rawDeviceInstallId = clientDevice.installId || clientDevice.deviceInstallId || '';
    const rawDeviceId = clientDevice.deviceId || rawDeviceInstallId || '';
    const rawDeviceName = clientDevice.deviceName || '';

    const deviceInstallId = sanitizeLogField(rawDeviceInstallId, 100);
    const deviceId = sanitizeLogField(rawDeviceId, 100);
    const deviceName = sanitizeLogField(rawDeviceName, 100) || `${clientDetails.browser} on ${clientDetails.os}`;

    clientDevice.deviceId = deviceId;
    clientDevice.installId = deviceInstallId;
    clientDevice.deviceInstallId = deviceInstallId;
    clientDevice.deviceName = deviceName;
    if (clientDevice.deviceType) clientDevice.deviceType = sanitizeLogField(clientDevice.deviceType, 50);

    const [shadowUserFound, teacherDoc, studentDoc, settingsMap, maintSnapshot] = await Promise.all([
      M.User.findOne({ username: identifier }).select('username role trackId status failedLogins lockedUntil bootstrapPending').lean(),
      M.Teacher.findOne({ username: identifier }).select('active username firstName lastName fullName name department deptName employeeNo designation specials pageRights accessVersion trackId bootstrapPending mustChangePassword preferences').lean(),
      M.Student.findOne({ username: identifier }).select('active username fullName name department deptName registerNo rollNo trackId').lean(),
      getSettings(['pages', 'security', 'advanced']),
      getAuthMaintenanceSnapshot(),
    ]);

    let shadowUser = shadowUserFound;
    let userDoc = null;
    let role = '';

    if (teacherDoc) {
      userDoc = teacherDoc;
      role = teacherDoc.role || 'teacher';
      if (!shadowUser) {
        shadowUser = {
          _id: teacherDoc._id,
          username: teacherDoc.username,
          role: role,
          trackId: teacherDoc.trackId || `TR-${teacherDoc.username.toUpperCase()}`,
          status: 'active'
        };
      }
    } else if (studentDoc) {
      userDoc = studentDoc;
      role = 'student';
      if (!shadowUser) {
        shadowUser = {
          _id: studentDoc._id,
          username: studentDoc.username || identifier,
          role: 'student',
          trackId: studentDoc.trackId || `STU-${identifier.toUpperCase()}`,
          status: 'active'
        };
      }
    } else if (shadowUser) {
      role = shadowUser.role;
      if (role === 'teacher' || role === 'admin' || role === 'sudo') {
        userDoc = await M.Teacher.findOne({ trackId: shadowUser.trackId }).lean() || shadowUser;
      } else {
        userDoc = await M.Student.findOne({ trackId: shadowUser.trackId }).lean() || shadowUser;
      }
    }

    if (!userDoc || !shadowUser) {
      setImmediate(() => {
        logAction(
          null,
          identifier,
          'unknown',
          'Login Failed (Dev)',
          `Dev login failed: User "${identifier}" not found [Device: ${deviceName} (${deviceId || 'N/A'})]`,
          'security',
          'warning',
          clientDetails.ip,
          '',
          {
            module: 'system',
            subType: 'auth-fail',
            deviceId,
            deviceInstallId,
            deviceName,
            deviceInfo: clientDevice
          }
        ).catch(() => {});
      });
      return res.status(404).json({ error: `User '${identifier}' not found in database.` });
    }

    const devShadowStatus = String(shadowUser.status || 'active').toLowerCase();
    let devAutoUnlocked = false;
    if (userDoc.active === false) {
      return res.status(403).json({
        error: 'This account is deactivated. Please reactivate it before signing in.',
        code: 'ACCOUNT_DEACTIVATED'
      });
    }
    if (devShadowStatus === 'locked' || (shadowUser.lockedUntil && new Date(shadowUser.lockedUntil) > new Date())) {
      shadowUser.status = 'active';
      devAutoUnlocked = true;
      invalidateUserStatusCache(userDoc.trackId || shadowUser.trackId);
      setImmediate(() => {
        logAction(
          shadowUser.trackId || shadowUser._id,
          'System (Dev Login)',
          'system',
          'Account Unlocked',
          `Auto-unlocked account for user: ${shadowUser.username} · Auto-unlocked on dev login`,
          'security',
          'info',
          clientDetails.ip,
          '',
          {
            module: 'system',
            subType: 'auto-unlock',
            trackId: shadowUser.trackId,
            targetTrackId: shadowUser.trackId || '',
            targetUsername: shadowUser.username,
            targetName: userDoc?.fullName || shadowUser.username,
            targetRole: role,
            reason: 'Auto-unlocked on dev login',
            changes: { before: { status: devShadowStatus }, after: { status: 'active' } }
          }
        ).catch(() => {});
      });
    } else if (devShadowStatus !== 'active') {
      setImmediate(() => {
        logAction(
          shadowUser.trackId || shadowUser._id,
          shadowUser.username,
          role,
          'Login Blocked (Dev)',
          `Dev login blocked: User "${shadowUser.username}" has status "${devShadowStatus}" [Device: ${deviceName} (${deviceId || 'N/A'})]`,
          'security',
          'warning',
          clientDetails.ip,
          '',
          {
            module: 'system',
            subType: 'auth-block',
            trackId: shadowUser.trackId,
            deviceId,
            deviceInstallId,
            deviceName,
            deviceInfo: clientDevice
          }
        ).catch(() => {});
      });
      return res.status(403).json({
        error: `Account is ${devShadowStatus}. Please unlock or activate this account in Control Panel before signing in.`,
        code: `ACCOUNT_${devShadowStatus.toUpperCase()}`
      });
    }

    const access = resolveAccess(role, userDoc, { env: cfg.NODE_ENV, now: new Date() });
    const devUserObj = {
      ...userDoc,
      _id: userDoc._id || shadowUser._id,
      role,
      trackId: userDoc.trackId || shadowUser.trackId
    };
    const devMaintGate = evaluateAuthMaintenanceBlock({
      user: devUserObj,
      access,
      snapshot: maintSnapshot
    });
    if (devMaintGate.blocked) {
      if (devMaintGate.retryAfter) res.set('Retry-After', String(devMaintGate.retryAfter));
      return res.status(devMaintGate.status || 503).json(devMaintGate.body);
    }
    const pages = settingsMap?.pages || {};

    if (role === 'student') {
      const pageStudents = pages.pageStudents !== undefined ? pages.pageStudents : 'enabled';
      const isStudentsDisabled = String(pageStudents).toLowerCase() === 'disabled' || String(pageStudents).toLowerCase() === 'hidden' || pageStudents === false;
      if (isStudentsDisabled) {
        setImmediate(() => {
          logAction(
            shadowUser.trackId || shadowUser._id,
            shadowUser.username,
            role,
            'Student Login Blocked (Paused)',
            `Dev student login blocked: Students portal disabled by administrator [Device: ${deviceName} (${deviceId || 'N/A'})]`,
            'security',
            'warning',
            clientDetails.ip,
            '',
            {
              module: 'student',
              subType: 'auth-block',
              trackId: shadowUser.trackId,
              deviceId,
              deviceInstallId,
              deviceName,
              deviceInfo: clientDevice
            }
          ).catch(() => {});
        });
        return res.status(403).json({
          error: 'Students Login are paused temporary.',
          code: 'STUDENTS_LOGIN_PAUSED',
          portalDisabled: true,
          portal: 'student'
        });
      }
    }

    const hasAdminGrants = Boolean(access.isAdmin || access.flags?.isSudo || access.flags?.isSuper || access.flags?.isSub);
    if (role === 'teacher' && !hasAdminGrants) {
      const pageTeachers = pages.pageTeachers !== undefined ? pages.pageTeachers : 'enabled';
      const isTeachersDisabled = String(pageTeachers).toLowerCase() === 'disabled' || String(pageTeachers).toLowerCase() === 'hidden' || pageTeachers === false;
      if (isTeachersDisabled) {
        setImmediate(() => {
          logAction(
            shadowUser.trackId || shadowUser._id,
            shadowUser.username,
            role,
            'Teacher Login Blocked (Disabled)',
            `Dev teacher login blocked: Teacher portal disabled by administrator [Device: ${deviceName} (${deviceId || 'N/A'})]`,
            'security',
            'warning',
            clientDetails.ip,
            '',
            {
              module: 'teacher',
              subType: 'auth-block',
              trackId: shadowUser.trackId,
              deviceId,
              deviceInstallId,
              deviceName,
              deviceInfo: clientDevice
            }
          ).catch(() => {});
        });
        return res.status(403).json({
          error: 'Teacher Portal is currently disabled by administrator.',
          code: 'PORTAL_DISABLED',
          portalDisabled: true,
          portal: 'teacher'
        });
      }
    }

    const sessionId = crypto.randomBytes(16).toString('hex');
    const sessionClass = role === 'student' ? 'student' : 'staff';
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const token = jwt.sign(
      {
        _id: shadowUser._id,
        roleId: userDoc._id,
        name: userDoc.fullName || userDoc.name || '',
        username: userDoc.username,
        role: role,
        trackId: userDoc.trackId || shadowUser.trackId,
        dept: userDoc.department || userDoc.deptName || '',
        empId: userDoc.employeeNo || '',
        desig: userDoc.designation || '',
        regNo: userDoc.registerNo || '',
        sessionId,
        sessionClass,
        av: access.version
      },
      cfg.JWT_SECRET,
      { expiresIn: cfg.JWT_EXPIRES_IN || '24h' }
    );
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

    const rawLoc = req.body.location;
    const devCoords = (rawLoc && typeof rawLoc.latitude === 'number' && typeof rawLoc.longitude === 'number') ? {
      latitude: rawLoc.latitude,
      longitude: rawLoc.longitude,
      accuracy: rawLoc.accuracy || null,
      address: rawLoc.address || 'Development Environment'
    } : {
      latitude: null,
      longitude: null,
      accuracy: null,
      address: 'Development Environment'
    };

    const historyObj = {
      sessionId: sessionId,
      time: new Date(),
      current: 'Logged In',
      ip: clientDetails.ip,
      userAgent: clientDetails.userAgent,
      loginTime: new Date(),
      logoutTime: null,
      logoutMethod: null,
      deviceType: clientDevice.deviceType || clientDetails.deviceType,
      browser: clientDevice.browser || clientDetails.browser,
      os: clientDevice.os || clientDetails.os,
      status: 'success',
      deviceId,
      deviceName,
      deviceInstallId,
      deviceInfo: {
        installId: deviceInstallId,
        deviceId: deviceId,
        deviceName: deviceName,
        deviceType: clientDevice.deviceType || clientDetails.deviceType,
        browser: clientDevice.browser || clientDetails.browser,
        os: clientDevice.os || clientDetails.os,
        platform: clientDevice.platform || clientDetails.os,
        screen: clientDevice.screen || null,
        pixelRatio: clientDevice.pixelRatio || null,
        language: clientDevice.language || null,
        timezone: clientDevice.timezone || null,
        touchSupport: clientDevice.touchSupport !== undefined ? clientDevice.touchSupport : null,
        hardwareConcurrency: clientDevice.hardwareConcurrency || null,
        brand: clientDevice.brand || null,
        model: clientDevice.model || null
      },
      identityType: 'human',
      location: devCoords,
      authToken: tokenHash,
      createdAt: new Date(),
      active: true,
      expiresAt: expiresAt,
      lastActivity: new Date()
    };

    // Parallel session write
    await Promise.all([
      M.LoginSession.create({
        trackId: shadowUser.trackId,
        username: shadowUser.username,
        sessionId: sessionId,
        role: role,
        identityType: 'human',
        sessionClass: sessionClass,
        deviceTrackId: '',
        deviceId: deviceId,
        deviceInstallId: deviceInstallId,
        deviceName: deviceName,
        deviceInfo: historyObj.deviceInfo,
        ip: clientDetails.ip,
        ua: clientDetails.userAgent,
        userAgent: clientDetails.userAgent,
        location: historyObj.location,
        createdAt: historyObj.createdAt,
        loginTime: historyObj.loginTime,
        lastActivity: historyObj.lastActivity,
        expiresAt: expiresAt,
        active: true,
        authToken: tokenHash,
      }).catch(e => console.error('[dev-login LoginSession]', e.message)),

      M.LoginHistory.updateOne(
        { trackId: shadowUser.trackId },
        {
          $inc: { totalLogins: 1 },
          $set: {
            username: shadowUser.username,
            role: role,
            identityType: 'human',
            lastLogin: new Date(),
            failedLogins: 0,
            lockedUntil: null
          },
          $setOnInsert: { firstLogin: new Date() },
          $push: { history: { $each: [historyObj], $slice: -100 } }
        },
        { upsert: true }
      ).catch(e => console.error('[dev-login LoginHistory]', e.message)),

      M.User.updateOne(
        { _id: shadowUser._id },
        { $set: devAutoUnlocked ? { status: 'active', online: true, failedLogins: 0, lockedUntil: null } : { online: true, failedLogins: 0, lockedUntil: null } }
      ).catch(() => {})
    ]);

    const isAnyAdmin = Boolean(
      access.isAdmin ||
      access.isSudoAdmin ||
      access.isSuperAdmin ||
      access.isSubAdmin ||
      (access.flags && (access.flags.isSudo || access.flags.isSuper || access.flags.isSub || access.flags.isAdmin)) ||
      role === 'admin' ||
      role === 'sudo'
    );
    const bypassSelector = isPageStateHidden(pages, 'pageSelector') || (!isAnyAdmin && pages.pageSelector === 'disabled');
    const finalLanding = resolveSafeLanding({
      isAnyAdmin,
      isBootstrapPending: false,
      isDev: false,
      access,
      pages,
      userRole: role,
      userDoc
    });

    const specialsArr = Array.isArray(userDoc.specials) ? userDoc.specials : [];
    const isHod = access.flags.isHod;
    const isPrincipal = access.flags.isPrincipal;
    const ttSpecial = specialsArr.find(s => s.option === 'isTimeTableCoordinator');
    const isTimeTableCoordinator = role === 'teacher' ? !!ttSpecial : false;
    let TTdeptName = '';
    if (ttSpecial) {
      if (typeof ttSpecial.value === 'string' && ttSpecial.value.trim() && ttSpecial.value !== 'true') {
        TTdeptName = ttSpecial.value.trim();
      } else if (typeof ttSpecial.key === 'string' && ttSpecial.key.trim() && !ttSpecial.key.startsWith('isTimeTableCoordinator') && ttSpecial.key !== 'true') {
        TTdeptName = ttSpecial.key.trim();
      } else {
        TTdeptName = (userDoc.department || userDoc.deptName || '').trim();
      }
    }

    res.json({
      ok: true,
      token,
      sessionId,
      mustChangePassword: false,
      bootstrapPending: false,
      redirectTo: finalLanding,
      redirectUrl: finalLanding.startsWith('/') ? finalLanding : `/${finalLanding}`,
      sessionClass,
      role,
      identityType: 'human',
      bypassSelector,
      user: {
        _id: shadowUser._id,
        name: userDoc.fullName || userDoc.name || '',
        username: userDoc.username,
        role,
        active: true,
        dept: userDoc.department || userDoc.deptName || '',
        deptCode: userDoc.deptCode || '',
        mustChangePassword: false,
        bootstrapPending: false,
        isAdmin: access.isAdmin,
        isSudoAdmin: access.isSudoAdmin,
        isSuperAdmin: access.isSuperAdmin,
        isSubAdmin: access.isSubAdmin,
        accessRole: access.tier,
        landing: finalLanding,
        redirectTo: finalLanding,
        pageRights: access.pageRights,
        pages: access.pages || {},
        adminFlag: access.adminFlag,
        access: access.access,
        isHod,
        isPrincipal,
        isTimeTableCoordinator,
        TTdeptName,
        specials: specialsArr,
        preferences: userDoc.preferences || {},
      }
    });

    setImmediate(() => {
      const isSudo = Boolean(access && access.flags && access.flags.isSudo);
      const isAnyAdmin = Boolean(access.isAdmin || access.isSudoAdmin || access.isSuperAdmin || access.isSubAdmin || role === 'admin' || role === 'sudo');
      const actionName = role === 'student' ? 'Student Login (Dev)' : (isSudo ? 'Sudo Admin Login (Dev)' : (isAnyAdmin ? 'Admin Login (Dev)' : 'Teacher Login (Dev)'));
      const userRefId = userDoc.registerNo || userDoc.rollNo || userDoc.employeeNo || shadowUser.username;
      const userFirstLastName = (userDoc.firstName && userDoc.lastName)
        ? `${userDoc.firstName} ${userDoc.lastName}`.trim()
        : (userDoc.fullName || userDoc.username);
      const deviceSummary = `${deviceName || 'Dev Browser'} (ID: ${deviceId || 'N/A'})`;
      const locationSummary = devCoords.latitude ? `at coordinates (${devCoords.latitude.toFixed(4)}, ${devCoords.longitude.toFixed(4)})` : devCoords.address;

      logAction(
        shadowUser.trackId || userDoc.trackId || shadowUser._id,
        userFirstLastName,
        role,
        actionName,
        `${actionName} successful: ${userFirstLastName} [${userRefId}] signed in (${locationSummary}) via ${deviceSummary}`,
        'security',
        'info',
        clientDetails.ip,
        sessionId,
        {
          module: isSudo ? 'admin' : (role === 'teacher' ? 'teacher' : 'student'),
          subType: 'session',
          trackId: userDoc.trackId || shadowUser.trackId,
          deviceId,
          deviceInstallId,
          deviceName,
          deviceType: clientDevice.deviceType || clientDetails.deviceType,
          browser: clientDevice.browser || clientDetails.browser,
          os: clientDevice.os || clientDetails.os,
          deviceInfo: historyObj.deviceInfo,
          location: historyObj.location
        }
      ).catch(e => console.error('[dev-login logAction]', e.message));
    });
  } catch (err) {
    console.error('[Muster Dev Login Exception]:', err);
    res.status(500).json({ error: 'Dev login failed' });
  }
});

router.post('/logout', authMiddleware, validate(S['POST /logout']), async (req, res) => {
  try {
    const { trackId, sessionId } = req.user;
    const rawMethod = req.body && typeof req.body.method === 'string' ? req.body.method : 'manual';
    const method = ['auto', 'manual', 'forced', 'account_deactivated'].includes(rawMethod) ? rawMethod : 'manual';
    const now = new Date();

    // S7.2: Deactivate session in LoginSession and LoginHistory
    await Promise.all([
      M.LoginSession.updateOne(
        { sessionId },
        { $set: { active: false, logoutAt: now, logoutMethod: method } }
      ),
      M.LoginHistory.updateOne(
        { trackId: trackId, "history.sessionId": sessionId },
        {
          $set: {
            "history.$.logoutTime": now,
            "history.$.logoutMethod": method,
            "history.$.current": "Logged Out",
            "history.$.active": false
          }
        }
      )
    ]);

    // Update user online status if no active sessions remain
    const remainingActive = await M.LoginSession.countDocuments({ trackId, active: true });
    if (remainingActive === 0) {
      await M.User.updateOne({ trackId: trackId }, { $set: { online: false } });
    }

    setImmediate(() => {
      const u = req.user;
      if (u) {
        const roleName = u.role === 'student' ? 'Student' : (['admin', 'sudo'].includes(u.role) ? 'Admin' : 'Teacher');
        logAction(
          u.trackId || u._id,
          u.name || u.username,
          u.role,
          `${roleName} Logout`,
          `${roleName} ${u.name || u.username} logged out (${method})`,
          'security',
          'info',
          req.ip,
          sessionId,
          {
            module: u.role === 'student' ? 'student' : (['admin', 'sudo'].includes(u.role) ? 'admin' : 'teacher'),
            subType: 'session',
            trackId: u.trackId,
            req
          }
        ).catch(() => {});
      }
    });

    res.clearCookie('eams_refresh', { path: '/api/auth/refresh' });
    res.json({ message: 'Logged out successfully' });
  } catch (err) {
    res.status(500).json({ error: 'Logout failed' });
  }
});

// ── 15-Day Student Device Session Refresh ──
function getRefreshCookie(req) {
  if (req.cookies && req.cookies.eams_refresh) return req.cookies.eams_refresh;
  const rc = req.headers.cookie;
  if (rc) {
    const parts = rc.split(';');
    for (const part of parts) {
      const [k, v] = part.trim().split('=');
      if (k === 'eams_refresh') return decodeURIComponent(v || '');
    }
  }
  return null;
}

const usedChallengeNonces = new Map();
setInterval(() => {
  const cutoff = Date.now() - 120000;
  for (const [nonce, ts] of usedChallengeNonces.entries()) {
    if (ts < cutoff) usedChallengeNonces.delete(nonce);
  }
}, 60000).unref();

/**
 * GET /api/auth/device-challenge
 * Returns fresh HMAC-signed challenge nonce for device signature verification
 */
router.get('/device-challenge', validate(S['GET /device-challenge']), (req, res) => {
  const random = crypto.randomBytes(16).toString('hex');
  const ts = Date.now();
  const hmac = crypto.createHmac('sha256', cfg.JWT_SECRET).update(`${random}:${ts}`).digest('hex');
  const nonce = `${random}.${ts}.${hmac}`;
  res.json({ ok: true, nonce });
});

/**
 * POST /api/auth/refresh
 * Requires both refresh cookie and valid ECDSA device signature over nonce
 * Returns fresh 24-hour access token without password prompt for 15 days
 */
router.post('/refresh', validate(S['POST /refresh']), async (req, res) => {
  try {
    const rawRefreshToken = getRefreshCookie(req);
    if (!rawRefreshToken) {
      return res.status(401).json({ error: 'Refresh cookie missing or expired', code: 'REFRESH_COOKIE_MISSING' });
    }

    const { deviceTrackId, studentTrackId, nonce, signature } = req.body;
    if (!nonce || !signature) {
      return res.status(400).json({ error: 'Challenge nonce and device signature are required', code: 'DEVICE_PROOF_REQUIRED' });
    }

    // Verify challenge nonce format, HMAC signature, and freshness (< 120s)
    const parts = String(nonce).split('.');
    if (parts.length !== 3) {
      return res.status(401).json({ error: 'Invalid challenge nonce', code: 'NONCE_INVALID' });
    }
    const [random, tsStr, sig] = parts;
    const ts = Number(tsStr);
    if (isNaN(ts) || Math.abs(Date.now() - ts) > 120000) {
      return res.status(401).json({ error: 'Challenge nonce expired. Please try again.', code: 'NONCE_EXPIRED' });
    }
    const expectedHmac = crypto.createHmac('sha256', cfg.JWT_SECRET).update(`${random}:${ts}`).digest('hex');
    const _sigA = Buffer.from(String(sig || ''), 'utf8');
    const _sigB = Buffer.from(String(expectedHmac || ''), 'utf8');
    if (_sigA.length !== _sigB.length || !crypto.timingSafeEqual(_sigA, _sigB)) {
      return res.status(401).json({ error: 'Invalid challenge signature', code: 'NONCE_INVALID' });
    }

    // Single-use replay protection
    if (usedChallengeNonces.has(nonce)) {
      return res.status(401).json({ error: 'Challenge nonce already used', code: 'NONCE_REPLAYED' });
    }
    usedChallengeNonces.set(nonce, ts);

    // Validate refresh cookie against active LoginSession
    const refreshHash = crypto.createHash('sha256').update(rawRefreshToken).digest('hex');
    const loginSession = await M.LoginSession.findOne({
      refreshHash,
      active: true,
      sessionClass: 'student-device'
    }, null, { sanitizeFilter: true });

    if (!loginSession) {
      return res.status(401).json({ error: 'Active student device session not found. Please sign in again.', code: 'SESSION_NOT_FOUND' });
    }

    if (loginSession.expiresAt && loginSession.expiresAt < new Date()) {
      return res.status(401).json({ error: '15-day session limit reached. Please sign in again with your password.', code: 'SESSION_EXPIRED' });
    }

    // M11: Bind device & student identity strictly to the refresh session owner
    if (studentTrackId && loginSession.trackId && String(studentTrackId) !== String(loginSession.trackId)) {
      return res.status(401).json({ error: 'Student mismatch for session', code: 'STUDENT_MISMATCH' });
    }
    if (deviceTrackId && loginSession.deviceTrackId && String(deviceTrackId) !== String(loginSession.deviceTrackId)) {
      return res.status(401).json({ error: 'Device mismatch for session', code: 'DEVICE_MISMATCH' });
    }

    const targetDeviceTrackId = loginSession.deviceTrackId || deviceTrackId;
    if (!loginSession.trackId || !targetDeviceTrackId) {
      return res.status(401).json({ error: 'Session is missing bound device identity', code: 'DEVICE_NOT_BOUND' });
    }

    const studentDevice = await M.StudentDevice.findOne({
      status: 'TRUSTED',
      studentTrackId: loginSession.trackId,
      deviceTrackId: targetDeviceTrackId
    }, null, { sanitizeFilter: true }).lean();
    if (!studentDevice || !studentDevice.publicKeyJwk) {
      return res.status(401).json({ error: 'Registered trusted device not found or inactive', code: 'DEVICE_NOT_TRUSTED' });
    }

    // Verify cryptographic signature over nonce using stored public key
    try {
      const pubKey = crypto.createPublicKey({ key: studentDevice.publicKeyJwk, format: 'jwk' });
      const verify = crypto.createVerify('SHA256');
      verify.update(nonce);
      const isValid = verify.verify({ key: pubKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'hex'));
      if (!isValid) {
        return res.status(401).json({ error: 'Device signature verification failed', code: 'INVALID_SIGNATURE' });
      }
    } catch (verErr) {
      return res.status(401).json({ error: 'Error verifying cryptographic signature', code: 'INVALID_SIGNATURE' });
    }

    // A1: Allow temporary login locks (with lockedUntil), block only administrative inactive/suspended/manual locks
    const studentDoc = await M.Student.findById(studentDevice.studentId).lean();
    const userDoc = await M.User.findOne({ trackId: loginSession.trackId }).lean();
    if (
      !studentDoc ||
      studentDoc.trackId !== loginSession.trackId ||
      !userDoc ||
      isShadowStatusAdminBlocked(userDoc) ||
      studentDoc.active === false
    ) {
      return res.status(401).json({ error: 'Account is inactive, locked, or not found', code: 'ACCOUNT_INACTIVE' });
    }

    const [secSettingsMap, maintSnapshot] = await Promise.all([
      getSettings(['security']),
      getAuthMaintenanceSnapshot()
    ]);
    const secSettings = secSettingsMap.security || {};
    const refreshAccess = resolveAccess('student', studentDoc, { env: cfg.NODE_ENV, now: new Date() });
    const refreshMaintGate = evaluateAuthMaintenanceBlock({
      user: { ...studentDoc, _id: studentDoc._id, role: 'student', trackId: studentDoc.trackId || userDoc.trackId },
      access: refreshAccess,
      snapshot: maintSnapshot
    });
    if (refreshMaintGate.blocked) {
      if (refreshMaintGate.retryAfter) res.set('Retry-After', String(refreshMaintGate.retryAfter));
      return res.status(refreshMaintGate.status || 503).json(refreshMaintGate.body);
    }
    if (secSettings.forcePasswordChange !== false && studentDoc.mustChangePassword) {
      const pwChangeToken = createPwChangeToken({
        _id: userDoc._id,
        roleId: studentDoc._id,
        username: studentDoc.username || userDoc.username,
        role: 'student',
        trackId: studentDoc.trackId || userDoc.trackId
      });
      return res.status(403).json({
        ok: false,
        requiresPasswordChange: true,
        mustChangePassword: true,
        code: 'PASSWORD_CHANGE_REQUIRED',
        error: 'Password change required: You must change your temporary password before signing in.',
        pwChangeToken,
        user: {
          name: studentDoc.fullName || studentDoc.name || '',
          username: studentDoc.username || userDoc.username,
          role: 'student',
          accessRole: 'student',
          hasEmail: Boolean(studentDoc.email && String(studentDoc.email).includes('@'))
        }
      });
    }

    // Refresh lastActivity on session
    loginSession.lastActivity = new Date();
    await loginSession.save();

    // Issue fresh 24-hour access token
    const token = jwt.sign(
      {
        _id: userDoc._id,
        roleId: studentDoc._id,
        name: studentDoc.fullName || studentDoc.name || '',
        username: userDoc.username,
        role: 'student',
        trackId: userDoc.trackId,
        dept: studentDoc.department || studentDoc.deptName || '',
        regNo: studentDoc.registerNo || '',
        sessionId: loginSession.sessionId,
        sessionClass: 'student-device'
      },
      cfg.JWT_SECRET,
      { expiresIn: cfg.JWT_EXPIRES_IN || '24h' }
    );

    return res.json({
      ok: true,
      token,
      sessionId: loginSession.sessionId,
      sessionClass: 'student-device',
      role: 'student',
      user: {
        _id: userDoc._id,
        name: studentDoc.fullName || studentDoc.name || '',
        username: userDoc.username,
        role: 'student',
        active: true,
        dept: studentDoc.department || studentDoc.deptName || '',
        deptCode: studentDoc.deptCode || '',
        regNo: studentDoc.registerNo || '',
        landing: 'student.html',
        redirectTo: 'student.html'
      }
    });
  } catch (err) {
    console.error('[Device Refresh Error]:', err);
    return res.status(500).json({ error: 'Internal server error refreshing session' });
  }
});

// ── GET /api/auth/access — Active Access Authority ──
router.get('/access', authMiddleware, validate(S['GET /access']), asyncHandler(async (req, res, next) => {
  try {
    const userRole = req.user?.role || (req.session?.sessionClass === 'student-device' ? 'student' : 'teacher');
    const access = req.access || resolveAccess(userRole, req.user, { env: cfg.NODE_ENV });

    if (req.user?.mustChangePassword && req.user?.forcePasswordChange !== false) {
      return res.json({
        ok: true,
        mustChangePassword: true,
        code: 'PASSWORD_CHANGE_REQUIRED',
        pwChangeToken: createPwChangeToken(req.user),
        user: {
          trackId: req.user.trackId,
          username: req.user.username,
          name: req.user.name,
          fullName: req.user.fullName,
          role: req.user.role,
          accessRole: access.tier || req.user.role,
          mustChangePassword: true
        },
        accessRole: access.tier || req.user.role,
        security: {
          forcePasswordChange: true
        }
      });
    }

    const pages = buildPagesDictionary ? buildPagesDictionary(req.user, access) : (access.pages || {});
    // Timetable shares:
    // - Non-coordinator with active Edit share gets Timetable Matrix-only access on /timetable (Workspace Hub hidden).
    // - View/Comment-only sharees do NOT get pages.timetable; they use /timetable/share/... instead.
    if (pages && req.user && req.user.role !== 'student' && req.user.kind !== 'student') {
      try {
        const activeShares = await ttAccess.getActiveSharesForUser(req.user);
        if (!pages.timetable) {
          const hasEditShare = activeShares.some(s => ttAccess.normalizeShareLevel(s.level) === 'edit');
          if (hasEditShare) {
            pages.timetable = {
              module: '+grid',
              actions: ['view', 'edit'],
              scope: 'shared',
              dept: req.user.department || req.user.deptName || null,
              deptId: req.user.deptId || null,
              allowedTabs: ['grid'],
              via: 'share:edit',
              hideWorkspaceHub: true
            };
          }
        }
        if (activeShares.length > 0 || pages.timetable) {
          pages['timetable-share'] = {
            module: '*',
            actions: ['view', 'comment'],
            scope: 'shared',
            dept: req.user.department || req.user.deptName || null,
            deptId: req.user.deptId || null,
            allowedTabs: ['*']
          };
        }
      } catch (ttErr) {
        console.warn('[GET /api/auth/access] timetable share check failed:', ttErr.message);
      }
    }
    // Bulk imports: class advisors in a department where "Class advisors can use Bulk imports" is on,
    // and staff an import is shared with, may open the page. Every bulk route still checks the
    // action on the server (services/bulk/access.js requireBulk + loadBatch).
    if (pages && !pages.bulk && req.user && req.user.role === 'teacher') {
      try {
        const bulkAccess = require('../services/bulk/access');
        const adv = await bulkAccess.enabledAdvisorScope(req.user, req);
        const shared = adv ? false : await M.BulkImportBatch.exists({ 'shares.userId': req.user._id });
        if (adv || shared) {
          pages.bulk = { module: '-dept', actions: ['view', 'create'], scope: 'own', dept: req.user.department || null, allowedTabs: ['*'], via: adv ? 'advisor' : 'shared' };
        }
      } catch (bulkErr) {
        console.warn('[GET /api/auth/access] bulk advisor check failed:', bulkErr.message);
      }
    }
    const accessRole = access.tier || req.user?.role || (userRole === 'student' ? 'student' : 'staff');
    const flags = access.flags || {};
    const landing = access.landing || (userRole === 'student' ? 'student.html' : 'teacher.html');
    const accessVersion = Number(req.user?.accessVersion || req.user?.pageRights?.version || access.version || 0);
    const sessionExpiresAt = req.session?.expiresAt || null;
    const maintenancePhase = await systemMaintenanceService.getPublicMaintenanceStatus().catch(() => null);

    // Resolve comprehensive grants list (including disabled grants for R6 locked cards)
    const rawPr = req.user?.rawPageRights || req.user?.pageRights;
    let grants = [];
    if (Array.isArray(rawPr)) {
      grants = rawPr.slice();
    } else if (rawPr && Array.isArray(rawPr.grants)) {
      grants = rawPr.grants.slice();
    } else if (Array.isArray(access.pageRights)) {
      grants = access.pageRights.slice();
    }

    // For Super Admin: if bulk grant is not explicitly present, ensure bulk grant entry exists with enabled: false
    if (flags.isSuper && !grants.some(g => g && g.page === 'bulk')) {
      grants.push({
        page: 'bulk',
        module: '-dept',
        scope: 'department',
        deptId: req.user.deptId || null,
        dept: req.user.department || req.user.deptName || '',
        actions: ['view', 'create'],
        enabled: false
      });
    }

    res.json({
      ok: true,
      user: {
        trackId: req.user.trackId,
        username: req.user.username,
        name: req.user.name,
        fullName: req.user.fullName,
        role: req.user.role,
        department: req.user.department || req.user.deptName || '',
        deptId: req.user.deptId || null,
        bootstrapPending: Boolean(req.user.bootstrapPending),
        mustChangePassword: Boolean(req.user.mustChangePassword),
        accessRole,
        isTimeTableCoordinator: Boolean(req.user.isTimeTableCoordinator || access.isTimeTableCoordinator),
        TTdeptName: req.user.TTdeptName || '',
        isHod: Boolean(req.user.isHod || access.isHod),
        isPrincipal: Boolean(req.user.isPrincipal || access.isPrincipal),
        pages: pages || access.pages || {},
        preferences: req.user?.preferences || {}
      },
      access,
      accessRole,
      flags,
      pages,
      grants,
      landing,
      accessVersion,
      sessionExpiresAt,
      maintenancePhase,
      bootstrapPending: Boolean(req.user?.bootstrapPending),
      mustChangePassword: Boolean(req.user?.mustChangePassword),
      security: {
        forcePasswordChange: req.user?.forcePasswordChange !== false
      }
    });
  } catch (err) {
    console.error('[GET /api/auth/access error]:', err);
    return next(err);
  }
}));

router.post('/ping', authMiddleware, validate(S['POST /ping']), async (req, res) => {
  const userRole = req.user?.role || (req.session?.sessionClass === 'student-device' ? 'student' : 'teacher');
  const access = req.access || resolveAccess(userRole, req.user, { env: cfg.NODE_ENV });
  const accessVersion = Number(req.user?.accessVersion || req.user?.pageRights?.version || access.version || 0);
  res.json({
    success: true,
    expiresAt: req.session?.expiresAt || null,
    accessVersion,
    settingsVersion: getSettingsVersion()
  });
});

function escapeEmailHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function dispatchPasswordChangedEmail({ user, settingsMap, ip } = {}) {
  try {
    if (!user) return false;
    const toEmail = String(user.email || '').trim();
    if (!toEmail || !toEmail.includes('@')) return false;

    const mailerCfg = settingsMap?.mailer || {};
    const isMailEnabled = mailerCfg.enabled !== false && mailerCfg.provider !== 'none';
    if (!isMailEnabled) return false;

    const instName = String(settingsMap?.institution?.institutionName || '').trim() || 'Muster';
    const displayName = (user.firstName && user.lastName)
      ? `${user.firstName} ${user.lastName}`.trim()
      : (user.fullName || user.name || user.username || 'User');
    const changedAtStr = new Date().toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      dateStyle: 'medium',
      timeStyle: 'short'
    });
    const subject = `${instName} – Password Changed Confirmation`;
    const text = [
      `Hello ${displayName},`,
      '',
      `The password for your Muster account (@${user.username}) was successfully updated on ${changedAtStr} IST.`,
      ip ? `Request IP: ${ip}` : '',
      '',
      'You can now sign in with your new password.',
      'If you did not perform this change, please contact your administrator immediately.'
    ].filter(Boolean).join('\n');

    const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="font-family:'Segoe UI',Arial,sans-serif;background:#f4f7f4;margin:0;padding:24px;color:#1a2e1a;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:14px;border:1px solid #a5d6a7;overflow:hidden;">
    <div style="background:linear-gradient(135deg,#1b5e20,#2e7d32);color:#ffffff;padding:22px 24px;">
      <h2 style="margin:0;font-size:18px;font-weight:700;">Password Changed Successfully</h2>
      <p style="margin:4px 0 0;font-size:12.5px;opacity:0.9;">${escapeEmailHtml(instName)} &middot; Muster Security</p>
    </div>
    <div style="padding:24px;">
      <p style="margin:0 0 12px;font-size:14px;">Hello <strong>${escapeEmailHtml(displayName)}</strong>,</p>
      <p style="margin:0 0 16px;font-size:13.5px;line-height:1.6;color:#385a38;">
        Your Muster account password for <strong>@${escapeEmailHtml(user.username)}</strong> was changed on <strong>${escapeEmailHtml(changedAtStr)} IST</strong>.
      </p>
      ${ip ? `<p style="margin:0 0 16px;font-size:12px;color:#5a7a5a;">Request IP: <code>${escapeEmailHtml(ip)}</code></p>` : ''}
      <div style="background:#e8f5e9;border:1px solid #a5d6a7;border-radius:10px;padding:12px 14px;font-size:12.5px;color:#1b5e20;">
        Please sign in again using your new password. If you did not make this change, contact your administrator immediately.
      </div>
    </div>
  </div>
</body>
</html>`.trim();

    sendGenericMail({ to: toEmail, subject, text, html }).catch(err => {
      console.warn('[Auth] Password change confirmation email failed:', err.message);
    });
    return true;
  } catch (err) {
    console.warn('[Auth] dispatchPasswordChangedEmail error:', err.message);
    return false;
  }
}

async function performPasswordUpdate({
  roleDoc,
  role,
  currentPassword,
  newPassword,
  ip,
  sessionId = '',
  excludeSessionId = null,
  userId = null
}) {
  const passwordDoc = roleDoc.trackId ? await M.Password.findOne({ trackId: roleDoc.trackId }).lean() : null;
  const currentHash = passwordDoc?.hash || roleDoc.password;
  const match = currentHash ? await bcrypt.compare(currentPassword, currentHash) : false;
  if (!match) {
    return { ok: false, status: 401, error: 'Current password incorrect' };
  }

  if (currentPassword === newPassword) {
    return { ok: false, status: 400, error: 'New Password cannot be same as Current Password' };
  }

  const settingsMap = await getSettings(['security', 'mailer', 'institution']);
  const requireStrong = settingsMap?.security?.requireStrongPassword !== false;
  const validation = validatePassword(newPassword, requireStrong, roleDoc.username);
  if (!validation.isValid) {
    return { ok: false, status: 400, error: validation.error };
  }

  const history = (passwordDoc?.passwordHistory?.length ? passwordDoc.passwordHistory : roleDoc.passwordHistory) || [];
  for (const prev of history.slice(-5)) {
    const prevMatch = await bcrypt.compare(newPassword, prev.hash);
    if (prevMatch) {
      return { ok: false, status: 400, error: 'You cannot reuse any of your recent 5 passwords.' };
    }
  }

  await setPassword(roleDoc, newPassword, {
    mustChangePassword: false,
    excludeSessionId,
    logoutMethod: 'password_change',
    userId
  });
  invalidateUserStatusCache(roleDoc.trackId);

  const emailDispatched = dispatchPasswordChangedEmail({ user: roleDoc, settingsMap, ip });

  await logAction(
    roleDoc.trackId || userId,
    roleDoc.fullName || roleDoc.name || roleDoc.username,
    role || roleDoc.role || 'teacher',
    'Password Changed',
    'User changed their password',
    'security',
    'info',
    ip,
    sessionId,
    { module: 'system', subType: 'security', trackId: roleDoc.trackId }
  ).catch(() => {});

  return { ok: true, emailDispatched };
}

router.post('/force-change-password', validate(S['POST /force-change-password']), authLimiter, async (req, res) => {
  try {
    const header = req.headers.authorization || '';
    const parts = header.split(' ');
    if (parts.length !== 2 || parts[0] !== 'Bearer') {
      return res.status(401).json({ error: 'Password change session token is required' });
    }

    let decoded;
    try {
      decoded = verifyPwChangeToken(parts[1]);
    } catch (tokErr) {
      return res.status(tokErr.status || 401).json({ error: tokErr.message });
    }

    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Both current password and new password are required' });
    }

    const model = getRoleModel(decoded.role);
    if (!model) return res.status(400).json({ error: 'Invalid role model' });

    const [roleDoc, shadowUser] = await Promise.all([
      model.findOne({ username: decoded.username }, null, { sanitizeFilter: true }).select('+password +passwordHistory'),
      M.User.findOne({ username: decoded.username }, null, { sanitizeFilter: true }).select('status lockedUntil trackId').lean()
    ]);

    if (!roleDoc || roleDoc.active === false || isShadowStatusAdminBlocked(shadowUser)) {
      return res.status(401).json({ error: 'Account is inactive, suspended, or not found.' });
    }

    const result = await performPasswordUpdate({
      roleDoc,
      role: decoded.role,
      currentPassword,
      newPassword,
      ip: req.ip,
      sessionId: '',
      excludeSessionId: null,
      userId: shadowUser?._id || roleDoc._id
    });

    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }

    consumePwChangeToken(decoded.jti, decoded.exp);

    return res.json({
      ok: true,
      message: 'Password updated successfully. Please sign in again with your new password.',
      emailDispatched: result.emailDispatched
    });
  } catch (err) {
    console.error('[Muster Force Password Change Exception]:', err);
    return res.status(500).json({ error: 'Password updation failed.' });
  }
});

router.post('/change-password', authMiddleware, validate(S['POST /change-password']), authLimiter, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Both current password and new password are required' });
    }

    const model = getRoleModel(req.user.role);
    if (!model) return res.status(400).json({ error: 'Invalid role model' });

    const user = await model.findOne({ username: req.user.username }, null, { sanitizeFilter: true }).select('+password +passwordHistory');
    if (!user) return res.status(404).json({ error: 'User not found' });

    const result = await performPasswordUpdate({
      roleDoc: user,
      role: req.user.role,
      currentPassword,
      newPassword,
      ip: req.ip,
      sessionId: req.user.sessionId,
      excludeSessionId: req.user.sessionId,
      userId: req.user._id
    });

    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }

    res.json({
      ok: true,
      message: 'Password updated successfully',
      emailDispatched: result.emailDispatched
    });
  } catch (err) { res.status(500).json({ error: 'Password updation failed.' }); }
});

// POST /api/auth/report-unknown - Report suspicious login and terminate sessions
router.post('/report-unknown', authMiddleware, validate(S['POST /report-unknown']), authLimiter, async (req, res) => {
  try {
    const { sessionId } = req.body;

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name || req.user.username,
      req.user.role,
      'Unknown Login Reported',
      sessionId ? `Session ${sessionId} reported as suspicious` : 'Unknown session reported',
      'security',
      'warning',
      req.ip,
      sessionId || req.user.sessionId,
      { module: 'system', subType: 'security', trackId: req.user.trackId }
    );

    // Flag account as requiring mandatory password change without discarding credentials (Checklist S16)
    const model = getRoleModel(req.user.role);
    const userDoc = await model.findOne({ username: req.user.username });
    if (userDoc) {
      userDoc.mustChangePassword = true;
      await userDoc.save();
    }

    // Terminate all active user sessions (S7.2: LoginSession + LoginHistory)
    const now = new Date();
    await Promise.all([
      M.LoginSession.updateMany(
        { trackId: req.user.trackId, active: true },
        { $set: { active: false, logoutAt: now, logoutMethod: "forced" } }
      ),
      M.LoginHistory.updateOne(
        { trackId: req.user.trackId },
        { $set: { "history.$[].active": false, "history.$[].current": "Logged Out", "history.$[].logoutMethod": "forced", "history.$[].logoutTime": now } }
      ),
      M.User.updateOne({ trackId: req.user.trackId }, { $set: { online: false } })
    ]);

    res.json({ message: 'Account secured. All sessions terminated. Please login again.' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to process report.' });
  }
});

router.post('/verify-password', authMiddleware, validate(S['POST /verify-password']), authLimiter, async (req, res) => {
  try {
    const { password } = req.body;
    if (!password) return res.status(400).json({ verified: false, error: 'Password required' });

    const model = getRoleModel(req.user.role);
    if (!model) return res.status(400).json({ verified: false, error: 'Invalid role model' });

    const user = await model.findOne({ username: req.user.username }, null, { sanitizeFilter: true }).select('+password');
    if (!user) return res.status(404).json({ verified: false, error: 'User not found' });

    const passwordDoc = user.trackId ? await M.Password.findOne({ trackId: user.trackId }).lean() : null;
    const currentHash = passwordDoc?.hash || user.password;
    const match = currentHash ? await bcrypt.compare(password, currentHash) : false;
    if (!match) return res.status(401).json({ verified: false, error: 'Incorrect password' });

    res.json({ verified: true });
  } catch (err) { res.status(500).json({ verified: false, error: 'Password verification failed.' }); }
});

router.get('/check', authMiddleware, validate(S['GET /check']), async (req, res) => {
  try {
    const { trackId, sessionId } = req.user;

    let session = await M.LoginSession.findOne({ sessionId }, null, { sanitizeFilter: true }).lean();
    if (!session) {
      const loginHistory = await M.LoginHistory.findOne({ trackId }).lean();
      const histObj = (loginHistory?.history || []).find(h => h.sessionId === sessionId);
      if (histObj) session = histObj;
    }

    if (!session) return res.status(401).json({ error: 'Session not found' });
    if (!session.active || session.logoutAt || session.current === 'Logged Out') {
      return res.status(401).json({ error: 'Session is inactive' });
    }

    // F7 + F1: Use shared session policy (default 24h max, preserve student-device expiresAt, check expiry BEFORE extending)
    const secSettings = (await getSettings(['security'])).security || {};
    const {
      isStudentDevice,
      isSessionTimeoutEnabled,
      idleTimeoutMs,
      maxSessionLifetimeMs
    } = computeSessionPolicy(session, {
      role: req.user?.role,
      isSudo: Boolean(req.user?.isSudoAdmin || req.access?.flags?.isSudo),
      secSettings
    });

    const sessionAge = Date.now() - new Date(session.createdAt || session.loginTime || session.time).getTime();
    if (isSessionTimeoutEnabled && sessionAge > maxSessionLifetimeMs) {
      await Promise.all([
        M.LoginSession.updateOne({ sessionId }, { $set: { active: false, logoutAt: new Date(), logoutMethod: 'auto' } }),
        M.LoginHistory.updateOne(
          { trackId, "history.sessionId": sessionId },
          { $set: { "history.$.current": "Logged Out", "history.$.active": false, "history.$.logoutTime": new Date(), "history.$.logoutMethod": "auto" } }
        ),
        M.User.updateOne({ trackId }, { $set: { online: false } })
      ]);
      return res.status(401).json({ error: 'Session maximum lifetime exceeded. Please login again.' });
    }

    // Check explicit expiresAt and idle timeout BEFORE extending
    if (session.expiresAt && new Date(session.expiresAt).getTime() <= Date.now()) {
      await Promise.all([
        M.LoginSession.updateOne({ sessionId }, { $set: { active: false, logoutAt: new Date(), logoutMethod: 'auto' } }),
        M.LoginHistory.updateOne(
          { trackId, "history.sessionId": sessionId },
          { $set: { "history.$.current": "Logged Out", "history.$.active": false, "history.$.logoutTime": new Date(), "history.$.logoutMethod": "auto" } }
        ),
        M.User.updateOne({ trackId }, { $set: { online: false } })
      ]);
      return res.status(401).json({
        error: 'Session expired, Login Again'
      });
    }

    if (isSessionTimeoutEnabled && !isStudentDevice) {
      const lastAct = session.lastActivity ? new Date(session.lastActivity).getTime() : new Date(session.createdAt || session.loginTime || session.time || Date.now()).getTime();
      if (Date.now() - lastAct > idleTimeoutMs) {
        await Promise.all([
          M.LoginSession.updateOne({ sessionId }, { $set: { active: false, logoutAt: new Date(), logoutMethod: 'auto' } }),
          M.LoginHistory.updateOne(
            { trackId, "history.sessionId": sessionId },
            { $set: { "history.$.current": "Logged Out", "history.$.active": false, "history.$.logoutTime": new Date(), "history.$.logoutMethod": "auto" } }
          ),
          M.User.updateOne({ trackId }, { $set: { online: false } })
        ]);
        return res.status(401).json({ error: 'Session expired due to inactivity. Please login again.' });
      }
    }

    // Extend only valid, non-device sessions when near expiry (never touch 15-day student-device expiresAt)
    if (!isStudentDevice && isSessionTimeoutEnabled && session.expiresAt && (new Date(session.expiresAt).getTime() - Date.now() <= 5 * 60 * 1000)) {
      const newExpires = new Date(Date.now() + idleTimeoutMs);
      session.expiresAt = newExpires;
      await Promise.all([
        M.LoginSession.updateOne({ sessionId }, { $set: { expiresAt: newExpires, lastActivity: new Date() } }),
        M.LoginHistory.updateOne({ trackId, "history.sessionId": sessionId }, { $set: { "history.$.expiresAt": newExpires, "history.$.lastActivity": new Date() } })
      ]);
    }

    res.json({
      active: true,
      expiresAt: session.expiresAt
    });
  } catch (err) {
    return res.status(500).json({ error: 'Server error' });
  }
});

router.get('/login-history', authMiddleware, validate(S['GET /login-history']), async (req, res) => {
  try {
    const loginHistory = await M.LoginHistory.findOne({ trackId: req.user.trackId });
    if (!loginHistory) return res.json({ history: [], firstLogin: null, lastLogin: null });

    res.json({
      history: loginHistory.history.map(h => ({
        time: h.time || h.createdAt,
        device: (h.browser || 'Unknown') + ' on ' + (h.os || 'Unknown'),
        ip: h.ip || '—',
        location: h.location?.address || (h.location?.latitude ? `${h.location.latitude}, ${h.location.longitude}` : ''),
        type: (h.deviceType || '').toLowerCase() === 'mobile' ? 'mobile' : 'web',
        current: h.active && h.current === 'Logged In',
        logoutMethod: h.logoutMethod || '',
        sessionId: h.sessionId,
      })),
      firstLogin: loginHistory.firstLogin,
      lastLogin: loginHistory.lastLogin,
    });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/logout-all', authMiddleware, validate(S['POST /logout-all']), async (req, res) => {
  try {
    const { trackId, role, username } = req.user;
    const now = new Date();

    await logAction(
      req.user._id,
      req.user.name || username,
      role,
      'Logout All Devices',
      'User logged out of all devices',
      'security',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'system', subType: 'session', trackId }
    );

    await Promise.all([
      M.LoginSession.updateMany(
        { trackId, active: true },
        { $set: { active: false, logoutAt: now, logoutMethod: "forced" } }
      ),
      M.LoginHistory.updateOne(
        { trackId },
        { $set: { "history.$[].active": false, "history.$[].current": "Logged Out", "history.$[].logoutTime": now, "history.$[].logoutMethod": "forced" } }
      ),
      M.User.updateOne({ trackId }, { $set: { online: false } })
    ]);

    res.clearCookie('eams_refresh', { path: '/api/auth/refresh' });
    res.json({ message: 'Logged out from all devices' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to logout from all devices' });
  }
});



module.exports = router;