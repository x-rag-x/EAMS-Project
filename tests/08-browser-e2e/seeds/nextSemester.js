'use strict';

/**
 * Two departments whose batches change semester in about a month. CSE has not started its drafts; one of its classes
 * also changes its year and its timing set. IT has a full draft for the new semester. Sem III is live in both.
 */

const M = require('../../../models');
const { createDepartment, createClass, createSubject } = require('../../_infra/factories');
const { mintAuthSession } = require('../../_infra/auth');
const { openComing } = require('../../../services/devDrafts');
const { todayIST } = require('../../../utils/institutionTime');

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const personOf = who => ({ token: who.token, user: { _id: String(who.user._id), trackId: who.trackId, username: who.username, role: 'teacher', name: who.user.fullName, fullName: who.user.fullName, ...who.user.toObject?.() } });
const dayFrom = n => { const d = new Date(Date.now() + n * 86400000); while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1); return todayIST(d); };

async function college(code, room) {
  const dept = await createDepartment({ code, name: `Department ${code}` });
  const hod = await mintAuthSession('hod', { fullName: `Hema ${code}`, deptId: dept._id, department: code, deptCode: code });
  const ttc = await mintAuthSession('ttc', { fullName: `Tara ${code}`, deptId: dept._id, department: code, deptCode: code });
  await M.Department.updateOne({ _id: dept._id }, { $set: { hodId: hod.user._id } });
  await M.RoleAssignment.create({ role: 'ttCoordinator', scopeType: 'department', scopeId: dept._id, deptId: dept._id, teacherId: ttc.user._id, teacherTrackId: ttc.trackId, teacherName: ttc.user.fullName, active: true });
  const lessons = { III: [], IV: [] };
  for (let i = 0; i < 9; i += 1) {
    const teacher = (await mintAuthSession('teacher', { fullName: `Teacher ${code}${i}`, deptId: dept._id, department: code, deptCode: code })).user;
    for (const sem of ['III', 'IV']) lessons[sem].push({ teacher, subject: await createSubject(dept, { name: `${code} ${sem} Subject ${i + 1}`, code: `${code}${sem}${i}` }) });
  }
  const grid = sem => DAYS.flatMap((day, d) => Array.from({ length: 9 }, (_, p) => {
    const { subject, teacher } = lessons[sem][(p + d) % 9];
    return { day, period: p + 1, span: 1, subject: subject.name, subjectId: String(subject._id), teacher: teacher.fullName, teacherId: String(teacher._id), teacherTrackId: teacher.trackId, room: room.hallNo, roomId: String(room._id), kind: 'theory' };
  }));
  const cls = await createClass(dept, { name: `25-29 ${code}-A`, section: 'A', year: 'II', sem: 'III', batch: '2025-2029', timingSetCode: 'SET_2' });
  await M.SectionTimetable.create({ classId: cls._id, className: cls.name, deptId: dept._id, headTrackId: `TR-PTT-${code}`, headVersion: 1, headSeq: 1, deployedAt: new Date('2026-06-20'), slots: Object.fromEntries(grid('III').map(s => [`${s.day}_${s.period}`, s])) });
  return { dept, hod, ttc, cls, grid };
}

module.exports = async function seedNextSemester() {
  const rooms = [];
  for (const hallNo of ['A101', 'B201']) rooms.push(await M.Room.create({ hallNo, name: hallNo, status: 'Available', capacity: 60 }));
  const cse = await college('CSE', rooms[0]);
  const it = await college('IT', rooms[1]);
  const junior = await createClass(cse.dept, { name: '26-30 CSE-A', section: 'A', year: 'I', sem: 'II', batch: '2026-2030', timingSetCode: 'SET_1' });
  const start = dayFrom(28);
  const later = dayFrom(160);
  await M.Term.create([
    { batch: '2025-2029', semester: 3, startDate: '2026-06-22', status: 'active' },
    { batch: '2025-2029', semester: 4, startDate: start, status: 'planned' },
    { batch: '2026-2030', semester: 2, startDate: '2026-12-07', status: 'active' },
    { batch: '2026-2030', semester: 3, startDate: later, status: 'planned' }
  ]);
  const { ws } = await openComing({ deptId: it.dept._id, deptName: 'IT', ownerId: it.ttc.user._id, ownerName: it.ttc.user.fullName, actor: { _id: it.ttc.user._id, name: it.ttc.user.fullName }, academicYear: '2026-2027', half: 'Even' });
  await M.WorkspaceClassDraft.updateOne({ workspaceId: ws._id, classId: it.cls._id }, { $set: { grid: it.grid('IV') }, $inc: { revision: 1 } });
  // An assignment made by hand in Sem II, before the present teacher list
  const two = await M.Term.create({ batch: '2025-2029', semester: 2, startDate: '2026-01-05', endDate: '2026-06-21', status: 'closed' });
  const old = { classId: String(cse.cls._id), className: cse.cls.name, hallNo: 'A101', teacherId: String(cse.ttc.user._id), teacherName: cse.ttc.user.fullName, termId: two.trackId, endedAt: new Date('2026-06-22') };
  const subject = await createSubject(cse.dept, { name: 'Library Hour', code: 'LIB1' });
  const drawn = await createSubject(cse.dept, { name: 'Physics II', code: 'PHY2' });
  await M.Assignment.create([{ ...old, subjectId: String(subject._id), subjectName: subject.name, source: 'manual' }, { ...old, subjectId: String(drawn._id), subjectName: drawn.name, source: 'timetable' }]);
  const sudo = personOf(await mintAuthSession('sudo', { fullName: 'Sudha Rao' }));
  return { sudo: { ...sudo, user: { ...sudo.user, isAdmin: true, isSudoAdmin: true } }, classId: String(cse.cls._id), start, later, workspaceId: String(ws._id), junior: junior.name, cseCoordinator: personOf(cse.ttc), itCoordinator: personOf(it.ttc), itHod: personOf(it.hod) };
};
