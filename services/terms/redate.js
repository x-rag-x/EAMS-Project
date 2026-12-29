'use strict';

/**
 * Moves the first day of a semester that is running. The registers between the old and the new day change semester, so
 * the page shows the effect first, and only a sudo admin can do it, in the first 15 days.
 */
const mongoose = require('mongoose');
const M = require('../../models');
const { toRoman } = require('../../utils/semester');
const { todayIST } = require('../../utils/institutionTime');
const { invalidateSettingsCache } = require('../../utils/settingsCache');
const { computeStudentsAttendance } = require('../../utils/attendanceCalculator');
const { invalidateEffectiveCache } = require('../timetableEffective');
const { findSubjects } = require('../attendanceInsights');
const lock = require('./lock');
const { knownDates, checkDates, checkWorkingDay, addDays } = require('./dates');
const { isClosed } = require('./termOf');
const { classesOf } = require('./readiness');
const { moveToDate, nameOf } = require('./pushes');
const { remakeSessions, inGroups, GROUP } = require('./switchContext');
const { tellHods } = require('./notices');

const CORRECTION_DAYS = 15; // the first day counts
const refuse = (status, code, message) => Object.assign(new Error(message), { status, code });
const written = day => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const startAt = day => new Date(`${day}T00:00:00+05:30`);
const lastOfCorrections = startDate => addDays(startDate, CORRECTION_DAYS - 1);
const before = startDate => new Date(startAt(startDate).getTime() - 1000); // when the assignments of the old semester end

/** Checks the new day and says which registers would change semester. Changes nothing. */
async function effectOf(term, { startDate, plannedEnd = '' }) {
  const from = await M.Term.findOne({ batch: term.batch, semester: term.semester - 1, status: { $ne: 'planned' } }).lean();
  checkDates({ semester: term.semester, startDate, plannedEnd, current: term.semester }, await knownDates(term.batch));
  const none = { registers: 0, days: [], classes: 0, students: 0, fromSemester: null, toSemester: null, subjects: [], range: null, from };
  if (startDate === term.startDate) return none;

  const today = todayIST();
  if (today > lastOfCorrections(term.startDate) || (from && isClosed(from, today))) {
    throw refuse(409, 'TERM_IN_USE', `The first day can be moved in the first ${CORRECTION_DAYS} days only. ${nameOf(term)} began on ${written(term.startDate)}.`);
  }
  if (startDate > today) throw refuse(400, 'TERM_DATE', `${nameOf(term)} is running, so it cannot start later than today. To go back to the semester before, take the switch back.`);
  if (today > lastOfCorrections(startDate)) throw refuse(400, 'TERM_DATE', `With ${written(startDate)} the ${CORRECTION_DAYS} days for corrections would be over already. Choose ${written(addDays(today, 1 - CORRECTION_DAYS))} or later.`);
  await checkWorkingDay(startDate, term.semester);

  const later = startDate > term.startDate;
  const [first, end] = later ? [term.startDate, startDate] : [startDate, term.startDate];
  const [leaves, enters] = later ? [term, from] : [from, term];
  const range = { from: first, end };
  if (!leaves) return { ...none, range };
  const filter = { termId: leaves.trackId, date: { $gte: startAt(first), $lt: startAt(end) } };
  const registers = await M.ClassAttendance.find(filter).select('date classId periods.subjectTrackId').lean();
  if (registers.length && !enters) {
    throw refuse(409, 'TERM_MISSING', `${registers.length} registers before ${written(startDate)} would have no semester. ${nameOf(term)} is the first one of this batch.`);
  }
  const classIds = (await classesOf(term.batch)).map(c => c._id);
  const count = new Map();
  for (const id of registers.flatMap(r => [...new Set((r.periods || []).map(p => p.subjectTrackId))])) count.set(id, (count.get(id) || 0) + 1);
  const subjects = await findSubjects([...count.keys()]);
  return {
    registers: registers.length, days: [...new Set(registers.map(r => todayIST(r.date)))].sort(), classes: new Set(registers.map(r => r.classId)).size,
    students: registers.length ? await M.Student.countDocuments({ classId: { $in: classIds } }) : 0,
    fromSemester: leaves.semester, toSemester: enters ? enters.semester : null,
    subjects: [...count].map(([id, n]) => ({ name: subjects.get(id)?.name || id, registers: n })).sort((a, b) => a.name.localeCompare(b.name)),
    range, from, filter, enters
  };
}

/** What the page shows of it. */
const shown = ({ from: _from, filter: _filter, enters: _enters, range: _range, ...effect }) => effect;

