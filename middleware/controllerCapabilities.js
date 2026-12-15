/**
 * middleware/controllerCapabilities.js
 * Single authoritative capability matrix for Controller (HOD, Acting HOD, Principal).
 * Returned by GET /api/controller/init and enforced on decided routes via requireCan(key).
 */

'use strict';

function buildControllerCapabilities(scope, controllerContext) {
  const ctxRole = controllerContext?.role || scope?.asRole || 'hod';
  const isPrincipal = ctxRole === 'principal' || Boolean(scope?.isPrincipalUser);
  const isActingHod = !isPrincipal && Boolean(scope?.isActingHod || scope?.acting);
  const isHod = !isPrincipal && (ctxRole === 'hod' || Boolean(scope?.isHodUser) || isActingHod);
  const scopeCan = scope?.can || {};

  return {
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
}

/**
 * Express middleware that enforces a decided capability key from buildControllerCapabilities.
 * Returns 403 { error } when false.
 */
function requireCan(key) {
  return function controllerCapabilityGuard(req, res, next) {
    const caps = req.capabilities || buildControllerCapabilities(req.scope, req.controllerContext);
    req.capabilities = caps;
    if (!caps[key]) {
      return res.status(403).json({
        error: `Access denied: Your role does not have permission for '${key}'.`
      });
    }
    return next();
  };
}

module.exports = {
  buildControllerCapabilities,
  requireCan
};
