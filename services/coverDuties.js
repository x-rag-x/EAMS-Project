'use strict';

/**
 * How many classes each teacher has covered, or promised to cover, this semester. Fair cover puts the lowest first.
 * A swap is not a cover duty: both teachers give one class and take one.
 */
const M = require('../models');
const { todayIST } = require('../utils/institutionTime');
const { getAcademicConfig, academicWindow } = require('./studentPortal/studentData');
const { normalizeYearRange } = require('../utils/yearFormat');

const UNDECIDED = ['pending_hod', 'pending_principal', 'Pending'];

/** First day of the semester that `date` falls in. Batches start on different days, so the earliest running one counts. */
async function semesterStart(date) {
  const first = await M.Term.findOne({ status: 'active', startDate: { $lte: date } }).sort({ startDate: 1 }).select('startDate').lean();
  if (first) return first.startDate;
  const cfg = await getAcademicConfig(null);
  const year = await M.Year.findOne({ academicYear: normalizeYearRange(cfg.label) }).select('semesterDates').lean();
  const terms = ((year && year.semesterDates) || []).filter(t => t.startDate).map(t => ({ from: todayIST(t.startDate), to: t.endDate ? todayIST(t.endDate) : '9999' }));
  const running = terms.filter(t => t.from <= date && date <= t.to).map(t => t.from).sort();
  const begun = terms.filter(t => t.from <= date).map(t => t.from).sort();
  const win = academicWindow(cfg);
  return running[0] || begun[begun.length - 1] || (win && win.start <= date ? win.start : `${Number(date.slice(0, 4)) - 1}${date.slice(4)}`);
}

/** Map: teacher track id -> duties since the semester began, coming ones included. */
async function coverCounts(date = todayIST()) {
  const from = await semesterStart(date);
  const [taken, promised] = await Promise.all([
    M.Override.aggregate([
      { $match: { type: 'substitute', status: 'confirmed', 'source.type': { $ne: 'SWAP' }, date: { $gte: new Date(`${from}T00:00:00Z`) } } },
      { $group: { _id: { $cond: [{ $gt: ['$substituteTeacher.trackId', ''] }, '$substituteTeacher.trackId', '$newSlot.teacherTrackId'] }, n: { $sum: 1 } } }
    ]),
    // Said yes, but the leave is not decided yet: there is no override until then
    M.TeacherLeaveRequest.aggregate([
      { $match: { status: { $in: UNDECIDED }, substitutions: { $elemMatch: { status: 'accepted', date: { $gte: from } } } } },
      { $unwind: '$substitutions' },
      { $match: { 'substitutions.status': 'accepted', 'substitutions.date': { $gte: from } } },
      { $group: { _id: '$substitutions.substituteTeacherTrackId', n: { $sum: 1 } } }
    ])
  ]);
  const out = new Map();
  for (const row of [...taken, ...promised]) if (row._id) out.set(row._id, (out.get(row._id) || 0) + row.n);
  return out;
}

const coverText = n => (n ? `${n} ${n === 1 ? 'cover' : 'covers'} this semester` : 'no covers this semester');

module.exports = { coverCounts, semesterStart, coverText, UNDECIDED };
