'use strict';

/**
 * Weekly early warning: students whose attendance is falling and is less than 5 points above the minimum, or under it.
 * The class advisors get one list for the class, and each listed student gets a notice of their own.
 * The percentages are the ones every page shows (services/students/standing.js). They start again with each semester, so
 * a new one sends nothing in its first two weeks: there is no earlier percentage to compare with.
 */
const M = require('../models');
const { sendNotice, alreadySent } = require('./notify/legacy');
const audience = require('./notify/audience');
const { activeTerm } = require('./terms/termOf');
const { standingsOf, countedDays } = require('./students/standing');

const MARGIN = 5;       // points above the minimum
const DAYS = 14;        // "in the last 2 weeks"
const NAMES = 15;       // names in one notice; the rest are counted
const daysBefore = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);

/** Percentages on `today` (yesterday is the last day counted) and two weeks before, for one class. */
async function fallingInClass(cls, { today }) {
  const students = await M.Student.find({ classId: cls._id }).select('registerNo fullName').lean();
  const then = daysBefore(today, DAYS);
  const term = await activeTerm(cls);
  if (term && then < term.startDate) return [];
  const [now, before] = await Promise.all([standingsOf(students, { today }), standingsOf(students, { today: then })]);
  const out = [];
  for (const s of students) {
    const n = now.get(String(s._id)), b = before.get(String(s._id));
    if (!b.held || n.held === b.held) continue; // nothing to compare with
    if (n.pct < b.pct && n.pct < n.minimum + MARGIN) out.push({ id: s._id, name: s.fullName, registerNo: s.registerNo || '', now: n.pct, before: b.pct, minimum: n.minimum });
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
  const days = await countedDays({ today: monday });
  if (!days || (days.perTerm ? monday <= days.from : monday <= days.year.start || monday > days.year.end)) return { classes: 0, students: 0 };
  const told = { classes: 0, students: 0 };
  const classes = await M.Class.find({ status: { $ne: 'archived' } }).select('name trackId batch').lean();
  for (const cls of classes) {
    const key = `att-week:${monday}:${cls._id}`;
    if (await alreadySent(key)) continue;
    const list = await fallingInClass(cls, { today: monday });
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
