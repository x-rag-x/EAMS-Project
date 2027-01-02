const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const bcrypt = require('@node-rs/bcrypt');
const M = require('../models');
const { authMiddleware, getRoleModel, requirePage, requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/settings.schema');
const { isSwitching } = require('../services/terms/holds');
const { logAction } = require('../utils/logAction');
const { actorRole } = require('../utils/access');
const { sendError } = require('../utils/sendError');
const cfg = require('../config');
const { deleteAuthLimiter, publicSettingsLimiter, settingsVersionLimiter } = require('../utils/rateLimiters');

const { DEFAULT_SETTINGS_MAP } = require('../config/defaultSettings');
const { validateSettingDomain, VALID_SETTING_KEYS } = require('../config/settingsSchema');
const { getSetting, getSettings, invalidateSettingsCache, getSettingsVersion } = require('../utils/settingsCache');
const { resolveBroadcastMeta } = require('../utils/broadcastCategory');
const { minimumOf } = require('../services/students/standing');
const { getStartOfInstitutionDaySync, getEndOfInstitutionDaySync, nowParts, invalidateTimezoneCache } = require('../utils/institutionTime');

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function deepMergePlain(base, incoming) {
  const out = isPlainObject(base) ? { ...base } : {};
  if (!isPlainObject(incoming)) return out;
  for (const [k, v] of Object.entries(incoming)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (isPlainObject(v) && isPlainObject(out[k])) {
      out[k] = deepMergePlain(out[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function redactMailerForAudit(obj) {
  if (!isPlainObject(obj)) return obj;
  if (!obj.smtpPass) return obj;
  return { ...obj, smtpPass: '[REDACTED]' };
}

function resolveBroadcastSnapshot(rawBroadcast) {
  const b = { ...(DEFAULT_SETTINGS_MAP.broadcast?.value || {}), ...(rawBroadcast || {}) };
  const isEmergency = Boolean(b.systemBannerEmergency === true);
  if (b.systemBannerActive) {
    const nowMs = Date.now();
    if (!isEmergency && b.systemBannerEndsAt) {
      const endsMs = new Date(b.systemBannerEndsAt).getTime();
      if (Number.isFinite(endsMs) && nowMs > endsMs) {
        b.systemBannerActive = false;
      }
    }
    if (b.systemBannerActive && !isEmergency && b.systemBannerExpiresAt) {
      const expMs = new Date(b.systemBannerExpiresAt).getTime();
      if (Number.isFinite(expMs) && nowMs > expMs) {
        b.systemBannerActive = false;
      }
    }
    if (b.systemBannerActive && !isEmergency && b.systemBannerCategory !== 'circular' && Number(b.autoExpireHours) > 0 && b.updatedAt) {
      const updatedMs = new Date(b.updatedAt).getTime();
      if (Number.isFinite(updatedMs) && (nowMs - updatedMs) > Number(b.autoExpireHours) * 3600 * 1000) {
        b.systemBannerActive = false;
      }
    }
  }
  return b;
}

function isModelReady(model, methodName = 'find') {
  return Boolean(
    model &&
    typeof model[methodName] === 'function' &&
    (mongoose.connection.readyState === 1 || Object.prototype.hasOwnProperty.call(model, methodName))
  );
}

async function resolveCallerScope(user) {
  if (!user) return null;
  const role = String(user.role || '').toLowerCase();
  let deptId = user.deptId ? String(user.deptId) : null;
  let deptCode = user.deptCode ? String(user.deptCode).trim().toUpperCase() : '';
  const isPrincipal = Boolean(user.isPrincipal || role === 'principal');
  const isHod = Boolean(user.isHod || role === 'hod' || (Array.isArray(user.specials) && user.specials.some(s => s && (s.option === 'isHod' || s.option === 'isHOD') && s.value !== false)));
  const isAdmin = Boolean(user.isSudoAdmin || user.isAdmin || role === 'admin' || role === 'sudo');
  if (!deptId && !deptCode && isModelReady(role === 'student' ? M.Student : M.Teacher, 'findById')) {
    try {
      const Model = role === 'student' ? M.Student : M.Teacher;
      const doc = await Model.findById(user._id).select('deptId deptCode department').lean();
      if (doc) {
        if (doc.deptId) deptId = String(doc.deptId);
        deptCode = String(doc.deptCode || doc.department || '').trim().toUpperCase();
      }
    } catch (_) {}
  }
  return { role, deptId, deptCode, isPrincipal, isHod, isAdmin };
}

function broadcastItemMatchesCaller(doc, caller, publicOnly = false) {
  const cat = String(doc.category || 'announcement').toLowerCase();
  const isEmergency = Boolean(doc.emergency && cat === 'alert');
  if (publicOnly) {
    if (doc.targetDeptId || doc.targetDeptCode) return false;
    return isEmergency || cat === 'circular' || cat === 'announcement' || doc.source === 'timetable_maintenance' || doc.source === 'system_maintenance';
  }
  if (!caller) return true;
  if (caller.isPrincipal || caller.isAdmin || isEmergency) return true;

  const roles = Array.isArray(doc.targetRoles) && doc.targetRoles.length ? doc.targetRoles : ['all'];
  if (!doc.isForcedAll && !roles.includes('all')) {
    const matchedRole =
      roles.includes(caller.role) ||
      (caller.isHod && roles.includes('hod')) ||
      (caller.isPrincipal && roles.includes('principal')) ||
      (caller.isAdmin && roles.includes('admin'));
    if (!matchedRole) return false;
  }

  if (doc.targetDeptId || doc.targetDeptCode) {
    const matchId = Boolean(doc.targetDeptId && caller.deptId && String(doc.targetDeptId) === caller.deptId);
    const matchCode = Boolean(doc.targetDeptCode && caller.deptCode && String(doc.targetDeptCode).trim().toUpperCase() === caller.deptCode);
    if (!matchId && !matchCode) return false;
  }
  return true;
}

function normalizeLiveBroadcastEntry(raw) {
  const meta = resolveBroadcastMeta({
    category: raw.category,
    level: raw.level,
    emergency: !!raw.emergency,
    statusTier: raw.statusTier,
    endsAt: raw.endsAt
  });
  return {
    id: String(raw.id || raw._id || ''),
    message: String(raw.message || '').trim(),
    category: meta.category,
    label: meta.label,
    emergency: meta.emergency,
    statusTier: meta.statusTier,
    pushPriority: raw.pushPriority || meta.pushPriority,
    level: raw.level || (meta.emergency ? 'urgent' : 'info'),
    targetRoles: Array.isArray(raw.targetRoles) && raw.targetRoles.length ? raw.targetRoles : ['all'],
    isForcedAll: Boolean(raw.isForcedAll || meta.emergency),
    targetDeptId: raw.targetDeptId ? String(raw.targetDeptId) : null,
    targetDeptCode: raw.targetDeptCode ? String(raw.targetDeptCode).trim().toUpperCase() : '',
    endsAt: raw.endsAt || null,
    expiresAt: raw.expiresAt || meta.expiresAt || null,
    popupDurationSec: Number(raw.popupDurationSec) || 10,
    surfaces: meta.surfaces,
    source: raw.source || 'control',
    tag: raw.tag || 'admin',
    senderName: raw.senderName || raw.dispatchedBy?.name || 'Muster Administration',
    updatedAt: raw.updatedAt || raw.dispatchedAt || new Date().toISOString()
  };
}

async function buildLiveBroadcastFeed({ settingsBroadcast, caller = null, publicOnly = false, clock = null } = {}) {
  const snap = resolveBroadcastSnapshot(settingsBroadcast);
  const now = new Date();
  const nowMs = now.getTime();
  const collected = [];
  const seenKeys = new Set();

  function pushUnique(entry) {
    if (!entry || !entry.message) return;
    const dedupe = `${entry.category}:${entry.emergency ? '1' : '0'}:${entry.message}`;
    if (seenKeys.has(dedupe)) return;
    seenKeys.add(dedupe);
    collected.push(entry);
  }

  // 1. Settings singleton banner
  if (snap.systemBannerActive && snap.systemBannerMessage) {
    const entry = normalizeLiveBroadcastEntry({
      id: `settings:${snap.updatedAt || snap.systemBannerCategory || 'live'}`,
      message: snap.systemBannerMessage,
      category: snap.systemBannerCategory,
      emergency: Boolean(snap.systemBannerEmergency),
      statusTier: snap.systemBannerStatus || '',
      level: snap.systemBannerLevel || 'info',
      targetRoles: snap.targetRoles || ['all'],
      isForcedAll: Boolean(snap.isForcedAll),
      endsAt: snap.systemBannerEndsAt || null,
      expiresAt: snap.systemBannerExpiresAt || null,
      popupDurationSec: snap.defaultPopupDurationSec || 10,
      source: 'control',
      updatedAt: snap.updatedAt || now.toISOString()
    });
    if (broadcastItemMatchesCaller(entry, caller, publicOnly)) {
      pushUnique(entry);
    }
  }

  // 2. Active scoped BroadcastHistory items (Portal banners, Emergency, Reminder until endsAt)
  if (isModelReady(M.BroadcastHistory, 'find')) {
    try {
      const lookback = new Date(nowMs - 14 * 24 * 3600 * 1000);
      const docs = await M.BroadcastHistory.find({
        active: { $ne: false },
        $or: [{ emergency: true }, { dispatchedAt: { $gte: lookback } }]
      }).sort({ emergency: -1, dispatchedAt: -1 }).limit(30).lean();

      for (const doc of (docs || [])) {
        if (!doc || !doc.message) continue;
        if (!doc.emergency) {
          if (doc.endsAt && nowMs > new Date(doc.endsAt).getTime()) continue;
          if (doc.expiresAt && nowMs > new Date(doc.expiresAt).getTime()) continue;
        }
        const entry = normalizeLiveBroadcastEntry(doc);
        if (broadcastItemMatchesCaller(entry, caller, publicOnly)) {
          pushUnique(entry);
        }
      }
    } catch (_) {}
  }

  // 3. Timetable Coordinator auto-notices:
  // (a) 30 min prior to scheduled maintenance & while active
  if (isModelReady(M.MaintenanceWindow, 'find')) {
    try {
      const preHorizon = new Date(nowMs + 30 * 60 * 1000);
      const wins = await M.MaintenanceWindow.find({
        status: { $in: ['scheduled', 'active'] },
        endTime: { $gt: now },
        startTime: { $lte: preHorizon }
      }).sort({ startTime: 1 }).limit(5).lean();

      for (const win of (wins || [])) {
        const startMs = new Date(win.startTime).getTime();
        const isStarted = win.status === 'active' || startMs <= nowMs;
        const startStr = new Date(win.startTime).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true });
        const endStr = new Date(win.endTime).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true });
        const classLabel = Array.isArray(win.classNames) && win.classNames.length
          ? ` (${win.classNames.slice(0, 3).join(', ')})`
          : '';
        const msg = isStarted
          ? `Timetable push maintenance is in progress until ${endStr}${classLabel}. Normal operations resume automatically afterward.`
          : `Maintenance ahead, scheduled at ${startStr}${classLabel}. Please complete pending submissions beforehand.`;

        const entry = normalizeLiveBroadcastEntry({
          id: `tt-maint:${win.trackId || win._id}`,
          message: msg,
          category: isStarted ? 'alert' : 'announcement',
          emergency: false,
          statusTier: 'imp',
          pushPriority: 'P2',
          level: 'warning',
          tag: 'coordinator',
          source: 'timetable_maintenance',
          targetRoles: ['all'],
          endsAt: win.endTime,
          expiresAt: win.endTime,
          senderName: 'Timetable Coordinator',
          updatedAt: win.startTime
        });
        if (broadcastItemMatchesCaller(entry, caller, publicOnly)) {
          pushUnique(entry);
        }
      }
    } catch (_) {}
  }

  // (b) Effective timetable date notice (shown on that effective date for 1 day on portals)
  if (!publicOnly && isModelReady(M.TimetableCommit, 'find')) {
    try {
      const effectiveToday = clock?.dateStr || (await nowParts().catch(() => null))?.dateStr || '';
      if (effectiveToday) {
        const endOfDay = getEndOfInstitutionDaySync ? getEndOfInstitutionDaySync(now) : new Date(nowMs + 24 * 3600 * 1000);
        const commits = await M.TimetableCommit.find({
          status: { $in: ['committed', 'deployed', 'deployed_with_warnings'] },
          effectiveDateKey: effectiveToday
        }).select('trackId workspaceName classNames effectiveDateKey author approvals committedAt updatedAt').sort({ updatedAt: -1 }).limit(10).lean();

        for (const c of (commits || [])) {
          const classesStr = Array.isArray(c.classNames) && c.classNames.length
            ? c.classNames.slice(0, 4).join(', ')
            : (c.workspaceName || 'updated classes');
          const primaryApproval = Array.isArray(c.approvals) && c.approvals[0] ? c.approvals[0] : null;
          const entry = normalizeLiveBroadcastEntry({
            id: `tt-effective:${c.trackId || c._id}:${effectiveToday}`,
            message: `New timetable (${c.trackId}) for ${classesStr} takes effect today (${effectiveToday}). Review your updated schedule.`,
            category: 'announcement',
            emergency: false,
            statusTier: 'new',
            pushPriority: 'P1',
            level: 'info',
            tag: 'coordinator',
            source: 'timetable_effective',
            targetRoles: ['all'],
            targetDeptId: primaryApproval?.deptId || null,
            endsAt: endOfDay,
            expiresAt: endOfDay,
            senderName: c.author?.name || 'Timetable Coordinator',
            updatedAt: c.committedAt || c.updatedAt || now
          });
          if (broadcastItemMatchesCaller(entry, caller, false)) {
            pushUnique(entry);
          }
        }
      }
    } catch (_) {}
  }

  // 3a. A batch that changes semester within a week
  if (!publicOnly) {
    try {
      const { comingSwitches } = require('../services/terms/banners');
      for (const line of await comingSwitches()) {
        const entry = normalizeLiveBroadcastEntry({
          ...line, category: 'announcement', emergency: false, statusTier: 'imp', pushPriority: 'P2', level: 'info', tag: 'admin', source: 'semester_switch',
          targetRoles: ['all'], expiresAt: line.endsAt, senderName: 'Academic office'
        });
        if (broadcastItemMatchesCaller(entry, caller, false)) pushUnique(entry);
      }
    } catch (_) {}
  }

  // 3b. Scheduled System Maintenance heads-up (in-app notice only within headsUpMinutes)
  if (isModelReady(M.SystemMaintenanceWindow, 'find') || true) {
    try {
      const sysMaint = require('../services/systemMaintenance.service');
      const rt = await sysMaint.getMaintenanceRuntimeState(now);
      const fmtT = (dt) => new Date(dt).toLocaleTimeString('en-IN', {
        timeZone: 'Asia/Kolkata',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
      }).toUpperCase();

      if (rt && rt.phase === 'heads-up' && rt.startsAt) {
        const minsLeft = Math.max(1, Math.ceil((new Date(rt.startsAt).getTime() - nowMs) / 60000));
        const startStr = fmtT(rt.startsAt);
        const freezeStr = rt.freezeAt ? fmtT(rt.freezeAt) : startStr;
        const signOutStr = rt.signOutAt ? fmtT(rt.signOutAt) : startStr;
        const msg = `Maintenance starts at ${startStr}, in ${minsLeft} minute${minsLeft === 1 ? '' : 's'}. Attendance and other actions stop at ${freezeStr}. Sign-in closes at ${signOutStr}.`;
        const entry = normalizeLiveBroadcastEntry({
          id: `sys-maint:headsup:${rt.window?.trackId || 'now'}`,
          message: msg,
          category: 'alert',
          emergency: true,
          statusTier: 'urgent',
          pushPriority: 'P1',
          level: 'urgent',
          tag: 'admin',
          source: 'system_maintenance',
          targetRoles: ['all'],
          endsAt: rt.endsAt,
          expiresAt: rt.startsAt,
          senderName: 'System Maintenance',
          updatedAt: rt.headsUpAt || rt.startsAt
        });
        if (broadcastItemMatchesCaller(entry, caller, publicOnly)) pushUnique(entry);
      } else if (rt && (rt.phase === 'freeze' || rt.phase === 'closing') && rt.startsAt) {
        const startStr = fmtT(rt.startsAt);
        const signOutStr = rt.signOutAt ? fmtT(rt.signOutAt) : startStr;
        const msg = `Attendance and other actions have stopped. You'll be signed out at ${signOutStr} and sign-in closes. Maintenance starts at ${startStr}. Admin sign-in is on hold.`;
        const entry = normalizeLiveBroadcastEntry({
          id: `sys-maint:${rt.phase}:${rt.window?.trackId || 'now'}`,
          message: msg,
          category: 'alert',
          emergency: true,
          statusTier: 'urgent',
          pushPriority: 'P1',
          level: 'urgent',
          tag: 'admin',
          source: 'system_maintenance',
          targetRoles: ['all'],
          endsAt: rt.endsAt,
          expiresAt: rt.startsAt,
          senderName: 'System Maintenance',
          updatedAt: rt.freezeAt || rt.startsAt
        });
        if (broadcastItemMatchesCaller(entry, caller, publicOnly)) pushUnique(entry);
      } else if (rt && rt.phase === 'back-online' && rt.postBackOnlineUntil) {
        const entry = normalizeLiveBroadcastEntry({
          id: `sys-maint:back:${new Date(rt.postBackOnlineUntil).getTime()}`,
          message: 'Maintenance is complete. The system is back online — you can sign in now.',
          category: 'alert',
          emergency: true,
          statusTier: 'urgent',
          pushPriority: 'P2',
          level: 'info',
          tag: 'admin',
          source: 'system_maintenance',
          targetRoles: ['all'],
          endsAt: rt.postBackOnlineUntil,
          expiresAt: rt.postBackOnlineUntil,
          senderName: 'System Maintenance',
          updatedAt: now
        });
        if (broadcastItemMatchesCaller(entry, caller, publicOnly)) pushUnique(entry);
      }
    } catch (_) {}
  }

  const rankOf = (it) => {
    if (it.emergency) return 100;
    if (it.source === 'timetable_maintenance' || it.source === 'system_maintenance') return 85;
    if (it.category === 'alert') return 75;
    if (it.category === 'reminder') return 60;
    if (it.source === 'timetable_effective') return 50;
    if (it.category === 'announcement') return 40;
    if (it.category === 'circular') return 20;
    return 10;
  };
  collected.sort((a, b) => rankOf(b) - rankOf(a));

  return { snapshot: snap, items: collected, primary: collected[0] || null };
}


function sanitizeSmartBoardPolicy(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const hhmmRe = /^([01]\d|2[0-3]):[0-5]\d$/;
  return {
    displayStartTime: hhmmRe.test(String(src.displayStartTime || '')) ? String(src.displayStartTime) : '08:00',
    displayEndTime: hhmmRe.test(String(src.displayEndTime || '')) ? String(src.displayEndTime) : '17:00',
    chimeEnabled: src.chimeEnabled !== false,
    burnInIntervalMin: Math.max(5, Math.min(60, Number(src.burnInIntervalMin) || 15)),
    showLiveAttendanceList: src.showLiveAttendanceList !== false
  };
}

function buildEffectiveModels(mods) {
  const m = mods || {};
  const masterLeave = m.modelLeave !== false;
  const studentLeaveOwn = m.modelStudentLeave !== false;
  const staffLeaveOwn = m.modelStaffLeave !== false;
  const disabledReasons = {};
  if (!masterLeave) {
    disabledReasons.modelLeave = 'Master Leave / OD System (models.modelLeave)';
    disabledReasons.modelStudentLeave = 'Master Leave / OD System (models.modelLeave)';
    disabledReasons.modelStaffLeave = 'Master Leave / OD System (models.modelLeave)';
  } else {
    if (!studentLeaveOwn) disabledReasons.modelStudentLeave = 'Student Leave Portal (models.modelStudentLeave)';
    if (!staffLeaveOwn) disabledReasons.modelStaffLeave = 'Staff Leave Portal (models.modelStaffLeave)';
  }
  if (m.modelExams === false) disabledReasons.modelExams = 'Exams Portal (models.modelExams)';
  if (m.modelGrievances === false) disabledReasons.modelGrievances = 'Grievances Desk (models.modelGrievances)';
  if (m.modelExportSheet === false) disabledReasons.modelExportSheet = 'Export Sheet (models.modelExportSheet)';
  if (m.modelAddStudent === false) disabledReasons.modelAddStudent = 'Add Student (models.modelAddStudent)';
  if (m.modelNotifications === false) disabledReasons.modelNotifications = 'Notifications (models.modelNotifications)';
  if (m.modelBackup === false) disabledReasons.modelBackup = 'Backup (models.modelBackup)';
  if (m.modelArchive === false) disabledReasons.modelArchive = 'Archive / Logs (models.modelArchive)';
  if (m.modelUndo === false) disabledReasons.modelUndo = 'Undo System (models.modelUndo)';
  if (m.modelSmartBoards === false) disabledReasons.modelSmartBoards = 'Smart Boards (models.modelSmartBoards)';

  return {
    modelLeave: masterLeave,
    modelStudentLeave: masterLeave && studentLeaveOwn,
    modelStaffLeave: masterLeave && staffLeaveOwn,
    rawModelStudentLeave: studentLeaveOwn,
    rawModelStaffLeave: staffLeaveOwn,
    modelExams: m.modelExams !== false,
    modelGrievances: m.modelGrievances !== false,
    modelExportSheet: m.modelExportSheet !== false,
    modelAddStudent: m.modelAddStudent !== false,
    modelNotifications: m.modelNotifications !== false,
    modelBackup: m.modelBackup !== false,
    modelArchive: m.modelArchive !== false,
    modelUndo: m.modelUndo !== false,
    modelSmartBoards: m.modelSmartBoards !== false,
    modelBlendSubjects: m.modelBlendSubjects === true,
    modelPersonalIcsExport: m.modelPersonalIcsExport === true,
    timetable: m.timetable || (DEFAULT_SETTINGS_MAP.models?.value?.timetable || {}),
    smartBoard: sanitizeSmartBoardPolicy(m.smartBoard),
    disabledReasons,
  };
}

// GET /api/settings/version — Ultra-light version stamp for live multi-tab & WS fallback sync
router.get('/version', authMiddleware, settingsVersionLimiter, validate(S['GET /version']), (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.json({ version: getSettingsVersion(), ts: Date.now() });
});

// GET /api/settings/public — Public endpoint for pre-auth status & portal availability
// Pictures of the institution are stored inside the settings as text (up to 900 KB each). They are handed out as
// normal picture files with a version, so a browser downloads each one once instead of with every settings answer.
const LOGO_FIELDS = { logo: i => i.institutionLogoUrl || i.logoUrl || i.logo1, logo2: i => i.institutionLogoUrl2 || i.logo2, logo3: i => i.institutionLogoUrl3 || i.logo3, header: i => i.collegeHeaderLogo || i.collegeHeaderLogoUrl || i.institutionHeaderLogoUrl };
const logoFiles = new Map();
function logoFile(name, inst) {
  const src = LOGO_FIELDS[name](inst) || '';
  const m = /^data:(image\/(?:png|jpe?g|gif|webp|svg\+xml));base64,(.+)$/i.exec(src);
  if (!m) return { url: src };
  let file = logoFiles.get(name);
  if (!file || file.src !== src) {
    const version = require('crypto').createHash('sha1').update(src).digest('hex').slice(0, 12);
    file = { src, version, type: m[1].toLowerCase(), data: Buffer.from(m[2], 'base64'), url: `/api/settings/logo/${name}?v=${version}` };
    logoFiles.set(name, file);
  }
  return file;
}

router.get('/logo/:name', publicSettingsLimiter, validate(S['GET /logo/:name']), async (req, res) => {
  try {
    const inst = (await getSettings(['institution'])).institution || {};
    const file = logoFile(req.params.name, inst);
    if (!file.data) return res.status(404).json({ error: 'No picture is set' });
    res.removeHeader('Pragma'); res.removeHeader('Expires');
    res.set('Cache-Control', req.query.v === file.version ? 'public, max-age=31536000, immutable' : 'no-cache');
    res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox"); // an SVG opened by itself runs nothing
    res.type(file.type).send(file.data);
  } catch (err) {
    sendError(res, err, 500);
  }
});

router.get('/public', publicSettingsLimiter, validate(S['GET /public']), async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    const settingsMap = await getSettings(['pages', 'maintenance', 'institution', 'broadcast', 'security', 'models']);
    const sec = settingsMap.security || DEFAULT_SETTINGS_MAP.security?.value || {};
    const inst = settingsMap.institution || DEFAULT_SETTINGS_MAP.institution?.value || {};
    const mods = buildEffectiveModels(settingsMap.models || DEFAULT_SETTINGS_MAP.models?.value || {});
    const isDev = cfg.NODE_ENV === 'development' || process.env.NODE_ENV === 'development';

    let timetableMaintenance = { active: false };
    try {
      const maintenanceWindowService = require('../services/maintenanceWindow.service');
      const activeTtWin = await maintenanceWindowService.getCachedActiveMaintenanceWindow();
      const nowMs = Date.now();
      const endMs = activeTtWin?.endTime ? new Date(activeTtWin.endTime).getTime() : NaN;
      const pastEnd = Number.isFinite(endMs) && endMs <= nowMs;
      if (activeTtWin && !pastEnd && !maintenanceWindowService.isAfter0815Cutoff(activeTtWin, new Date(nowMs))) {
        timetableMaintenance = {
          active: true,
          message: 'Timetable push deployment is in progress. System will reopen shortly.',
          startedAt: activeTtWin.startTime,
          endTime: activeTtWin.endTime,
          windowTrackId: activeTtWin.trackId
        };
      }
    } catch (_) {}

    const [logoResolved, logoResolved2, logoResolved3, collegeHeaderLogoResolved] = ['logo', 'logo2', 'logo3', 'header'].map(n => logoFile(n, inst).url);
    let principalNameResolved = (inst.principalName || '').trim();
    if (!principalNameResolved && M.Teacher && typeof M.Teacher.findOne === 'function') {
      try {
        const prinDoc = await M.Teacher.findOne({ 'specials.option': 'isPrincipal' }).select('fullName name').lean();
        principalNameResolved = (prinDoc && (prinDoc.fullName || prinDoc.name)) || '';
      } catch (_) {}
    }
    const publicFeed = await buildLiveBroadcastFeed({
      settingsBroadcast: settingsMap.broadcast,
      caller: null,
      publicOnly: true
    });
    const publicPrimary = publicFeed.primary;
    // Public pre-auth /public must expose ONLY public-safe items (emergency, circular, announcement, or maintenance)
    const mergedBroadcast = {
      ...publicFeed.snapshot,
      systemBannerActive: Boolean(publicPrimary),
      systemBannerMessage: publicPrimary ? publicPrimary.message : '',
      systemBannerCategory: publicPrimary ? publicPrimary.category : (publicFeed.snapshot.systemBannerCategory || 'announcement'),
      systemBannerEmergency: publicPrimary ? publicPrimary.emergency : false,
      systemBannerStatus: publicPrimary ? publicPrimary.statusTier : 'normal',
      systemBannerEndsAt: publicPrimary ? publicPrimary.endsAt : null,
      systemBannerExpiresAt: publicPrimary ? publicPrimary.expiresAt : null,
      systemBannerLevel: publicPrimary ? publicPrimary.level : 'info',
      targetRoles: publicPrimary ? publicPrimary.targetRoles : ['all'],
      isForcedAll: publicPrimary ? publicPrimary.isForcedAll : false,
      defaultPopupDurationSec: publicPrimary ? publicPrimary.popupDurationSec : (publicFeed.snapshot.defaultPopupDurationSec || 10),
      updatedAt: publicPrimary ? publicPrimary.updatedAt : publicFeed.snapshot.updatedAt,
      items: publicFeed.items
    };

    let maintenancePhase = null;
    try {
      maintenancePhase = await require('../services/systemMaintenance.service').getPublicMaintenanceStatus();
    } catch (_) {}
    const publicMaint = { ...(settingsMap.maintenance || DEFAULT_SETTINGS_MAP.maintenance.value) };
    delete publicMaint.specialUsers;

    res.json({
      settingsVersion: getSettingsVersion(),
      pages: settingsMap.pages || DEFAULT_SETTINGS_MAP.pages.value,
      maintenance: publicMaint,
      maintenancePhase,
      timetableMaintenance,
      broadcast: mergedBroadcast,
      models: mods,
      institution: {
        institutionName: inst.institutionName || 'Muster',
        institutionConfiguredName: (inst.institutionName || '').trim(),
        institutionShort: inst.institutionShort || '',
        institutionAddress: (inst.institutionAddress || '').trim(),
        institutionPhone: (inst.institutionPhone || '').trim(),
        institutionEmail: (inst.institutionEmail || '').trim(),
        logoUrl: logoResolved,
        institutionLogoUrl: logoResolved,
        institutionLogoUrl2: logoResolved2,
        institutionLogoUrl3: logoResolved3,
        collegeHeaderLogo: collegeHeaderLogoResolved,
        principalName: principalNameResolved,
        timezone: inst.timezone || 'Asia/Kolkata',
      },
      isDev: isDev,
      security: {
        allowSignIn: sec.allowSignIn !== false,
        forcePasswordChange: sec.forcePasswordChange !== false,
        sessionTimeout: sec.sessionTimeout !== false,
        sessionTimeoutMins: sec.sessionTimeoutMins !== undefined ? Number(sec.sessionTimeoutMins) : 10,
        teacherInactivityMins: sec.teacherInactivityMins !== undefined ? Number(sec.teacherInactivityMins) : (sec.sessionTimeoutMins !== undefined ? Number(sec.sessionTimeoutMins) : 10),
        loginLocationRequired: isDev ? false : (sec.loginLocationRequired !== false),
        loginLocationAccuracyCheck: isDev ? false : (sec.loginLocationAccuracyCheck !== false),
        loginLocationMaxAccuracyM: sec.loginLocationMaxAccuracyM !== undefined ? Number(sec.loginLocationMaxAccuracyM) : 2000,
        loginLocationMaxAgeSec: sec.loginLocationMaxAgeSec !== undefined ? Number(sec.loginLocationMaxAgeSec) : 300,
        isDev: isDev,
      },
    });
  } catch (err) {
    sendError(res, err, 500);
  }
});

