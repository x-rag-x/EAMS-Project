'use strict';

/**
 * tests/_fixtures/scheduleWeek.js
 * One teacher's week around Tuesday 22 Dec 2026: finished, running and coming classes, a double, back-to-back periods,
 * a substituted and a cancelled class, and a working Saturday. Used by the schedule tests and by a local preview server.
 * In-memory databases only.
 */

const M = require('../../models');
const { createDepartment, createClass, createSubject } = require('../_infra/factories');
const { mintAuthSession } = require('../_infra/auth');
const { invalidateTimingSetsCache } = require('../../services/timingSets.service');
const { invalidateEffectiveCache } = require('../../services/timetableEffective');
const { invalidateProductionCache } = require('../../utils/teacherSchedule');

const TODAY = '2026-12-22'; // Tuesday
const NOW = `${TODAY}T11:00:00+05:30`; // period 3 (10:45 to 11:30) is running
const PERIODS = [
  [1, '09:00', '09:45'], [2, '09:45', '10:30'], [3, '10:45', '11:30'],
  [4, '11:30', '12:15'], [5, '13:00', '13:45'], [6, '13:45', '14:30'],
];
const DAY = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday' };

const utcDay = (ymd) => new Date(`${ymd}T00:00:00.000Z`);

function cell(key, subject, teacher, room, span = 1) {
  const [day, period] = key.split('_');
  return {
    [`${day}_${period}`]: {
      day: DAY[day], period: Number(period), span, subject: subject.name, subjectName: subject.name, subjectCode: subject.code,
      subjectId: String(subject._id), teacher: teacher.user.fullName, teacherTrackId: teacher.trackId, room, type: 'theory',
    },
  };
}

function sessionDoc(cls, date, n, subject, teacher, room, extra = {}) {
  const [, start, end] = PERIODS[n - 1];
  return {
    date, classId: String(cls._id), className: cls.name, deptCode: 'CSE', year: 2, section: cls.section, periodNumber: n, start, end,
    slotType: 'theory', subjectId: String(subject._id), subjectName: subject.name, room,
    scheduledTeacher: { trackId: teacher.trackId, name: teacher.user.fullName }, source: 'timetable', status: 'scheduled', slotKey: `${date}_${n}`, ...extra,
  };
}

