'use strict';

/** Books the switch of a batch to its next semester, moves the booking, cancels, forces, resumes and undoes it. */
const M = require('../../models');
const { normalizeYearRange } = require('../../utils/yearFormat');
const { toRoman, yearOf, academicYearOf } = require('../../utils/semester');
const { todayIST, nowParts } = require('../../utils/institutionTime');
const systemMaint = require('../systemMaintenance.service');
const { knownDates, checkDates, checkWorkingDay, runningSemesters, addDays } = require('./dates');
const { linkSets } = require('./subjectSets');
const { readinessOf, classesOf } = require('./readiness');
const { moveToDate, nameOf } = require('./pushes');
const { tellHods, tellSudo } = require('./notices');
const { startOver } = require('./rollover');
const { contextOf, closePortal, openPortal, record } = require('./switchContext');
const { hasRegisters } = require('./undo');
const { isClosed } = require('./termOf');

const LEAD_DAYS = 7; // the same as for a timetable push (rule PUB-8)
const FROM = '18:00';
const UNTIL = '07:15';
const MAX_HOURS = 12;
const USUAL_START = '20:00';
const USUAL_MINUTES = 120;

const refuse = (status, code, message) => Object.assign(new Error(message), { status, code });
const written = day => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const clockTime = date => new Date(date).toLocaleString('en-GB', { day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });
const nameOfUser = user => user.fullName || user.name || user.username || '';

/** The semester this batch goes to, and the one it leaves. */
async function nextOf(batch) {
  const norm = normalizeYearRange(batch);
  const [semesters, active] = await Promise.all([runningSemesters(), M.Term.findOne({ batch: norm, status: 'active' }).lean()]);
  const running = [...(semesters.get(norm) || [])].filter(Boolean);
  if (!running.length) throw refuse(404, 'NO_CLASSES', `No class of batch ${norm} was found.`);
  if (active) {
    if (active.semester === 8) throw refuse(409, 'LAST_SEMESTER', `Batch ${norm} is in its last semester. Archive the batch instead.`);
    return { batch: norm, from: active, semester: active.semester + 1 };
  }
  // A new batch may begin its first semester without one before it. Every other batch needs its history first
  const isNew = running.length === 1 && running[0] === 1 && !await M.ClassAttendance.exists({ classId: { $in: (await classesOf(norm)).map(c => String(c._id)) } });
  if (!isNew) throw refuse(409, 'TERM_MIGRATION', `Batch ${norm} has no running semester on record. The semester migration must run first.`);
  return { batch: norm, from: null, semester: 1 };
}

const isWaived = term => ((term && term.history) || []).some(h => ['switch blocked', 'switch undone'].includes(h.change));

/** The dates of one batch. Throws with the date and the fix. */
async function checkDay({ batch, from, semester }, { startDate, plannedEnd }, term) {
  checkDates({ semester, startDate, plannedEnd, current: from ? from.semester : semester }, await knownDates(batch));
  if (!term || term.startDate !== startDate) await checkWorkingDay(startDate, semester);
  const first = addDays(todayIST(), LEAD_DAYS);
  if (startDate < first && !isWaived(term)) throw refuse(400, 'TERM_DATE', `${written(startDate)} is less than ${LEAD_DAYS} days away. Choose ${written(first)} or later.`);
}

/** The window opens in the night before the first day, or in any night when that day has passed already. */
async function checkWindow({ windowStart, minutes }, startDate) {
  const start = new Date(windowStart);
  if (Number.isNaN(start.getTime()) || start.getTime() < Date.now() - 60 * 1000) throw refuse(400, 'WINDOW_TIME', 'The maintenance window must start later than now.');
  if (minutes < 30 || minutes > MAX_HOURS * 60) throw refuse(400, 'WINDOW_TIME', `The maintenance window takes 30 minutes to ${MAX_HOURS} hours.`);
  const { dateStr, hhmm } = await nowParts(start);
  const night = hhmm >= FROM || hhmm <= UNTIL;
  const before = addDays(startDate, -1);
  const right = startDate <= todayIST() ? night : (dateStr === before && hhmm >= FROM) || (dateStr === startDate && hhmm <= UNTIL);
  if (!right) {
    throw refuse(400, 'WINDOW_TIME', startDate <= todayIST() ? 'Start the maintenance window between 6:00 PM and 7:15 AM.'
      : `Start the maintenance window between 6:00 PM on ${written(before)} and 7:15 AM on ${written(startDate)}.`);
  }
  return { startTime: start, endTime: new Date(start.getTime() + minutes * 60 * 1000), durationMinutes: minutes };
}