// GET /api/settings/live-broadcasts — Scoped active broadcasts + operational TT coordinator notices for signed-in users
router.get('/live-broadcasts', authMiddleware, validate(S['GET /live-broadcasts']), async (req, res) => {
  try {
    const rawBcast = await getSetting('broadcast');
    const caller = await resolveCallerScope(req.user);
    const clock = await nowParts().catch(() => null);
    const feed = await buildLiveBroadcastFeed({
      settingsBroadcast: rawBcast,
      caller,
      publicOnly: false,
      clock
    });
    return res.json({
      ok: true,
      primary: feed.primary,
      items: feed.items
    });
  } catch (err) {
    return sendError(res, err, 500, 'Failed to load live broadcasts');
  }
});

// GET /api/settings/teacher-portal — Authenticated endpoint returning effective teacher portal policies
router.get('/teacher-portal', authMiddleware, validate(S['GET /teacher-portal']), requireRole('teacher', 'admin', 'hod', 'principal'), async (req, res) => {
  try {
    const settingsMap = await getSettings(['attendance', 'academic', 'models', 'controller', 'institution', 'teachers', 'security', 'pages', 'broadcast', 'substitution']);
    const sec = settingsMap.security || DEFAULT_SETTINGS_MAP.security?.value || {};
    const att = settingsMap.attendance || DEFAULT_SETTINGS_MAP.attendance?.value || {};
    const acad = settingsMap.academic || DEFAULT_SETTINGS_MAP.academic?.value || {};
    const mods = settingsMap.models || DEFAULT_SETTINGS_MAP.models?.value || {};
    const ctrl = settingsMap.controller || DEFAULT_SETTINGS_MAP.controller?.value || {};
    const inst = settingsMap.institution || DEFAULT_SETTINGS_MAP.institution?.value || {};
    const tea = settingsMap.teachers || DEFAULT_SETTINGS_MAP.teachers?.value || {};
    const pages = settingsMap.pages || DEFAULT_SETTINGS_MAP.pages?.value || {};
    const bcast = settingsMap.broadcast || DEFAULT_SETTINGS_MAP.broadcast?.value || {};

    const minAttendance = minimumOf(acad);
    const lowAttendance = Array.isArray(ctrl.condonationBandPct) ? Number(ctrl.condonationBandPct[0]) : Number(acad.lowAttendanceThreshold ?? 65);
    const condonationBand = [lowAttendance, minAttendance];

    // Server clock in the institution timezone: the page uses it for 'now', 'overdue' and 'opens at' (never the browser clock)
    const clock = await nowParts();
    const clockMin = (parseInt(clock.hhmm.slice(0, 2), 10) || 0) * 60 + (parseInt(clock.hhmm.slice(3, 5), 10) || 0);

    const effectiveModels = buildEffectiveModels(mods);
    const settingsVer = getSettingsVersion();

    return res.json({
      ok: true,
      settingsVersion: settingsVer,
      server: { today: clock.dateStr, dayName: clock.day, hhmm: clock.hhmm, nowMin: clockMin, iso: clock.iso },
      security: {
        forcePasswordChange: sec.forcePasswordChange !== false
      },
      attendance: {
        canMark: att.markAttendance !== false,
        methods: {
          quickPass: att.quickPass !== false && att.liveSessions !== false,
          scanLive: att.liveSessions !== false,
          repShare: att.forwardToRep !== false
        },
        editAllowed: att.allowAttendanceEdit !== false,
        backdateDays: att.maxAttendanceBackdateDays !== undefined ? Number(att.maxAttendanceBackdateDays) : 3,
        lockHours: att.autoLockAttendanceHours !== undefined ? Number(att.autoLockAttendanceHours) : 24,
        remarkRequired: !!att.requirePeriodRemark,
        forceTimetableSlots: !!att.forceTimetableSlots,
        timetableMatch: att.timetableMatch || 'warn',
        defaultStatus: att.defaultAttendanceStatus || 'Present',
        rotationTimeSec: Number(att.rotationTimeSec) || 15,
        qrIntervalSec: Number(att.qrIntervalSec) || 20,
        rotationCount: Number(att.rotationCount) || 10,
        markAttendance: att.markAttendance !== false,
        quickPass: att.quickPass !== false && att.liveSessions !== false,
        liveSessions: att.liveSessions !== false,
        forwardToRep: att.forwardToRep !== false,
        requirePeriodRemark: !!att.requirePeriodRemark
      },
      thresholds: {
        minAttendance: minAttendance,
        low: lowAttendance,
        condonationBand: condonationBand
      },
      pages: pages,
      academic: {
        minAttendance: minAttendance,
        lowAttendanceThreshold: lowAttendance
      },
      features: {
        leave: effectiveModels.modelStaffLeave,
        modelLeave: effectiveModels.modelLeave,
        modelStaffLeave: effectiveModels.modelStaffLeave,
        modelStudentLeave: effectiveModels.modelStudentLeave,
        grievances: effectiveModels.modelGrievances,
        exportSheet: effectiveModels.modelExportSheet,
        notifications: effectiveModels.modelNotifications,
      },
      models: effectiveModels,
      disabledReasons: effectiveModels.disabledReasons,
      teachers: {
        annualLeaveQuota: Number(tea.annualLeaveQuota ?? 15),
        maxConsecutiveLeaveDays: Number(tea.maxConsecutiveLeaveDays ?? 3),
        medicalDocThresholdDays: Number(tea.medicalDocThresholdDays ?? 3),
        casualLeaveAllowance: Number(tea.casualLeaveAllowance ?? 12),
        medicalLeaveAllowance: Number(tea.medicalLeaveAllowance ?? 10),
        earnedLeaveAllowance: Number(tea.earnedLeaveAllowance ?? 15)
      },
      teachersPolicy: {
        maxConsecutiveLeaveDays: Number(tea.maxConsecutiveLeaveDays ?? 3),
        medicalDocThresholdDays: Number(tea.medicalDocThresholdDays ?? 3),
        annualLeaveQuota: Number(tea.annualLeaveQuota ?? 15),
        casualLeaveAllowance: Number(tea.casualLeaveAllowance ?? 12),
        medicalLeaveAllowance: Number(tea.medicalLeaveAllowance ?? 10),
        earnedLeaveAllowance: Number(tea.earnedLeaveAllowance ?? 15),
        allowPeriodLeave: tea.allowPeriodLeave !== false,
        requireSubstitution: tea.requireSubstitution !== false,
        allowSwaps: tea.allowSwaps !== false,
        substituteAnswerMin: Number(settingsMap.substitution?.expireBeforePeriodMin ?? 120)
      },
      controller: {
        attendanceDeadlineMin: Number(ctrl.attendanceDeadlineMin ?? 10),
        hardReminderEveryMin: Number(ctrl.hardReminderEveryMin ?? 5),
        defaulterPct: minAttendance,
        condonationBandPct: condonationBand
      },
      institution: {
        institutionName: inst.institutionName || 'Muster',
        institutionShort: inst.institutionShort || ''
      },
      broadcast: {
        allowTeacherBroadcasts: bcast.allowTeacherBroadcasts === true,
        defaultPopupDurationSec: Number(bcast.defaultPopupDurationSec ?? 10)
      }
    });
  } catch (err) {
    sendError(res, err, 500);
  }
});


