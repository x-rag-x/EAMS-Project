'use strict';

/**
 * One teacher with 60 days of registers, 480 marks. Asha missed only the last 10 days, so she is well above 75%, but a page
 * that looks at the newest marks alone puts her below it. Divya misses every third day and is the one student really below.
 */

const M = require('../../../models');
const { seedScheduleWeek } = require('../../_fixtures/scheduleWeek');
const { todayIST } = require('../../../utils/institutionTime');

const DAYS = 60;

module.exports = async function seedTeacherHome() {
  const w = await seedScheduleWeek();
  // the app keeps these links as text; the fixture writes them as database ids
  await M.Assignment.collection.updateMany({}, [{ $set: { teacherId: { $toString: '$teacherId' }, classId: { $toString: '$classId' }, subjectId: { $toString: '$subjectId' } } }]);

  const [asha, bharath, chandru, divya] = w.students;
  const today = Date.parse(`${todayIST()}T00:00:00.000Z`);
  const register = (n, marks) => ({
    periodNumber: n, periodNumbers: [n], subjectTrackId: w.ds.subjectCode, teacherTrackId: w.anu.trackId, markedBy: 'Anu Raman', markedAt: new Date(),
    records: [asha, bharath, chandru, divya].map((s, i) => ({ studentTrackId: s.trackId, status: marks[i] })),
  });
  const day = (ago, periods) => ({
    batch: '2025-2029', year: 2, sem: 3, classId: String(w.clsA._id), departmentCode: 'CSE', date: new Date(today - ago * 86400000), createdAt: new Date(), periods,
  });
  const docs = [];
  for (let ago = 1; ago <= DAYS; ago++) {
    const marks = [ago <= 10 ? 'AB' : 'P', 'P', 'P', ago % 3 ? 'P' : 'AB'];
    docs.push(day(ago, [register(1, marks), register(2, marks)]));
  }
  docs.push(day(0, [register(1, ['P', 'P', 'P', 'AB'])]));
  await M.ClassAttendance.insertMany(docs);

  return {
    token: w.anu.token,
    user: { _id: String(w.anu.user._id), trackId: w.anu.trackId, username: w.anu.username, role: 'teacher', name: 'Anu Raman', fullName: 'Anu Raman' },
    above: 'Asha',
    below: 'Divya',
    belowPct: Math.round((80 / 121) * 1000) / 10, // 40 of 60 days, two periods a day, and today's one period
  };
};
