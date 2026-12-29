'use strict';

/**
 * services/attendanceBoard.js
 * The class board on the controller's Attendance -> Summary tab: one row per class, one square per period, day or week.
 * Every number comes from the class sessions, so a register nobody took is "missed" and never counts as 0% present.
 */

const M = require('../models');

const NON_TEACHING = ['library', 'sports', 'training', 'seminar', 'exam'];
const LONG_RANGES = { monthly: 30, semester: 90 };
const DAY_MS = 24 * 60 * 60 * 1000;

const dayOf = (ymd) => new Date(`${ymd}T00:00:00Z`).getUTCDay();
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const mondayOf = (ymd) => addDays(ymd, -((dayOf(ymd) + 6) % 7));
const run = (from, count) => Array.from({ length: count }, (_, i) => addDays(from, i));

/** The dates shown, and the same length of time before them to compare with. */
function datesFor(range, date) {
  if (range === 'daily') {
    const before = addDays(date, -1);
    return { shown: [date], before: [dayOf(before) === 0 ? addDays(date, -2) : before] };
  }
  const days = LONG_RANGES[range];
  if (days) return { shown: run(addDays(date, 1 - days), days), before: run(addDays(date, 1 - 2 * days), days) };
  const monday = mondayOf(date);
  return { shown: run(monday, 6), before: run(addDays(monday, -7), 6) };
}

const empty = () => ({ present: 0, total: 0, marked: 0, due: 0, later: 0, holiday: 0, exam: 0 });

function add(sum, part) {
  if (part) Object.keys(sum).forEach(k => { sum[k] += part[k] || 0; });
  return sum;
}

const percent = (sum) => (sum.total > 0 ? Math.round((sum.present / sum.total) * 100) : null);

/** marked, missed (held, but nobody took attendance), later, holiday or exam; null when there was no class. */
function square(sum) {
  const pct = percent(sum);
  const state = pct !== null ? 'marked'
    : sum.due > sum.marked ? 'missed'
      : sum.later ? 'later'
        : sum.holiday ? 'holiday'
          : sum.exam ? 'exam' : null;
  return state && { state, pct, present: sum.present, total: sum.total, marked: sum.marked, due: sum.due, later: sum.later };
}

/** Class sessions added up per class and day. `due` counts the periods that are over, or already marked. */
function sumByClassAndDay(match, today, nowHM) {
  const count = (test) => ({ $sum: { $cond: [test, 1, 0] } });
  const saved = { $ne: [{ $ifNull: ['$attendance.savedAt', null] }, null] };
  const teaching = { $and: [{ $eq: ['$status', 'scheduled'] }, { $not: [{ $in: ['$slotType', NON_TEACHING] }] }] };
  const over = { $or: [{ $lt: ['$date', today] }, { $and: [{ $eq: ['$date', today] }, { $lte: ['$end', nowHM] }] }] };
  return M.ClassSession.aggregate([
    { $match: match },
    {
      $group: {
        _id: { classId: '$classId', date: '$date' },
        className: { $last: '$className' },
        deptCode: { $last: '$deptCode' },
        present: { $sum: { $cond: [saved, { $ifNull: ['$attendance.present', 0] }, 0] } },
        total: { $sum: { $cond: [saved, { $ifNull: ['$attendance.total', 0] }, 0] } },
        marked: count(saved),
        due: count({ $or: [saved, { $and: [teaching, over] }] }),
        later: count({ $and: [teaching, { $not: [saved] }, { $not: [over] }] }),
        holiday: count({ $eq: ['$status', 'holiday'] }),
        exam: count({ $or: [{ $eq: ['$status', 'exam'] }, { $eq: ['$slotType', 'exam'] }] })
      }
    }
  ]);
}

/** One period of one class on one day. */
function periodSquare(s, today, nowHM) {
  const saved = Boolean(s.attendance && s.attendance.savedAt);
  const over = s.date < today || (s.date === today && s.end <= nowHM);
  const teacher = (s.actualTeacher && s.actualTeacher.name) || (s.scheduledTeacher && s.scheduledTeacher.name) || '';
  const sum = { ...empty(), present: saved ? s.attendance.present || 0 : 0, total: saved ? s.attendance.total || 0 : 0 };
  let state = 'missed';
  if (saved) state = 'marked';
  else if (s.status === 'holiday') state = 'holiday';
  else if (s.status === 'exam' || s.slotType === 'exam') state = 'exam';
  else if (NON_TEACHING.includes(s.slotType)) state = 'activity';
  else if (!over) state = s.date === today && s.start <= nowHM ? 'now' : 'later';
  return {
    state, pct: percent(sum), present: sum.present, total: sum.total,
    periodNumber: s.periodNumber, span: Number(s.span || 1),
    subjectId: s.subjectId ? String(s.subjectId) : '',
    subject: s.subjectName || '', teacher,
    teacherTrackId: (s.actualTeacher && s.actualTeacher.trackId) || (s.scheduledTeacher && s.scheduledTeacher.trackId) || '',
    room: s.room || '', status: s.status || 'scheduled',
    type: s.slotType || 'theory', start: s.start, end: s.end
  };
}