// GET /api/settings/student-portal — Policy & limits driving the student portal
router.get('/student-portal', authMiddleware, validate(S['GET /student-portal']), async (req, res) => {
  try {
    const settingsMap = await getSettings([
      'attendance',
      'academic',
      'security',
      'studentLeave',
      'evidence',
      'od',
      'device',
      'models',
      'trust',
      'hostel',
      'pages'
    ]);
    const sec = settingsMap.security || DEFAULT_SETTINGS_MAP.security?.value || {};
    const att = settingsMap.attendance || DEFAULT_SETTINGS_MAP.attendance?.value || {};
    const acad = settingsMap.academic || DEFAULT_SETTINGS_MAP.academic?.value || {};
    const leave = settingsMap.studentLeave || DEFAULT_SETTINGS_MAP.studentLeave?.value || {};
    const evi = settingsMap.evidence || DEFAULT_SETTINGS_MAP.evidence?.value || {};
    const od = settingsMap.od || DEFAULT_SETTINGS_MAP.od?.value || {};
    const dev = settingsMap.device || DEFAULT_SETTINGS_MAP.device?.value || {};
    const mods = buildEffectiveModels(settingsMap.models || DEFAULT_SETTINGS_MAP.models?.value || {});
    const tr = settingsMap.trust || DEFAULT_SETTINGS_MAP.trust?.value || {};
    const hst = settingsMap.hostel || DEFAULT_SETTINGS_MAP.hostel?.value || {};
    const pg = settingsMap.pages || DEFAULT_SETTINGS_MAP.pages?.value || {};

    const minAttendance = minimumOf(acad);
    const lowAttendance = Number(acad.lowAttendanceThreshold ?? 65);
    const condonationBand = Array.isArray(acad.condonationBandPct) ? acad.condonationBandPct : [65, 75];

    return res.json({
      ok: true,
      settingsVersion: getSettingsVersion(),
      security: {
        forcePasswordChange: sec.forcePasswordChange !== false
      },
      attendance: {
        canMark: att.markAttendance !== false,
        methods: {
          liveSession: att.liveSessions !== false,
          quickPass: att.quickPass !== false && att.liveSessions !== false,
          qr: att.markAttendance !== false
        }
      },
      academic: {
        minAttendance,
        lowAttendanceThreshold: lowAttendance,
        condonationBand
      },
      leave: {
        maxDays: Number(leave.maxDaysByStudent ?? 3),
        backdateDays: Number(leave.backdateDays ?? 3),
        certificateDueDays: Number(leave.certificateDueDays ?? 3)
      },
      evidence: {
        maxMB: Number(evi.maxMB ?? 5),
        types: Array.isArray(evi.types) ? evi.types : ['pdf', 'jpg', 'png']
      },
      od: {
        outcomeDueDays: Number(od.outcomeDueDays ?? 7),
        outcomeReminderDay: Number(od.outcomeReminderDay ?? 5)
      },
      device: {
        requireRegisteredDevice: dev.requireRegisteredDevice !== false,
        replacementRequestsPerDay: Number(dev.replacementRequestsPerDay ?? 3),
        sessionDays: Number(dev.studentSessionDays ?? 15)
      },
      features: {
        leave: mods.modelStudentLeave,
        modelLeave: mods.modelLeave,
        modelStudentLeave: mods.modelStudentLeave,
        notifications: mods.modelNotifications,
        exportSheet: mods.modelExportSheet
      },
      models: mods,
      disabledReasons: mods.disabledReasons,
      hostel: {
        selfCheckIn: hst.selfCheckIn !== false && (!hst.selfCheckIn || hst.selfCheckIn.enabled !== false),
        outing: hst.outing !== false && (!hst.outing || hst.outing.enabled !== false),
        homeLeave: hst.homeLeave !== false && (!hst.homeLeave || hst.homeLeave.enabled !== false),
      },
      pages: pg,
      trust: {
        enabled: tr.enabled !== false,
        bands: tr.bands || { normal: 80, monitor: 60, verify: 40 },
        disputeWindowDays: Number(tr.disputeWindowDays ?? 7)
      }
    });
  } catch (err) {
    sendError(res, err, 500, 'Failed to retrieve student portal settings');
  }
});

