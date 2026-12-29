'use strict';

/**
 * One department with one class that is about to move from Sem III to Sem IV: people, both timetables, a locked subject
 * set, an approved push for Sem IV and two days of registers. Used by the tests of the semester change, on the server
 * and in the browser. Everything goes through the routes that the pages use, except what existed before.
 */
const request = require('supertest');
const jwt = require('jsonwebtoken');
const cfg = require('../../config');
const M = require('../../models');
const { mintAuthSession } = require('./auth');
const { createDepartment, createClass, createSubject } = require('./factories');

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const BATCH = '2025-2029';
const id = x => String(x._id);

/** The session of a person begins again now: weeks go by in these tests. */
async function freshToken(who) {
  const now = new Date();
  await M.LoginSession.updateOne({ sessionId: who.sessionId }, { $set: { active: true, createdAt: now, loginTime: now, lastActivity: now, expiresAt: new Date(now.getTime() + 3600000) } }, { timestamps: false });
  const { iat: _iat, exp: _exp, ...payload } = jwt.decode(who.token);
  return jwt.sign(payload, cfg.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
}
/** Requests of a signed-in person. */
function caller(app) {
  return async function as(who, method, path, body) {
    const r = request(app)[method](`/api${path}`).set('Authorization', `Bearer ${await freshToken(who)}`);
    return body ? r.send(body) : r;
  };
}
function expectOk(res) {
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body).slice(0, 1500)}`);
  return res.body;
}

/**
 * @param {object} app
 * @param {{ start: string, registerDays?: string[], code?: string }} options `start`: the first day of Sem IV
 */
async function semesterCollege(app, { start, registerDays = [], code = 'CSE' }) {
  const as = caller(app);
  const rooms = {};
  for (const hallNo of [`${code}101`, `${code}102`]) rooms[hallNo] = id(await M.Room.create({ hallNo, name: hallNo, status: 'Available', capacity: 60 }));
  const [oldRoom, newRoom] = Object.keys(rooms);
  const sudo = await mintAuthSession('sudo', { fullName: 'Sudha Rao' });
  const dept = await createDepartment({ code, name: `Department ${code}` });
  const own = { deptId: dept._id, department: code, deptCode: code };
  const hod = await mintAuthSession('hod', { fullName: `Hema ${code}`, ...own });
  const ttc = await mintAuthSession('teacher', { fullName: `Tara ${code}`, ...own });
  await M.Department.updateOne({ _id: dept._id }, { $set: { hodId: hod.user._id } });
  await M.RoleAssignment.create({ role: 'ttCoordinator', scopeType: 'department', scopeId: dept._id, deptId: dept._id, teacherId: ttc.user._id, teacherTrackId: ttc.trackId, teacherName: ttc.user.fullName, active: true });
  const teachers = [];
  for (let i = 0; i < 9; i += 1) teachers.push(await mintAuthSession('teacher', { fullName: `Teacher ${code}${i}`, ...own }));
  const lessons = { III: [], IV: [] };
  for (const sem of ['III', 'IV']) for (let i = 0; i < 9; i += 1) lessons[sem].push({ subject: await createSubject(dept, { name: `${code} ${sem} S${i}`, code: `${code}${sem}${i}` }), teacher: teachers[i].user });

  const grid = (sem, room) => DAYS.flatMap((day, d) => Array.from({ length: 9 }, (_, p) => {
    const { subject, teacher } = lessons[sem][(p + d) % 9];
    return { day, period: p + 1, span: 1, subject: subject.name, subjectId: id(subject), teacher: teacher.fullName, teacherId: id(teacher), teacherTrackId: teacher.trackId, room, roomId: rooms[room], kind: 'single' };
  }));
  let cls = await createClass(dept, { name: `25-29 ${code}-A`, section: 'A', year: 'II', sem: 'III', batch: BATCH, timingSetCode: 'SET_2' });
  const [three, four] = await M.Term.create([
    { batch: BATCH, semester: 3, startDate: '2026-06-22', status: 'active', regulation: 'R2021' },
    { batch: BATCH, semester: 4, startDate: start, status: 'planned' }
  ]);
  await M.Year.create({ academicYear: '2026-2027', isCurrent: true, effectiveFrom: '2026-06-01', batches: [{ batchTrackId: 'QA-BATCH-25', batch: BATCH, currentYear: 'II', currentSem: 'III', regulation: 'R2021' }] });

  const students = [];
  for (let i = 0; i < 3; i += 1) students.push(await mintAuthSession('student', { fullName: `Student ${code}${i}`, classId: cls._id, deptId: dept._id, batch: BATCH }));
  await M.Student.updateMany({ _id: { $in: students.map(s => s.user._id) } }, { $set: { classId: cls._id, class: cls.name, batch: BATCH, deptId: dept._id, mustChangePassword: false } });
  await M.Class.updateOne({ _id: cls._id }, { $set: { hallNo: oldRoom, roomId: rooms[oldRoom], advisorTeacherId: teachers[0].user._id, advisorTeacherTrackId: teachers[0].trackId, advisorTeacherName: teachers[0].user.fullName } });
  await M.SectionTimetable.create({ classId: cls._id, className: cls.name, deptId: dept._id, headTrackId: `OLD-${code}`, headVersion: 1, headSeq: 1, deployedAt: new Date('2026-06-20'), slots: Object.fromEntries(grid('III', oldRoom).map(s => [`${s.day}_${s.period}`, s])) });
  await M.Assignment.create(lessons.III.map(l => ({ classId: id(cls), className: cls.name, subjectId: id(l.subject), subjectName: l.subject.name, teacherId: id(l.teacher), teacherName: l.teacher.fullName, source: 'timetable', termId: three.trackId })));

  /** One period of a day, saved as it is: `statuses` in the order of the students. */
  const register = (day, statuses, term = three, sem = 'III') => M.ClassAttendance.create({
    classId: id(cls), className: cls.name, date: new Date(`${day}T00:00:00+05:30`), day: 'Monday', batch: BATCH, departmentCode: code, sem: term.semester, year: term.yearOfStudy, termId: term.trackId,
    periods: [{ periodNumber: 1, periodNumbers: [1], subjectId: id(lessons[sem][0].subject), subjectName: lessons[sem][0].subject.name, subjectCode: lessons[sem][0].subject.code, subjectTrackId: lessons[sem][0].subject.trackId || id(lessons[sem][0].subject), teacherTrackId: teachers[0].trackId, teacherId: id(teachers[0].user), teacherName: teachers[0].user.fullName, hallNo: oldRoom, markedAt: new Date(), markedBy: 'QA',
      records: students.map((s, i) => ({ studentId: s.trackId, studentTrackId: s.trackId, studentName: s.user.fullName, registerNo: s.user.registerNo || `R${i}`, status: statuses[i] })) }]
  });
  for (const [n, day] of registerDays.entries()) await register(day, [n ? 'P' : 'AB', 'P', 'P']);

  await M.SemesterSubjectSet.create({ trackId: `SET-${code}`, regulation: 'R2021', deptId: dept._id, batch: BATCH, year: 'II', semester: 'IV', status: 'Locked', termId: four.trackId, classIds: [cls._id], subjects: lessons.IV.map(l => ({ subjectId: l.subject._id })) });
  /** The Sem IV timetable: drafted, approved by the HOD and confirmed by the coordinator. */
  async function pushFour() {
    const { workspace } = expectOk(await as(ttc, 'post', '/timetable/workspaces/coming', { academicYear: '2026-2027', half: 'Even' }));
    await M.WorkspaceClassDraft.updateOne({ workspaceId: workspace._id, classId: cls._id }, { $set: { grid: grid('IV', newRoom) }, $inc: { revision: 1 } });
    const sent = expectOk(await as(ttc, 'post', `/timetable/workspaces/${workspace._id}/submit`, {}));
    const trackId = sent.trackId || sent.commit?.trackId;
    expectOk(await as(hod, 'post', `/timetable/commits/${trackId}/approve`, { comment: 'Fine' }));
    expectOk(await as(ttc, 'post', `/timetable/commits/${trackId}/commit`, {}));
    return trackId;
  }
  cls = await M.Class.findById(cls._id).lean();
  return { as, freshToken, sudo, dept, hod, ttc, teachers, lessons, cls, students, three, four, rooms, oldRoom, newRoom, register, pushFour, batch: BATCH };
}

module.exports = { semesterCollege, caller, expectOk, BATCH };