/** `password` is a bcrypt hash, only needed when somebody signs in through the login page. */
async function seedScheduleWeek({ password } = {}) {
  const dept = await createDepartment({ code: 'CSE', name: 'Computer Science' });
  // no trackId: classes in the college database are known by their _id only
  const clsA = await createClass(dept, { name: 'II CSE A', section: 'A', year: 'II', trackId: undefined });
  const clsB = await createClass(dept, { name: 'II CSE B', section: 'B', year: 'II', trackId: undefined });
  const ds = await createSubject(dept, { name: 'Data Structures', code: 'CS301' });
  const maths = await createSubject(dept, { name: 'Discrete Mathematics', code: 'MA301' });

  const who = { deptId: dept._id, passwordHash: password };
  const anu = await mintAuthSession('teacher', { ...who, fullName: 'Anu Raman', username: 'anu.raman' });
  const bala = await mintAuthSession('teacher', { ...who, fullName: 'Bala Kumar', username: 'bala.kumar' });
  const other = await mintAuthSession('teacher', { ...who, fullName: 'Chitra Devi', username: 'chitra.devi' });
  const hod = await mintAuthSession('hod', { ...who, fullName: 'Hari Das', username: 'hari.das' });
  const sudo = await mintAuthSession('sudo', { ...who, fullName: 'Sudo Admin', username: 'sudo.admin' });

  await M.TimingSet.deleteMany({});
  await M.TimingSet.create({
    code: 'SET_2', name: 'Timing Set 2', applicableYears: ['II', '2'], isDefault: true,
    periods: PERIODS.map(([n, start, end]) => ({ periodNumber: n, number: n, start, end, label: `Period ${n}` })),
  });

  const slotsA = {
    ...cell('Mon_1', ds, anu, 'LH-204'),
    ...cell('Tue_1', maths, anu, 'LH-204'),
    ...cell('Tue_3', ds, anu, 'LH-204'), // periods 3 and 4 are separate cells of one subject: back to back
    ...cell('Tue_4', ds, anu, 'LH-204'),
    ...cell('Wed_5', ds, anu, 'LAB-1', 2), // a double
    ...cell('Thu_1', ds, anu, 'LH-204'),
    ...cell('Fri_2', maths, anu, 'LH-204'),
  };
  const slotsB = {
    ...cell('Tue_1', ds, other, 'LH-205'),
    ...cell('Tue_6', ds, anu, 'LH-205'),
    ...cell('Wed_2', ds, anu, 'LH-205'),
    ...cell('Thu_3', ds, anu, 'LH-205'),
  };
  for (const [cls, slots] of [[clsA, slotsA], [clsB, slotsB]]) {
    await M.SectionTimetable.create({ classId: cls._id, className: cls.name, deptId: dept._id, deptName: dept.name, slots });
  }
  for (const [subject, cls] of [[ds, clsA], [maths, clsA], [ds, clsB]]) {
    await M.Assignment.collection.insertOne({
      teacherTrackId: anu.trackId, teacherId: anu.user._id, teacherName: anu.user.fullName, classId: cls._id, className: cls.name,
      subjectId: subject._id, subjectName: subject.name, subjectCode: subject.code, createdAt: new Date(),
    });
  }

  await M.Override.create([
    { date: utcDay('2026-12-24'), classId: clsA._id, period: 1, type: 'substitute', status: 'confirmed',
      originalSlot: { teacher: anu.user.fullName, teacherTrackId: anu.trackId, subject: ds.name, room: 'LH-204' },
      newSlot: { teacher: bala.user.fullName, teacherTrackId: bala.trackId, subject: ds.name, room: 'LH-204' } },
    { date: utcDay('2026-12-25'), classId: clsA._id, period: 2, type: 'cancelled', status: 'confirmed', reason: 'Seminar',
      originalSlot: { teacher: anu.user.fullName, teacherTrackId: anu.trackId, subject: maths.name } },
  ]);
  // Class changes live in two places: Override (attendance, class plans) and the month timetable (week view)
  const side = (subject, teacher) => ({ subject: subject.name, subjectCode: subject.code, teacher: teacher.user.fullName, teacherTrackId: teacher.trackId, hall: 'LH-204' });
  const changedDay = (date, slot) => ({
    trackId: `TR-MXMD-${date}`, classId: clsA._id, className: clsA.name, deptId: dept._id, date, month: date.slice(0, 7), env: 'production', slots: [slot],
  });
  await M.MxmDay.create([
    changedDay('2026-12-24', { period: 1, base: side(ds, anu), now: side(ds, bala), state: 'sub',
      sub: { fromName: anu.user.fullName, fromTrackId: anu.trackId, toName: bala.user.fullName, toTrackId: bala.trackId, status: 'approved' } }),
    changedDay('2026-12-25', { period: 2, base: side(maths, anu), now: side(maths, anu), state: 'cancelled' }),
  ]);
  // First working Saturday of the year: follows Monday's timetable
  await M.CalendarDay.create({ CalendarTrackId: 'TR-CAL-SAT1', date: utcDay('2026-12-26'), day: 'Saturday', details: [{ dayType: 'working' }] });

  // What the day-start job writes each morning: one session per period
  await M.ClassSession.create([
    sessionDoc(clsA, '2026-12-21', 1, ds, anu, 'LH-204'),
    sessionDoc(clsA, TODAY, 1, maths, anu, 'LH-204'),
    sessionDoc(clsA, TODAY, 3, ds, anu, 'LH-204'),
    sessionDoc(clsA, TODAY, 4, ds, anu, 'LH-204'),
    sessionDoc(clsB, TODAY, 1, ds, other, 'LH-205'),
    sessionDoc(clsB, TODAY, 6, ds, anu, 'LH-205'),
  ]);

  const students = [];
  for (const [i, name] of ['Asha K', 'Bharath S', 'Chandru M', 'Divya P'].entries()) {
    students.push(await mintAuthSession('student', {
      deptId: dept._id, classId: clsA._id, className: clsA.name, fullName: name, rollNo: `R10${i + 1}`, registerNo: `REG90${i + 1}`, extra: { mustChangePassword: false },
    }));
  }

  invalidateTimingSetsCache();
  invalidateEffectiveCache();
  invalidateProductionCache();
  return { dept, clsA, clsB, ds, maths, anu, bala, other, hod, sudo, students };
}

module.exports = { TODAY, NOW, seedScheduleWeek };
