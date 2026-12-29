'use strict';

/**
 * The one attendance percentage of a student (BUG-029). The student, HOD and Admin pages, the notices and the
 * lists of Admin all ask here, so one student has one number everywhere.
 *
 *   - the running semester of the student's batch (its term), up to yesterday: today is still in progress.
 *     A batch without terms counts this academic year, as before terms existed.
 *   - every register that names the student, also one of an earlier class; a block of three periods counts as 3
 *   - an approved on-duty day is stored as present, an approved leave as absent
 *   - plus the corrections of that semester (HOD, accepted dispute, shared device), never below 0 or above 100
 *   - one decimal, and the number shown is the number judged
 *   - no register, no number: pct is null and nobody is below the minimum
 *
 * The minimum is Settings > Academic: the own value of the regulation of the student's batch, or the general one.
 * Earlier semesters: services/terms/results.js.
 */
const M = require('../../models');
const { getSettings } = require('../../utils/settingsCache');
const { todayIST } = require('../../utils/institutionTime');
const { sumsByRef } = require('../../utils/registerSums');
const { normalizeYearRange } = require('../../utils/yearFormat');
const { DEFAULT_SETTINGS_MAP } = require('../../config/defaultSettings');

const DAY_MS = 86400000;
const one = n => Math.round(n * 10) / 10;
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const refsOf = s => [s.trackId, s.registerNo, String(s._id)].filter(Boolean);

// ── settings ─────────────────────────────────────────────────────────────────

/** The minimum percentage for a regulation, from the academic settings. */
function minimumOf(academic, regulation) {
  const own = regulation && (academic.regulationMinAttendance || {})[regulation];
  const picked = [own, academic.minAttendance, DEFAULT_SETTINGS_MAP.academic.value.minAttendance]
    .find(v => v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v)));
  return Number(picked);
}

/** Regulation by batch, as Manage > Years has it for the current year. A student has no regulation of their own. */
async function regulationsByBatch() {
  const year = await M.Year.findOne({ isCurrent: true }).select('batches.batch batches.regulation').lean();
  return new Map(((year && year.batches) || []).map(b => [normalizeYearRange(b.batch), b.regulation]));
}

/** The running term of each student by _id. Loaded when needed: services/terms uses this file. */
const runningTerms = students => require('../terms/termOf').runningTerms(students);

async function getAcademicConfig(student) {
  const s = await getSettings(['academic']);
  const a = (s && s.academic) || {};
  const term = student && student._id ? (await runningTerms([student])).get(String(student._id)) : null;
  return {
    label: a.academicYear || '',
    term: term || null,
    minAttendance: minimumOf(a, term ? term.regulation : student && (await regulationsByBatch()).get(normalizeYearRange(student.batch))),
    periodsPerDay: Number(a.periodsPerDay) || 9,
    workingDays: a.workingDays == null ? 6 : Number(a.workingDays),
    fnPeriods: Number(a.fnPeriods) || 4,
    yearStart: /^\d{2}-\d{2}$/.test(String(a.academicYearStart || '')) ? a.academicYearStart : '06-01'
  };
}

/** Academic year window. Start = settings.academic.academicYearStart (MM-DD) of the first year. */
function academicWindow(cfg) {
  const norm = normalizeYearRange(cfg.label);
  const m = /^(\d{4})-(\d{4})$/.exec(norm);
  if (!m) return null;
  const start = `${m[1]}-${cfg.yearStart}`;
  return { label: `${m[1]}–${m[2].slice(2)}`, longLabel: norm, start, end: addDays(`${Number(m[1]) + 1}-${cfg.yearStart}`, -1) };
}

// ── the rule ─────────────────────────────────────────────────────────────────

/** From periods and corrections to the number, and whether it is below the minimum. */
function judge({ held = 0, present = 0, correction = 0, minimum }) {
  if (!held) return { held: 0, present: 0, rawPct: null, correction: 0, pct: null, minimum, below: false };
  const rawPct = one(present / held * 100);
  const pct = one(Math.min(100, Math.max(0, rawPct + correction)));
  return { held, present, rawPct, correction: one(correction), pct, minimum, below: pct < minimum };
}

/**
 * The days that count: the days asked for, or this academic year; never later than yesterday. Null without a year.
 * For a list of the whole college without chosen days, `perTerm` says that each batch counts its own semester and
 * `from` is the first day of the earliest one.
 */
