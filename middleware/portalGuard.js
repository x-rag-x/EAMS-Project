const M = require('../models');
const { getSettings } = require('../utils/settingsCache');
const { isAdminUser } = require('../utils/access');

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
        portal
      });
    }
    if (req.user && isAdminUser(req.user)) return next();
    if (state === 'disabled') {
      const payload = {
        error: disabledError || `${label} is currently disabled by administrator.`,
        portalDisabled: true,
        portal
      };
      if (disabledCode) payload.code = disabledCode;
      return res.status(403).json(payload);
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
  if (req.user && isAdminUser(req.user)) return next();
  const settings = await getCachedSettings();
  const markAttendance = settings.attendance?.markAttendance ?? true;
  if (markAttendance === false) {
    return res.status(403).json({
      error: 'Attendance marking is currently locked by administrator.',
      featureDisabled: true
    });
  }
  next();
}

// Verify live session feature availability
async function checkLiveSessionGuard(req, res, next) {
  if (req.user && isAdminUser(req.user)) return next();
  const settings = await getCachedSettings();
  const markAttendance = settings.attendance?.markAttendance ?? true;
  const liveSessions = settings.attendance?.liveSessions ?? true;
  if (markAttendance === false || liveSessions === false) {
    return res.status(403).json({
      error: 'Live Attendance Sessions are currently disabled by administrator.',
      featureDisabled: true
    });
  }
  next();
}

// Verify generic module enablement status (supporting granular student/staff leave models)
function checkModuleGuard(moduleKey, moduleName) {
  return async function (req, res, next) {
    if (req.user && isAdminUser(req.user)) return next();
    const settings = await getCachedSettings();
    let isEnabled = settings.models?.[moduleKey];
    if (isEnabled === undefined && moduleKey === 'modelStudentLeave') {
      isEnabled = settings.models?.modelLeave;
    }
    if (isEnabled === undefined && moduleKey === 'modelStaffLeave') {
      isEnabled = settings.models?.modelLeave;
    }
    if (isEnabled === undefined) isEnabled = true;
    if (isEnabled === false) {
      return res.status(403).json({
        error: `${moduleName} module is currently disabled by administrator.`,
        moduleDisabled: true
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
  if (req.user && isAdminUser(req.user)) return next();
  const settings = await getCachedSettings();
  const markAttendance = settings.attendance?.markAttendance ?? true;
  if (markAttendance === false) {
    return res.status(403).json({
      error: 'Attendance marking is currently locked by administrator.',
      featureDisabled: true
    });
  }
  const forwardToRep = settings.attendance?.forwardToRep ?? true;
  if (forwardToRep === false) {
    return res.status(403).json({
      error: 'Representative Attendance Share is currently disabled by administrator.',
      featureDisabled: true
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

module.exports = {
  checkRepShareGuard,
  checkStudentPortalGuard,
  checkControllerPortalGuard,
  checkRoomsPortalGuard,
  checkHostelPortalGuard,
  checkTrustPortalGuard,
  checkAttendanceMarkGuard,
  checkLiveSessionGuard,
  checkModuleGuard,
  getCachedSettings
};
