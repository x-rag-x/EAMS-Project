'use strict';

/**
 * Weekly early warning: students whose attendance is falling and is less than 5 points above the minimum, or under it.
 * The class advisors get one list for the class, and each listed student gets a notice of their own.
 * Same year, minimum and rules as the student's Attendance page, plus corrections, which the Shortage screen counts too.
 */
const M = require('../models');
const { sendNotice, alreadySent } = require('./notify/legacy');
const audience = require('./notify/audience');
const { getAcademicConfig, academicWindow } = require('./studentPortal/studentData');

const MARGIN = 5;       // points above the minimum
const DAYS = 14;        // "in the last 2 weeks"
const NAMES = 15;       // names in one notice; the rest are counted
const one = n => Math.round(n * 10) / 10;
const daysBefore = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);

/** Percentages on `today` (yesterday is the last day counted) and two weeks before, for one class. */
async function fallingInClass(cls, { today, win }) {
  const cut = daysBefore(today, DAYS);
  const students = await M.Student.find({ classId: cls._id }).select('trackId registerNo fullName regulation').lean();
  if (!students.length) return [];
  const status = { $eq: ['$periods.records.status', 'P'] };
  const sums = await M.ClassAttendance.aggregate([
    { $match: { classId: { $in: [String(cls._id), cls.trackId, cls.name].filter(Boolean) },
      date: { $gte: new Date(`${daysBefore(win.start, 1)}T00:00:00Z`), $lte: new Date(`${today}T23:59:59Z`) } } },
    { $set: { day: { $dateToString: { date: '$date', format: '%Y-%m-%d', timezone: 'Asia/Kolkata' } } } },
    { $match: { day: { $gte: win.start, $lt: today } } },
    { $project: { day: 1, 'periods.periodNumbers': 1, 'periods.records.studentTrackId': 1, 'periods.records.status': 1 } },
    { $unwind: '$periods' },
    { $set: { n: { $max: [1, { $size: { $ifNull: ['$periods.periodNumbers', []] } }] }, before: { $lt: ['$day', cut] } } },
    { $unwind: '$periods.records' },
    { $group: {
      _id: '$periods.records.studentTrackId',
      held: { $sum: '$n' }, present: { $sum: { $cond: [status, '$n', 0] } },
      heldBefore: { $sum: { $cond: ['$before', '$n', 0] } }, presentBefore: { $sum: { $cond: [{ $and: ['$before', status] }, '$n', 0] } }
    } }
  ]);
  if (!sums.length) return [];
  const byRef = new Map(sums.map(s => [s._id, s]));
  const corrections = new Map((await M.AttendanceAdjustment.aggregate([
    { $match: { studentTrackId: { $in: students.map(s => s.trackId).filter(Boolean) } } },
    { $group: { _id: '$studentTrackId', delta: { $sum: '$deltaPct' } } }
  ])).map(c => [c._id, c.delta]));

  const out = [];
  for (const s of students) {
    // A record names the student by track id, register number or id
    const mine = [s.trackId, s.registerNo, String(s._id)].filter(Boolean).map(ref => byRef.get(ref)).filter(Boolean);
    const add = key => mine.reduce((n, row) => n + row[key], 0);
    if (!add('heldBefore') || add('held') === add('heldBefore')) continue; // nothing to compare with
    const pct = (present, held) => one(Math.min(100, Math.max(0, present / held * 100 + (corrections.get(s.trackId) || 0))));
    const now = pct(add('present'), add('held')), before = pct(add('presentBefore'), add('heldBefore'));
    const { minAttendance: minimum } = await getAcademicConfig(s);
    if (now < before && now < minimum + MARGIN) out.push({ id: s._id, name: s.fullName, registerNo: s.registerNo || '', now, before, minimum });
  }
  return out.sort((a, b) => a.now - b.now);
}

function advisorText(cls, list) {
  const names = list.slice(0, NAMES).map(s => `${s.name} ${s.now}%${s.now < s.minimum ? ' (below the minimum)' : ''}`).join(', ');
  const rest = list.length > NAMES ? ` and ${list.length - NAMES} more` : '';
  return `${cls.name}: ${list.length === 1 ? '1 student is' : `${list.length} students are`} near or under the minimum attendance and fell in the last 2 weeks: ${names}${rest}.`;
}
function studentText(s) {
  const where = s.now < s.minimum ? `This is below the minimum of ${s.minimum}%.` : `The minimum is ${s.minimum}%.`;
  return `Your attendance fell from ${s.before}% to ${s.now}% in the last 2 weeks. ${where} Talk to your class advisor if you need help.`;
}

/** Sends the notices of the week that starts on `monday`. Safe to call again: nobody is told twice in one week. */
async function warnWeek(monday) {
  const win = academicWindow(await getAcademicConfig(null));
  if (!win || monday <= win.start || monday > win.end) return { classes: 0, students: 0 };
  const told = { classes: 0, students: 0 };
  const classes = await M.Class.find({ status: { $ne: 'archived' } }).select('name trackId').lean();
  for (const cls of classes) {
    const key = `att-week:${monday}:${cls._id}`;
    if (await alreadySent(key)) continue;
    const list = await fallingInClass(cls, { today: monday, win });
    if (!list.length) continue;
    // Students first: the advisor's notice marks the class as done, so a stop in between is finished on the next run
    for (const s of list) {
      const sent = await sendNotice('att.falling', { from: 'Muster', fromRole: 'system', toStudentId: s.id, message: studentText(s), dedupeKey: `att-week:${monday}:${s.id}` },
        { reason: 'falling_attendance', once: true });
      told.students += sent.recipients;
    }
    const sent = await sendNotice('att.falling_class', { from: 'Muster', fromRole: 'system', message: advisorText(cls, list), dedupeKey: key },
      { to: [audience.classAdvisor(cls._id)], once: true });
    told.classes += sent.recipients ? 1 : 0;
  }
  return told;
}

module.exports = { warnWeek, fallingInClass };