// GET /api/settings/history — Change history audit log
router.get('/history', authMiddleware, validate(S['GET /history']), requirePage('settings', 'view'), async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '50', 10) || 50));
    const card = typeof req.query.card === 'string' ? req.query.card.trim() : '';
    const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : '';
    const rawSearch = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const search = rawSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    const query = {};
    if (card && card !== 'all') query.card = card;
    if (dateParam) {
      const d = new Date(dateParam);
      if (!isNaN(d.getTime())) {
        const startOfDay = getStartOfInstitutionDaySync(dateParam);
        const endOfDay = getEndOfInstitutionDaySync(dateParam);
        // normalized to institution bounds
        // across full IST calendar day
        query.timestamp = { $gte: startOfDay, $lte: endOfDay };
      }
    }
    if (search) {
      query.$or = [
        { field: { $regex: search, $options: 'i' } },
        { 'updatedBy.name': { $regex: search, $options: 'i' } },
        { 'updatedBy.username': { $regex: search, $options: 'i' } },
      ];
    }

    const [logs, total] = await Promise.all([
      M.SettingHistory.find(query)
        .sort({ timestamp: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      M.SettingHistory.countDocuments(query),
    ]);

    res.json({ logs, total, page, pages: Math.ceil(total / limit) });
  } catch (err) {
    sendError(res, err, 500);
  }
});

