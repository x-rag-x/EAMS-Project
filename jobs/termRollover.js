'use strict';

/**
 * Starts booked semester switches when their maintenance window is open, goes on with one that a restart interrupted,
 * reports a window that passed without its switch, and publishes late timetables. Once a day it sends the reminders.
 */
const M = require('../models');
const { todayIST, nowParts } = require('../utils/institutionTime');
const { toRoman } = require('../utils/semester');
const { run: runSwitch, block } = require('../services/terms/rollover');
const { publishLate } = require('../services/terms/late');
const { isHeld } = require('../services/terms/lock');
const { LATE_START_MS } = require('../services/terms/holds');
const { addDays } = require('../services/terms/dates');
const { readinessOf } = require('../services/terms/readiness');
const { tellAdmins, tellHods } = require('../services/terms/notices');
const jobTimer = require('../utils/jobTimer');

const REMIND_FROM = '08:00';
const BOOKED_DAYS = [2, 7];
const PLANNED_DAYS = [7, 14];

let busy = false;
let remindedOn = '';

/** Why this booking can no longer start by itself, or ''. */
function missed(win, now) {
  if (!win) return 'Its maintenance window is gone.';
  if (win.status === 'cancelled') return 'Its maintenance window was cancelled.';
  const over = now.getTime() >= new Date(win.endTime).getTime() + LATE_START_MS;
  return over || (win.status === 'completed') ? 'The maintenance window passed without the switch.' : '';
}

async function startDue(now) {
  // A server that stopped leaves its switch at `running`: the lock says whether somebody is at work on it
  if (!await isHeld()) for (const r of await M.TermRollover.find({ status: 'running' }).sort({ createdAt: 1 }).lean()) await runSwitch(r.trackId);
  for (const r of await M.TermRollover.find({ status: 'scheduled' }).sort({ semester: -1 })) {
    const win = await M.SystemMaintenanceWindow.findOne({ trackId: r.windowTrackId }).lean();
    const why = missed(win, now);
    if (why) await block(r, null, why);
    else if (win.status === 'active') await runSwitch(r.trackId);
  }
}

const daysTo = (day, today) => Math.round((Date.parse(day) - Date.parse(today)) / 86400000);
const written = day => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
/** The reminder that is due now: 7 days before, then 2 days before. Later ones when the server was off that day. */
const dueOf = (days, left) => (left < 0 ? null : days.find(d => left <= d) ?? null);

async function remind(today) {
  const horizon = { $gte: today, $lte: addDays(today, Math.max(...PLANNED_DAYS)) };
  for (const r of await M.TermRollover.find({ status: 'scheduled', effectiveDate: horizon }).lean()) {
    const due = dueOf(BOOKED_DAYS, daysTo(r.effectiveDate, today));
    const term = due && await M.Term.findOne({ trackId: r.toTermId }).lean();
    if (!term) continue;
    const { classes } = (await readinessOf([{ term }])).get(term.batch);
    const open = classes.filter(c => c.problems.length);
    const title = `Batch ${r.batch} moves to Sem ${toRoman(r.semester)} on ${written(r.effectiveDate)}.`;
    const key = `term-remind:${r.trackId}:${r.effectiveDate}:${due}`;
    await tellAdmins(`${title} ${open.length ? `${open.length} of ${classes.length} classes are not ready: ${open.map(c => c.name).join(', ')}.` : 'All classes are ready.'}`, key);
    for (const deptId of new Set(open.map(c => c.deptId))) {
      await tellHods([deptId], `${title} Still missing: ${open.filter(c => c.deptId === deptId).map(c => `${c.name} (${c.problems.map(p => p.message).join('; ')})`).join(', ')}`.slice(0, 1900), key);
    }
  }
  for (const term of await M.Term.find({ status: 'planned', startDate: horizon }).lean()) {
    const due = dueOf(PLANNED_DAYS, daysTo(term.startDate, today));
    if (due) await tellAdmins(`Sem ${toRoman(term.semester)} of batch ${term.batch} is planned for ${written(term.startDate)}, but no switch is booked. Without one the batch stays in its semester.`, `term-unbooked:${term.trackId}:${term.startDate}:${due}`);
  }
}

async function run(now = new Date()) {
  if (busy) return;
  busy = true;
  try {
    await startDue(now);
    await publishLate(now.getTime());
    const { hhmm } = await nowParts(now);
    const today = todayIST(now);
    if (hhmm >= REMIND_FROM && remindedOn !== today) {
      await remind(today);
      remindedOn = today;
    }
  } finally {
    busy = false;
  }
}

const failed = err => console.warn('[semester switch] failed, tries again', err.name, err.name === 'Error' ? err.message : '');
module.exports = { ...jobTimer(() => run().catch(failed), 20 * 1000, { needsDb: true, runAtStart: true }), run, remind };
