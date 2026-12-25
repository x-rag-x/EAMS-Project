/**
 * middleware/controllerCapabilities.js
 * Single authoritative capability matrix for Controller (HOD, Acting HOD, Principal).
 * Returned by GET /api/controller/init and enforced on decided routes via requireCan(key).
 */

'use strict';

const controllerRights = require('../services/controllerRights');

/** `rights` comes from controllerAuth (services/controllerRights.js). It can only take away from the role, except for the newer rights that exist only there. */
function buildControllerCapabilities(scope, controllerContext, rights) {
  const ctxRole = controllerContext?.role || scope?.asRole || 'hod';
  const isPrincipal = ctxRole === 'principal' || Boolean(scope?.isPrincipalUser);
  const isActingHod = !isPrincipal && Boolean(scope?.isActingHod || scope?.acting);
  const isHod = !isPrincipal && (ctxRole === 'hod' || Boolean(scope?.isHodUser) || isActingHod);
  const scopeCan = scope?.can || {};

  const caps = {
    isHod,
    isActingHod,
    isPrincipal,
    liveBoard: scopeCan.liveBoard !== false,
    classLiveView: scopeCan.classLiveView !== false,
    studentRecords: scopeCan.studentRecords !== false,
    export: scopeCan.export !== false,
    nudgeTeacher: scopeCan.nudgeTeacher !== false,
    assignSubstitute: scopeCan.assignSubstitute !== false,
    cancelPeriod: scopeCan.cancelPeriod !== false,
    moveRoom: scopeCan.moveRoom !== false,
    addExtraClass: scopeCan.addExtraClass !== false,
    // Decided: Attendance unlock approve/reject is strictly HOD-only (Principal gets 403)
    approveUnlockRequest: !isPrincipal && (isHod || isActingHod),
    // STF-18: decided inside the department; a HOD's own slots need nobody else (services/unavailableSlots.js)
    decideUnavailableSlots: !isPrincipal && (isHod || isActingHod),
    // Decided: Faculty leave stage 1 is HOD/Acting HOD; final approve is Principal-only
    permitFacultyLeave: !isPrincipal && (isHod || isActingHod),
    finalApproveFacultyLeave: isPrincipal,
    // Decided (D2/D6 defaults): Only substantive HODs edit dept leave policy
    setDeptLeavePolicy: !isPrincipal && !isActingHod && isHod,
    studentODHODStage: scopeCan.studentODHODStage !== false,
    studentODPrincipalStage: isPrincipal,
    rejectApprovedOD: scopeCan.rejectApprovedOD !== false,
    academicParticipation: scopeCan.academicParticipation !== false,
    declareHoliday: isPrincipal ? 'college' : 'dept',
    facultyPunctuality: scopeCan.facultyPunctuality !== false,
    broadcast: isPrincipal ? 'college' : 'dept',
    auditLog: isPrincipal ? 'all' : 'dept',
    hostelSnapshot: isPrincipal,
    // D1 default: Principal view only for timetable verification
    verifyTimetable: !isPrincipal && (isHod || isActingHod)
  };
  const allowed = rights || controllerRights.resolve(isPrincipal ? 'principal' : isActingHod ? 'actingHod' : 'hod', null);
  Object.keys(allowed).forEach(key => { caps[key] = allowed[key] ? (key in caps ? caps[key] : true) : false; });
  return caps;
}

/**
 * Express middleware that enforces a decided capability key from buildControllerCapabilities.
 * Returns 403 { error } when false.
 */
function requireCan(key) {
  return function controllerCapabilityGuard(req, res, next) {
    const caps = req.capabilities || buildControllerCapabilities(req.scope, req.controllerContext, req.controllerRights);
    req.capabilities = caps;
    if (!caps[key]) {
      return res.status(403).json({
        error: `Access denied: Your role does not have permission for '${(controllerRights.BY_KEY.get(key) || {}).label || key}'.`
      });
    }
    return next();
  };
}

module.exports = {
  buildControllerCapabilities,
  requireCan
};
