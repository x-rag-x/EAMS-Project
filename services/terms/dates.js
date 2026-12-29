'use strict';

/** The dates of the semesters: what is known, and whether a new date can be saved. */
const M = require('../../models');
const { normalizeYearRange } = require('../../utils/yearFormat');
const { toNumber, toRoman, yearOf, academicYearOf } = require('../../utils/semester');
const { todayIST } = require('../../utils/institutionTime');

const DAY_MS = 86400000;
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const written = ymd => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const isSunday = ymd => new Date(`${ymd}T00:00:00Z`).getUTCDay() === 0;

/** The day itself, or the Monday after a Sunday. */
const workday = ymd => (isSunday(ymd) ? addDays(ymd, 1) : ymd);

const problem = (message) => Object.assign(new Error(message), { status: 400, code: 'TERM_DATE' });

/**
 * The dates of every semester of a batch that somebody entered: on its term, or in the semester dates of an academic year.
 * @returns {Promise<Map<number, {semester, startDate, plannedEnd, trackId, status, source}>>} by semester
 */
async function knownDates(batch) {
  const norm = normalizeYearRange(batch);
  const [years, terms] = await Promise.all([
    M.Year.find().select('academicYear semesterDates').lean(),
    M.Term.find({ batch: norm }).lean()
  ]);
  const known = new Map();
  for (const year of years) {
    for (const row of year.semesterDates || []) {
      const semester = toNumber(row.semester);
      // The dates of an academic year name a year of study; only one batch is in it
      if (!semester || !row.startDate || academicYearOf(norm, semester) !== normalizeYearRange(year.academicYear)) continue;
      known.set(semester, { semester, startDate: todayIST(row.startDate), plannedEnd: row.endDate ? todayIST(row.endDate) : '', trackId: null, status: null, source: 'year' });
    }
  }
  for (const t of terms) {
    known.set(t.semester, { semester: t.semester, startDate: t.startDate, plannedEnd: t.plannedEnd, trackId: t.trackId, status: t.status, history: t.history, source: 'term' });
  }
  return known;
}

const OFF = { holiday: 'a holiday', leave: 'a holiday', vacation: 'in the vacation', exam: 'an exam day' };

/** Why the college calendar has no classes on this day for a year of study, or ''. */
async function dayOff(ymd, yearOfStudy) {
  const from = Date.parse(`${ymd}T00:00:00Z`);
  const days = await M.CalendarDay.find({ date: { $gte: new Date(from - DAY_MS), $lt: new Date(from + DAY_MS) } }).select('date details').lean();
  const day = days.find(d => todayIST(d.date) === ymd);
  // Days that only one department has off do not count: the semester starts for the whole batch
  const own = ((day && day.details) || []).find(x => !x.deptId && !x.deptCode && (!x.year || toNumber(x.year) === yearOfStudy) && OFF[x.dayType]);
  return own ? OFF[own.dayType] : '';
}

/** Refuses a first day without classes, and names the next one that has some. */
async function checkWorkingDay(startDate, semester) {
  const why = await dayOff(startDate, yearOf(semester));
  if (!why) return;
  let next = addDays(startDate, 1);
  for (let i = 0; i < 60 && (isSunday(next) || await dayOff(next, yearOf(semester))); i += 1) next = addDays(next, 1);
  throw problem(`${written(startDate)} is ${why}. Choose ${written(next)} or later.`);
}

/** Throws with a message that names the date and the fix. `current` is the running semester of the batch. */
function checkDates({ semester, startDate, plannedEnd, current }, known) {
  if (isSunday(startDate)) throw problem(`${written(startDate)} is a Sunday. Choose Monday ${written(addDays(startDate, 1))} or later.`);
  if (plannedEnd && plannedEnd <= startDate) throw problem(`The last teaching day, ${written(plannedEnd)}, is not after the first day, ${written(startDate)}.`);
  if (semester > current + 1 && !known.has(semester - 1)) throw problem(`Enter the date of semester ${toRoman(semester - 1)} first.`);
  for (const other of known.values()) {
    if (other.semester < semester) {
      const last = other.plannedEnd || other.startDate;
      if (startDate <= last) throw problem(`Semester ${toRoman(other.semester)} runs until ${written(last)}. Choose ${written(workday(addDays(last, 1)))} or later.`);
    } else if (other.semester > semester && (plannedEnd || startDate) >= other.startDate) {
      throw problem(`Semester ${toRoman(other.semester)} starts on ${written(other.startDate)}. Choose an earlier date.`);
    }
  }
}

/** The running semester of each batch, from its classes. A batch whose classes differ has more than one. */
async function runningSemesters() {
  const classes = await M.Class.find({ status: { $ne: 'archived' } }).select('batch sem').lean();
  const map = new Map();
  for (const c of classes) {
    const batch = normalizeYearRange(c.batch);
    if (!map.has(batch)) map.set(batch, new Set());
    map.get(batch).add(toNumber(c.sem));
  }
  return map;
}

/** Everything the semester dates table shows: each batch, from semester 1 to the one after the running one. */
async function datesTable() {
  const running = [...await runningSemesters()].sort(([a], [b]) => a.localeCompare(b));
  const switches = await M.TermRollover.find({ open: true }).select('trackId toTermId status windowTrackId').lean();
  const windows = new Map((await M.SystemMaintenanceWindow.find({ trackId: { $in: switches.map(s => s.windowTrackId).filter(Boolean) } }).select('trackId startTime').lean()).map(w => [w.trackId, w.startTime]));
  const switchOf = termId => {
    const s = termId && switches.find(x => x.toTermId === termId);
    return s ? { trackId: s.trackId, status: s.status, closesAt: windows.get(s.windowTrackId) || null } : null;
  };
  const today = todayIST();
  return Promise.all(running.map(async ([batch, set]) => {
    const semesters = [...set].filter(Boolean);
    const current = Math.max(0, ...semesters);
    const known = await knownDates(batch);
    const last = Math.min(8, Math.max(current + 1, ...known.keys()));
    const counts = new Map((await M.ClassAttendance.aggregate([
      { $match: { termId: { $in: [...known.values()].map(k => k.trackId).filter(Boolean) } } },
      { $group: { _id: '$termId', n: { $sum: 1 } } }
    ])).map(r => [r._id, r.n]));
    return {
      batch, current, mixed: set.size > 1,
      rows: Array.from({ length: last }, (_, i) => {
        const semester = i + 1;
        const k = known.get(semester) || {};
        return {
          semester, yearOfStudy: yearOf(semester), academicYear: academicYearOf(batch, semester),
          startDate: k.startDate || '', plannedEnd: k.plannedEnd || '', trackId: k.trackId || null, status: k.status || null,
          registers: k.trackId ? counts.get(k.trackId) || 0 : null, history: k.history || [],
          switch: switchOf(k.trackId),
          movable: k.status === 'active' && today <= addDays(k.startDate, 14) // its first day, by a sudo admin
        };
      })
    };
  }));
}

module.exports = { knownDates, checkDates, checkWorkingDay, runningSemesters, datesTable, addDays };
