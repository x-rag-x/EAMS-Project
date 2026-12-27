'use strict';

const M = require('../models');
const { getSetting } = require('./settingsCache');

/** How many periods of the day are the forenoon (Settings, Academic Config): FN is 1 to this number, AN is the rest. */
async function forenoonPeriods() {
  const academic = await getSetting('academic');
  return Number(academic && academic.fnPeriods) || 4;
}

/** Does this leave cover the period? `fn` = how many periods are the forenoon. */
function covers(leave, period, fn) {
  const part = leave.coverage && leave.coverage !== 'full_day' ? leave.coverage
    : ({ FN: 'fn', AN: 'an', 'Custom Hours': 'periods', 'Custom Periods': 'periods' })[leave.slot] || 'full_day';
  if (part === 'fn') return period <= fn;
  if (part === 'an') return period > fn;
  if (part === 'periods' && (leave.periods || []).length) return leave.periods.map(Number).includes(Number(period));
  return true;
}

/** Approved staff leave on one day: returns away(trackId, period) -> the leave, or undefined. */
async function staffAwayOn(date) {
  const [leaves, fn] = await Promise.all([
    M.TeacherLeaveRequest.find({ status: { $in: ['approved', 'Approved'] }, $or: [{ dates: date }, { fromDate: { $lte: date }, toDate: { $gte: date } }] })
      .select('teacherTrackId teacherName coverage slot periods substitutions').lean(),
    forenoonPeriods()
  ]);
  return (trackId, period) => (trackId ? leaves.find(l => l.teacherTrackId === trackId && covers(l, Number(period), fn)) : undefined);
}

module.exports = { staffAwayOn, covers, forenoonPeriods };
