'use strict';

/**
 * services/attendanceInsights.js
 * The numbers behind My Classes -> Attendance Insights in the teacher portal: which students need the teacher, and
 * where attendance slips. Also the plain totals behind the home page cards and the defaulter lists.
 * Only the periods the teacher took, in their own classes. Read-only.
 *
 * Classes count like the official totals (utils/attendanceCalculator.js): a double period is two classes.
 */

const mongoose = require('mongoose');
const M = require('../models');
const { getSettings } = require('../utils/settingsCache');
const { todayIST, getStartOfInstitutionDaySync, getEndOfInstitutionDaySync } = require('../utils/institutionTime');
const { classesNeeded } = require('./studentPortal/attendanceSummary');
const { minimumOf } = require('./students/standing');
const { withOpenTerms } = require('./terms/assignments');

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DAYS = 186;
const DAILY_TREND_DAYS = 14; // a longer range is shown per week
const MISSED_IN_ROW = 3; // from here a student is listed even above the minimum
const RECENT = 12;

const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const weekday = (ymd) => new Date(`${ymd}T00:00:00Z`).getUTCDay();
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
const percent = (sum) => (sum.total > 0 ? Math.round((sum.present / sum.total) * 100) : null);
const callerIdsOf = (user) => [user.trackId, String(user._id), user.roleId, user.username].filter(Boolean).map(String);
const subjectKeysOf = (s) => [String(s._id), s.trackId, s.subjectCode].filter(Boolean);
const idsOf = (doc) => [String(doc._id), doc.trackId, doc.classTrackId, doc.name].filter(Boolean).map(String);

/** The sum kept under a key of the map, started at zero the first time. */
function sumAt(map, key, extra) {
  if (!map.has(key)) map.set(key, { present: 0, total: 0, classes: 0, ...extra });
  return map.get(key);
}

function markOf(record) {
  if (record.reason === 'od') return 'od';
  if (record.status === 'P') return 'present';
  return record.reason === 'leave' ? 'leave' : 'absent';
}

/** The classes a teacher teaches or advises. Registers hold a class by any of its ids, so all of them are kept. */
async function classesOfTeacher(callerIds, userId) {
  const trackIds = callerIds.filter(id => id !== userId);
  const assigned = await M.Assignment.find(await withOpenTerms({ $or: [{ teacherId: { $in: callerIds } }, { teacherTrackId: { $in: callerIds } }] })).select('classId').lean();
  const refs = [...new Set(assigned.map(a => String(a.classId)))];
  return M.Class.find({
    $or: [
      { advisorTeacherId: userId }, { advisorTeacherTrackId: { $in: trackIds } },
      { 'subjectTeachers.teacherId': userId }, { 'subjectTeachers.teacherTrackId': { $in: trackIds } },
      { _id: { $in: refs.filter(id => mongoose.isValidObjectId(id)) } }, { trackId: { $in: refs } }, { classTrackId: { $in: refs } }, { name: { $in: refs } },
    ],
  }).select('_id trackId classTrackId name').lean();
}

/** One row per register the teacher took: { date, classId, nums, subject, method, records }, oldest first. */
async function registersOf({ callerIds, classIds, subjectKeys, from, to }) {
  const own = { 'periods.teacherTrackId': { $in: callerIds }, ...(subjectKeys ? { 'periods.subjectTrackId': { $in: subjectKeys } } : {}) };
  const rows = await M.ClassAttendance.aggregate([
    { $match: { classId: { $in: classIds }, date: { $gte: getStartOfInstitutionDaySync(from), $lte: getEndOfInstitutionDaySync(to) }, ...own } },
    { $unwind: '$periods' },
    { $match: own },
    {
      $project: {
        _id: 0, date: 1, classId: 1, num: '$periods.periodNumber', nums: '$periods.periodNumbers', subject: '$periods.subjectTrackId',
        method: '$periods.source.method',
        records: { $map: { input: { $ifNull: ['$periods.records', []] }, as: 'r', in: { id: '$$r.studentTrackId', status: '$$r.status', reason: '$$r.reason' } } },
      },
    },
  ]);
  return rows.map(r => ({
    ...r,
    date: todayIST(r.date),
    nums: (r.nums && r.nums.length ? r.nums : [r.num || 1]).map(Number).sort((a, b) => a - b),
  })).sort((a, b) => a.date.localeCompare(b.date) || a.nums[0] - b.nums[0]);
}

/** The trend's points: each day of a short range, each week (from Monday) of a long one. */
function trendSpans(from, to) {
  const spans = [];
  const daily = daysBetween(from, to) <= DAILY_TREND_DAYS;
  for (let start = from; start <= to;) {
    const sunday = addDays(start, (7 - weekday(start)) % 7);
    const end = daily ? start : (sunday < to ? sunday : to);
    spans.push({ from: start, to: end });
    start = addDays(end, 1);
  }
  return spans;
}