const waitingIn = (windowTrackId, exceptId) => M.TermRollover.exists({ windowTrackId, status: 'scheduled', ...(exceptId ? { _id: { $ne: exceptId } } : {}) });

/** The window of another switch at the same time, or a new one. */
async function windowFor(times, user, req) {
  const other = await M.SystemMaintenanceWindow.findOne({ status: 'scheduled', sudoOnly: true, startTime: times.startTime }).lean();
  if (other && await waitingIn(other.trackId)) return other.trackId;
  const made = await systemMaint.scheduleWindow({ ...times, durationPreset: 'custom', sudoOnly: true, message: 'The next semester is being set up. The portal opens again when this is done.', actor: user, req });
  if (!made.ok) throw refuse(made.status, 'WINDOW_TAKEN', made.error);
  return made.window.trackId;
}

/** Cancels the window of a switch when no other batch waits in it. */
async function freeWindow(rollover, user, req) {
  if (rollover.windowTrackId && !await waitingIn(rollover.windowTrackId, rollover._id)) await systemMaint.cancelScheduledWindow(rollover.windowTrackId, { actor: user, req });
}

/** What the last step of the form shows: each batch with its classes and what is still missing. Changes nothing. */
async function preview({ batches, startDate, plannedEnd = '' }) {
  const items = [];
  for (const batch of [...new Set(batches.map(normalizeYearRange))]) {
    const next = await nextOf(batch);
    const term = await M.Term.findOne({ batch: next.batch, semester: next.semester }).lean();
    if (await M.TermRollover.exists({ batch: next.batch, open: true })) throw refuse(409, 'ALREADY_BOOKED', `The switch of batch ${next.batch} is booked already.`);
    await checkDay(next, { startDate, plannedEnd }, term);
    items.push({ ...next, term, asTerm: { trackId: '', history: [], ...(term || {}), batch: next.batch, semester: next.semester, startDate } });
  }
  const ready = await readinessOf(items.map(i => ({ term: i.asTerm })));
  const years = new Set((await M.Year.find().select('academicYear').lean()).map(y => normalizeYearRange(y.academicYear)));
  return Promise.all(items.map(async ({ batch, from, semester, term }) => ({
    batch, from: from ? from.semester : null, semester, yearOfStudy: yearOf(semester), academicYear: academicYearOf(batch, semester), yearMissing: !years.has(academicYearOf(batch, semester)), term,
    fromTermId: from ? from.trackId : '', ...ready.get(batch), students: await M.Student.countDocuments({ classId: { $in: ready.get(batch).classes.map(c => c.classId) } })
  })));
}

const history = (user, change, from, to) => ({ at: new Date(), by: nameOfUser(user), change, from: from || '', to });
const hodsOf = async batch => [...new Set((await classesOf(batch)).map(c => String(c.deptId)))];

/** Books one or more batches in one window. Everything is checked before anything is written. */
async function schedule({ batches, startDate, plannedEnd = '', windowStart, minutes }, user, req) {
  const items = await preview({ batches, startDate, plannedEnd });
  const windowTrackId = await windowFor(await checkWindow({ windowStart, minutes }, startDate), user, req);
  const booked = [];
  try {
    for (const item of items) booked.push(await book(item, { startDate, plannedEnd, windowTrackId }, user));
  } catch (err) {
    if (!await waitingIn(windowTrackId)) await systemMaint.cancelScheduledWindow(windowTrackId, { actor: user, req });
    if (err.code === 11000) throw refuse(409, 'ALREADY_BOOKED', 'Someone else has just booked one of these batches. Reload the page.');
    throw err;
  }
  return booked;
}

