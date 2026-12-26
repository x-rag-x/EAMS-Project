'use strict';

/**
 * A full college for the phone checks (MUSTER_UI_PLAN.md phase 2): enough departments, classes, subjects, teachers,
 * students, leaves, exams, hostel residents and exports to fill every list and table, with names as long as real ones.
 */

const mongoose = require('mongoose');
const M = require('../../../models');
const seedUiRepairs = require('./uiRepairs');
const { createDepartment, createClass, createSubject } = require('../../_infra/factories');
const { mintAuthSession } = require('../../_infra/auth');

const FIRST = ['Aishwarya', 'Balasubramanian', 'Chandrasekaran', 'Dhanalakshmi', 'Ezhilarasan', 'Gowtham', 'Harini', 'Ilakkiya', 'Jayaprakash', 'Karthikeyan', 'Lavanya', 'Muthukumaraswamy'];
const LAST = ['Raghunathan', 'S', 'Venkataraman', 'K R', 'Palaniappan', 'Sivasubramaniam', 'M'];
const nameOf = (i) => `${FIRST[i % FIRST.length]} ${LAST[i % LAST.length]}`;
const pad = (n, w = 4) => String(n).padStart(w, '0');
const DEPTS = [
  ['ECE', 'Electronics and Communication Engineering'], ['MECH', 'Mechanical Engineering'], ['AIDS', 'Artificial Intelligence and Data Science'],
  ['IT', 'Information Technology'], ['S&H', 'Science and Humanities'],
];
const TOPICS = ['Design and Analysis of Algorithms', 'Database Management Systems', 'Object Oriented Software Engineering', 'Computer Networks', 'Probability and Statistics', 'Operating Systems', 'Embedded Systems and IoT', 'Professional Ethics'];

