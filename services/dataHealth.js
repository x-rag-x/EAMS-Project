'use strict';

/**
 * What is missing in the college's records (Control > Data health). Read only.
 * Each check answers [{ title, detail, dept }], sorted for reading.
 */
const M = require('../models');
const TTBlocks = require('../utils/spanBlocks');
const errorReports = require('./errorReports');
const { normalizeYearRange } = require('../utils/yearFormat');
const { todayIST } = require('../utils/institutionTime');

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];
const semester = v => { const s = String(v || '').trim().toUpperCase(); return ROMAN[Number(s)] || s; };
const same = v => String(v || '').trim().toLowerCase();
const byText = (a, b) => a.dept.localeCompare(b.dept) || a.title.localeCompare(b.title, 'en', { numeric: true });

async function teacherRefs() {
  const list = await M.Teacher.find({}).select('trackId').lean();
  return new Set(list.flatMap(t => [String(t._id), t.trackId]).filter(Boolean));
}

function classesWithoutAdvisor(classes, teachers) {
  const has = (id, trackId) => (id && teachers.has(String(id))) || (trackId && teachers.has(trackId));
  return classes.flatMap(c => {
    if (has(c.advisorTeacherId, c.advisorTeacherTrackId)) return [];
    const second = has(c.secondaryAdvisorTeacherId, c.secondaryAdvisorTeacherTrackId);
    const gone = c.advisorTeacherId || c.advisorTeacherTrackId;
    const why = gone ? `${c.advisorTeacherName || 'The advisor'} is no longer in the staff list` : 'No advisor chosen';
    return [{ title: c.name, dept: c.deptCode || '', detail: second ? `${why}. The second advisor is ${c.secondaryAdvisorTeacherName || 'set'}.` : `${why}.` }];
  });
}

/** Subjects a class studies now, in its live timetable or its approved subject set, that no teacher takes. */
async function subjectsWithoutTeacher(classes, teachers) {
  const ids = classes.map(c => c._id);
  const [live, sets, assignments] = await Promise.all([
    M.SectionTimetable.find({ classId: { $in: ids } }).select('classId slots').lean(),
    M.SemesterSubjectSet.find({ classIds: { $in: ids }, status: { $in: ['HOD_Approved', 'Locked'] } }).select('classIds semester subjects.subjectId').lean(),
    M.Assignment.find({ endedAt: null }).select('classId subjectId teacherId').lean()
  ]);
  const wanted = [...new Set(sets.flatMap(s => s.subjects.map(x => String(x.subjectId))))];
  const subjects = new Map((await M.Subject.find({ _id: { $in: wanted } }).select('name trackId shortForm subjectCode').lean()).map(s => [String(s._id), s]));
  const taught = new Set(assignments.filter(a => teachers.has(a.teacherId)).map(a => `${a.classId}|${a.subjectId}`));
  const slotsOf = new Map(live.map(t => [String(t.classId), Object.values(TTBlocks.toSlotsObj(t.slots || {}))]));

  return classes.flatMap(c => {
    const missing = new Map(); // subject name -> periods without a teacher
    const named = new Set();   // subject names and ids that have a teacher in the timetable
    for (const slot of slotsOf.get(String(c._id)) || []) {
      const subject = slot && (slot.subject || slot.subjectName);
      if (!subject || slot.isSpanContinuation || Number(slot.spanIndex) > 0 || slot.activityId || slot.activityLabel) continue;
      if (slot.teacher || slot.teacherName || slot.teacherId || slot.teacherTrackId) {
        named.add(same(subject));
        if (slot.subjectId) named.add(String(slot.subjectId));
      } else missing.set(subject, (missing.get(subject) || 0) + (Number(slot.span) || 1));
    }
    const rows = [...missing].map(([subject, periods]) => ({
      title: `${subject}, ${c.name}`, dept: c.deptCode || '', detail: `${periods} ${periods === 1 ? 'period' : 'periods'} a week in the live timetable without a teacher.`
    }));
    const listed = new Set([...missing.keys()].map(same));
    for (const set of sets.filter(s => s.semester === semester(c.sem) && s.classIds.some(x => String(x) === String(c._id)))) {
      for (const entry of set.subjects) {
        const s = subjects.get(String(entry.subjectId));
        if (!s) continue;
        const names = [s.name, s.shortForm, s.subjectCode].map(same).filter(Boolean);
        const classRefs = [String(c._id), c.trackId].filter(Boolean), subjectRefs = [String(s._id), s.trackId].filter(Boolean);
        const has = named.has(String(s._id)) || names.some(n => named.has(n)) || classRefs.some(a => subjectRefs.some(b => taught.has(`${a}|${b}`)));
        if (has || names.some(n => listed.has(n))) continue;
        names.forEach(n => listed.add(n));
        rows.push({ title: `${s.name}, ${c.name}`, dept: c.deptCode || '', detail: 'In the subject set of this semester, but nobody teaches it.' });
      }
    }
    return rows;
  });
}