async function book({ batch, semester, fromTermId }, { startDate, plannedEnd, windowTrackId }, user) {
  const term = await M.Term.findOne({ batch, semester }) || await M.Term.create({ batch, semester, startDate, plannedEnd });
  const before = term.startDate;
  const rollover = await M.TermRollover.create({ batch, fromTermId, toTermId: term.trackId, semester, effectiveDate: startDate, windowTrackId, scheduledBy: { trackId: user.trackId || '', name: nameOfUser(user) } });
  term.history.push(history(user, 'booked', before, startDate));
  await saveTerm(term, { status: 'scheduled', startDate, plannedEnd });
  await linkSets(term);
  await moveToDate(term);
  await record(rollover, 'Semester Switch Booked', `${nameOf(term)} from ${startDate}`);
  await tellHods(await hodsOf(batch), `Batch ${batch} moves to ${nameOf(term)} on ${written(startDate)}. Lock the subjects and approve the timetables before that day.`, `term-booked:${rollover.trackId}`);
  return rollover;
}
async function saveTerm(term, set) {
  Object.assign(term, set);
  return term.save();
}

async function mustFind(trackId) {
  const rollover = await M.TermRollover.findOne({ trackId });
  if (!rollover) throw refuse(404, 'NOT_FOUND', 'This semester switch was not found.');
  return rollover;
}

/** A booking can be changed until its notice goes out, and again once it is blocked. */
async function assertMovable(rollover) {
  if (rollover.status === 'blocked') return;
  if (rollover.status !== 'scheduled') throw refuse(409, 'TOO_LATE', 'This switch is running or done. It cannot be changed any more.');
  const win = await M.SystemMaintenanceWindow.findOne({ trackId: rollover.windowTrackId }).lean();
  if (!win || win.status === 'cancelled') return;
  const notice = new Date(win.startTime).getTime() - systemMaint.normalizePhaseLeads(win).headsUpMinutes * 60 * 1000;
  if (win.status !== 'scheduled' || Date.now() >= notice) throw refuse(409, 'TOO_LATE', 'Everyone has been told about this window already. The switch cannot be changed any more.');
}

/** Another day, another window, or both. A blocked switch is booked again this way. */
async function reschedule(trackId, { startDate, plannedEnd, windowStart, minutes }, user, req) {
  const rollover = await mustFind(trackId);
  await assertMovable(rollover);
  const term = await M.Term.findOne({ trackId: rollover.toTermId });
  const from = rollover.fromTermId ? await M.Term.findOne({ trackId: rollover.fromTermId }).lean() : null;
  const day = startDate || term.startDate;
  const end = plannedEnd === undefined ? term.plannedEnd : plannedEnd;
  await checkDay({ batch: rollover.batch, from, semester: rollover.semester }, { startDate: day, plannedEnd: end }, term);
  const times = await checkWindow({ windowStart, minutes }, day);
  const waiting = rollover.status === 'scheduled';
  if (waiting && !await waitingIn(rollover.windowTrackId, rollover._id) && await M.SystemMaintenanceWindow.exists({ trackId: rollover.windowTrackId, status: 'scheduled' })) {
    const moved = await systemMaint.updateScheduledWindow(rollover.windowTrackId, { ...times, actor: user, req });
    if (!moved.ok) throw refuse(moved.status, 'WINDOW_TAKEN', moved.error);
  } else {
    rollover.windowTrackId = await windowFor(times, user, req);
  }
  const before = term.startDate;
  if (before !== day) term.history.push(history(user, 'dates changed', before, day));
  await saveTerm(term, { status: 'scheduled', startDate: day, plannedEnd: end });
  startOver(rollover);
  Object.assign(rollover, { status: 'scheduled', effectiveDate: day, direction: 'forward' });
  await rollover.save();
  await moveToDate(term);
  await record(rollover, 'Semester Switch Moved', `${nameOf(term)} from ${before} to ${day}, window ${clockTime(times.startTime)}`);
  await tellHods(await hodsOf(rollover.batch), `The change of batch ${rollover.batch} to ${nameOf(term)} is now on ${written(day)}. The portal closes on ${clockTime(times.startTime)}.`, `term-moved:${rollover.trackId}:${Date.now()}`);
  return rollover;
}