/** One student in one subject: absences since the last attended class. On-duty and leave neither count nor break it. */
function missedInRow(marks) {
  let missed = 0;
  for (let i = marks.length - 1; i >= 0; i--) {
    if (marks[i].mark === 'present') break;
    if (marks[i].mark === 'absent') missed += marks[i].periods.length;
  }
  return missed;
}

/** Subjects by the ids a register holds: a track id, a subject code or an _id. */
async function findSubjects(ids) {
  const wanted = [...new Set(ids.filter(Boolean).map(String))];
  if (!wanted.length) return new Map();
  const docs = await M.Subject.find({
    $or: [{ trackId: { $in: wanted } }, { subjectCode: { $in: wanted } }, { _id: { $in: wanted.filter(id => mongoose.isValidObjectId(id)) } }],
  }).select('_id trackId subjectCode code name').lean();
  return new Map(docs.flatMap(s => subjectKeysOf(s).map(key => [key, s])));
}

async function findStudents(ids) {
  const byId = new Map();
  if (!ids.length) return byId;
  const docs = await M.Student.find({
    $or: [{ trackId: { $in: ids } }, { registerNo: { $in: ids } }, { _id: { $in: ids.filter(id => mongoose.isValidObjectId(id)) } }],
  }).select('_id trackId fullName registerNo').lean();
  docs.forEach(s => [String(s._id), s.registerNo, s.trackId].filter(Boolean).forEach(id => byId.set(id, s)));
  return byId;
}

/**
 * @param {object} p
 * @param {object} p.user        req.user
 * @param {string} p.from        YYYY-MM-DD
 * @param {string} p.to          YYYY-MM-DD
 * @param {string} [p.classId]   any id or the name of one of the teacher's classes
 * @param {string} [p.subjectId] _id, track id or code
 * @returns {Promise<object|null>} null when the class is not one of the teacher's
 */
async function getTeacherInsights({ user, from, to, classId, subjectId }) {
  const callerIds = callerIdsOf(user);
  const days = daysBetween(from, to);
  const previous = { from: addDays(from, -days), to: addDays(from, -1) };

  const [settings, own, subjects] = await Promise.all([
    getSettings(['controller', 'academic']),
    classesOfTeacher(callerIds, String(user._id)),
    M.Subject.find().select('_id trackId subjectCode name').lean(),
  ]);
  const minimum = minimumOf(settings?.academic || {});
  const lowest = Number(settings?.controller?.condonationBandPct?.[0] ?? settings?.academic?.lowAttendanceThreshold ?? Math.max(0, minimum - 10));

  const classes = classId ? own.filter(c => idsOf(c).includes(classId)) : own;
  if (classId && !classes.length) return null;
  const classOf = new Map(classes.flatMap(c => idsOf(c).map(id => [id, c])));
  const subjectOf = new Map(subjects.flatMap(s => subjectKeysOf(s).map(key => [key, s])));
  const chosen = subjectId && subjectOf.get(subjectId);
  const subjectKeys = subjectId ? [...new Set([subjectId, ...(chosen ? subjectKeysOf(chosen) : [])])] : null;

  const all = classOf.size ? await registersOf({ callerIds, classIds: [...classOf.keys()], subjectKeys, from: previous.from, to }) : [];
  const studentOf = await findStudents([...new Set(all.filter(r => r.date >= from).flatMap(r => r.records.map(s => s.id)))]);

  const total = { present: 0, total: 0, classes: 0 };
  const before = { present: 0, total: 0, classes: 0 };
  const spans = trendSpans(from, to).map(span => ({ ...span, present: 0, total: 0, classes: 0 }));
  const cells = new Map();
  const groups = new Map(); // class and subject
  const methods = new Map();
  const perStudent = new Map(); // student, class and subject

  for (const r of all) {
    const cls = classOf.get(r.classId);
    const subject = subjectOf.get(r.subject);
    const key = `${cls._id}|${subject ? subject._id : r.subject}`;
    const group = sumAt(groups, key, {
      classId: String(cls._id), className: cls.name, subjectId: subject ? String(subject._id) : r.subject, subjectName: subject ? subject.name : r.subject,
      before: { present: 0, total: 0, classes: 0 }, below: 0,
    });
    const weight = r.nums.length;
    const present = r.records.filter(s => s.status === 'P').length;
    const add = (sum, times) => { sum.present += present * times; sum.total += r.records.length * times; sum.classes += times; };

    if (r.date < from) {
      add(before, weight);
      add(group.before, weight);
      continue;
    }
    add(total, weight);
    add(group, weight);
    add(spans.find(s => r.date <= s.to), weight);
    const method = r.method || 'Unknown (legacy)';
    methods.set(method, (methods.get(method) || 0) + weight);
    r.nums.forEach(period => add(sumAt(cells, `${weekday(r.date)}|${period}`, { day: weekday(r.date), period }), 1));

    for (const record of r.records) {
      const student = studentOf.get(record.id);
      if (!student) continue;
      const mine = sumAt(perStudent, `${student._id}|${key}`, { student, group, marks: [] });
      mine.total += weight;
      if (record.status === 'P') mine.present += weight;
      mine.marks.push({ date: r.date, periods: r.nums, mark: markOf(record) });
    }
  }

  const followUps = [];
  for (const s of perStudent.values()) {
    const isBelow = s.present * 100 < minimum * s.total;
    const missed = missedInRow(s.marks);
    if (isBelow) s.group.below++;
    if (!isBelow && missed < MISSED_IN_ROW) continue;
    const attended = s.marks.filter(m => m.mark === 'present').pop();
    followUps.push({
      studentId: String(s.student._id), name: s.student.fullName, regNo: s.student.registerNo || '',
      className: s.group.className, subjectName: s.group.subjectName,
      pct: percent(s), present: s.present, total: s.total, below: isBelow,
      needed: isBelow ? classesNeeded(s.present, s.total, minimum) : 0,
      missedInRow: missed, lastAttended: attended ? attended.date : null, recent: s.marks.slice(-RECENT),
    });
  }
  const studentsWho = (test) => new Set(followUps.filter(test).map(f => f.studentId)).size; // once, however many subjects
  followUps.sort((a, b) => b.missedInRow - a.missedInRow || a.pct - b.pct || a.name.localeCompare(b.name));

  return {
    from, to, days, previous, minimum, lowest, missedFrom: MISSED_IN_ROW,
    summary: {
      pct: percent(total), previousPct: percent(before), classesTaken: total.classes, marks: total.total,
      below: studentsWho(f => f.below), missedInRow: studentsWho(f => f.missedInRow >= MISSED_IN_ROW),
    },
    followUps,
    trend: spans.map(s => ({ from: s.from, to: s.to, pct: percent(s), present: s.present, total: s.total, classes: s.classes })),
    grid: [...cells.values()].sort((a, b) => a.day - b.day || a.period - b.period)
      .map(c => ({ day: c.day, period: c.period, pct: percent(c), present: c.present, total: c.total, classes: c.classes })),
    classes: [...groups.values()].filter(g => g.classes > 0)
      .map(({ before: prior, ...g }) => ({
        classId: g.classId, className: g.className, subjectId: g.subjectId, subjectName: g.subjectName,
        pct: percent(g), previousPct: percent(prior), classes: g.classes, below: g.below,
      }))
      .sort((a, b) => (a.pct ?? 101) - (b.pct ?? 101) || a.className.localeCompare(b.className)),
    methods: [...methods].map(([method, count]) => ({ method, classes: count })).sort((a, b) => b.classes - a.classes),
  };
}