async function roomsWithoutBoard() {
  const [rooms, boards] = await Promise.all([
    M.Room.find({ status: { $ne: 'Inactive' } }).select('hallNo name buildingName deptName').lean(),
    M.SmartBoard.find({ roomId: { $ne: null }, status: { $ne: 'Disabled' } }).select('roomId status').lean()
  ]);
  const boardOf = new Set(boards.map(b => String(b.roomId)));
  return rooms.filter(r => !boardOf.has(String(r._id))).map(r => ({
    title: r.hallNo, dept: r.deptName || '', detail: [r.name !== r.hallNo && r.name, r.buildingName].filter(Boolean).join(', ') || 'No smart board linked.'
  }));
}

/** Registers saved with another semester than the one of their class date (services/terms/termOf.js). */
async function registersInWrongSemester(classes) {
  const terms = await M.Term.find({ status: { $ne: 'planned' } }).sort({ batch: 1, startDate: 1 }).lean();
  if (!terms.length) return [];
  const midnight = ymd => new Date(`${ymd}T00:00:00+05:30`);
  const byBatch = new Map();
  terms.forEach(t => byBatch.set(t.batch, [...(byBatch.get(t.batch) || []), t]));
  const rows = [];
  for (const [batch, own] of byBatch) {
    const mine = classes.filter(c => normalizeYearRange(c.batch) === batch);
    const nameOf = new Map(mine.flatMap(c => [[String(c._id), c], [c.trackId, c]]));
    const right = own.map((t, i) => ({ sem: t.semester, year: t.yearOfStudy, termId: t.trackId, date: { $gte: midnight(t.startDate), ...(own[i + 1] ? { $lt: midnight(own[i + 1].startDate) } : {}) } }));
    const wrong = await M.ClassAttendance.aggregate([
      { $match: { classId: { $in: [...nameOf.keys()].filter(Boolean) }, $nor: right } },
      { $group: { _id: '$classId', n: { $sum: 1 }, first: { $min: '$date' }, last: { $max: '$date' } } }
    ]);
    for (const w of wrong) {
      const c = nameOf.get(w._id);
      rows.push({ title: c.name, dept: c.deptCode || '', detail: `${w.n} ${w.n === 1 ? 'register' : 'registers'} between ${todayIST(w.first)} and ${todayIST(w.last)} ${w.n === 1 ? 'has' : 'have'} another semester than their date.` });
    }
  }
  return rows;
}

async function dataHealth() {
  const [classes, teachers] = await Promise.all([
    M.Class.find({ status: { $ne: 'archived' } })
      .select('name trackId batch deptCode sem advisorTeacherId advisorTeacherName advisorTeacherTrackId secondaryAdvisorTeacherId secondaryAdvisorTeacherName secondaryAdvisorTeacherTrackId').lean(),
    teacherRefs()
  ]);
  const [subjects, registers, rooms, errors, roomCount] = await Promise.all([
    subjectsWithoutTeacher(classes, teachers), registersInWrongSemester(classes), roomsWithoutBoard(), errorReports.recent(),
    M.Room.countDocuments({ status: { $ne: 'Inactive' } })
  ]);
  return {
    checkedAt: new Date(),
    totals: { classes: classes.length, rooms: roomCount },
    advisors: classesWithoutAdvisor(classes, teachers).sort(byText),
    subjects: subjects.sort(byText),
    registers: registers.sort(byText),
    rooms: rooms.sort(byText),
    errors: errors.map(e => ({ kind: e.kind, message: e.message, where: e.where, page: e.page, count: e.count, firstAt: e.firstAt, lastAt: e.lastAt }))
  };
}

module.exports = { dataHealth, registersInWrongSemester };
