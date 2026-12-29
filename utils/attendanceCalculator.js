const mongoose = require('mongoose');
const M = require('../models');
const { todayIST } = require('./institutionTime');

// What the totals need from a register; the marks' history and sources stay in the database
const REGISTER_FIELDS = 'date sem periods.subjectTrackId periods.periodNumbers periods.records.studentTrackId periods.records.studentId periods.records.status';

/** Every id a register may hold a class by: the values given, and the class's own _id and track id. */
async function resolveClassIds(refs) {
  const wanted = [...new Set(refs.filter(Boolean).map(String))];
  if (!wanted.length) return [];
  const classes = await M.Class.find({
    $or: [
      { _id: { $in: wanted.filter(id => mongoose.isValidObjectId(id)) } },
      { classTrackId: { $in: wanted } },
      { trackId: { $in: wanted } },
      { name: { $in: wanted } }
    ]
  }).select('_id classTrackId').lean();
  return [...new Set([...wanted, ...classes.flatMap(c => [String(c._id), c.classTrackId]).filter(Boolean)])];
}

/** Adds one register to the totals of the students in it. `byId` maps every id of a student to their sums. */
function addRegister(doc, byId) {
  const day = todayIST(doc.date);
  for (const period of doc.periods || []) {
    const weight = Array.isArray(period.periodNumbers) && period.periodNumbers.length > 0 ? period.periodNumbers.length : 1;
    const subject = period.subjectTrackId || 'DEFAULT';
    const counted = new Set(); // a student counts once per period
    for (const rec of period.records || []) {
      const sums = byId.get(rec.studentTrackId) || byId.get(String(rec.studentId)) || [];
      for (const sum of sums) {
        if (counted.has(sum) || day < sum.from) continue;
        counted.add(sum);
        if (!sum.subjects[subject]) {
          sum.subjects[subject] = { subjectTrackId: subject, sem: doc.sem || 1, classesHeld: 0, classesAttended: 0 };
        }
        sum.subjects[subject].classesHeld += weight;
        sum.held += weight;
        if (rec.status === 'P' || rec.status === 'PRESENT') {
          sum.subjects[subject].classesAttended += weight;
          sum.attended += weight;
        }
      }
    }
  }
}

/**
 * Computes the attendance totals of a group of students from one read of their registers, and keeps them:
 * per subject in StudentAttendance, and the percentage in Student for the fast reports (Finding A13).
 * Registers of an earlier class count too. Once the batch has terms, only its running semester counts: the earlier
 * ones are in TermResult.
 * @param {Iterable<string>} studentIds - Student trackIds or ObjectIds
 * @param {string} [targetClassId] - Optional explicit classId
 * @returns {Promise<Map<string, { overallPercentage: number, totalHeld: number, totalAttended: number, subjects: Array }>>}
 *   by the id asked for; a student who does not exist is left out
 */