/** The window of a booking on another first day: at the same time of day, or 8 PM the evening before for two hours. */
async function windowOn(rollover, term, startDate) {
  const win = await M.SystemMaintenanceWindow.findOne({ trackId: rollover.windowTrackId }).lean();
  const usual = { windowStart: new Date(`${addDays(startDate, -1)}T${USUAL_START}:00+05:30`).toISOString(), minutes: USUAL_MINUTES };
  if (!win || rollover.status !== 'scheduled') return usual;
  const days = Math.round((Date.parse(startDate) - Date.parse(term.startDate)) / 86400000);
  return { windowStart: new Date(new Date(win.startTime).getTime() + days * 86400000).toISOString(), minutes: win.durationMinutes || Math.round((win.endTime - win.startTime) / 60000) };
}

/** What another date does to a semester that has not started. Checks it and changes nothing. */
async function previewMove(term, { startDate, plannedEnd = '' }) {
  const rollover = term.status === 'scheduled' ? await M.TermRollover.findOne({ toTermId: term.trackId, open: true }) : null;
  if (!rollover) {
    checkDates({ semester: term.semester, startDate, plannedEnd, current: Math.max(0, ...[...((await runningSemesters()).get(term.batch) || [])].filter(Boolean)) }, await knownDates(term.batch));
    if (startDate !== term.startDate) await checkWorkingDay(startDate, term.semester);
    return { pushes: 0, window: null };
  }
  await assertMovable(rollover);
  const from = rollover.fromTermId ? await M.Term.findOne({ trackId: rollover.fromTermId }).lean() : null;
  await checkDay({ batch: rollover.batch, from, semester: rollover.semester }, { startDate, plannedEnd }, term);
  const { startTime, endTime } = await checkWindow(await windowOn(rollover, term, startDate), startDate);
  const commits = await M.TimetableCommitClass.find({ termId: term.trackId }).distinct('commitTrackId');
  return { pushes: await M.TimetableCommit.countDocuments({ trackId: { $in: commits }, forNewTerm: true, status: { $in: ['pending_approval', 'approved', 'committed'] } }), window: { startTime, endTime } };
}

/** Another date from the table of semester dates: the window of the switch moves with it. */
async function moveDates(term, { startDate, plannedEnd }, user, req) {
  const rollover = await M.TermRollover.findOne({ toTermId: term.trackId, open: true });
  if (!rollover) throw refuse(409, 'NOT_FOUND', 'The switch of this semester was not found. Reload the page.');
  return reschedule(rollover.trackId, { startDate, plannedEnd, ...await windowOn(rollover, term, startDate) }, user, req);
}

/** The maintenance windows around the night before a day, so that a free time can be chosen. */
async function windowsNear(startDate) {
  const noon = new Date(`${addDays(startDate, -1)}T12:00:00+05:30`);
  const rows = await M.SystemMaintenanceWindow.find({ status: { $in: ['scheduled', 'active'] }, startTime: { $lt: new Date(noon.getTime() + 86400000) }, endTime: { $gt: noon } }).select('startTime endTime sudoOnly').sort({ startTime: 1 }).lean();
  return rows.map(w => ({ startTime: w.startTime, endTime: w.endTime, semesterSwitch: Boolean(w.sudoOnly) }));
}

