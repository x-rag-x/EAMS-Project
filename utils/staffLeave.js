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

/** Approved staff leave and event duty on one day: returns away(trackId, period) -> record, or undefined. */
async function staffAwayOn(date) {
  const [leaves, fn, eventSlots] = await Promise.all([
    M.TeacherLeaveRequest.find({ status: { $in: ['approved', 'Approved'] }, $or: [{ dates: date }, { fromDate: { $lte: date }, toDate: { $gte: date } }] })
      .select('teacherTrackId teacherName coverage slot periods substitutions').lean(),
    forenoonPeriods(),
    M.CampusEventSlot ? M.CampusEventSlot.find({ status: 'applied', date }).select('teacher substitute periods eventTrackId').lean().catch(() => []) : Promise.resolve([])
  ]);
  const eventDuties = [];
  for (const s of (eventSlots || [])) {
    if (s.teacher?.trackId) {
      eventDuties.push({
        teacherTrackId: s.teacher.trackId,
        teacherName: s.teacher.name || '',
        coverage: 'periods',
        periods: s.periods || [],
        isEventDuty: true,
        eventTrackId: s.eventTrackId
      });
    }
  }
  return (trackId, period) => {
    if (!trackId) return undefined;
    const p = Number(period);
    return leaves.find(l => l.teacherTrackId === trackId && covers(l, p, fn))
      || eventDuties.find(e => e.teacherTrackId === trackId && covers(e, p, fn));
  };
}

module.exports = { staffAwayOn, covers, forenoonPeriods };
