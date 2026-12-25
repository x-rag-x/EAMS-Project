'use strict';

const M = require('../models');
const { getSetting } = require('./settingsCache');

/** Does this leave cover the period? `fn` = how many periods are the forenoon. */
function covers(leave, period, fn) {
  const part = leave.coverage && leave.coverage !== 'full_day' ? leave.coverage
    : ({ FN: 'fn', AN: 'an', 'Custom Hours': 'periods' })[leave.slot] || 'full_day';
  if (part === 'fn') return period <= fn;
  if (part === 'an') return period > fn;
  if (part === 'periods' && (leave.periods || []).length) return leave.periods.map(Number).includes(Number(period));
  return true;
}

/** Approved staff leave on one day: returns away(trackId, period) -> the leave, or undefined. */
async function staffAwayOn(date) {
  const [leaves, academic] = await Promise.all([
    M.TeacherLeaveRequest.find({ status: { $in: ['approved', 'Approved'] }, $or: [{ dates: date }, { fromDate: { $lte: date }, toDate: { $gte: date } }] })
      .select('teacherTrackId teacherName coverage slot periods substitutions').lean(),
    getSetting('academic')
  ]);
  const fn = Number(academic && academic.fnPeriods) || 4;
  return (trackId, period) => (trackId ? leaves.find(l => l.teacherTrackId === trackId && covers(l, Number(period), fn)) : undefined);
}

module.exports = { staffAwayOn, covers };
