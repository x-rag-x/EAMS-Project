'use strict';

/**
 * Admin > Attendance (BUG-029): "By Student" and "By Department".
 * Every number comes from ./standing.js. The filters and totals are worked out over all students, then one page is cut.
 */
const mongoose = require('mongoose');
const ExcelJS = require('exceljs');
const M = require('../../models');
const { standingsOf, countedDays, getAcademicConfig } = require('./standing');
const { calculateAttendancePct } = require('../../utils/attendanceCalc');
const { escapeRegex } = require('../../utils/search');

const PAGE = 50;
const id = v => String(v || '');
const shown = value => (value === null || value === undefined ? '—' : value);

/** The days a list covers, as the page and the Excel file say it. */
async function daysOf({ from, to, today }) {
  const days = await countedDays({ from, to, today });
  const { minAttendance } = await getAcademicConfig();
  return { days: days && { from: days.from, to: days.to, wholeYear: days.wholeYear, perTerm: !!days.perTerm, label: days.year ? days.year.label : '' }, minimum: minAttendance };
}

/** What a group of standings adds up to. Without a marked period there is no percentage. */
function totalsOf(standings) {
  const add = key => standings.reduce((n, s) => n + s[key], 0);
  const held = add('held');
  return {
    students: standings.length,
    marked: standings.filter(s => s.held).length,
    held,
    present: add('present'),
    pct: held ? calculateAttendancePct(add('present'), held) : null,
    below: standings.filter(s => s.below).length
  };
}

const byRegister = (a, b) => id(a.registerNo).localeCompare(id(b.registerNo), 'en', { numeric: true });
const ORDER = {
  registerNo: byRegister,
  name: (a, b) => a.name.localeCompare(b.name) || byRegister(a, b),
  className: (a, b) => a.className.localeCompare(b.className, 'en', { numeric: true }) || byRegister(a, b),
  pct: (a, b) => a.pct - b.pct || byRegister(a, b)
};

/** Every student of the filters, with totals over all of them. */
async function studentRows({ scope, deptId, classId, q, below, from, to, today, sortBy = 'registerNo', sortDir = 'asc' }) {
  const clauses = [scope];
  if (deptId) clauses.push({ deptId });
  if (classId) clauses.push({ classId });
  if (q) {
    const like = new RegExp(escapeRegex(q), 'i');
    clauses.push({ $or: [{ fullName: like }, { registerNo: like }] });
  }
  const students = await M.Student.find({ $and: clauses }).select('fullName registerNo class classId deptId department').lean();
  const classIds = [...new Set(students.map(s => id(s.classId)).filter(v => mongoose.isValidObjectId(v)))];
  const [standings, classes, depts, about] = await Promise.all([
    standingsOf(students, { from, to, today }),
    M.Class.find({ _id: { $in: classIds } }).select('name').lean(),
    M.Department.find().select('code').lean(),
    daysOf({ from, to, today })
  ]);
  const nameOf = new Map(classes.map(c => [id(c._id), c.name]));
  const codeOf = new Map(depts.map(d => [id(d._id), d.code]));
  let rows = students.map(s => {
    const { held, present, pct, minimum, below: isBelow, correction } = standings.get(id(s._id));
    return {
      id: id(s._id), registerNo: s.registerNo || '', name: s.fullName || '', className: nameOf.get(id(s.classId)) || s.class || '',
      dept: codeOf.get(id(s.deptId)) || s.department || '', held, present, pct, minimum, correction, below: isBelow
    };
  });
  if (below) rows = rows.filter(r => r.below);
  const way = sortDir === 'desc' ? -1 : 1;
  const order = ORDER[sortBy] || byRegister;
  // Students without a mark come last in both directions
  rows.sort((a, b) => (sortBy === 'pct' ? (a.pct === null) - (b.pct === null) || (a.pct === null ? byRegister(a, b) : way * order(a, b)) : way * order(a, b)));
  return { rows, totals: totalsOf(rows), ...about };
}

async function byStudent(query) {
  const { rows, ...rest } = await studentRows(query);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const page = Math.min(Math.max(1, query.page || 1), pages);
  return { ...rest, rows: rows.slice((page - 1) * PAGE, page * PAGE), page, pages, pageSize: PAGE };
}