/** The semester is only planned again. Drafts, subject sets and approved pushes stay. */
async function cancel(trackId, reason, user, req) {
  const rollover = await mustFind(trackId);
  await assertMovable(rollover);
  await freeWindow(rollover, user, req);
  Object.assign(rollover, { status: 'cancelled', open: false, error: reason || '' });
  await rollover.save();
  const term = await M.Term.findOne({ trackId: rollover.toTermId });
  term.history.push({ ...history(user, 'switch cancelled', term.startDate, ''), reason: reason || '' });
  await saveTerm(term, { status: 'planned' });
  await record(rollover, 'Semester Switch Cancelled', reason || 'no reason given', 'warning');
  await tellHods(await hodsOf(rollover.batch), `The change of batch ${rollover.batch} to ${nameOf(term)} on ${written(term.startDate)} was cancelled. The batch stays in its semester.`, `term-cancelled:${rollover.trackId}`);
  return rollover;
}

/**
 * The batch moves although classes are not ready: those are closed for attendance until their timetable is there.
 * Before its window this is only written down. A blocked switch starts at once: the caller runs it.
 */
async function force(trackId, reason, user) {
  const rollover = await mustFind(trackId);
  if (!['scheduled', 'blocked'].includes(rollover.status)) throw refuse(409, 'TOO_LATE', 'This switch is running or done.');
  const now = rollover.status === 'blocked';
  if (now && todayIST() < addDays(rollover.effectiveDate, -1)) throw refuse(409, 'TOO_EARLY', `The semester starts on ${written(rollover.effectiveDate)}. Book a window for it instead.`);
  rollover.forced = { by: nameOfUser(user), reason, at: new Date() };
  if (now) {
    startOver(rollover);
    Object.assign(rollover, { status: 'running', windowTrackId: '' });
  }
  await rollover.save();
  await record(rollover, 'Semester Switch Forced', `${nameOfUser(user)}: ${reason}`, 'warning');
  return { rollover, now };
}

async function resume(trackId, user) {
  const rollover = await mustFind(trackId);
  if (rollover.status !== 'stopped') throw refuse(409, 'NOT_STOPPED', 'Only a switch that has stopped can be continued.');
  Object.assign(rollover, { status: 'running', error: '' });
  await rollover.save();
  await record(rollover, 'Semester Switch Resumed', nameOfUser(user));
  return rollover;
}

/** Whether the switch can be taken back, or why not. */
async function whyNoUndo(rollover) {
  const stopped = rollover.status === 'stopped' && rollover.direction === 'forward';
  if (rollover.status !== 'done' && !stopped) return 'This switch cannot be taken back.';
  const term = await M.Term.findOne({ trackId: rollover.toTermId }).select('status').lean();
  if (!term || term.status !== 'active') return 'Its semester is not running.';
  const old = rollover.fromTermId && await M.Term.findOne({ trackId: rollover.fromTermId }).lean();
  if (old && isClosed(old)) return `${nameOf(old)} is closed, and its percentages are final.`;
  return await hasRegisters(rollover.toTermId) ? 'Attendance was saved in the new semester already, so the switch stays. Mistakes are corrected by hand.' : '';
}

/** Closes the portal and marks the switch to be taken back. The caller runs it. */
async function undo(trackId, reason, user) {
  const rollover = await mustFind(trackId);
  const refused = async () => { const why = await whyNoUndo(rollover); if (why) throw refuse(409, 'UNDO_REFUSED', why); };
  await refused();
  await closePortal(await contextOf(rollover));
  try {
    await refused(); // a register may have been saved just before the portal closed
  } catch (err) {
    await openPortal(rollover);
    throw err;
  }
  Object.assign(rollover, { status: 'running', open: true, direction: 'back', error: '', undone: { by: nameOfUser(user), reason, at: new Date() } });
  await rollover.save();
  await tellSudo(`${nameOfUser(user)} takes back the change of batch ${rollover.batch} to Sem ${toRoman(rollover.semester)}. The portal is closed until this is done. ${reason}`, `term-undo:${rollover.trackId}`);
  return rollover;
}

module.exports = { previewMove, moveDates, windowsNear, preview, schedule, reschedule, cancel, force, resume, undo, whyNoUndo, mustFind };