/**
 * The teacher's own registers as plain totals, for the pages that count for themselves.
 * @param {{user: object, from: string, to: string}} p  days as YYYY-MM-DD
 * @returns {Promise<{from: string, to: string, classes: Array, registers: Array, students: Array}>}
 *   classes: every id a class goes by; registers: one row per register, with its marks counted once;
 *   students: one row per student, class and subject, where a double period is two classes
 */
async function getTeacherSummary({ user, from, to }) {
  const callerIds = callerIdsOf(user);
  const [classes, subjects] = await Promise.all([
    classesOfTeacher(callerIds, String(user._id)),
    M.Subject.find().select('_id trackId subjectCode').lean(),
  ]);
  const classOf = new Map(classes.flatMap(c => idsOf(c).map(id => [id, String(c._id)])));
  const subjectOf = new Map(subjects.flatMap(s => subjectKeysOf(s).map(key => [key, String(s._id)])));
  const rows = classOf.size ? await registersOf({ callerIds, classIds: [...classOf.keys()], subjectKeys: null, from, to }) : [];
  const studentOf = await findStudents([...new Set(rows.flatMap(r => r.records.map(s => s.id)))]);

  const students = new Map();
  const registers = rows.map(r => {
    const classId = classOf.get(r.classId);
    const subjectId = subjectOf.get(r.subject) || r.subject;
    let present = 0;
    for (const record of r.records) {
      const isPresent = record.status === 'P';
      if (isPresent) present++;
      const student = studentOf.get(record.id);
      if (!student) continue;
      const key = `${student._id}|${classId}|${subjectId}`;
      if (!students.has(key)) {
        students.set(key, { studentId: String(student._id), studentTrackId: student.trackId, regNo: student.registerNo || '', classId, subjectId, present: 0, total: 0 });
      }
      const sum = students.get(key);
      sum.total += r.nums.length;
      if (isPresent) sum.present += r.nums.length;
    }
    return { classId, subjectId, date: r.date, periods: r.nums, present, total: r.records.length };
  });

  return {
    from, to, registers, students: [...students.values()],
    classes: classes.map(c => ({ id: String(c._id), name: c.name, ids: [...new Set(idsOf(c))] })),
  };
}

module.exports = { getTeacherInsights, getTeacherSummary, findSubjects, MAX_DAYS, daysBetween };