// GET /api/settings — Load all domain settings
router.get('/', authMiddleware, validate(S['GET /']), requirePage('settings', 'view'), async (req, res) => {
  try {
    const rows = await M.Settings.find({ key: { $nin: ['special_delete_password', 'google_oauth_vault', 'google_oauth_states'] } }).lean();
    const grouped = {};
    const CARD_KEYS = Array.from(new Set([
      ...Object.keys(DEFAULT_SETTINGS_MAP),
      'settings', 'college_ips'
    ]));

    // Seed standard defaults first
    for (const key of CARD_KEYS) {
      if (DEFAULT_SETTINGS_MAP[key]) {
        const defVal = DEFAULT_SETTINGS_MAP[key].value;
        grouped[key] = Array.isArray(defVal) ? [...defVal] : deepMergePlain({}, defVal);
      }
    }

    rows.forEach(s => {
      if (CARD_KEYS.includes(s.key)) {
        if (Array.isArray(s.value)) {
          grouped[s.key] = [...s.value];
        } else {
          grouped[s.key] = deepMergePlain(grouped[s.key] || {}, s.value || {});
        }
      }
    });

    if (grouped.mailer && typeof grouped.mailer === 'object') {
      const hasPass = Boolean(grouped.mailer.smtpPass);
      grouped.mailer.smtpPassConfigured = hasPass;
      if (hasPass) grouped.mailer.smtpPass = '********';
    }

    // Auto-link Academic Settings with manage.html (Year collection)
    try {
      const currentYearDoc = await M.Year.findOne({ isCurrent: true }).lean();
      const anyYearWithRegs = await M.Year.findOne({ 'regulations.0': { $exists: true } }).lean();
      if (!grouped.academic) grouped.academic = {};

      if (currentYearDoc && currentYearDoc.academicYear) {
        grouped.academic.academicYear = currentYearDoc.academicYear;
      }

      const rawRegs = (currentYearDoc && Array.isArray(currentYearDoc.regulations) && currentYearDoc.regulations.length > 0)
        ? currentYearDoc.regulations
        : (anyYearWithRegs?.regulations || [
            { code: '2021', name: 'Regulation 2021', year: '2021', isDefault: false, minAttendance: 75 },
            { code: '2025', name: 'Regulation 2025', year: '2025', isDefault: true, minAttendance: 75 }
          ]);

      const globalMin = Number(grouped.academic.minAttendance) || 75;
      const regMinMap = grouped.academic.regulationMinAttendance || {};

      grouped.academic.regulationsList = rawRegs.map(r => ({
        code: r.code,
        name: r.name || `Regulation ${r.code}`,
        year: r.year || r.code,
        isDefault: !!r.isDefault,
        minAttendance: regMinMap[r.code] !== undefined ? Number(regMinMap[r.code]) : (r.minAttendance !== undefined ? Number(r.minAttendance) : globalMin)
      }));
    } catch (e) {
      console.warn('[Settings Auto-link Warning]:', e.message);
    }
    
    // Ensure fallbacks for any uninitialized legacy card groups
    if (grouped.settings && !rows.some(r => r.key === 'pages')) {
      const leg = grouped.settings;
      const toTri = (val) => (typeof val === 'string' ? val : (val === false ? 'disabled' : 'enabled'));
      grouped.pages = {
        pageStudents:   toTri(leg.pageStudents),
        pageTeachers:   toTri(leg.pageTeachers),
        pageController: toTri(leg.pageController || 'enabled'),
        pageRooms:      toTri(leg.pageRooms || 'enabled'),
        pageManage:     toTri(leg.pageManage),
        pageBulk:       toTri(leg.pageBulk),
        pageTimeTable:  toTri(leg.pageTimeTable || 'enabled'),
        pageSelector:   toTri(leg.pageSelector || 'enabled'),
        pageHostel:     toTri(leg.pageHostel || 'enabled'),
        pageTrust:      toTri(leg.pageTrust || 'enabled'),
        pageExport:     toTri(leg.pageExport || 'enabled'),
        pageControl:    toTri(leg.pageControl || 'enabled'),
        pageLogs:       toTri(leg.pageLogs || 'enabled'),
      };
    }
    
    res.json(grouped);
  } catch (err) { 
    sendError(res, err, 500); 
  }
});

