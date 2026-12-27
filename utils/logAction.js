const M = require('../models');
const { encryptLog } = require('./logCrypto');
const { actorRole } = require('./access');

async function getNextLogTrackId() {
  try {
    const counter = await M.Counter.findByIdAndUpdate(
      'logTrackId',
      { $inc: { seq: 1 } },
      { returnDocument: 'after', upsert: true }
    );
    return `TR-LOG-${String(counter.seq).padStart(6, '0')}`;
  } catch (err) {
    const fallbackSeq = Date.now().toString().slice(-6);
    return `TR-LOG-${fallbackSeq}`;
  }
}

const { normalizeIp } = require('./clientIp');

/**
 * Cap and strip potentially unsafe characters (HTML tags, angle brackets, quotes, control chars)
 * from audit log fields (e.g. deviceName, deviceId, identifier, userName).
 * @param {*} val - Value to sanitize
 * @param {number} [maxLen=100] - Maximum length cap
 * @returns {string} Sanitized string
 */
function sanitizeLogField(val, maxLen = 100) {
  if (val === null || val === undefined) return '';
  const str = typeof val === 'string' ? val : String(val);
  return str
    .replace(/<[^>]*>/g, '')         // strip HTML tags
    .replace(/[<>'"]/g, '')          // strip brackets and quotes
    .replace(/[\x00-\x1f\x7f]/g, '')  // strip control characters
    .trim()
    .slice(0, maxLen);
}

const mongoose = require('mongoose');

const LOG_SNAPSHOT_MAX_BYTES = 64 * 1024;
const LOG_SNAPSHOT_MAX_DEPTH = 8;

function capSnapshotDepth(val, depth = 0) {
  if (val === null || val === undefined) return null;
  if (typeof val !== 'object') return val;
  if (val instanceof Date) return val;
  if (depth >= LOG_SNAPSHOT_MAX_DEPTH) return '[DepthLimit]';
  if (Array.isArray(val)) {
    return val.slice(0, 200).map(item => capSnapshotDepth(item, depth + 1));
  }
  const out = {};
  const keys = Object.keys(val);
  for (let i = 0; i < Math.min(keys.length, 200); i++) {
    const k = keys[i];
    out[k] = capSnapshotDepth(val[k], depth + 1);
  }
  return out;
}

function capLogChanges(raw) {
  const capped = capSnapshotDepth(raw || { before: null, after: null }, 0);
  try {
    const bytes = Buffer.byteLength(JSON.stringify(capped), 'utf8');
    if (bytes > LOG_SNAPSHOT_MAX_BYTES) {
      return { before: '[Truncated >64KB]', after: '[Truncated >64KB]', truncated: true, originalBytes: bytes };
    }
  } catch (_) {
    return { before: null, after: null };
  }
  return capped;
}

/**
 * Callers pass the account role, and a Sudo Admin's account is a teacher's. The actor is the user of the request when the
 * caller gave it, else the record with this id.
 */
async function roleOfActor(role, userId, actor) {
  if (role !== 'teacher') return role;
  try {
    let user = actor && actor.role ? actor : null;
    if (!user && userId) {
      user = await M.Teacher.findOne(mongoose.isValidObjectId(userId) ? { _id: userId } : { trackId: String(userId) })
        .select('role specials pageRights adminFlag designation deptId').lean();
    }
    return actorRole(user) === 'Sudo Admin' ? 'Sudo Admin' : role;
  } catch {
    return role;
  }
}

async function logAction(userId, userName, role, action, details, category, severity, ip, sessionId, opts = {}) {
  try {
    let actorUser = null;
    if (userId && typeof userId === 'object' && !mongoose.isValidObjectId(userId)) {
      const obj = userId;
      // Support both { user, ... } and { req, ... } or accidental Express req first-arg calls (F8)
      const looksLikeReq = Boolean(obj.headers && (obj.method || obj.originalUrl || obj.url));
      const actor = obj.user || (looksLikeReq ? obj.user : null) || obj.req?.user || null;
      const reqObj = looksLikeReq ? obj : (obj.req || null);
      actorUser = actor;
      userId = obj.userId || actor?.trackId || actor?._id || obj.trackId || '';
      userName = obj.userName || actor?.name || actor?.fullName || actor?.username || '';
      role = obj.role || actor?.role || '';
      action = (looksLikeReq && typeof userName === 'string' && typeof arguments[1] === 'string') ? arguments[1] : (obj.action || '');
      details = obj.details || obj.description || '';
      category = obj.category || 'data';
      severity = obj.severity || 'info';
      ip = obj.ip || reqObj?.ip || '';
      sessionId = obj.sessionId || actor?.sessionId || '';
      opts = obj.opts || (looksLikeReq && typeof arguments[2] === 'object' ? { ...arguments[2], req: obj } : obj);
    }
    role = await roleOfActor(role, userId, actorUser || opts.req?.user);
    const logTrackId = await getNextLogTrackId();
    const cleanIp = normalizeIp(ip || opts.req?.ip);
    
    // Resolve Session ID
    const resolvedSessionId = sessionId || opts.sessionId || opts.req?.user?.sessionId || opts.req?.session?.sessionId || '';

    // Resolve GPS Location
    let resolvedLocation = opts.location;
    if (!resolvedLocation && opts.req) {
      resolvedLocation = opts.req.session?.location || opts.req.user?.location || null;
      if (!resolvedLocation && opts.req.body) {
        const bodyLoc = opts.req.body.location || opts.req.body;
        if (bodyLoc && (bodyLoc.latitude !== undefined || bodyLoc.longitude !== undefined)) {
          resolvedLocation = {
            latitude: Number(bodyLoc.latitude) || null,
            longitude: Number(bodyLoc.longitude) || null,
            accuracy: Number(bodyLoc.accuracy) || null,
            address: bodyLoc.address || ''
          };
        }
      }
    }
    if (!resolvedLocation && resolvedSessionId) {
      try {
        const { getSessionLocation } = require('../middleware/auth');
        resolvedLocation = getSessionLocation(resolvedSessionId);
      } catch (_) {}
    }
    if (!resolvedLocation) {
      resolvedLocation = { latitude: null, longitude: null, accuracy: null, address: '' };
    }

    // Resolve Device Details
    const rawDeviceId = opts.deviceId || opts.device?.deviceId || opts.req?.body?.device?.deviceId || opts.req?.body?.deviceId || '';
    const rawDeviceInstallId = opts.deviceInstallId || opts.device?.installId || opts.req?.body?.device?.installId || '';
    const rawDeviceName = opts.deviceName || opts.device?.deviceName || opts.req?.body?.device?.deviceName || '';
    const resolvedDeviceInfo = opts.deviceInfo || opts.device || opts.req?.body?.device || null;

    const resolvedDeviceId = sanitizeLogField(rawDeviceId, 100);
    const resolvedDeviceInstallId = sanitizeLogField(rawDeviceInstallId, 100);
    const resolvedDeviceName = sanitizeLogField(rawDeviceName, 100);

    // Resolve User Name: First Name + Last Name (prevent generic SYSTEM unless pure system background process)
    let resolvedUserName = (userName && userName !== 'SYSTEM' && userName !== 'system') ? String(userName).trim() : '';
    if (!resolvedUserName && opts.req?.user) {
      const u = opts.req.user;
      resolvedUserName = (u.firstName && u.lastName) ? `${u.firstName} ${u.lastName}`.trim() : (u.name || u.fullName || u.username);
    }
    if (!resolvedUserName && userId) {
      try {
        const query = mongoose.isValidObjectId(userId) ? { _id: userId } : { trackId: String(userId) };
        const foundUser = await M.User.findOne(query).lean();
        if (foundUser) {
          const roleModel = foundUser.role === 'student' ? M.Student : M.Teacher;
          const roleDoc = await roleModel.findOne({ username: foundUser.username }).lean();
          if (roleDoc) {
            const f = (roleDoc.firstName || '').trim();
            const l = (roleDoc.lastName || '').trim();
            resolvedUserName = (f && l) ? `${f} ${l}` : (roleDoc.fullName || foundUser.username);
          }
        }
      } catch (_) {}
    }
    if (!resolvedUserName) {
      resolvedUserName = (role === 'system' || userName === 'SYSTEM') ? 'System' : 'Admin';
    }
    resolvedUserName = sanitizeLogField(resolvedUserName, 100);

    // Determine module fallback if not explicitly provided
    let mod = opts.module;
    if (!mod) {
      if (category === 'settings' || category === 'maintenance') mod = 'settings';
      else if (category === 'manage' || category === 'year') mod = 'manage';
      else if (category === 'security' || category === 'system') mod = 'system';
      else if (['admin', 'sudo', 'Sudo Admin'].includes(role) || opts.actingWithAdminRights) mod = 'admin';
      else if (role === 'teacher') mod = 'teacher';
      else if (role === 'student') mod = 'student';
      else mod = 'system';
    }

    // Determine subType fallback if not provided
    let subType = opts.subType;
    if (!subType) {
      const actLower = (action || '').toLowerCase();
      if (actLower.includes('login')) subType = 'session';
      else if (actLower.includes('added') || actLower.includes('created')) subType = 'entry-create';
      else if (actLower.includes('updated') || actLower.includes('saved') || actLower.includes('edit')) subType = 'field-edit';
      else if (actLower.includes('deleted') || actLower.includes('cleared') || actLower.includes('removed')) subType = 'entry-delete';
      else if (actLower.includes('attendance')) subType = 'attendance';
      else if (actLower.includes('leave')) subType = 'leave';
      else if (actLower.includes('backup')) subType = 'backup';
      else if (actLower.includes('export')) subType = 'export';
      else if (actLower.includes('broadcast')) subType = 'broadcast';
      else subType = 'action';
    }

    // Ensure details is a string for M.Log schema, capped to prevent massive payload storage abuse
    let stringDetails = typeof details === 'object' && details !== null ? JSON.stringify(details) : String(details || '');
    if (stringDetails.length > 5000) {
      stringDetails = stringDetails.slice(0, 5000);
    }

    // Encrypt sensitive details / changes
    const payloadToEncrypt = {
      details: stringDetails,
      changes: opts.changes || null,
      ip: cleanIp,
      location: resolvedLocation,
      deviceId: resolvedDeviceId,
      deviceName: resolvedDeviceName,
      deviceInstallId: resolvedDeviceInstallId,
      deviceInfo: resolvedDeviceInfo
    };
    const encryptedPayload = encryptLog(payloadToEncrypt);

    let resolvedTrackId = opts.trackId;
    if (!resolvedTrackId) {
      if (role === 'system' || resolvedUserName === 'System' || resolvedUserName === 'SYSTEM') resolvedTrackId = 'TR-SYS-001';
      else if (resolvedUserName === 'START-MENU') resolvedTrackId = 'TR-SYS-CLI';
      else if (userId) resolvedTrackId = String(userId);
      else if (['admin', 'sudo'].includes(role)) resolvedTrackId = 'TR-ADMIN001';
      else resolvedTrackId = 'TR-SYS-001';
    }

    const logEntry = await M.Log.create({
      logTrackId,
      userName: resolvedUserName,
      role: role || (resolvedUserName === 'System' ? 'system' : 'admin'),
      trackId: resolvedTrackId,
      action: action || '',
      details: stringDetails,
      category: category || 'general',
      severity: severity || 'info',
      ip: cleanIp,
      sessionId: resolvedSessionId,
      location: resolvedLocation,
      deviceId: resolvedDeviceId,
      deviceName: resolvedDeviceName,
      deviceInstallId: resolvedDeviceInstallId,
      deviceInfo: resolvedDeviceInfo,
      module: mod,
      subType: subType,
      actingWithAdminRights: !!opts.actingWithAdminRights,
      encryptedPayload,
      changes: capLogChanges(opts.changes),
      attendanceSummary: opts.attendanceSummary || undefined,
      attendanceClassDaily: opts.attendanceClassDaily || undefined,
      time: new Date()
    });

    return logEntry;
  } catch (err) {
    console.error('[logAction Error]:', err.message);
    return null;
  }
}

function parseUserAgent(userAgent = '') {
  const ua = userAgent.toLowerCase();

  // Device Type
  let deviceType = 'Unknown';
  if (/tablet|ipad/.test(ua)) {
    deviceType = 'Tablet';
  } else if (/mobile|android|iphone/.test(ua)) {
    deviceType = 'Mobile';
  } else {
    deviceType = 'Desktop';
  }

  // Browser
  let browser = 'Other';
  if (ua.includes('brave')) {
    browser = 'Brave';
  } else if (ua.includes('edg')) {
    browser = 'Edge';
  } else if (ua.includes('opr') || ua.includes('opera')) {
    browser = 'Opera';
  } else if (ua.includes('firefox')) {
    browser = 'Firefox';
  } else if (ua.includes('chrome')) {
    browser = 'Chrome';
  } else if (ua.includes('safari')) {
    browser = 'Safari';
  }

  // OS
  let os = 'Other';
  if (ua.includes('windows')) {
    os = 'Windows';
  } else if (ua.includes('android')) {
    os = 'Android';
  } else if (ua.includes('iphone') || ua.includes('ipad')) {
    os = 'iOS';
  } else if (ua.includes('mac os') || ua.includes('macintosh')) {
    os = 'MacOS';
  } else if (ua.includes('linux')) {
    os = 'Linux';
  }

  return { deviceType, browser, os };
}

module.exports = { logAction, parseUserAgent, getNextLogTrackId, normalizeIp, sanitizeLogField };