async function countedDays({ from, to, today = todayIST() } = {}) {
  const yesterday = addDays(today, -1);
  const win = academicWindow(await getAcademicConfig());
  const first = from && to ? null : await M.Term.findOne({ status: 'active' }).sort({ startDate: 1 }).select('startDate').lean();
  if (!win && !first && !(from && to)) return null;
  const last = to || (!first && win && win.end) || yesterday;
  return { from: from || (first ? first.startDate : win.start), to: last < yesterday ? last : yesterday, wholeYear: !from && !to, perTerm: !from && !to && !!first, year: win };
}

/** The corrections that count for each student: those of their running term, or of this academic year without terms. */
async function correctionsOf(students, terms, year) {
  const rows = await M.AttendanceAdjustment.find({ studentId: { $in: students.map(s => s._id) } }).select('studentId termId deltaPct kind appliedAt createdAt').lean();
  const map = new Map();
  for (const r of rows) {
    const term = terms.get(String(r.studentId));
    const day = todayIST(r.appliedAt || r.createdAt);
    // By term, not by the day it was entered: a Sem III correction made in Sem IV stays in Sem III
    if (term ? r.termId !== term.trackId : !year || day < year.start || day > year.end) continue;
    const sum = map.get(String(r.studentId)) || { total: 0, manual: 0, manualCount: 0 };
    sum.total += Number(r.deltaPct) || 0;
    if (r.kind === 'ADMIN_MANUAL') { sum.manual += Number(r.deltaPct) || 0; sum.manualCount += 1; }
    map.set(String(r.studentId), sum);
  }
  return map;
}

/**
 * The standing of many students from one read.
 * A chosen range of days has no corrections: they belong to the semester, not to single days.
 * @param {Array<{_id: any}>} list  students; only _id is needed
 * @param {{from?: string, to?: string, today?: string}} [days]
 * @returns {Promise<Map<string, {held, present, rawPct, correction, pct, minimum, below, manualCorrection, manualCount}>>} by _id
 */
async function standingsOf(list, days = {}) {
  const ids = (list || []).map(s => s._id);
  if (!ids.length) return new Map();
  const [students, settings, regulations] = await Promise.all([
    M.Student.find({ _id: { $in: ids } }).select('trackId registerNo batch classId').lean(),
    getSettings(['academic']),
    regulationsByBatch()
  ]);
  const academic = (settings && settings.academic) || {};
  const terms = await runningTerms(students);
  const { from, to, today = todayIST() } = days;
  const yesterday = addDays(today, -1);
  const year = academicWindow(await getAcademicConfig());
  // Batches are in different semesters: students with the same days are read together
  const spanOf = s => {
    const term = terms.get(String(s._id));
    const start = from || (term ? term.startDate : year && year.start);
    const end = to || (!term && year && year.end) || yesterday;
    return start ? { from: start, to: end < yesterday ? end : yesterday } : null;
  };
  const groups = new Map();
  for (const s of students) {
    const span = spanOf(s);
    if (!span || span.from > span.to) continue;
    const key = `${span.from}|${span.to}`;
    if (!groups.has(key)) groups.set(key, { ...span, students: [] });
    groups.get(key).students.push(s);
  }
  const sumsOf = new Map();
  await Promise.all([...groups.values()].map(async ({ students: group, ...span }) => {
    const sums = await sumsByRef(M.ClassAttendance, { ...span, ids: group.flatMap(refsOf) });
    group.forEach(s => sumsOf.set(String(s._id), sums));
  }));
  const corrections = from || to ? new Map() : await correctionsOf(students, terms, year);
  return new Map(students.map(s => {
    const sums = sumsOf.get(String(s._id)) || new Map();
    const term = terms.get(String(s._id));
    const mine = refsOf(s).map(ref => sums.get(ref)).filter(Boolean);
    const own = corrections.get(String(s._id)) || { total: 0, manual: 0, manualCount: 0 };
    const add = key => mine.reduce((n, row) => n + row[key], 0);
    return [String(s._id), {
      ...judge({ held: add('held'), present: add('present'), correction: own.total, minimum: minimumOf(academic, term ? term.regulation : regulations.get(normalizeYearRange(s.batch))) }),
      manualCorrection: one(own.manual), manualCount: own.manualCount
    }];
  }));
}

/** The standing of one student. */
const standingOf = async (student, days) => (await standingsOf([student], days)).get(String(student._id)) || null;

module.exports = { standingsOf, standingOf, judge, minimumOf, countedDays, getAcademicConfig, academicWindow };