async function computeStudentsAttendance(studentIds, targetClassId) {
  const { calculateAttendancePct } = require('./attendanceCalc');
  const result = new Map();
  const asked = [...new Set([...(studentIds || [])].filter(Boolean).map(String))];
  if (!asked.length) return result;

  const students = await M.Student.find({
    $or: [{ trackId: { $in: asked } }, { _id: { $in: asked.filter(id => mongoose.isValidObjectId(id)) } }]
  }).select('_id trackId registerNo classId class batch deptCode department').lean();
  if (!students.length) return result;

  const trackIdOf = (s) => s.trackId || String(s._id);
  const answer = (s, value) => asked.filter(id => id === s.trackId || id === String(s._id)).forEach(id => result.set(id, value));

  // An arrear student whose class registers are archived keeps the totals as they were (Archive).
  const frozen = await M.StudentAttendance.find({ studentTrackId: { $in: students.map(trackIdOf) }, frozenAt: { $ne: null } }).lean();
  const frozenOf = new Map(frozen.map(f => [f.studentTrackId, f]));

  const terms = await require('../services/terms/termOf').runningTerms(students);
  const byId = new Map();
  const sums = [];
  for (const student of students) {
    const kept = frozenOf.get(trackIdOf(student));
    if (kept) {
      const records = kept.records || [];
      answer(student, {
        overallPercentage: kept.overallPercentage,
        totalHeld: records.reduce((n, r) => n + (r.classesHeld || 0), 0),
        totalAttended: records.reduce((n, r) => n + (r.classesAttended || 0), 0),
        subjects: records,
        frozen: true
      });
      continue;
    }
    const sum = { student, from: terms.get(String(student._id))?.startDate || '', held: 0, attended: 0, subjects: {} };
    sums.push(sum);
    for (const id of new Set([trackIdOf(student), student.registerNo, String(student._id)].filter(Boolean))) {
      byId.set(id, [...(byId.get(id) || []), sum]);
    }
  }
  if (!sums.length) return result;

  const classIds = await resolveClassIds([targetClassId, ...sums.flatMap(s => [s.student.classId, s.student.class])]);
  const registers = await M.ClassAttendance.find({
    $or: [
      { 'periods.records.studentTrackId': { $in: [...byId.keys()] } },
      ...(classIds.length ? [{ classId: { $in: classIds } }] : [])
    ]
  }).select(REGISTER_FIELDS).lean();
  registers.forEach(doc => addRegister(doc, byId));

  const now = new Date();
  const totals = sums.map(({ student, held, attended, subjects }) => ({
    student,
    overallPercentage: calculateAttendancePct(attended, held), // 0% while no class has been held yet (B33)
    totalHeld: held,
    totalAttended: attended,
    subjects: Object.values(subjects).map(s => ({ ...s, updatedAt: now }))
  }));

  await M.StudentAttendance.bulkWrite(totals.map(({ student, overallPercentage, subjects }) => ({
    updateOne: {
      filter: { studentTrackId: trackIdOf(student) },
      update: {
        $set: {
          batch: student.batch || '2025-2029',
          departmentCode: student.deptCode || student.department || 'GEN',
          classId: String(targetClassId || student.classId || student.class || ''),
          overallPercentage,
          records: subjects
        }
      },
      upsert: true
    }
  })), { ordered: false });

  await M.Student.bulkWrite(totals.map(({ student, overallPercentage }) => ({
    updateOne: { filter: { _id: student._id }, update: { $set: { attendancePercentage: overallPercentage } } }
  })), { ordered: false });

  totals.forEach(({ student, ...value }) => answer(student, value));
  return result;
}

/**
 * The same for a single student.
 * @param {string} studentTrackId - Student trackId or ObjectId
 * @param {string} [targetClassId] - Optional explicit classId
 * @returns {Promise<{ overallPercentage: number, totalHeld: number, totalAttended: number, subjects: Array } | null>}
 */
async function computeStudentAttendance(studentTrackId, targetClassId) {
  try {
    if (!studentTrackId) return null;
    return (await computeStudentsAttendance([studentTrackId], targetClassId)).get(String(studentTrackId)) || null;
  } catch (err) {
    console.error('[computeStudentAttendance Error]:', err);
    return null;
  }
}

/**
 * Bulk recalculate and update attendance percentage for all students in a class.
 * @param {string} classIdInput - Class ID, trackId, or Class name
 * @returns {Promise<number>} - Count of students updated
 */
async function recalculateClassAttendancePercentages(classIdInput) {
  try {
    const classQueries = [{ classTrackId: classIdInput }, { name: classIdInput }];
    if (mongoose.isValidObjectId(classIdInput)) {
      classQueries.unshift({ _id: new mongoose.Types.ObjectId(classIdInput) });
    }
    const cls = await M.Class.findOne({ $or: classQueries }).lean();

    const studentFilter = {
      $or: [
        { classId: classIdInput },
        { class: classIdInput },
        ...(cls ? [{ classId: cls._id }, { classId: String(cls._id) }] : [])
      ]
    };

    const students = await M.Student.find(studentFilter).select('_id trackId').lean();
    await computeStudentsAttendance(students.map(stu => stu.trackId || String(stu._id)), classIdInput);

    return students.length;
  } catch (err) {
    console.error('[recalculateClassAttendancePercentages Error]:', err);
    return 0;
  }
}

module.exports = {
  computeStudentAttendance,
  computeStudentsAttendance,
  recalculateClassAttendancePercentages
};
