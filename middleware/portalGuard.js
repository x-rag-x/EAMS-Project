const M = require('../models');
const { getSettings } = require('../utils/settingsCache');
const { isAdminUser, isSudoAdmin } = require('../utils/access');
const { isPreMaintenanceAttendanceLocked, getMaintenanceRuntimeState, isUserSpecialAccess } = require('../services/systemMaintenance.service');
const { computeRetryAfterSeconds } = require('./maintenance');

async function shouldPauseAttendanceStart(req) {
  const rt = await getMaintenanceRuntimeState().catch(() => null);
  if (isUserSpecialAccess(req.user, req.access, rt)) return { locked: false };
  const preLock = await isPreMaintenanceAttendanceLocked().catch(() => ({ locked: false }));
  if (preLock.locked) return { locked: true, rt };
  return { locked: false };
}

const MODULE_LABELS = {
  modelLeave: 'Master Leave / OD System (models.modelLeave)',
  modelStudentLeave: 'Student Leave / OD Portal (models.modelStudentLeave)',
  modelStaffLeave: 'Staff Leave Portal (models.modelStaffLeave)',
  modelExams: 'Exams Portal (models.modelExams)',
  modelGrievances: 'Grievances Desk (models.modelGrievances)',
  modelExportSheet: 'Export Sheet (models.modelExportSheet)',
  modelAddStudent: 'Add Student (models.modelAddStudent)',
  modelNotifications: 'Notifications (models.modelNotifications)',
  modelBackup: 'Backup (models.modelBackup)',
  modelArchive: 'Archive / Logs (models.modelArchive)',
  modelUndo: 'Undo System (models.modelUndo)',
  modelSmartBoards: 'Smart Boards (models.modelSmartBoards)',
};

async function getCachedSettings() {
  try {
    return await getSettings(['pages', 'attendance', 'models', 'academic', 'security']);
  } catch (err) {
    return {};
  }
}

function isPortalHiddenValue(v) {
  return v === false || String(v || '').toLowerCase() === 'hidden';
}

function createPagePortalGuard({ settingKey, portal, label, disabledError, disabledCode }) {
  return async function (req, res, next) {
    const settings = await getCachedSettings();
    const state = settings.pages?.[settingKey] ?? 'enabled';
    if (isPortalHiddenValue(state)) {
      return res.status(403).json({
        error: `${label} is currently hidden by administrator.`,
        code: 'PORTAL_HIDDEN',
        portalDisabled: true,
        portalHidden: true,
        portal,
        disabledSettings: [{ key: `pages.${settingKey}`, label: `${label} Visibility (pages.${settingKey})` }]
      });
    }
    if (req.user && isAdminUser(req.user)) return next();
    if (state === 'disabled') {
      const payload = {
        error: disabledError || `${label} is currently disabled by administrator.`,
        portalDisabled: true,
        portal,
        disabledSettings: [{ key: `pages.${settingKey}`, label: `${label} Visibility (pages.${settingKey})` }]
      };
      if (disabledCode) payload.code = disabledCode;
      return res.status(403).json(payload);
    }
    if (state === 'maintenance') {
      return res.status(503).json({
        error: `${label} is currently in maintenance mode.`,
        code: 'PORTAL_MAINTENANCE',
        portalDisabled: true,
        portalMaintenance: true,
        portal,
        disabledSettings: [{ key: `pages.${settingKey}`, label: `${label} Visibility (pages.${settingKey})` }]
      });
    }
    if (state === 'readonly' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      return res.status(403).json({
        error: `${label} is currently in Read-Only mode. Edits and submissions are locked.`,
        code: 'PORTAL_READONLY',
        portalReadOnly: true,
        portal,
        disabledSettings: [{ key: `pages.${settingKey}`, label: `${label} Read-Only Mode (pages.${settingKey})` }]
      });
    }
    next();
  };
}

// Verify student portal access permissions
const checkStudentPortalGuard = createPagePortalGuard({
  settingKey: 'pageStudents',
  portal: 'student',
  label: 'Student Portal',
  disabledError: 'Students Login are paused temporary.',
  disabledCode: 'STUDENTS_LOGIN_PAUSED'
});

// Verify attendance marking permissions
async function checkAttendanceMarkGuard(req, res, next) {
  if (req.user && isSudoAdmin(req.user)) return next();
  const pauseCheck = await shouldPauseAttendanceStart(req);
  if (pauseCheck.locked) {
    res.set('Retry-After', String(computeRetryAfterSeconds(pauseCheck.rt?.startsAt || pauseCheck.rt?.endsAt)));
    return res.status(503).json({
      error: 'New attendance sessions are paused before scheduled maintenance.',
      code: 'MAINT_FREEZE',
      featureDisabled: true,
      maintenancePreLock: true,
      freeze: true
    });
  }
  if (req.user && isAdminUser(req.user)) return next();
  const settings = await getCachedSettings();
  const markAttendance = settings.attendance?.markAttendance ?? true;
  if (markAttendance === false) {
    return res.status(403).json({
      error: 'Attendance marking is currently locked by administrator.',
      featureDisabled: true,
      disabledSettings: [{ key: 'attendance.markAttendance', label: 'Master Attendance Marking (attendance.markAttendance)' }]
    });
  }
  next();
}