module.exports = async function seedPhoneFit() {
  const seed = await seedUiRepairs();
  const cse = await M.Department.findOne({ code: 'CSE' });
  const clsA = await M.Class.findById(seed.classId);
  const day = (n) => new Date(Date.now() + 330 * 60000 + n * 86400000).toISOString().slice(0, 10);

  const depts = [cse, ...await Promise.all(DEPTS.map(([code, name]) => createDepartment({ code: code.replace('&', ''), name, trackId: `TR-DEPT-${code.replace('&', '')}` })))];
  const classes = [clsA, ...await Promise.all(depts.slice(1).map((dept, i) => createClass(dept, { name: `III ${dept.code} A`, year: 'III', sem: 'V', batch: '2024-2028', section: 'A', trackId: `TR-CLS-${pad(100 + i)}` })))];
  const subjects = await Promise.all(Array.from({ length: 46 }, (_, i) => {
    const dept = depts[i % depts.length];
    return createSubject(dept, { name: `${TOPICS[i % TOPICS.length]} ${Math.floor(i / 8) + 1}`, code: `24${dept.code}${300 + i}`, shortForm: `SB${i}`, trackId: `TR-SUB-${pad(100 + i)}` });
  }));

  const common = { password: '$2b$04$abcdefghijklmnopqrstuvABCDEFGHIJKLMNOPQRSTUVWXYZ01234', active: true };
  const teachers = await M.Teacher.insertMany(Array.from({ length: 45 }, (_, i) => {
    const dept = i < 20 ? cse : depts[i % depts.length];
    return {
      trackId: `TR-TCH-${pad(200 + i)}`, username: `faculty.${i}`, name: nameOf(i), fullName: nameOf(i), email: `faculty.${i}.longaddress@college.example.edu`, phone: `98765${pad(i, 5)}`,
      empId: `EMP${pad(200 + i)}`, designation: i % 3 ? 'Assistant Professor (Senior Grade)' : 'Professor', role: 'teacher', deptId: dept._id, deptCode: dept.code, department: dept.name, ...common,
    };
  }), { ordered: true });
  const students = await M.Student.insertMany(Array.from({ length: 64 }, (_, i) => {
    const cls = i < 44 ? clsA : classes[i % classes.length];
    return {
      trackId: `TR-STU-${pad(300 + i)}`, username: `student.${i}`, fullName: nameOf(i + 3), name: nameOf(i + 3), regNo: `9132241${pad(4000 + i, 5)}`, registerNo: `9132241${pad(4000 + i, 5)}`,
      email: `student.${i}.longaddress@college.example.edu`, phone: `91234${pad(i, 5)}`, role: 'student', deptId: cls.deptId, classId: cls._id, className: cls.name, deptCode: cls.deptCode, batch: '2025-2029', ...common,
    };
  }), { ordered: true });

  await M.Assignment.collection.insertMany(teachers.slice(0, 20).map((t, i) => ({
    teacherTrackId: t.trackId, teacherId: t._id, teacherName: nameOf(i), classId: clsA._id, className: clsA.name,
    subjectId: subjects[i * 2]._id, subjectName: subjects[i * 2].name, subjectCode: subjects[i * 2].code, createdAt: new Date(),
  })));

  await Promise.all(Array.from({ length: 9 }, async (_, i) => {
    const s = students[i];
    await M.StudentLeave.create({
      trackId: `TR-LV-${pad(i + 1)}`, studentId: s._id, studentTrackId: s.trackId, studentName: nameOf(i + 3), studentRegNo: `9132241${pad(4000 + i, 5)}`, classId: clsA._id, className: clsA.name,
      deptId: cse._id, fromDate: day(i - 3), toDate: day(i - 1), daysCount: 3, reason: 'Attending my elder sister\'s wedding at our home town with the family',
      escalationLevel: i % 2 ? 'hod' : 'advisor', hodStatus: i % 2 ? 'Pending' : 'N/A', status: i > 6 ? 'Approved' : 'Pending',
    });
    const t = teachers[i];
    await M.TeacherLeaveRequest.create({
      trackId: `TR-FLV-${pad(i + 1)}`, teacherId: t._id, teacherTrackId: t.trackId, teacherName: nameOf(i), deptId: cse._id, deptCode: 'CSE', fromDate: day(i - 1), toDate: day(i), daysCount: 2,
      reason: 'Paper presentation at the national conference on renewable energy', leaveType: 'Casual Leave',
    });
    await M.ODRequest.create({
      requestId: `TR-OD-${pad(100 + i, 5)}`, trackId: `TR-OD-${pad(100 + i, 5)}`, studentId: s._id, studentTrackId: s.trackId, studentName: nameOf(i + 3), studentRegNo: `9132241${pad(4000 + i, 5)}`,
      classId: clsA._id, className: clsA.name, deptId: cse._id, mentorTrackId: seed.teacher.user.trackId, mentorName: 'Anu Raman', coverage: 'full_day', dates: [day(i), day(i + 1)], daysCount: 2,
      eventDetails: { name: 'National Level Technical Symposium', organizer: 'IEEE', hostCollege: 'Thiagarajar College of Engineering', startDate: day(i), endDate: day(i + 1) },
    });
  }));

  const slots = [1, 5, 9].map((n) => ({ date: day(n), session: 'FN', subjectName: TOPICS[n % 8], subjectCode: `24CSE30${n}`, startTime: '09:30', endTime: '12:30' }));
  for (const [i, type] of ['Internal 1', 'Internal 2', 'Semester'].entries()) {
    await M.Exam.collection.insertOne({
      ExamTrackId: `TR-EXM-${pad(i + 1)}`, batch: '2025-2029', semester: 'III', year: 'II', examType: type, title: `${type} Assessment, November and December`, department: 'CSE', deptCode: 'CSE', status: 'upcoming',
      schedule: slots, subjects: slots, fromDate: day(1), toDate: day(9), startDate: day(1), endDate: day(9), createdAt: new Date(), updatedAt: new Date(),
    });
  }

  const warden = await mintAuthSession('warden', { deptId: cse._id, fullName: 'Wasim Akram', username: 'wasim.akram' });
  const hostel = await M.Hostel.create({ code: 'BH', name: 'Boys Hostel', gender: 'boys' });
  const block = await M.HostelBlock.create({ hostelId: hostel._id, code: 'BH-A', name: 'Cauvery Block', floors: 3, wardenTrackId: warden.trackId });
  const year = new Date().getMonth() >= 5 ? new Date().getFullYear() : new Date().getFullYear() - 1;
  await Promise.all(Array.from({ length: 16 }, async (_, r) => {
    const room = await M.HostelRoom.create({ blockId: block._id, floor: 1 + Math.floor(r / 6), roomNo: `${1 + Math.floor(r / 6)}0${r % 6}`, capacity: 3 });
    for (const [b, bed] of ['A', 'B', 'C'].entries()) {
      await M.HostelAllocation.create({ studentTrackId: students[r * 3 + b].trackId, roomId: room._id, bed, academicYear: `${year}-${year + 1}`, status: 'approved' });
    }
  }));

  const sudo = await M.Teacher.findOne({ username: 'sudo.admin' });
  await M.Log.collection.insertMany(Array.from({ length: 30 }, (_, i) => ({
    trackId: `TR-LOG-${pad(900000 + i, 6)}`, userName: nameOf(i), userId: sudo._id, role: 'teacher', action: 'UPDATE_TIMETABLE_WORKSPACE', category: 'admin', severity: 'info', createdAt: new Date(Date.now() - i * 60000), timestamp: new Date(Date.now() - i * 60000),
  }))).catch(() => {});

  const hod = await mintAuthSession('hod', { deptId: cse._id, deptTrackId: cse.trackId, fullName: 'Hema Priya Balakrishnan', username: 'hema.priya' });
  const person = (who, name, extra) => ({ token: who.token, user: { _id: String(who.user._id), trackId: who.trackId, username: who.username, role: 'teacher', name, fullName: name, ...extra } });
  return {
    ...seed,
    hod: person(hod, 'Hema Priya Balakrishnan', { isHod: true, deptId: String(cse._id), specials: hod.user.specials }),
    warden: person(warden, 'Wasim Akram', { isWarden: true, specials: warden.user.specials }),
    aStudent: students[0].trackId, aTeacher: teachers[0].trackId, blockId: String(block._id), oid: String(new mongoose.Types.ObjectId()),
  };
};
