const timetableCommitModels = require('./timetableCommit.model');
const maintenanceWindowModels = require('./maintenanceWindow.model');
const systemMaintenanceWindowModels = require('./systemMaintenanceWindow.model');
const sessionMaterialModels = require('./sessionMaterial.model');
const timetableWorkspaceModels = require('./timetableWorkspace.model');
const timetablePhase4Models = require('./timetablePhase4.model');
const userModels = require('./user.model');
const departmentModels = require('./department.model');
const classModels = require('./class.model');
const subjectModels = require('./subject.model');
const assignmentModels = require('./assignment.model');
const termModels = require('./term.model');
const attendanceModels = require('./attendance.model');
const timetableModels = require('./timetable.model');
const calendarModels = require('./calendar.model');
const deptHolidayModels = require('./deptHoliday.model');
const examModels = require('./exam.model');
const yearModels = require('./year.model');
const settingsModels = require('./settings.model');
const systemModels = require('./system.model');
const notifyModels = require('./notify.model');
const archiveModels = require('./archive.model');
const leaveModels = require('./leave.model');
const liveAttModels = require('./liveSessionAtt.model');
const exportModels = require('./export.model');
const specialActivityModels = require('./specialActivity.model');
const actingRoleModels = require('./actingRole.model');
const approvalHistoryModels = require('./approvalHistory.model');
const attendanceEntitlementModels = require('./attendanceEntitlement.model');
const activityEvidenceModels = require('./activityEvidence.model');
const classSessionModels = require('./classSession.model');
const alertModels = require('./alert.model');
const academicEventModels = require('./academicEvent.model');
const odRequestModels = require('./odRequest.model');
const odRetroClaimModels = require('./odRetroClaim.model');
const facultyLeavePolicyModels = require('./facultyLeavePolicy.model');
const hostelModels = require('./hostel.model');
const hostelAttendanceModels = require('./hostelAttendance.model');
const hostelLeaveModels = require('./hostelLeave.model');
const movementEventModels = require('./movementEvent.model');
const deviceBindingModels = require('./deviceBinding.model');
const securityBlockModels = require('./securityBlock.model');
const passwordModels = require('./password.model');
const loginSessionModels = require('./loginSession.model');
const securityEventModels = require('./securityEvent.model');
const roleAssignmentModels = require('./roleAssignment.model');
const accessRequestModels = require('./accessRequest.model');
const studentDeviceModels = require('./studentDevice.model');
const deviceRegistrationTicketModels = require('./deviceRegistrationTicket.model');
const registrationWindowModels = require('./registrationWindow.model');
const trustEventModels = require('./trustEvent.model');
const deviceReplacementRequestModels = require('./deviceReplacementRequest.model');
const trustDisputeModels = require('./trustDispute.model');
const attendanceAdjustmentModels = require('./attendanceAdjustment.model');
const deviceShareCaseModels = require('./deviceShareCase.model');
const linkCodeModels = require('./linkCode.model');
const bulkImportBatchModels = require('./bulkImportBatch.model');
const importWindowModels = require('./importWindow.model');
const restoreRunModels = require('./restoreRun.model');
const responsibilityModels = require('./responsibility.model');
const workloadPolicyModels = require('./workloadPolicy.model');
const autoGenModels = require('./autoGen.model');
const semesterSubjectSetModels = require('./semesterSubjectSet.model');
const userTimetableScratchpadModels = require('./userTimetableScratchpad.model');
const aggregatedCountModels = require('./aggregatedCount.model');
const mxmModels = require('./mxm.model');
const timetableExportModels = require('./timetableExport.model');

module.exports = {
  ...timetableCommitModels,
  ...timetableWorkspaceModels,
  ...timetablePhase4Models,
  ...aggregatedCountModels,
  ...mxmModels,
  ...timetableExportModels,
  ...userTimetableScratchpadModels,
  ...bulkImportBatchModels,
  ...importWindowModels,
  ...restoreRunModels,
  ...responsibilityModels,
  ...workloadPolicyModels,
  ...autoGenModels,
  ...semesterSubjectSetModels,
  ...userModels,
  ...departmentModels,
  ...classModels,
  ...subjectModels,
  ...assignmentModels,
  ...termModels,
  ...attendanceModels,
  ...timetableModels,
  ...calendarModels,
  ...deptHolidayModels,
  ...examModels,
  ...yearModels,
  ...settingsModels,
  ...systemModels,
  ...archiveModels,
  ...leaveModels,
  ...liveAttModels,
  ...exportModels,
  ...specialActivityModels,
  ...actingRoleModels,
  ...approvalHistoryModels,
  ...attendanceEntitlementModels,
  ...activityEvidenceModels,
  ...classSessionModels,
  ...alertModels,
  ...academicEventModels,
  ...odRequestModels,
  ...odRetroClaimModels,
  ...facultyLeavePolicyModels,
  ...hostelModels,
  ...hostelAttendanceModels,
  ...hostelLeaveModels,
  ...movementEventModels,
  ...deviceBindingModels,
  ...securityBlockModels,
  ...passwordModels,
  ...loginSessionModels,
  SecurityEvent: securityEventModels.SecurityEvent,
  PasswordReset: securityEventModels.PasswordReset,
  ...roleAssignmentModels,
  ...accessRequestModels,
  ...studentDeviceModels,
  ...deviceRegistrationTicketModels,
  ...registrationWindowModels,
  ...trustEventModels,
  ...deviceReplacementRequestModels,
  ...trustDisputeModels,
  ...attendanceAdjustmentModels,
  ...deviceShareCaseModels,
  ...linkCodeModels,
  ...notifyModels,
  ...maintenanceWindowModels,
  ...systemMaintenanceWindowModels,
  ...sessionMaterialModels,
  ...require('./errorReport.model'),
  ...require('./classSwap.model'),
  ...require('./campusEvent.model'),
};