// POST /api/settings/verify-delete-password
router.post('/verify-delete-password', authMiddleware, validate(S['POST /verify-delete-password']), requirePage('settings', 'edit'), deleteAuthLimiter, async (req, res) => {
  try {
    const { password } = req.body;
    if (!password) return res.status(400).json({ error: 'Password required' });

    const { issueDeleteToken, verifyDeleteOrAdminPassword } = require('../utils/deleteAuth');
    const isValid = await verifyDeleteOrAdminPassword(req.user, String(password), { requireSettingForAdminPass: true });
    if (isValid) {
      const deleteToken = issueDeleteToken(req.user);
      return res.json({ valid: true, deleteToken });
    }
    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      actorRole(req.user),
      'Delete Auth Failed',
      'Wrong delete password attempt',
      'security',
      'warning',
      req.ip,
      req.user.sessionId,
      { module: 'settings', subType: 'security', trackId: req.user.trackId }
    );
    res.status(403).json({ valid: false, error: 'Incorrect password' });
  } catch (err) {
    sendError(res, err, 500);
  }
});

// POST /api/settings/reset — Factory Reset All Settings
router.post('/reset', authMiddleware, deleteAuthLimiter, validate(S['POST /reset']), requirePage('settings', 'edit'), async (req, res) => {
  try {
    const { isSudoAdmin } = require('../utils/access');
    if (!isSudoAdmin(req.user)) {
      return res.status(403).json({ error: 'Only Sudo Admin can factory-reset system settings.' });
    }
    const { password } = req.body;
    if (!password) return res.status(400).json({ error: 'Admin password required to reset settings' });

    const model = getRoleModel(req.user.role) || M.Teacher;
    const adminUser = await model.findOne({ $or: [{ trackId: req.user.trackId }, { username: req.user.username }, { _id: req.user.roleDocId || req.user._id }] }).select('+password');
    if (!adminUser || !adminUser.password) return res.status(404).json({ error: 'Admin user not found' });
    const match = await bcrypt.compare(password, adminUser.password);
    if (!match) return res.status(403).json({ error: 'Incorrect admin password' });

    for (const [key, d] of Object.entries(DEFAULT_SETTINGS_MAP)) {
      await M.Settings.findOneAndUpdate(
        { key },
        { $set: { card: d.card, value: d.value, updatedBy: req.user.name || 'Admin' } },
        { upsert: true }
      );
    }

    await M.SettingHistory.create({
      card: 'System Utilities',
      key: 'all',
      field: 'Factory Reset',
      previousValue: 'custom',
      newValue: 'default',
      updatedBy: {
        role: actorRole(req.user),
        username: req.user.username,
        name: req.user.name || 'Admin',
        trackId: req.user.trackId || '',
        ip: req.ip || '',
      },
      timestamp: new Date()
    });

    await logAction(
      req.user._id,
      req.user.name,
      actorRole(req.user),
      'Settings Reset',
      'All settings restored to factory defaults',
      'settings',
      'warning',
      req.ip,
      req.user.sessionId,
      { module: 'settings', subType: 'danger', trackId: req.user.trackId }
    );
    invalidateSettingsCache();
    res.json({ success: true, message: 'All settings restored to factory defaults.' });
  } catch (err) {
    sendError(res, err, 500);
  }
});

