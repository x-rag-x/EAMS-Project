'use strict';
/**
 * services/studentPortal/attendanceSummary.js
 * One per-day attendance summary for a student for the current academic year.
 * The streaks and the month-by-month cards come from the `days` array. The percentage and its periods come from
 * services/students/standing.js, which the HOD and Admin pages use too.
 *
 * buildSummary() is pure (no database). loadSummary() gathers the data and calls it.
 *
 * Counting rules
 *   - Totals count up to YESTERDAY. Today is "in progress" and is shown on the graph but not counted.
 *   - A day is a class day when attendance was recorded for the student's class on it
 *     (held periods > 0). Weekends, holidays, semester breaks and unrecorded days are "no class".
 *   - held = periods taken that day (a 3-period lab is 3), present = periods the student was marked P.
 *     OD days are written as P by utils/reconcileAttendance, so they count as present.
 *     Approved-leave days are written as AB (reason 'leave'), so they count as held, not present.
 */

const { judge } = require('../students/standing');

const DAY_MS = 86400000;

function parseYmd(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}
function ymd(ms) { return new Date(ms).toISOString().slice(0, 10); }
function dowOf(ms) { return new Date(ms).getUTCDay(); } // 0 = Sunday
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function prettyDate(ms) {
  const d = new Date(ms);
  return DOW[d.getUTCDay()] + ', ' + d.getUTCDate() + ' ' + MON[d.getUTCMonth()] + ' ' + d.getUTCFullYear();
}

/** Weekdays (0=Sun..6=Sat) that can hold classes, from settings.academic.workingDays (6 = Mon-Sat, 5 = Mon-Fri). */
function workingWeekdays(workingDays) {
  const n = Number(workingDays);
  if (n >= 7) return new Set([0, 1, 2, 3, 4, 5, 6]);
  if (n === 5) return new Set([1, 2, 3, 4, 5]);
  return new Set([1, 2, 3, 4, 5, 6]);
}

/** Green level 1-4 from the share of the day's periods attended. */
function levelFor(present, held) {
  if (!held || present <= 0) return 0;
  const r = present / held;
  if (r >= 1) return 4;
  if (r > 0.5) return 3;
  if (r > 0.25) return 2;
  return 1;
}

/** Eligible when present/total >= min%, compared without rounding. */
function isEligible(present, total, min) {
  if (!total) return true;
  return present * 100 >= min * total;
}

/** Periods the student can still miss and stay at the minimum. */
function safeToMiss(present, total, min) {
  if (!min || min <= 0) return 0;
  return Math.max(0, Math.floor(present * 100 / min - total + 1e-9));
}

/** Periods the student must attend (in a row) to climb back to the minimum. null when impossible (min 100%). */
function classesNeeded(present, total, min) {
  if (isEligible(present, total, min)) return 0;
  if (min >= 100) return null;
  return Math.max(0, Math.ceil((min * total / 100 - present) / (1 - min / 100) - 1e-9));
}

/** What a standing leaves room for: periods to miss, or to attend in a row. A correction moves the line to reach. */
function marginOf(st) {
  const line = Math.min(100, Math.max(1, st.minimum - st.correction));
  return st.below ? { canMiss: 0, need: classesNeeded(st.present, st.held, line) } : { canMiss: safeToMiss(st.present, st.held, line), need: 0 };
}

/**
 * @param {object} input
 * @param {{label:string,start:string,end:string}} input.academicYear  start/end 'YYYY-MM-DD'
 * @param {string} input.today                'YYYY-MM-DD' (institution timezone, server clock)
 * @param {number} input.minAttendance        percent
 * @param {number} input.periodsPerDay        used only to express periods as days
 * @param {number} input.workingDays          settings.academic.workingDays
 * @param {Array<{start:string,end:string}>} [input.terms]  semester date ranges of the student's year
 * @param {Object<string,string>} [input.holidays]          'YYYY-MM-DD' -> holiday name
 * @param {Object<string,{held:number,present:number}>} input.attendance  per date, from ClassAttendance
 * @param {Object<string,{requestId:string,title?:string}>} [input.od]      approved OD per date
 * @param {Object<string,{requestId:string}>} [input.leave]                 approved leave per date
 * @param {object} [input.standing]  the student's standing; without it the days alone decide (no corrections)
 */
