'use strict';

/**
 * One college for the repairs of MUSTER_UI_PLAN.md phase 1: a class and a subject with track ids, on-duty requests, device
 * requests, a sharing case, two smart boards (one that reported in, one that never did) and an exam hall request.
 */

const mongoose = require('mongoose');
const M = require('../../../models');
const { seedScheduleWeek } = require('../../_fixtures/scheduleWeek');
const { mintAuthSession } = require('../../_infra/auth');
const { todayIST } = require('../../../utils/institutionTime');

const oid = () => new mongoose.Types.ObjectId();

const personOf = (who, name, extra) => ({
  token: who.token,
  user: { _id: String(who.user._id), trackId: who.trackId, username: who.username, role: who.user.role || 'teacher', name, fullName: name, ...extra },
});

module.exports = async function seedUiRepairs() {
  const w = await seedScheduleWeek();
  const { anu, clsA, dept, ds, sudo, students } = w;
  const [asha, bharath] = students;
  await M.Class.updateOne({ _id: clsA._id }, { $set: {
    trackId: 'TR-CLS-0003', advisorTeacherId: anu.user._id, advisorTeacherTrackId: anu.trackId, advisorTeacherName: 'Anu Raman',
  } });
  await M.Subject.updateOne({ _id: ds._id }, { $set: { trackId: 'TR-SUB-0007' } });
  const specials = [{ option: 'isClassAdvisor', value: true }]; // a real sign-in stores these too
  await M.Teacher.updateOne({ _id: anu.user._id }, { $set: { specials } });

  const viewer = await mintAuthSession('teacher', { deptId: dept._id, fullName: 'Vidya Nair', username: 'vidya.nair', pageRights: {
    accessRole: 'subAdmin', version: 1, grants: [{ page: 'manage', module: '*', accessRole: 'subAdmin', scope: 'institution', actions: ['view'], enabled: true }],
  } });

  const today = todayIST();
  await M.ClassAttendance.create({
    batch: '2025-2029', year: 2, sem: 3, classId: 'TR-CLS-0003', departmentCode: 'CSE', date: new Date(`${today}T00:00:00.000Z`),
    periods: [{
      periodNumber: 1, periodNumbers: [1], subjectTrackId: 'TR-SUB-0007', teacherTrackId: anu.trackId, markedBy: 'Anu Raman', markedAt: new Date(),
      source: { method: 'Manual' }, records: students.map((s, i) => ({ studentTrackId: s.trackId, status: i === 3 ? 'AB' : 'P', reason: null })),
    }],
  });

  await M.ODRequest.create({
    requestId: 'TR-OD-00001', trackId: 'TR-OD-00001', studentId: asha.user._id, studentTrackId: asha.trackId, studentName: 'Asha K', studentRegNo: 'REG901',
    classId: clsA._id, className: clsA.name, deptId: dept._id, mentorTrackId: anu.trackId, mentorName: 'Anu Raman', coverage: 'fn',
    dates: ['2027-01-11', '2027-01-12'], daysCount: 2,
    eventDetails: { name: 'Smart India Hackathon', organizer: 'AICTE', hostCollege: 'Anna University', startDate: '2027-01-11', endDate: '2027-01-12' },
  });
  await M.GroupODInvite.create({
    inviteId: 'TR-GOD-90001', facultyTrackId: anu.trackId, facultyName: 'Anu Raman', teamHeadTrackId: asha.trackId, teamHeadName: 'Asha K',
    eventDetails: { name: 'Robotics Meet' }, notes: 'Add <b>four</b> members',
  });

  const deviceRequest = (n, s, extra) => ({ requestId: `RR-000${n}`, studentId: s.user._id, studentTrackId: s.trackId, deptId: dept._id, classId: clsA._id, ...extra });
  await M.DeviceReplacementRequest.create([
    deviceRequest(1, asha, { type: 'replacement', reason: 'lost', status: 'FORWARDED_TO_ADMIN' }),
    deviceRequest(2, bharath, { type: 'outside_window', reason: 'outside_window', status: 'PENDING_ADVISOR' }),
  ]);
  const involved = (s) => ({ studentId: s.user._id, studentTrackId: s.trackId, studentName: s.user.fullName, classId: clsA._id, deptId: dept._id });
  await M.DeviceShareCase.create({
    caseId: 'DSC-TEST1', students: [involved(asha), involved(bharath)], deptId: dept._id, detectionSource: 'ATTENDANCE',
    signals: { installId: 'install-abc', ip: '10.0.0.9', sessionTrackId: '', details: 'Two students marked from one phone' },
  });

  const block = await M.Building.create({ name: 'Main Block', code: 'MB', type: 'Academic', floors: 2 });
  const room = await M.Room.create({ hallNo: 'LH-204', name: 'Lecture Hall 204', buildingId: block._id, floor: 2, capacity: 60, type: 'Theory' });
  const [reported, silent] = await M.SmartBoard.create([
    { boardName: 'Board LH-204', deviceId: 'SB-MB-LH204', buildingId: block._id, roomId: room._id, status: 'Active', connectionStatus: 'Disconnected', networkStatus: 'offline',
      firmwareVersion: '5.1.0', currentIp: '10.20.30.40', lastSeenAt: new Date(Date.now() - 3600000), lastConnectedAt: new Date(Date.now() - 7200000),
      ipHistory: [{ ip: '10.20.30.40', ipType: 'IPv4', detectedAt: new Date(Date.now() - 7200000) }] },
    { boardName: 'Board LH-205', deviceId: 'SB-MB-LH205', buildingId: block._id, status: 'Awaiting' },
  ]);

  await M.HallShift.create({
    trackId: 'TR-HSH-0001', examId: oid(), date: '2027-02-10', session: 'FN', classId: clsA._id, className: clsA.name, currentHall: 'LH-204',
    suggestedHalls: [{ hallId: room._id, hallName: 'LH-204', capacity: 60 }],
  });

  const coordinator = await mintAuthSession('ttc', { deptId: dept._id, fullName: 'Tara Iyer', username: 'tara.iyer' });
  await M.RoleAssignment.create({
    role: 'ttCoordinator', scopeType: 'department', scopeId: dept._id, deptId: dept._id, deptCode: 'CSE', teacherId: coordinator.user._id, teacherTrackId: coordinator.trackId, teacherName: 'Tara Iyer', active: true,
  });
  const workspace = await M.TimetableWorkspace.create({
    trackId: 'TR-WKSP-0001', name: 'CSE drafts', slug: 'cse-drafts', ownerId: coordinator.user._id, deptId: dept._id, deptCode: 'CSE', classIds: [clsA._id], status: 'open',
  });

  return {
    today,
    workspaceId: String(workspace._id),
    classId: String(clsA._id),
    asha: asha.trackId,
    boards: { reported: String(reported._id), silent: String(silent._id) },
    sudo: personOf(sudo, 'Sudo Admin', { isAdmin: true, isSudoAdmin: true }),
    viewer: personOf(viewer, 'Vidya Nair'),
    coordinator: personOf(coordinator, 'Tara Iyer', { isTimeTableCoordinator: true, deptId: String(dept._id) }),
    teacher: personOf(anu, 'Anu Raman', { specials }),
    student: personOf(asha, 'Asha K', { role: 'student' }),
  };
};
