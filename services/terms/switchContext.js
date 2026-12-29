'use strict';

/** What the switch, its undo and the late timetables share: the state of one batch, the portal, and the action log. */
const M = require('../../models');
const { normalizeYearRange } = require('../../utils/yearFormat');
const { todayIST } = require('../../utils/institutionTime');
const { logAction } = require('../../utils/logAction');
const { syncClassesForBatch } = require('../batchSemesterSync');
const systemMaint = require('../systemMaintenance.service');
const { addDays } = require('./dates');
const { classesOf } = require('./readiness');
const { nameOf } = require('./pushes');

const GROUP = 500;
const AT_ONCE = 10;
const ACTOR = Object.freeze({ name: 'Semester switch', role: 'system', trackId: '' });
const PLACE = ['roomId', 'hallNo', 'timingSetCode', 'classRepresentatives', 'repTrackId', 'repTrackIds', 'rep1TrackId', 'rep2TrackId',
  'representative1Id', 'representative1Name', 'representative1TrackId', 'representative1RegisterNo',
  'representative2Id', 'representative2Name', 'representative2TrackId', 'representative2RegisterNo'];

async function inGroups(items, size, run) {
  for (let i = 0; i < items.length; i += size) await run(items.slice(i, i + size));
}

/** The switch cannot start, and nothing has changed. */
class Blocked extends Error {}

/** What a step works on, read fresh each time so that a resumed run sees the present state. */
async function contextOf(rollover) {
  const [from, to, classes, window_] = await Promise.all([
    rollover.fromTermId ? M.Term.findOne({ trackId: rollover.fromTermId }).lean() : null,
    M.Term.findOne({ trackId: rollover.toTermId }).lean(),
    classesOf(rollover.batch),
    M.Term.find({ trackId: { $in: rollover.movingTermIds || [] } }).lean()
  ]);
  if (!to || (rollover.fromTermId && !from)) throw new Blocked('The semester was not found');
  return {
    rollover, from, to, classes, classIds: classes.map(c => c._id),
    savedIn: (from || to).trackId, // the copies made before the switch are kept on this term
    termSwitch: { dateKey: to.startDate, moving: new Map([to, ...window_].map(t => [t.batch, t])) }
  };
}
const copiesOf = ctx => M.ClassTerm.find({ termId: ctx.savedIn, classId: { $in: ctx.classIds } }).lean();
const setAsideFor = ctx => `Set aside when ${nameOf(ctx.to)} began (${ctx.rollover.trackId})`;
const isClosedClass = (ctx, id) => (ctx.rollover.notReady || []).includes(String(id));

/** Closes the portal, unless its window has done that already. */
async function closePortal(ctx) {
  const { rollover } = ctx;
  let win = rollover.windowTrackId ? await M.SystemMaintenanceWindow.findOne({ trackId: rollover.windowTrackId }) : null;
  const now = new Date();
  // Another batch has the portal closed already: join it
  if (!win || !['scheduled', 'active'].includes(win.status)) win = await M.SystemMaintenanceWindow.findOne({ status: 'active', sudoOnly: true });
  if (!win) {
    const made = await systemMaint.scheduleWindow({ startTime: now, endTime: new Date(now.getTime() + 60 * 60 * 1000), durationPreset: '1h', message: messageFor(ctx.to), sudoOnly: true, actor: ACTOR });
    if (!made.ok) throw new Blocked(made.error);
    win = await M.SystemMaintenanceWindow.findOne({ trackId: made.window.trackId });
  }
  if (rollover.windowTrackId !== win.trackId) {
    rollover.windowTrackId = win.trackId;
    await rollover.save();
  }
  if (win.status === 'scheduled') await systemMaint.startWindow(win, now);
  return { window: win.trackId };
}
const messageFor = term => `Batch ${term.batch} moves to ${nameOf(term)}. The portal opens again when this is done.`;

/** Moves the classes of a batch to a semester, with their own hall and reps. The entries of the academic year follow. */
async function placeClasses(session, { batch, place, year, fields }) {
  await syncClassesForBatch({ batch, year: place.year, sem: place.sem, session });
  await M.Class.bulkWrite([...fields].map(([id, set]) => ({ updateOne: { filter: { _id: id }, update: { $set: set } } })), { session });
  const repIds = [...fields.values()].flatMap(f => (f.classRepresentatives || []).map(r => r.studentId)).filter(Boolean);
  await M.Student.updateMany({ classId: { $in: [...fields.keys()] }, isRep: true, _id: { $nin: repIds } }, { $set: { isRep: false } }, { session });
  await M.Student.updateMany({ _id: { $in: repIds } }, { $set: { isRep: true } }, { session });
  for (const b of batchInYear(year, batch)) {
    await M.Year.updateOne({ _id: year._id, 'batches._id': b._id }, { $set: { 'batches.$.currentYear': place.year, 'batches.$.currentSem': place.sem } }, { session });
  }
}
const currentYear = () => M.Year.findOne({ isCurrent: true }).select('batches').lean();
const batchInYear = (year, batch) => ((year && year.batches) || []).filter(b => normalizeYearRange(b.batch) === batch);

/**
 * The lessons of the days that were refused before the switch, from the new timetable, so that they can be marked.
 * `last`: only up to this day.
 */
async function remakeSessions(ctx, last = '') {
  const { generateDailyClassSessions } = require('../../jobs/dayStart'); // loads the notice code, which loads the jobs
  const until = [last, todayIST()].filter(Boolean).sort()[0];
  const refs = { classId: { $in: ctx.classIds.map(String) } };
  await M.ClassSession.deleteMany({ ...refs, date: { $gte: ctx.to.startDate, ...(last ? { $lte: last } : {}) }, 'attendance.savedAt': null });
  for (let day = ctx.to.startDate; day <= until; day = addDays(day, 1)) await generateDailyClassSessions(day, { classIds: ctx.classIds });
}

/** Opens the portal when no other batch is waiting in the same window. */
async function openPortal(rollover) {
  const win = rollover.windowTrackId && await M.SystemMaintenanceWindow.findOne({ trackId: rollover.windowTrackId, status: 'active' });
  if (!win || await M.TermRollover.exists({ windowTrackId: win.trackId, status: { $in: ['scheduled', 'running', 'stopped'] } })) return;
  await systemMaint.endWindow(win);
}

const record = (rollover, title, text, level = 'info') => logAction('system', 'Semester switch', 'system', title, `${rollover.trackId}, batch ${rollover.batch}: ${text}`.slice(0, 1000), 'year', level, '', '',
  { module: 'manage', subType: 'action', termId: rollover.toTermId });

module.exports = { contextOf, copiesOf, closePortal, openPortal, placeClasses, currentYear, batchInYear, remakeSessions, record, inGroups, isClosedClass, setAsideFor, ACTOR, PLACE, GROUP, AT_ONCE, Blocked };