// Verify live session feature availability
async function checkLiveSessionGuard(req, res, next) {
  if (req.user && isSudoAdmin(req.user)) return next();
  const url = String(req.originalUrl || req.url || '').split('?')[0];
  const isOngoingSessionAction = /^\/api\/(quick-pass\/(rotate|mark|extra|end|save-draft)|live-session\/(mark|extra|end)|qr-attendance\/(save-draft|log-loaded|decrypt-params|submit))\b/.test(url);
  if (!isOngoingSessionAction) {
    const pauseCheck = await shouldPauseAttendanceStart(req);
    if (pauseCheck.locked) {
      res.set('Retry-After', String(computeRetryAfterSeconds(pauseCheck.rt?.startsAt || pauseCheck.rt?.endsAt)));
      return res.status(503).json({
        error: 'New attendance sessions are paused before scheduled maintenance.',
        code: 'MAINT_FREEZE',
        featureDisabled: true,
        maintenancePreLock: true,
        freeze: true
      });
    }
  }
  if (req.user && isAdminUser(req.user)) return next();
  const settings = await getCachedSettings();
  const markAttendance = settings.attendance?.markAttendance ?? true;
  const liveSessions = settings.attendance?.liveSessions ?? true;
  if (markAttendance === false || liveSessions === false) {
    const disabledSettings = [];
    if (markAttendance === false) disabledSettings.push({ key: 'attendance.markAttendance', label: 'Master Attendance Marking (attendance.markAttendance)' });
    if (liveSessions === false) disabledSettings.push({ key: 'attendance.liveSessions', label: 'Live Attendance Sessions (attendance.liveSessions)' });
    return res.status(403).json({
      error: 'Live Attendance Sessions are currently disabled by administrator.',
      featureDisabled: true,
      disabledSettings
    });
  }
  next();
}

// Verify Quick Pass feature availability (requires markAttendance + liveSessions + quickPass)
async function checkQuickPassGuard(req, res, next) {
  if (req.user && isSudoAdmin(req.user)) return next();
  const url = String(req.originalUrl || req.url || '').split('?')[0];
  const isOngoingQuickPass = /^\/api\/quick-pass\/(rotate|mark|extra|end|save-draft)\b/.test(url);
  if (!isOngoingQuickPass) {
    const pauseCheck = await shouldPauseAttendanceStart(req);
    if (pauseCheck.locked) {
      res.set('Retry-After', String(computeRetryAfterSeconds(pauseCheck.rt?.startsAt || pauseCheck.rt?.endsAt)));
      return res.status(503).json({
        error: 'New Quick Pass sessions are paused before scheduled maintenance.',
        code: 'MAINT_FREEZE',
        featureDisabled: true,
        maintenancePreLock: true,
        freeze: true
      });
    }
  }
  if (req.user && isAdminUser(req.user)) return next();
  const settings = await getCachedSettings();
  const markAttendance = settings.attendance?.markAttendance ?? true;
  const liveSessions = settings.attendance?.liveSessions ?? true;
  const quickPass = settings.attendance?.quickPass ?? true;
  if (markAttendance === false || liveSessions === false || quickPass === false) {
    const disabledSettings = [];
    if (markAttendance === false) disabledSettings.push({ key: 'attendance.markAttendance', label: 'Master Attendance Marking (attendance.markAttendance)' });
    if (liveSessions === false) disabledSettings.push({ key: 'attendance.liveSessions', label: 'Live Attendance Sessions (attendance.liveSessions)' });
    if (quickPass === false) disabledSettings.push({ key: 'attendance.quickPass', label: 'Quick Pass Sessions (attendance.quickPass)' });
    return res.status(403).json({
      error: 'Quick Pass Attendance is currently disabled by administrator.',
      featureDisabled: true,
      disabledSettings
    });
  }
  next();
}

