'use strict';

/**
 * The college for the bugs that 3.13 left open (tests/08-browser-e2e/bugs-314.spec.js). It has what they need to show:
 * more people than one page of the user list, a Sudo Admin whose account role is "teacher", a combined class and a lab of
 * three periods, and a teacher with classes in both halves of one day.
 * The clock of the server stands still in Meena's sixth period on a Monday; the spec sets the browser to the same time.
 */

const mongoose = require('mongoose');
const M = require('../../../models');
const seedPhoneFit = require('./phoneFit');
const { createClass, createSubject } = require('../../_infra/factories');
const { mintAuthSession } = require('../../_infra/auth');
const { freezeIST } = require('../../_infra/clock');
const { todayIST } = require('../../../utils/institutionTime');
const { invalidateTimingSetsCache } = require('../../../services/timingSets.service');
const { invalidateEffectiveCache } = require('../../../services/timetableEffective');
const { invalidateProductionCache } = require('../../../utils/teacherSchedule');

const NOW = '2027-01-04T12:40:00+05:30';
const DAY = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday' };
const PERIODS = [
  [1, '08:30', '09:15'], [2, '09:15', '10:00'], [3, '10:00', '10:45'], [4, '11:00', '11:45'], [5, '11:45', '12:30'],
  [6, '12:30', '13:15'], [7, '14:00', '14:45'], [8, '14:45', '15:30'], [9, '15:45', '16:30'],
];
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00.000Z`) + n * 86400000).toISOString().slice(0, 10);

/** The first date on this weekday (1 is Monday) two weeks from now: no leave of the other seeds falls on it. */
function nextWeekday(weekday) {
  for (let n = 14; ; n += 1) { const d = addDays(todayIST(), n); if (new Date(`${d}T00:00:00.000Z`).getUTCDay() === weekday) return d; }
}

function cell(key, subject, teacher, room, extra = {}) {
  const [day, period] = key.split('_');
  return {
    [`${day}_${period}`]: {
      day: DAY[day], period: Number(period), span: 1, subject: subject.name, subjectName: subject.name, subjectCode: subject.code,
      subjectId: String(subject._id), teacher: teacher.user.fullName, teacherTrackId: teacher.trackId, room, type: 'Theory', ...extra,
    },
  };
}

module.exports = async function seedBugs314() {
  freezeIST(NOW);
  // The database itself has the real date, and would throw away the sign-ins of this day once it has passed
  await mongoose.connection.db.admin().command({ setParameter: 1, ttlMonitorEnabled: false });
  const seed = await seedPhoneFit();
  const cse = await M.Department.findOne({ code: 'CSE' });
  const who = { deptId: cse._id, deptTrackId: cse.trackId };
  const [meena, ravi, sita] = await Promise.all([['Meena Lakshmi', 'meena.lakshmi'], ['Ravi Shankar', 'ravi.shankar'], ['Sita Raman', 'sita.raman']]
    .map(([fullName, username]) => mintAuthSession('teacher', { ...who, fullName, username })));

  await M.TimingSet.updateMany({}, { $set: { periods: PERIODS.map(([n, start, end]) => ({ periodNumber: n, number: n, start, end, label: `Period ${n}` })) } });
  const [clsC, clsD, clsE] = await Promise.all(['C', 'D', 'E'].map((section) => createClass(cse, {
    name: `II CSE ${section}`, section, year: 'II', sem: 'III', batch: '2025-2029', trackId: `TR-CLS-02${section.charCodeAt(0)}`,
  })));
  const theory = await createSubject(cse, { name: 'Theory of Computation', code: 'CS350', trackId: 'TR-SUB-0350' });
  const lab = await createSubject(cse, { name: 'Compiler Laboratory', code: 'CS351', trackId: 'TR-SUB-0351', type: 'Lab', slotsMin: 3, slotsTarget: 3, slotsMax: 3 });

  // Meena: Monday 1 and 6 (both halves), Tuesday a double in 2 and 3, Wednesday a lab in 7 to 9, Thursday one combined class for three sections
  const together = { type: 'Combined', kind: 'combined', combinedSessionId: 'COMB-1' };
  const names = [clsC, clsD, clsE].map((c) => c.name);
  for (const [i, fullName] of ['Kavin T', 'Latha R', 'Mohan V'].entries()) {
    await mintAuthSession('student', { deptId: cse._id, classId: clsC._id, className: clsC.name, fullName, rollNo: `R31${i}`, registerNo: `91322410310${i}`, extra: { mustChangePassword: false } });
  }
  // A class whose year was stored as "II Year"
  const clsF = await createClass(cse, { name: 'II CSE F', section: 'F', year: 'II', sem: 'III', batch: '2025-2029', trackId: 'TR-CLS-0270' });
  await M.Class.collection.updateOne({ _id: clsF._id }, { $set: { year: 'II Year' } });
  const yearTwo = await mintAuthSession('student', { deptId: cse._id, classId: clsF._id, className: clsF.name, fullName: 'Nila S', rollNo: 'R320', registerNo: '913224103200', extra: { mustChangePassword: false } });
  const slots = {
    C: {
      ...cell('Mon_1', theory, meena, 'LH-301'), ...cell('Mon_6', theory, meena, 'LH-301'),
      ...cell('Tue_2', theory, meena, 'LH-301', { span: 2, kind: 'double' }),
      ...cell('Wed_7', lab, meena, 'LAB-3', { span: 3, kind: 'lab', type: 'Lab', isLab: true }),
      ...cell('Thu_1', theory, meena, 'LH-301', { ...together, combinedWith: names.slice(1) }),
    },
    // Ravi is free in Tuesday 2, but teaches in Tuesday 3 and in Monday 1
    D: { ...cell('Tue_3', theory, ravi, 'LH-302'), ...cell('Mon_1', theory, ravi, 'LH-302'), ...cell('Thu_1', theory, meena, 'LH-301', { ...together, combinedWith: [names[0], names[2]] }) },
    E: { ...cell('Fri_1', theory, sita, 'LH-303'), ...cell('Thu_1', theory, meena, 'LH-301', { ...together, combinedWith: names.slice(0, 2) }) },
  };
  for (const cls of [clsC, clsD, clsE]) {
    await M.SectionTimetable.create({ classId: cls._id, className: cls.name, deptId: cse._id, deptName: cse.name, slots: slots[cls.section] });
  }
  const links = [[meena, clsC, theory], [meena, clsC, lab], [meena, clsD, theory], [meena, clsE, theory], [ravi, clsD, theory], [sita, clsE, theory]];
  await M.Assignment.collection.insertMany(links.map(([t, c, s]) => ({
    teacherTrackId: t.trackId, teacherId: String(t.user._id), teacherName: t.user.fullName, classId: String(c._id), className: c.name,
    subjectId: String(s._id), subjectName: s.name, subjectCode: s.code, createdAt: new Date(),
  })));
  // What the day-start job writes in the morning
  await M.ClassSession.create([6].map((n) => ({
    date: todayIST(), classId: String(clsC._id), className: clsC.name, deptCode: 'CSE', year: 2, section: 'C', periodNumber: n, start: PERIODS[n - 1][1], end: PERIODS[n - 1][2],
    slotType: 'theory', subjectId: String(theory._id), subjectName: theory.name, room: 'LH-301', scheduledTeacher: { trackId: meena.trackId, name: meena.user.fullName },
    source: 'timetable', status: 'scheduled', slotKey: `${todayIST()}_${n}`,
  })));
  // Eight hours are in range. Counted once for every section, Meena's combined class would make it ten: over the limit
  await M.WorkloadPolicy.create({ deptId: cse._id, deptName: cse.name, designationRules: [{ designation: 'Assistant Professor', minPerWeek: 4, maxPerWeek: 9, maxPerDay: 6, maxInRow: 3, floorLoad: 2 }] });
  // A team that waits for Anu, the class advisor
  await M.GroupODInvite.create({
    inviteId: 'TR-GOD-31401', facultyTrackId: seed.teacher.user.trackId, facultyName: seed.teacher.user.fullName, teamHeadTrackId: seed.student.user.trackId, teamHeadName: 'Asha K', teamHeadRegNo: '913224104001',
    status: 'submitted_by_student', eventDetails: { name: 'Robotics Meet', startDate: nextWeekday(2), endDate: nextWeekday(2) },
    members: [{ studentTrackId: seed.student.user.trackId, studentName: 'Asha K', studentRegNo: '913224104001' }],
  });
  // LH-39 lost its network two hours ago, so it never said goodbye; the second board was never switched on; the third waits for approval
  await M.SmartBoard.create([
    { boardName: 'LH-39 Display', deviceId: 'SB-31401', status: 'Active', connectionStatus: 'Connected', lastSeenAt: new Date(Date.now() - 7200000), lastHeartbeatAt: new Date(Date.now() - 7200000) },
    { boardName: 'LH-40 Display', deviceId: 'SB-31402', status: 'Active' },
    { boardName: 'New Display', deviceId: 'SB-31403', status: 'Awaiting' },
  ]);
  // One change waits for the HOD, two are over
  await M.TimetableCommit.create(['pending_approval', 'withdrawn', 'rejected'].map((status, i) => ({
    trackId: `TT-2027-00031${i}`, seq: 310 + i, type: 'workspace', message: 'Move the lab', status, classNames: [clsC.name],
    approvals: [{ deptId: cse._id, deptName: cse.name, status: 'pending' }],
  })));
  invalidateTimingSetsCache();
  invalidateEffectiveCache();
  invalidateProductionCache();

  const person = (p) => ({ token: p.token, user: { _id: String(p.user._id), trackId: p.trackId, username: p.username, role: 'teacher', name: p.user.fullName, fullName: p.user.fullName } });
  return {
    ...seed,
    now: NOW,
    yearTwo: { token: yearTwo.token, user: { _id: String(yearTwo.user._id), trackId: yearTwo.trackId, username: yearTwo.username, role: 'student', name: 'Nila S', fullName: 'Nila S' } },
    meena: person(meena), ravi: person(ravi), sita: person(sita),
    dates: { monday: nextWeekday(1), tuesday: nextWeekday(2), wednesday: nextWeekday(3), thursday: nextWeekday(4) },
    classes: { C: String(clsC._id), D: String(clsD._id), E: String(clsE._id) },
  };
};