function requireSettingsOrMaintControl(action) {
  const settingsGuard = requirePage('settings', action);
  const controlGuard = requirePage('control', action, { tab: 'maintenance' });
  return function (req, res, next) {
    if (req.params?.key === 'maintenance') {
      const hasSettings = Boolean(req.access?.pages?.settings);
      const hasControl = Boolean(req.access?.pages?.control);
      if (!hasSettings && hasControl) {
        return controlGuard(req, res, next);
      }
    }
    return settingsGuard(req, res, next);
  };
}

// GET /api/settings/:key
router.get('/:key', authMiddleware, validate(S['GET /:key']), requireSettingsOrMaintControl('view'), async (req, res) => {
  try {
    if (['special_delete_password', 'google_oauth_vault', 'google_oauth_states'].includes(req.params.key)) return res.status(403).json({ error: 'Forbidden' });
    const key = req.params.key;
    if (DEFAULT_SETTINGS_MAP[key]) {
      const val = await getSetting(key);
      if (key === 'mailer' && isPlainObject(val)) {
        const hasPass = Boolean(val.smtpPass);
        return res.json({ ...val, smtpPassConfigured: hasPass, smtpPass: hasPass ? '********' : '' });
      }
      return res.json(val);
    }
    const s = await M.Settings.findOne({ key }).lean();
    if (!s) return res.status(404).json({ error: 'Setting not found' });
    res.json(s.value);
  } catch (err) {
    sendError(res, err, 500);
  }
});

async function updateSettingDomain(key, incomingValue, user, ip, sessionId) {
  if (!key || ['special_delete_password', 'google_oauth_vault', 'google_oauth_states'].includes(key) || !VALID_SETTING_KEYS.has(key)) {
    throw Object.assign(new Error('Unknown or restricted setting domain'), { status: 400, details: [{ path: 'key', code: 'invalid_key', message: 'Unknown or restricted setting domain' }] });
  }
  if (key === 'controllerRights') { // one place only: PUT /api/controller/rights, for the Sudo Admin
    throw Object.assign(new Error('These rights are changed in Controller, Management, Rights'), { status: 400 });
  }

  let incomingSmartBoardPolicy = null;
  let valueForSchema = incomingValue;
  if (key === 'models' && isPlainObject(incomingValue) && isPlainObject(incomingValue.smartBoard)) {
    incomingSmartBoardPolicy = sanitizeSmartBoardPolicy(incomingValue.smartBoard);
    const { smartBoard: _sb, ...restModels } = incomingValue;
    valueForSchema = restModels;
  }
  const checked = validateSettingDomain(key, valueForSchema);
  if (!checked.ok) {
    throw Object.assign(new Error(checked.error || 'Validation failed'), { status: 400, details: checked.details });
  }
  const newValue = (key === 'models' && incomingSmartBoardPolicy && isPlainObject(checked.value))
    ? { ...checked.value, smartBoard: incomingSmartBoardPolicy }
    : checked.value;

  const existing = await M.Settings.findOne({ key }).lean();
  const prevValue = existing?.value ?? (Array.isArray(newValue) ? [] : {});
  const defaultVal = DEFAULT_SETTINGS_MAP[key]?.value;

  // Merge incoming domain updates safely
  const mergedValue = Array.isArray(newValue)
    ? newValue
    : deepMergePlain(
        deepMergePlain({}, isPlainObject(defaultVal) ? defaultVal : {}),
        deepMergePlain(isPlainObject(prevValue) ? prevValue : {}, newValue)
      );

  // Enforce Sudo-only governance on security settings domain
  if (key === 'security') {
    const { isSudoAdmin } = require('../utils/access');
    if (!isSudoAdmin(user)) {
      throw Object.assign(new Error('Only Sudo Admin can modify global security settings.'), { status: 403, expose: true });
    }
  }

  // Enforce Sudo-only governance & extension/back-online metadata on maintenance settings
  if (key === 'maintenance' && isPlainObject(mergedValue)) {
    const { isSudoAdmin } = require('../utils/access');
    const callerIsSudo = isSudoAdmin(user);
    if (!callerIsSudo) {
      const rolesChanged = incomingValue?.affectedRoles !== undefined &&
        JSON.stringify(incomingValue.affectedRoles || []) !== JSON.stringify(prevValue?.affectedRoles || []);
      const specialsChanged = incomingValue?.specialUsers !== undefined &&
        JSON.stringify(incomingValue.specialUsers || []) !== JSON.stringify(prevValue?.specialUsers || []);
      if (rolesChanged || specialsChanged) {
        throw Object.assign(new Error('Only Sudo Admin can change blocked roles or special access.'), { status: 403, expose: true });
      }
    }

    const wasActive = Boolean(prevValue && prevValue.active);
    const willBeActive = Boolean(mergedValue.active);
    const nowIso = new Date().toISOString();
    if (!wasActive && willBeActive) {
      mergedValue.startedAt = mergedValue.startedAt || nowIso;
      mergedValue.originalEndTime = mergedValue.endTime || null;
      mergedValue.extendedByMinutes = 0;
      mergedValue.extendedAt = null;
      mergedValue.postBackOnlineUntil = null;
    } else if (wasActive && willBeActive && mergedValue.endTime && String(prevValue?.endTime || '') !== String(mergedValue.endTime || '')) {
      const prevMs = prevValue?.endTime ? new Date(prevValue.endTime).getTime() : NaN;
      const nextMs = new Date(mergedValue.endTime).getTime();
      if (Number.isFinite(nextMs) && (!Number.isFinite(prevMs) || nextMs > prevMs)) {
        const origEnd = prevValue.originalEndTime || prevValue.endTime || mergedValue.endTime;
        const extMin = Math.max(0, Math.round((nextMs - new Date(origEnd).getTime()) / 60000));
        mergedValue.originalEndTime = origEnd;
        mergedValue.extendedByMinutes = extMin;
        mergedValue.extendedAt = nowIso;
      }
    } else if (wasActive && !willBeActive) {
      if (await isSwitching(prevValue.scheduledWindowTrackId)) {
        throw Object.assign(new Error('A batch is moving to its next semester. The portal opens when that is done. Open Manage, Years to continue or undo it.'), { status: 409, code: 'TERM_SWITCH_RUNNING', expose: true });
      }
      mergedValue.postBackOnlineUntil = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      mergedValue.originalEndTime = null;
      mergedValue.extendedByMinutes = 0;
      mergedValue.extendedAt = null;
      mergedValue.closingSummary = null;
      mergedValue.sudoOnly = false; // set by a semester switch for its own window only
    }
  }

  // Audit field diffs (redact secrets like mailer.smtpPass)
  const auditPrev = key === 'mailer' ? redactMailerForAudit(prevValue) : prevValue;
  const auditMerged = key === 'mailer' ? redactMailerForAudit(mergedValue) : mergedValue;
  const historyEntries = [];
  if (Array.isArray(mergedValue)) {
    if (JSON.stringify(prevValue) !== JSON.stringify(mergedValue)) {
      historyEntries.push({
        card: existing?.card || DEFAULT_SETTINGS_MAP[key]?.card || key,
        key,
        field: key,
        previousValue: auditPrev,
        newValue: auditMerged,
        updatedBy: {
          role: actorRole(user) || 'admin',
          username: user?.username || 'admin',
          name: user?.name || 'Admin',
          trackId: user?.trackId || '',
          ip: ip || '',
        },
        timestamp: new Date()
      });
    }
  } else {
    const prevObj = isPlainObject(auditPrev) ? auditPrev : {};
    const allFields = Array.from(new Set([...Object.keys(prevObj), ...Object.keys(auditMerged)]));
    for (const field of allFields) {
      const pVal = prevObj[field];
      const nVal = auditMerged[field];
      if (JSON.stringify(pVal) !== JSON.stringify(nVal)) {
        historyEntries.push({
          card: existing?.card || DEFAULT_SETTINGS_MAP[key]?.card || key,
          key,
          field,
          previousValue: pVal !== undefined ? pVal : null,
          newValue: nVal !== undefined ? nVal : null,
          updatedBy: {
            role: actorRole(user) || 'admin',
            username: user?.username || 'admin',
            name: user?.name || 'Admin',
            trackId: user?.trackId || '',
            ip: ip || '',
          },
          timestamp: new Date()
        });
      }
    }
  }

  if (historyEntries.length > 0) {
    await M.SettingHistory.insertMany(historyEntries).catch(err => {
      console.error('[SettingHistory Save Error]:', err.message);
    });
  }

  const cardName = existing?.card || DEFAULT_SETTINGS_MAP[key]?.card || key;
  const s = await M.Settings.findOneAndUpdate(
    { key },
    { $set: { value: mergedValue, card: cardName, updatedBy: user?.name || 'Admin' } },
    { returnDocument: 'after', upsert: true }
  );

  invalidateSettingsCache(key);
  if (key === 'institution') {
    invalidateTimezoneCache();
  }

  // Sync regulationMinAttendance into Year model when academic settings update
  if (key === 'academic' && mergedValue.regulationMinAttendance && typeof mergedValue.regulationMinAttendance === 'object') {
    try {
      const yearsWithRegs = await M.Year.find({ 'regulations.0': { $exists: true } });
      for (const y of yearsWithRegs) {
        let yChanged = false;
        if (Array.isArray(y.regulations)) {
          y.regulations.forEach(r => {
            if (mergedValue.regulationMinAttendance[r.code] !== undefined) {
              const num = Number(mergedValue.regulationMinAttendance[r.code]) || 75;
              if (r.minAttendance !== num) {
                r.minAttendance = num;
                yChanged = true;
              }
            }
          });
        }
        if (yChanged) await y.save();
      }
    } catch (err) {
      console.warn('[Sync Regulation MinAtt to Year Model Error]:', err.message);
    }
  }

  // Special detailed logging for maintenance changes (audit: who, what, when; never save message text)
  if (key === 'maintenance') {
    const v = mergedValue;
    const prevActive = Boolean(prevValue && prevValue.active);
    const nextActive = Boolean(v.active);
    let action = 'Maintenance Configuration Saved';
    let severity = 'info';
    let details = '';
    const affected = (v.affectedRoles || []).join(', ') || 'none';
    const endInfo = v.endTime ? ` | End: ${new Date(v.endTime).toLocaleString('en-IN')}` : '';
    if (!prevActive && nextActive) {
      action = 'Maintenance Mode Enabled';
      severity = 'warning';
      details = `Roles blocked: ${affected}${endInfo}`;
      try {
        const sysMaint = require('../services/systemMaintenance.service');
        sysMaint.closeMaintenanceSockets({
          phase: 'active',
          message: v.message,
          endsAt: v.endTime,
          specialUsers: v.specialUsers || []
        });
      } catch (_) {}
    } else if (prevActive && !nextActive) {
      action = 'Maintenance Mode Disabled';
      severity = 'info';
      details = 'All users can sign in';
      try { require('../jobs/substitutionExpiry').resetSkipCounter(); } catch (_) {}
    } else if (prevActive && nextActive && String(prevValue?.endTime || '') !== String(v.endTime || '')) {
      action = 'Maintenance Mode Extended';
      severity = 'warning';
      details = `Roles blocked: ${affected}${endInfo}`;
    } else {
      details = `roles: ${affected}${endInfo}`;
    }
    try { require('../services/systemMaintenance.service').clearScheduledCache(); } catch (_) {}
    await logAction(
      user?._id,
      user?.name || 'Admin',
      actorRole(user) || 'admin',
      action,
      details,
      'maintenance',
      severity,
      ip,
      sessionId,
      {
        module: 'settings',
        subType: 'action',
        trackId: user?.trackId,
        changes: { before: auditPrev, after: auditMerged }
      }
    );
  } else {
    await logAction(
      user?._id,
      user?.name || 'Admin',
      actorRole(user) || 'admin',
      'Settings Updated',
      `Setting domain: ${key}`,
      'settings',
      'info',
      ip,
      sessionId,
      {
        module: 'settings',
        subType: 'field-edit',
        trackId: user?.trackId,
        changes: { before: auditPrev, after: auditMerged }
      }
    );
  }

  const out = s && s.value ? s.value : mergedValue;
  if (key === 'mailer' && isPlainObject(out)) {
    const hasPass = Boolean(out.smtpPass);
    return { ...out, smtpPassConfigured: hasPass, smtpPass: hasPass ? '********' : '' };
  }
  return out;
}