// Verify generic module enablement status with master override for Leave/OD + structured disabledSettings
function checkModuleGuard(moduleKey, moduleName) {
  return async function (req, res, next) {
    const settings = await getCachedSettings();
    const mods = settings.models || {};
    const disabledSettings = [];

    if (moduleKey === 'modelStudentLeave' || moduleKey === 'modelStaffLeave' || moduleKey === 'modelLeave') {
      if (mods.modelLeave === false) {
        disabledSettings.push({ key: 'models.modelLeave', label: MODULE_LABELS.modelLeave });
      }
      if (moduleKey === 'modelStudentLeave' && mods.modelStudentLeave === false) {
        disabledSettings.push({ key: 'models.modelStudentLeave', label: MODULE_LABELS.modelStudentLeave });
      }
      if (moduleKey === 'modelStaffLeave' && mods.modelStaffLeave === false) {
        disabledSettings.push({ key: 'models.modelStaffLeave', label: MODULE_LABELS.modelStaffLeave });
      }
    } else if (mods[moduleKey] === false) {
      disabledSettings.push({ key: `models.${moduleKey}`, label: MODULE_LABELS[moduleKey] || moduleName });
    }

    if (disabledSettings.length > 0) {
      return res.status(403).json({
        error: `${moduleName} module is currently disabled by administrator.`,
        featureDisabled: true,
        moduleDisabled: true,
        moduleKey,
        disabledSettings
      });
    }
    next();
  };
}

// Verify controller portal access permissions
const checkControllerPortalGuard = createPagePortalGuard({
  settingKey: 'pageController',
  portal: 'controller',
  label: 'Controller Portal'
});

// Verify rooms portal access permissions
const checkRoomsPortalGuard = createPagePortalGuard({
  settingKey: 'pageRooms',
  portal: 'rooms',
  label: 'Room & Facilities Portal'
});

// Verify rep share feature availability (Section 8.1, S8)
async function checkRepShareGuard(req, res, next) {
  if (req.user && isSudoAdmin(req.user)) return next();
  const preLock = await isPreMaintenanceAttendanceLocked().catch(() => ({ locked: false }));
  if (preLock.locked) {
    return res.status(503).json({
      error: 'Rep Share attendance is paused 15 minutes before scheduled maintenance.',
      featureDisabled: true,
      maintenancePreLock: true
    });
  }
  if (req.user && isAdminUser(req.user)) return next();
  const settings = await getCachedSettings();
  const markAttendance = settings.attendance?.markAttendance ?? true;
  if (markAttendance === false) {
    return res.status(403).json({
      error: 'Attendance marking is currently locked by administrator.',
      featureDisabled: true,
      disabledSettings: [{ key: 'attendance.markAttendance', label: 'Master Attendance Marking (attendance.markAttendance)' }]
    });
  }
  const forwardToRep = settings.attendance?.forwardToRep ?? true;
  if (forwardToRep === false) {
    return res.status(403).json({
      error: 'Representative Attendance Share is currently disabled by administrator.',
      featureDisabled: true,
      disabledSettings: [{ key: 'attendance.forwardToRep', label: 'Rep Attendance Share (attendance.forwardToRep)' }]
    });
  }
  next();
}

// Verify hostel portal access permissions
const checkHostelPortalGuard = createPagePortalGuard({
  settingKey: 'pageHostel',
  portal: 'hostel',
  label: 'Hostel Management Portal'
});

// Verify trust & devices management portal access permissions
const checkTrustPortalGuard = createPagePortalGuard({
  settingKey: 'pageTrust',
  portal: 'trust',
  label: 'Trust & Devices Management'
});

const checkManagePortalGuard = createPagePortalGuard({
  settingKey: 'pageManage',
  portal: 'manage',
  label: 'Academic Management Portal'
});

const checkBulkPortalGuard = createPagePortalGuard({
  settingKey: 'pageBulk',
  portal: 'bulk',
  label: 'Bulk Operations Portal'
});

const checkTimetablePortalGuard = createPagePortalGuard({
  settingKey: 'pageTimeTable',
  portal: 'timetable',
  label: 'Timetable Studio'
});

const checkExportPortalGuard = createPagePortalGuard({
  settingKey: 'pageExport',
  portal: 'export',
  label: 'Export Center'
});

const checkControlPortalGuard = createPagePortalGuard({
  settingKey: 'pageControl',
  portal: 'control',
  label: 'Control Center'
});

const checkLogsPortalGuard = createPagePortalGuard({
  settingKey: 'pageLogs',
  portal: 'logs',
  label: 'System Logs'
});

const checkSelectorPortalGuard = createPagePortalGuard({
  settingKey: 'pageSelector',
  portal: 'selector',
  label: 'Role Selector'
});

module.exports = {
  checkRepShareGuard,
  checkStudentPortalGuard,
  checkControllerPortalGuard,
  checkRoomsPortalGuard,
  checkHostelPortalGuard,
  checkTrustPortalGuard,
  checkManagePortalGuard,
  checkBulkPortalGuard,
  checkTimetablePortalGuard,
  checkExportPortalGuard,
  checkControlPortalGuard,
  checkLogsPortalGuard,
  checkSelectorPortalGuard,
  checkAttendanceMarkGuard,
  checkLiveSessionGuard,
  checkQuickPassGuard,
  checkModuleGuard,
  getCachedSettings
};
