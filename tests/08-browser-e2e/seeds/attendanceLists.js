'use strict';

/**
 * The college of bugs314 with registers, for the lists of Admin > Attendance (tests/08-browser-e2e/attendance-lists.spec.js):
 * Asha's class has eight periods on four days, one of them a block of three; the other classes have none.
 * Asha was absent in the block, and the HOD corrected her percentage by 3 points: 62.5 + 3 = 65.5.
 */

const M = require('../../../models');
const seedBugs314 = require('./bugs314');

const at = (ymd) => new Date(`${ymd}T00:00:00+05:30`);

module.exports = async function seedAttendanceLists() {
  const seed = await seedBugs314();
  const asha = await M.Student.findOne({ trackId: seed.student.user.trackId }).lean();
  const cls = await M.Class.findById(asha.classId).lean();
  const roster = await M.Student.find({ classId: cls._id }).select('trackId').lean();
  const register = (ymd, blocks, absent = []) => M.ClassAttendance.create({
    batch: '2025-2029', year: 2, sem: 3, classId: String(cls._id), departmentCode: 'CSE', date: at(ymd),
    periods: blocks.map((numbers) => ({
      periodNumbers: numbers, subjectTrackId: 'TR-SUB-0350', teacherTrackId: seed.teacher.user.trackId, markedBy: seed.teacher.user.trackId, markedAt: at(ymd),
      records: roster.map((s) => ({ studentTrackId: s.trackId, status: absent.includes(s.trackId) ? 'AB' : 'P' })),
    })),
  });
  await register('2026-12-14', [[1], [2]]);
  await register('2026-12-15', [[7, 8, 9]], [asha.trackId]);
  await register('2026-12-16', [[1], [2]]);
  await register('2026-12-17', [[4]]);
  await M.AttendanceAdjustment.create({ studentId: asha._id, studentTrackId: asha.trackId, semester: 3, deltaPct: 3, kind: 'ADMIN_MANUAL', reason: 'Checked by hand', appliedBy: 'TR-HOD', appliedAt: at('2026-12-18') });
  return { ...seed, asha: { registerNo: asha.registerNo, name: asha.fullName }, className: cls.name, roster: roster.length, everybody: await M.Student.countDocuments() };
};
