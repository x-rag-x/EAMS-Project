'use strict';

/**
 * tests/_fixtures/controllerHub.js
 * Seeds two departments with HODs, an Acting HOD, a Principal and one of each Controller inbox item.
 * Used by the controller domain tests and by the local preview server. In-memory databases only.
 */

const mongoose = require('mongoose');
const M = require('../../models');
const { createDepartment, createClass, uid } = require('../_infra/factories');
const { mintAuthSession } = require('../_infra/auth');

const HOUR = 60 * 60 * 1000;
const oid = () => new mongoose.Types.ObjectId();

function todayIST(offsetDays = 0) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + offsetDays * 24 * HOUR));
}

/** createdAt is immutable through Mongoose timestamps, so older rows are back-dated on the collection. */
async function backdate(Model, doc, hours) {
  await Model.collection.updateOne({ _id: doc._id }, { $set: { createdAt: new Date(Date.now() - hours * HOUR) } });
  return doc;
}

function studentLeave(dept, cls, n, extra = {}) {
  return M.LeaveRequest.create({
    requestId: uid('LV'), studentId: oid(), studentTrackId: uid('TR-STU'), studentName: `Student ${n}`,
    studentRegNo: `REG${1000 + n}`, classId: cls._id, className: cls.name, deptId: dept._id, deptName: dept.name,
    leaveType: 'Medical Leave', fromDate: todayIST(1), toDate: todayIST(2), dates: [todayIST(1), todayIST(2)],
    daysCount: 2, reason: 'Fever, advised rest', status: 'Pending', advisorStatus: 'Approved', hodStatus: 'Pending',
    escalationLevel: 'hod', ...extra,
  });
}

function facultyLeave(dept, n, extra = {}) {
  return M.TeacherLeaveRequest.create({
    requestId: uid('FL'), teacherId: oid(), teacherTrackId: uid('TR-TCH'), teacherName: `Faculty ${n}`,
    deptId: dept._id, deptCode: dept.code, deptName: dept.name, leaveType: 'Casual Leave',
    fromDate: todayIST(1), toDate: todayIST(1), dates: [todayIST(1)], daysCount: 1, reason: 'Family function',
    status: 'pending_hod', hodStatus: 'Pending', ...extra,
  });
}

function odRequest(dept, cls, n, extra = {}) {
  return M.ODRequest.create({
    requestId: uid('TR-OD'), studentId: oid(), studentTrackId: uid('TR-STU'), studentName: `OD Student ${n}`,
    studentRegNo: `REG${2000 + n}`, classId: cls._id, className: cls.name, deptId: dept._id, deptCode: dept.code,
    mentorTrackId: 'TR-TCH-M', mentorName: 'Mentor One', dates: [todayIST(3)], daysCount: 1,
    eventDetails: { name: `Hackathon ${n}`, organizer: 'IEEE', startDate: todayIST(3), endDate: todayIST(3) },
    status: 'pending', currentStage: 'hod', ...extra,
  });
}

function retroClaim(dept, cls, n, extra = {}) {
  return M.OdRetroClaim.create({
    claimId: uid('TR-RETRO'), claimType: 'OD', title: `Symposium volunteers ${n}`, organizerOrDoctor: 'CSI Chapter',
    startDate: todayIST(-3), endDate: todayIST(-2), dates: [todayIST(-3), todayIST(-2)], periodNumbers: [1, 2],
    deptCode: dept.code, classId: String(cls._id), className: cls.name,
    students: [{ studentTrackId: uid('TR-STU'), studentName: 'Claim Student', registerNo: 'REG3001', deptCode: dept.code }],
    submittedBy: { trackId: 'TR-TCH-ADV', name: 'Advisor One', role: 'teacher' }, status: 'pending', ...extra,
  });
}

function subjectSet(dept, cls, extra = {}) {
  return M.SemesterSubjectSet.create({
    trackId: uid('TR-SSS'), regulation: 'R2021', deptId: dept._id, deptName: dept.name, batch: '2024-2028',
    year: 'II', semester: 'III', classIds: [cls._id], subjects: [{ subjectId: oid() }, { subjectId: oid() }],
    status: 'Submitted', createdBy: 'Coordinator One',
    approvalLog: [{ action: 'Submitted', by: 'Coordinator One' }], ...extra,
  });
}

async function seedControllerHub() {
  const cse = await createDepartment({ name: 'Computer Science Engineering', code: 'CSE' });
  const ece = await createDepartment({ name: 'Electronics Engineering', code: 'ECE' });

  const hodCse = await mintAuthSession('hod', { fullName: 'Kavitha Raman', deptId: cse._id, deptCode: 'CSE', department: 'CSE' });
  const hodEce = await mintAuthSession('hod', { fullName: 'Suresh Babu', deptId: ece._id, deptCode: 'ECE', department: 'ECE', deptTrackId: ece.trackId });
  const principal = await mintAuthSession('principal', { fullName: 'Meera Nair' });
  const actingCse = await mintAuthSession('teacher', { fullName: 'Arun Prakash', deptId: cse._id, deptCode: 'CSE', department: 'CSE' });
  await M.Department.updateOne({ _id: cse._id }, { $set: { hodId: hodCse.user._id, hodName: 'Kavitha Raman' } });
  await M.Department.updateOne({ _id: ece._id }, { $set: { hodId: hodEce.user._id, hodName: 'Suresh Babu' } });
  await M.ActingRole.create({
    role: 'hod', key: 'CSE', holderTrackId: actingCse.trackId, appointedBy: 'Principal',
    from: todayIST(-1), to: todayIST(5), status: 'active',
  });

  const clsCse = await createClass(cse, { name: 'II-CSE-A' });
  const clsEce = await createClass(ece, { name: 'II-ECE-A' });

  return { cse, ece, clsCse, clsEce, hodCse, hodEce, principal, actingCse };
}

module.exports = { seedControllerHub, studentLeave, facultyLeave, odRequest, retroClaim, subjectSet, backdate, todayIST, oid };
