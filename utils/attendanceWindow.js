'use strict';

/**
 * utils/attendanceWindow.js
 * Attendance opens when the period starts. The page greys the button out until then; this is the server-side
 * half of the same rule, so a hand-made request cannot record a class that has not begun.
 */

const { getTimingSets, timingForClass, getProductionSections } = require('./teacherSchedule');
const { nowParts } = require('./institutionTime');
const { toMin, fmt12 } = require('../public/js/shared/taLogic.shared');

function startOfPeriod(timingSet, periodNumber) {
  const hit = ((timingSet && timingSet.periods) || []).find(p => !p.isBreak && Number(p.periodNumber || p.number) === periodNumber);
  return hit && hit.start ? hit.start : '';
}

/**
 * The first period of the list that has not begun yet, or null when attendance may be saved.
 *
 * Period times come from the class's own timing set: ClassSession.start is stamped from the college default, which
 * differs between years. When a slot of the class names another set, the earlier start wins, so a teacher is never
 * held back by a timing mismatch. With no known start time the save is allowed.
 *
 * A double, a lab or back-to-back periods are marked once (Rule ATT-3): once the first has begun, the periods that
 * follow it without a gap are open too.
 *
 * @param {object} p
 * @param {object} p.cls            class document
 * @param {string} p.date           YYYY-MM-DD
 * @param {number[]} p.periodNumbers
 * @returns {Promise<{periodNumber:number, opensAt:string, opensAtLabel:string}|null>}
 */
async function findPeriodNotStarted({ cls, date, periodNumbers }) {
  const now = await nowParts();
  if (date !== now.dateStr) return null; // past dates have the backdate limit, future dates are refused elsewhere

  const nums = [...new Set((periodNumbers || []).map(Number).filter(n => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  if (!nums.length) return null;

  const [sets, sections] = await Promise.all([getTimingSets(), getProductionSections()]);
  const section = (sections || []).find(s => String(s.classId) === String(cls && cls._id)) || null;
  const codes = new Set(Object.values((section && section.slots) || {}).map(s => s && s.timingSetCode).filter(Boolean));
  const candidates = [timingForClass(cls, sets, section), ...(sets || []).filter(s => codes.has(s.code))];
  const nowMin = toMin(now.hhmm);

  let previousOpen = null;
  for (const n of nums) {
    const starts = candidates.map(set => startOfPeriod(set, n)).filter(Boolean).sort((a, b) => toMin(a) - toMin(b));
    const begun = !starts.length || nowMin >= toMin(starts[0]);
    if (!begun && previousOpen !== n - 1) return { periodNumber: n, opensAt: starts[0], opensAtLabel: fmt12(starts[0]) };
    previousOpen = n;
  }
  return null;
}

module.exports = { findPeriodNotStarted };