function buildSummary(input) {
  const ay = input.academicYear;
  const start = parseYmd(ay.start), end = parseYmd(ay.end), today = parseYmd(input.today);
  const min = Number(input.minAttendance) || 0;
  const perDay = Math.max(1, Number(input.periodsPerDay) || 1);
  const work = workingWeekdays(input.workingDays);
  const terms = (input.terms || []).map(t => ({ s: parseYmd(t.start), e: parseYmd(t.end) })).filter(t => t.s != null && t.e != null);
  const holidays = input.holidays || {};
  const att = input.attendance || {};
  const od = input.od || {};
  const leave = input.leave || {};

  const days = [];
  const monthMap = new Map();
  let total = 0, present = 0, classDays = 0, absentDays = 0, odDays = 0, leaveDays = 0;
  let cur = 0, best = 0;

  const last = Math.min(today, end);
  for (let ms = start; ms <= last; ms += DAY_MS) {
    const d = ymd(ms);
    const isToday = ms === today;
    const a = att[d] || { held: 0, present: 0 };
    const held = a.held || 0, pres = Math.min(a.present || 0, held);
    const odReq = od[d], lvReq = leave[d];
    let kind, level = 0, text, ref = null;

    if (odReq) {
      kind = 'od'; ref = { type: 'od', requestId: odReq.requestId };
      text = 'On-duty, counted present · ' + odReq.requestId + (odReq.title ? ' · ' + odReq.title : '');
    } else if (lvReq) {
      kind = 'leave'; ref = { type: 'leave', requestId: lvReq.requestId };
      text = 'Approved leave · ' + lvReq.requestId;
    } else if (held > 0) {
      if (pres === 0) { kind = 'absent'; text = 'Absent · 0 of ' + held + ' periods'; }
      else { kind = 'present'; level = levelFor(pres, held); text = (pres === held ? 'Present' : 'Partly present') + ' · ' + pres + ' of ' + held + ' periods'; }
    } else {
      kind = 'none';
      if (!work.has(dowOf(ms))) text = 'Weekend · no classes';
      else if (holidays[d]) text = holidays[d] + ' · holiday';
      else if (terms.length && !terms.some(t => ms >= t.s && ms <= t.e)) text = 'No classes · semester break';
      else text = 'No attendance recorded';
    }
    if (isToday) text = 'Today · in progress' + (held > 0 ? ' · ' + pres + ' of ' + held + ' periods so far' : (kind === 'none' ? ' · ' + text : ''));

    days.push({ d, k: kind, level, held, present: pres, today: isToday, text, label: prettyDate(ms), ref });

    if (!isToday) {
      const ym = d.slice(0, 7);
      if (!monthMap.has(ym)) monthMap.set(ym, { ym, name: MON[Number(d.slice(5, 7)) - 1], total: 0, present: 0, classDays: 0 });
      const mo = monthMap.get(ym);
      if (held > 0) {
        total += held; present += pres; classDays++;
        mo.total += held; mo.present += pres; mo.classDays++;
        if (pres === 0 && !odReq && !lvReq) absentDays++;
        if (pres === held) { cur++; if (cur > best) best = cur; } else { cur = 0; }
      }
      if (odReq) odDays++;
      if (lvReq) leaveDays++;
    }
  }
  // the current month has started even if only today is in it
  if (last === today) {
    const ym = input.today.slice(0, 7);
    if (!monthMap.has(ym)) monthMap.set(ym, { ym, name: MON[Number(input.today.slice(5, 7)) - 1], total: 0, present: 0, classDays: 0 });
  }

  const st = input.standing || judge({ held: total, present, minimum: min });
  const { canMiss, need } = marginOf(st);

  const months = Array.from(monthMap.values()).sort((x, y) => x.ym.localeCompare(y.ym)).map(mo => ({
    ym: mo.ym, name: mo.name, total: mo.total, present: mo.present, classDays: mo.classDays,
    pct: mo.total > 0 ? Math.round(mo.present / mo.total * 100) : null,
    low: mo.total > 0 ? isEligible(mo.present, mo.total, min) === false : false
  }));

  return {
    academicYear: ay,
    today: input.today,
    config: { minAttendance: min, periodsPerDay: perDay },
    days,
    months,
    streaks: { current: cur, best },
    kpis: { odDays, leaveDays },
    tiles: {
      pct: st.pct,
      correction: st.correction,
      eligible: st.held > 0 ? !st.below : null,
      present: st.present, total: st.held,
      classDays,
      absent: st.held - st.present,
      absentDays,
      canMiss, canMissDays: Math.floor(canMiss / perDay),
      need, needDays: need == null ? null : Math.ceil(need / perDay)
    }
  };
}

module.exports = { buildSummary, levelFor, isEligible, safeToMiss, classesNeeded, marginOf, workingWeekdays, parseYmd, ymd };