/** Columns: periods for one day, days for a week or 30 days, weeks for 90 days. */
function columnsFor(range, shown, periods, busyDates) {
  if (range === 'daily') return periods.map(p => ({ key: `P${p}`, period: p, from: shown[0], to: shown[0] }));
  // A Sunday is only shown when a class was held on it
  const dates = shown.filter(d => dayOf(d) !== 0 || busyDates.has(d));
  if (range !== 'semester') return dates.map(d => ({ key: d, from: d, to: d }));
  const weeks = new Map();
  dates.forEach(d => {
    const monday = mondayOf(d);
    if (!weeks.has(monday)) weeks.set(monday, { key: monday, from: d, to: d });
    weeks.get(monday).to = d;
  });
  return [...weeks.values()];
}

/**
 * @param {Object} p
 * @param {'daily'|'weekly'|'monthly'|'semester'} p.range
 * @param {string} p.date         YYYY-MM-DD inside (weekly) or at the end (30 and 90 days) of the range
 * @param {string} [p.classId]    only this class (id or track id)
 * @param {{codes:Set<string>, ids:Set<string>}|null} p.scope  departments the person may see; null for all
 * @param {string} p.today        YYYY-MM-DD
 * @param {string} p.nowHM        HH:MM
 * @returns {Promise<Object|null>} null when classId is not a class this person may see
 */
async function buildAttendanceBoard({ range, date, classId, scope, today, nowHM }) {
  const { shown, before } = datesFor(range, date);

  const classFilter = {};
  if (scope) classFilter.$or = [{ deptCode: { $in: [...scope.codes] } }, { deptId: { $in: [...scope.ids] } }];
  let classes = await M.Class.find(classFilter)
    .select('name deptCode year section advisorTeacherName trackId status').lean();
  if (classId) {
    classes = classes.filter(c => String(c._id) === classId || c.trackId === classId);
    if (!classes.length) return null;
  }

  const match = { date: { $in: [...before, ...shown] }, status: { $ne: 'cancelled' } };
  if (scope) match.deptCode = { $in: [...scope.codes] };
  if (classId) match.classId = { $in: classes.flatMap(c => [String(c._id), c.trackId]).filter(Boolean) };

  const [sums, daySessions] = await Promise.all([
    sumByClassAndDay(match, today, nowHM),
    range === 'daily' ? M.ClassSession.find({ ...match, date }).sort({ periodNumber: 1 }).lean() : []
  ]);

  // Sessions carry the class id; older ones may carry its track id. Both lead to the same row.
  const rows = new Map();
  const rowByRef = new Map();
  classes.forEach(c => {
    const row = {
      id: String(c._id), name: c.name, dept: String(c.deptCode || '').toUpperCase(), year: c.year || '',
      advisor: c.advisorTeacherName || '', archived: c.status === 'archived', days: new Map(), periods: new Map(), earlier: empty()
    };
    rows.set(row.id, row);
    [row.id, c.trackId].filter(Boolean).forEach(ref => rowByRef.set(ref, row));
  });
  const rowFor = (ref, name, dept) => {
    if (!rowByRef.has(ref)) {
      const row = { id: ref, name: name || 'Removed class', dept: dept || '', year: '', advisor: '', archived: true, days: new Map(), periods: new Map(), earlier: empty() };
      rows.set(ref, row);
      rowByRef.set(ref, row);
    }
    return rowByRef.get(ref);
  };

  const shownSet = new Set(shown);
  const busyDates = new Set();
  sums.forEach(s => {
    const row = rowFor(s._id.classId, s.className, s.deptCode);
    if (!shownSet.has(s._id.date)) { add(row.earlier, s); return; }
    busyDates.add(s._id.date);
    row.days.set(s._id.date, add(row.days.get(s._id.date) || empty(), s));
  });
  daySessions.forEach(s => {
    rowFor(s.classId, s.className, s.deptCode).periods.set(s.periodNumber, periodSquare(s, today, nowHM));
  });

  const periods = [...new Set(daySessions.map(s => s.periodNumber))].sort((a, b) => a - b);
  const columns = columnsFor(range, shown, periods, busyDates);
  const sumDays = (row, col) => [...row.days].reduce((sum, [d, part]) => (d >= col.from && d <= col.to ? add(sum, part) : sum), empty());

  const totals = columns.map(empty);
  const whole = empty();
  const wholeEarlier = empty();
  const list = [...rows.values()].filter(r => !r.archived || r.days.size).map(row => {
    const sum = [...row.days.values()].reduce(add, empty());
    add(whole, sum);
    add(wholeEarlier, row.earlier);
    const cells = columns.map((col, i) => {
      if (range === 'daily') {
        const p = row.periods.get(col.period);
        if (p) add(totals[i], { present: p.present, total: p.total, marked: p.state === 'marked' ? 1 : 0, due: p.state === 'marked' || p.state === 'missed' ? 1 : 0 });
        return p || null;
      }
      const part = sumDays(row, col);
      add(totals[i], part);
      return square(part);
    });
    return {
      id: row.id, name: row.name, dept: row.dept, year: row.year, advisor: row.advisor,
      pct: percent(sum), previousPct: percent(row.earlier), marked: sum.marked, due: sum.due, cells
    };
  }).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));

  return {
    range, date, today, from: shown[0], to: shown[shown.length - 1],
    previous: { from: before[0], to: before[before.length - 1] },
    columns,
    total: { pct: percent(whole), previousPct: percent(wholeEarlier), marked: whole.marked, due: whole.due, cells: totals.map(square) },
    classes: list
  };
}

module.exports = { buildAttendanceBoard, datesFor };
