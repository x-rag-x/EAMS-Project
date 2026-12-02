'use strict';
/**
 * services/studentPortal/selfAbsent.js
 * The rules for a student marking themselves absent for periods of TODAY. Pure functions: the route
 * loads the data (timetable, existing records, leave/OD) and asks these functions to decide, so every
 * rule is enforced on the server and unit-testable without a database.
 *
 * Rules (from the student-portal redesign brief):
 *   - only for today
 *   - only before each period's start time
 *   - only periods of the student's own class today
 *   - not for a period an approved/pending leave or OD already covers
 *   - creating the same period twice changes nothing (idempotent)
 *   - Undo only before each period starts
 */
const StudentDay = require('../../public/js/shared/studentDay.shared.js');

const REASONS = StudentDay.SELF_ABSENT_REASONS;
const REASON_MAX_LEN = 100;

function fail(status, error) { return { ok: false, status, error }; }

/** Distinct positive integers, ascending. Returns null when any entry is not a whole number >= 1. */
function cleanPeriods(list) {
  if (!Array.isArray(list)) return null;
  const out = new Set();
  for (const v of list) {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 20) return null;
    out.add(n);
  }
  return Array.from(out).sort((a, b) => a - b);
}

/**
 * @param {object} p
 * @param {string} p.todayStr         'YYYY-MM-DD' in the institution timezone (server clock)
 * @param {number} p.nowMin           minutes after midnight, institution timezone (server clock)
 * @param {string} [p.date]           date the student asked for (defaults to today)
 * @param {Array}  p.periods          periods the student asked for
 * @param {string} [p.reason]         one of REASONS (optional)
 * @param {Object<number,{start:string}>} p.ownPeriods  periods of the student's own class today -> times
 * @param {Set<number>} p.covered     periods already covered by an approved/pending leave or OD
 * @param {Set<number>} p.existing    periods already self-marked today
 * @param {boolean} [p.isHoliday]
 */
function checkCreate(p) {
  if (p.date != null && String(p.date).trim() !== '' && String(p.date).trim() !== p.todayStr) {
    return fail(400, 'Self-absence can only be marked for today.');
  }
  if (p.isHoliday) return fail(400, 'There are no classes today.');

  const periods = cleanPeriods(p.periods);
  if (periods === null) return fail(400, 'Invalid periods selected.');
  if (periods.length === 0) return fail(400, 'Pick at least one class to mark absent.');

  let reason = '';
  if (p.reason != null && String(p.reason).trim() !== '') {
    reason = String(p.reason).trim();
    if (reason.length > REASON_MAX_LEN) return fail(400, 'Reason is too long.');
    if (!REASONS.includes(reason)) return fail(400, 'Choose one of: ' + REASONS.join(', ') + '.');
  }

  const own = p.ownPeriods || {};
  const covered = p.covered || new Set();
  const existing = p.existing || new Set();

  for (const n of periods) {
    if (!own[n]) return fail(400, 'Period ' + n + ' is not in your timetable today.');
  }
  for (const n of periods) {
    const start = StudentDay.toMin(own[n].start);
    if (!isFinite(start)) return fail(400, 'The time of period ' + n + ' is not set, so it cannot be marked.');
    if (start <= p.nowMin) return fail(400, 'Period ' + n + ' has already started.');
  }
  for (const n of periods) {
    if (covered.has(n)) return fail(409, 'Period ' + n + ' is already covered by a leave or on-duty request.');
  }

  const alreadyMarked = periods.filter(n => existing.has(n));
  const toAdd = periods.filter(n => !existing.has(n));
  return { ok: true, periods, toAdd, alreadyMarked, reason, changed: toAdd.length > 0 };
}

/**
 * Undo (remove) self-absent periods.
 * @param {object} p
 * @param {number} p.nowMin
 * @param {Set<number>} p.recordPeriods   periods held by the record
 * @param {Array} [p.requested]           periods to remove; empty = the whole record
 * @param {Object<number,{start:string}>} p.ownPeriods
 */
function checkUndo(p) {
  const held = Array.from(p.recordPeriods || []).sort((a, b) => a - b);
  let periods;
  if (p.requested == null || (Array.isArray(p.requested) && p.requested.length === 0)) {
    periods = held;
  } else {
    periods = cleanPeriods(p.requested);
    if (periods === null) return fail(400, 'Invalid periods.');
  }
  if (periods.length === 0) return fail(400, 'Nothing to undo.');
  const own = p.ownPeriods || {};
  for (const n of periods) {
    if (!(p.recordPeriods && p.recordPeriods.has(n))) return fail(400, 'Period ' + n + ' is not marked as self-absent.');
  }
  for (const n of periods) {
    const start = own[n] ? StudentDay.toMin(own[n].start) : NaN;
    // Unknown time: refuse, the same way "mark" refuses. An absence that cannot be placed in time is not undoable.
    if (!isFinite(start) || start <= p.nowMin) return fail(400, 'Period ' + n + ' has already started, so it can no longer be undone.');
  }
  const remaining = held.filter(n => !periods.includes(n));
  return { ok: true, periods, remaining, deleteRecord: remaining.length === 0 };
}

/**
 * Which periods of a day an approved/pending Leave or OD request covers.
 * @param {Array<{coverage:string, periods?:number[]}>} requests  coverage: full_day | fn | an | periods | none
 * @param {number[]} dayPeriods   class periods of the day, ascending (e.g. [1..9])
 * @param {number} fnPeriods      how many periods are "forenoon" (settings.academic.fnPeriods)
 */
function coveredPeriods(requests, dayPeriods, fnPeriods) {
  const out = new Set();
  const all = (dayPeriods || []).slice().sort((a, b) => a - b);
  const fn = all.slice(0, Math.max(0, Number(fnPeriods) || 0));
  const an = all.slice(fn.length);
  for (const r of requests || []) {
    switch (r.coverage) {
      case 'full_day': all.forEach(n => out.add(n)); break;
      case 'fn': fn.forEach(n => out.add(n)); break;
      case 'an': an.forEach(n => out.add(n)); break;
      case 'periods': (r.periods || []).forEach(n => out.add(Number(n))); break;
      default: break; // 'none' (log-only OD) covers nothing
    }
  }
  return out;
}

module.exports = { REASONS, checkCreate, checkUndo, coveredPeriods, cleanPeriods };