/** Periods taken per class in these days: a period with marks counts once for a class, also when two batches had it. */
async function periodsByClass(classes, days) {
  const refs = new Map(classes.flatMap(c => [id(c._id), c.classTrackId, c.trackId, c.name].filter(Boolean).map(ref => [ref, id(c._id)])));
  if (!days || !refs.size || days.from > days.to) return new Map();
  const midnight = ymd => new Date(`${ymd}T00:00:00+05:30`);
  const rows = await M.ClassAttendance.aggregate([
    { $match: { classId: { $in: [...refs.keys()] }, date: { $gte: midnight(days.from), $lt: new Date(midnight(days.to).getTime() + 86400000) } } },
    { $project: {
      classId: 1, day: { $dateToString: { date: '$date', format: '%Y-%m-%d', timezone: 'Asia/Kolkata' } },
      'periods.periodNumbers': 1, 'periods.periodNumber': 1, 'periods.records.studentTrackId': 1
    } },
    { $unwind: '$periods' },
    { $match: { 'periods.records.0': { $exists: true } } },
    { $project: { classId: 1, day: 1, n: { $cond: [{ $gt: [{ $size: { $ifNull: ['$periods.periodNumbers', []] } }, 0] }, '$periods.periodNumbers', ['$periods.periodNumber']] } } },
    { $unwind: '$n' },
    { $group: { _id: { classId: '$classId', day: '$day', n: '$n' } } },
    { $group: { _id: '$_id.classId', periods: { $sum: 1 } } }
  ]);
  const out = new Map();
  rows.forEach(r => { const key = refs.get(r._id); out.set(key, (out.get(key) || 0) + r.periods); });
  return out;
}

async function byDepartment({ scope, deptId, from, to, today }) {
  const students = await M.Student.find({ $and: [scope, ...(deptId ? [{ deptId }] : [])] }).select('deptId').lean();
  const wholeCollege = !Object.keys(scope).length;
  // Somebody with one department sees only the departments of their own students, whatever the address asks for
  const seen = [...new Set(students.map(s => id(s.deptId)).filter(Boolean))];
  const depts = await M.Department.find(wholeCollege ? (deptId ? { _id: deptId } : {}) : { _id: { $in: seen } }).select('code name').sort({ code: 1 }).lean();
  const [standings, classes, about] = await Promise.all([
    standingsOf(students, { from, to, today }),
    M.Class.find({ deptId: { $in: depts.map(d => d._id) }, status: { $ne: 'archived' } }).select('deptId name trackId classTrackId').lean(),
    daysOf({ from, to, today })
  ]);
  const periods = await periodsByClass(classes, about.days);
  const rows = depts.map(d => {
    const own = classes.filter(c => id(c.deptId) === id(d._id));
    const { students: count, pct, below } = totalsOf(students.filter(s => id(s.deptId) === id(d._id)).map(s => standings.get(id(s._id))));
    return { id: id(d._id), code: d.code, name: d.name, classes: own.length, students: count, periods: own.reduce((n, c) => n + (periods.get(id(c._id)) || 0), 0), pct, below };
  }).filter(r => r.classes || r.students); // a department that only teaches has no attendance of its own
  const add = key => rows.reduce((n, r) => n + r[key], 0);
  return { rows, totals: { ...totalsOf([...standings.values()]), classes: add('classes'), periods: add('periods') }, ...about };
}

// ── Excel ────────────────────────────────────────────────────────────────────

const SHEETS = {
  students: {
    title: 'Attendance by student',
    columns: [['Register no.', 18, r => r.registerNo], ['Name', 30, r => r.name], ['Class', 18, r => r.className], ['Department', 14, r => r.dept],
      ['Periods held', 14, r => (r.held ? r.held : null)], ['Present', 12, r => (r.held ? r.present : null)], ['Attendance %', 14, r => r.pct],
      ['Correction %', 14, r => r.correction || null], ['Minimum %', 12, r => r.minimum], ['Below minimum', 16, r => (r.held ? (r.below ? 'Yes' : 'No') : null)]]
  },
  departments: {
    title: 'Attendance by department',
    columns: [['Department', 14, r => r.code], ['Name', 36, r => r.name], ['Classes', 12, r => r.classes], ['Students', 12, r => r.students],
      ['Periods held', 14, r => r.periods || null], ['Attendance %', 14, r => r.pct], ['Below minimum', 16, r => (r.pct === null ? null : r.below)]]
  }
};

/** The rows of a list as an Excel file. `filters` are the words for the filters in use. Cells are values, never formulas. */
async function toExcel(view, list, filters) {
  const { title, columns } = SHEETS[view];
  const book = new ExcelJS.Workbook();
  book.creator = 'Muster';
  const sheet = book.addWorksheet(title, { views: [{ state: 'frozen', ySplit: 5 }] });
  const { days, minimum, totals } = list;
  sheet.addRow([title]).font = { size: 14, bold: true };
  sheet.addRow([days ? `${days.from} to ${days.to}${days.perTerm ? ', the running semester of each batch, corrections included' : days.wholeYear ? `, academic year ${days.label}, corrections included` : ', corrections not included'}` : 'No academic year is set']);
  sheet.addRow([`Filters: ${filters.length ? filters.join(', ') : 'none'}`]);
  sheet.addRow([`${list.rows.length} rows, ${totals.below} students below the minimum (${minimum}% unless the regulation has its own)`]);
  const head = sheet.addRow(columns.map(c => c[0]));
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1B5E20' } }; });
  list.rows.forEach(r => sheet.addRow(columns.map(c => shown(c[2](r)))));
  columns.forEach(([, width], i) => { sheet.getColumn(i + 1).width = width; });
  sheet.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5 + list.rows.length, column: columns.length } };
  return Buffer.from(await book.xlsx.writeBuffer());
}

module.exports = { studentRows, byStudent, byDepartment, toExcel };