/** Everything that carries the first day of the semester, in one go. */
async function write(term, effect, { startDate, plannedEnd = '', reason, by }) {
  const { from, filter, enters } = effect;
  const old = term.startDate;
  const pushes = (await M.TimetableCommitClass.find({ termId: term.trackId }).distinct('commitTrackId'));
  const entry = change => ({ at: new Date(), by, change, from: old, to: startDate, reason });
  await mongoose.connection.transaction(async session => {
    const own = { session };
    const saved = await M.Term.updateOne({ trackId: term.trackId, status: 'active', startDate: old }, { $set: { startDate, plannedEnd }, $push: { history: entry('dates changed') } }, own);
    if (!saved.matchedCount) throw refuse(409, 'CHANGED', 'Someone else has just changed this semester. Reload the page.');
    if (startDate === old) return;
    if (from) {
      await M.Term.updateOne({ trackId: from.trackId }, { $set: { endDate: addDays(startDate, -1), correctionClosesOn: lastOfCorrections(startDate) }, $push: { history: { ...entry('end moved'), from: addDays(old, -1), to: addDays(startDate, -1) } } }, own);
      // The teachers of the old semester teach it up to its last day
      await M.Assignment.updateMany({ termId: from.trackId, endedAt: before(old) }, { $set: { endedAt: before(startDate) } }, own);
    }
    if (effect.registers) await M.ClassAttendance.updateMany(filter, { $set: { sem: enters.semester, year: enters.yearOfStudy, termId: enters.trackId } }, own);
    // A day shows the timetable that was in force on it
    await M.TimetableVersion.updateMany({ termId: term.trackId, type: 'production', effectiveDateKey: old }, { $set: { effectiveDateKey: startDate } }, own);
    await M.TimetableCommit.updateMany({ trackId: { $in: pushes }, forNewTerm: true, status: /^deployed/, effectiveDateKey: old }, { $set: { effectiveDateKey: startDate, effectiveDate: startAt(startDate) } }, own);
    await M.Term.updateOne({ trackId: term.trackId, 'catchUp.from': old }, { $set: { 'catchUp.from': startDate } }, own);
    await M.ClassTerm.updateMany({ termId: term.trackId, 'catchUp.from': old }, { $set: { 'catchUp.from': startDate } }, own);
  });
}

/** Lessons of the moved days that nobody marked are made again from the timetable that is now in force on them. */
async function follow(term, effect) {
  const updated = await M.Term.findOne({ trackId: term.trackId }).lean();
  await moveToDate(updated); // the pushes of classes that a forced switch left closed
  invalidateSettingsCache();
  invalidateEffectiveCache();
  const classes = await classesOf(term.batch);
  const days = { classId: { $in: classes.map(c => c._id) }, date: { $gte: effect.range.from, $lt: effect.range.end } };
  await M.MxmDay.deleteMany({ ...days, env: 'production' });
  await M.DayInstance.deleteMany(days);
  await remakeSessions({ to: { ...updated, startDate: effect.range.from }, classIds: classes.map(c => c._id) }, addDays(effect.range.end, -1));
  const students = await M.Student.find({ classId: { $in: classes.map(c => c._id) } }).select('_id trackId').lean();
  await inGroups(students, GROUP, group => computeStudentsAttendance(group.map(s => s.trackId || String(s._id))));
  return [...new Set(classes.map(c => String(c.deptId)))];
}

/**
 * Saves the new day. The semester before is still open for corrections, so its percentages follow by themselves.
 * @param {object} term the running term
 * @param {{startDate: string, plannedEnd?: string, reason: string, by: string}} change
 */
async function redate(term, change) {
  const held = await lock.acquire();
  if (!held) throw refuse(409, 'TERM_SWITCH_RUNNING', 'A semester switch is running. Try again when it is done.');
  try {
    const effect = await effectOf(term, change); // counted again: registers may have been saved since the preview
    await write(term, effect, change);
    if (effect.range) {
      const deptIds = await follow(term, effect);
      const moved = effect.registers ? ` ${effect.registers} registers moved from Sem ${toRoman(effect.fromSemester)} to Sem ${toRoman(effect.toSemester)}, so percentages changed.` : '';
      await tellHods(deptIds, `${nameOf(term)} of batch ${term.batch} now starts on ${written(change.startDate)}, not on ${written(term.startDate)}.${moved} ${change.reason}`, `term-redated:${term.trackId}:${change.startDate}:${Date.now()}`);
    }
    return shown(effect);
  } finally {
    await held.release();
  }
}

module.exports = { effectOf, shown, redate };