// PUT /api/settings — Batch or Keyed Setting Update
router.put('/', authMiddleware, validate(S['PUT /']), requirePage('settings', 'edit'), async (req, res) => {
  try {
    const targetKey = req.body.key || req.body.card;
    if (targetKey) {
      const val = req.body.value !== undefined ? req.body.value : req.body;
      const updated = await updateSettingDomain(targetKey, val, req.user, req.ip, req.user.sessionId);
      return res.json({ ok: true, message: `Setting ${targetKey} updated`, data: updated });
    }

    const sourceObj = req.body.settings || req.body.value || req.body;
    const rawKeys = Object.keys(sourceObj || {});
    if (rawKeys.length === 0) {
      return res.status(400).json({ error: 'No valid setting key or card provided in request' });
    }
    const invalidKeys = rawKeys.filter(k => !VALID_SETTING_KEYS.has(k));
    if (invalidKeys.length > 0) {
      return res.status(400).json({ error: `Unknown setting domain: ${invalidKeys[0]}` });
    }

    const results = {};
    for (const k of rawKeys) {
      results[k] = await updateSettingDomain(k, sourceObj[k], req.user, req.ip, req.user.sessionId);
    }
    return res.json({ ok: true, message: `${rawKeys.length} settings domain(s) updated`, data: results });
  } catch (err) {
    if (err.status === 403) {
      return res.status(403).json({ error: err.expose === true ? err.message : 'Only Sudo Admin can change blocked roles or special access.' });
    }
    if (err.status === 400) {
      return res.status(400).json({ error: 'Invalid settings payload', details: err.details });
    }
    if (err.code === 'TERM_SWITCH_RUNNING') return sendError(res, err, 409);
    sendError(res, err, 500);
  }
});

// PUT /api/settings/:key — Save & Audit Specific Setting Domain
router.put('/:key', authMiddleware, validate(S['PUT /:key']), requireSettingsOrMaintControl('edit'), async (req, res) => {
  try {
    if (['special_delete_password', 'google_oauth_vault', 'google_oauth_states'].includes(req.params.key)) return res.status(403).json({ error: 'Forbidden' });

    const key = req.params.key;
    if (!VALID_SETTING_KEYS.has(key)) {
      return res.status(400).json({ error: 'Unknown setting domain' });
    }
    const incoming = req.body.value !== undefined ? req.body.value : req.body;
    const updated = await updateSettingDomain(key, incoming, req.user, req.ip, req.user.sessionId);

    res.json(updated);
  } catch (err) {
    if (err.status === 403) {
      return res.status(403).json({ error: err.expose === true ? err.message : 'Only Sudo Admin can change blocked roles or special access.' });
    }
    if (err.status === 400) {
      return res.status(400).json({ error: 'Invalid settings payload', details: err.details });
    }
    if (err.code === 'TERM_SWITCH_RUNNING') return sendError(res, err, 409);
    sendError(res, err, 500);
  }
});

module.exports = router;