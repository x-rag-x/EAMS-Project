'use strict';

/**
 * Takes a semester switch back, from the copies that it saved. Possible until the first register of the new semester:
 * after that its attendance would have no semester. It runs like the switch itself, step by step and with the portal
 * closed, and every step also works when the switch had stopped before it.
 *
 * Dates that were cleared ahead (swaps, substitutes, month days) are not brought back. The people were told already.
 */
const mongoose = require('mongoose');
const M = require('../../models');
const { getSettings, invalidateSettingsCache } = require('../../utils/settingsCache');
const { computeStudentsAttendance } = require('../../utils/attendanceCalculator');
const { applyTrustEvent, computeTrustBand } = require('../../utils/trustEngine');
const { invalidateEffectiveCache } = require('../timetableEffective');
const { undoStartAgain } = require('../devDrafts');
const { placeOf } = require('./batches');
const { pushesOf } = require('./readiness');
const { nameOf } = require('./pushes');
const { tellAdmins, tellHods } = require('./notices');
const { copiesOf, setAsideFor, placeClasses, currentYear, remakeSessions, inGroups, openPortal, record, PLACE, GROUP, AT_ONCE, ACTOR } = require('./switchContext');
const { SECTION } = require('./switchSteps');

/** Registers of the new semester. One is enough to refuse. */
const hasRegisters = termId => M.ClassAttendance.exists({ termId });

/** Scores and locks as they were when the semester ended. */
async function trustBack(ctx) {
  if (!ctx.from) return { students: 0 };
  const { trust: settings } = await getSettings(['trust']) || {};
  const start = Number.isFinite(Number(settings?.startScore)) ? Number(settings.startScore) : 100;
  const reset = await M.TrustEvent.find({ refKey: `TERM_RESET:${ctx.to.trackId}:${ctx.rollover.trackId}` }).distinct('studentId');
  const results = await M.TermResult.find({ termId: ctx.savedIn, studentId: { $in: reset } }).select('studentId trust').lean();
  await inGroups(results, AT_ONCE, few => Promise.all(few.map(async r => {
    const student = await M.Student.findById(r.studentId).select('trackId trust').lean();
    if (!student) return;
    const score = r.trust?.score ?? start;
    await applyTrustEvent({
      studentId: student._id, studentTrackId: student.trackId || String(student._id), type: 'ADMIN_ADJUST', delta: score - (student.trust?.score ?? start),
      refKey: `TERM_RESET_UNDO:${ctx.rollover.trackId}`, reason: `${nameOf(ctx.to)} was taken back`, actor: 'system'
    });
    await M.Student.updateOne({ _id: student._id }, { $set: {
      'trust.score': score, 'trust.band': r.trust?.band || computeTrustBand(score, settings?.bands), 'trust.lockedUntil': r.trust?.lockedUntil || null,
      'trust.lockReason': r.trust?.lockReason || '', 'trust.lockEventId': r.trust?.lockEventId || ''
    } });
  })));
  return { students: results.length };
}

/** The old live timetables, and the pushes of the new semester back to waiting. */
async function timetableBack(ctx) {
  const pushes = await pushesOf([ctx.to]);
  const copies = await copiesOf(ctx);
  let restored = 0;
  for (const cls of ctx.classes) {
    const closing = copies.find(c => String(c.classId) === String(cls._id))?.closing;
    if (!closing || closing.rolloverId !== ctx.rollover.trackId) continue; // stopped before the copy was made: nothing went live
    const push = pushes.get(String(cls._id));
    if (closing.section) await M.SectionTimetable.updateOne({ classId: cls._id }, { $set: { ...Object.fromEntries(SECTION.map(k => [k, null])), ...closing.section } });
    else await M.SectionTimetable.updateOne({ classId: cls._id }, { $set: { slots: {}, headTrackId: null, prodTrackId: null } });
    await M.TimetableVersion.updateMany({ classId: cls._id, type: 'production', commitTrackId: { $in: [ctx.rollover.trackId, ...(push ? [push.commit.trackId] : [])] } }, { $set: { status: 'withdrawn' } });
    await M.DayInstance.deleteMany({ classId: cls._id });
    if (push && push.commit.status !== 'committed') {
      await M.TimetableCommit.updateOne({ trackId: push.commit.trackId, status: { $in: ['deploying', 'failed', 'deployed', 'deployed_with_warnings'] } }, { $set: { status: 'committed' } });
      await M.WorkspaceClassDraft.updateOne({ workspaceId: push.commit.workspaceId, classId: cls._id }, { $set: { state: 'committed', submittedTrackId: push.commit.trackId, baseTrackId: null, baseSeq: 0 } });
    }
    restored += 1;
  }
  return { classes: restored };
}

/** The assignments that the switch ended are current again. The ones of the new semester end. */
async function assignmentsBack(ctx) {
  if (!ctx.from) return { back: 0 };
  const ids = (await copiesOf(ctx)).filter(c => c.closing?.rolloverId === ctx.rollover.trackId).flatMap(c => c.closing.assignmentIds || []);
  await M.Assignment.updateMany({ termId: ctx.to.trackId, classId: { $in: ctx.classIds.map(String) }, endedAt: null }, { $set: { endedAt: new Date() } });
  await M.Assignment.updateMany({ _id: { $in: ids } }, { $set: { endedAt: null } });
  return { back: ids.length };
}

/** All of it, or nothing, as in the switch. */
async function termBack(ctx) {
  const { from, to, classes } = ctx;
  if (to.status !== 'active') return { already: true };
  const [year, copies] = await Promise.all([currentYear(), copiesOf(ctx)]);
  const entry = { at: new Date(), by: ctx.rollover.undone?.by || '', reason: ctx.rollover.undone?.reason || '' };
  await mongoose.connection.transaction(async session => {
    const own = { session };
    await M.Term.updateOne({ trackId: to.trackId }, { $set: { status: 'scheduled', catchUp: { from: '', to: '', until: '' } }, $push: { history: { ...entry, change: 'switch undone', from: to.startDate } } }, own);
    if (from) await M.Term.updateOne({ trackId: from.trackId }, { $set: { status: 'active', endDate: '', correctionClosesOn: '' }, $push: { history: { ...entry, change: 'running again' } } }, own);
    await placeClasses(session, { batch: to.batch, place: placeOf((from || to).semester), year, fields: new Map(classes.map(c => {
      const { place = {} } = copies.find(x => String(x.classId) === String(c._id))?.closing || {};
      return [String(c._id), Object.fromEntries(PLACE.filter(k => place[k] !== undefined).map(k => [k, place[k]]))];
    })) });
    await M.ClassTerm.updateMany({ termId: to.trackId }, { $set: { attendanceOpen: true, closedReason: '', commitTrackId: '', catchUp: { from: '', to: '', until: '' } } }, own);
  });
  invalidateSettingsCache();
  return { classes: classes.length };
}

async function refreshBack(ctx) {
  invalidateSettingsCache();
  invalidateEffectiveCache();
  const sections = new Map((await M.SectionTimetable.find({ classId: { $in: ctx.classIds } }).lean()).map(s => [String(s.classId), s]));
  for (const cls of ctx.classes) {
    await undoStartAgain({ cls, section: sections.get(String(cls._id)) || {}, reason: setAsideFor(ctx), actor: ACTOR })
      .catch(err => console.warn('[semester switch] main draft not brought back', cls.name, err.name)); // it is still in the list of earlier drafts
  }
  await M.MxmDay.deleteMany({ classId: { $in: ctx.classIds }, date: { $gte: ctx.to.startDate }, env: 'production' });
  await remakeSessions(ctx);
  const students = await M.Student.find({ classId: { $in: ctx.classIds } }).select('_id trackId').lean();
  await inGroups(students, GROUP, group => computeStudentsAttendance(group.map(s => s.trackId || String(s._id))));
  return { students: students.length };
}

const BACK = [['undo-trust', trustBack], ['undo-timetable', timetableBack], ['undo-assignments', assignmentsBack], ['undo-switch', termBack], ['undo-refresh', refreshBack]];

/** The semester is booked no more, but it is not cancelled either: a blocked switch takes the place of this one. */
async function finishUndo(rollover, ctx) {
  const { by, reason } = rollover.undone;
  Object.assign(rollover, { status: 'undone', open: false });
  await rollover.save();
  const { batch, fromTermId, toTermId, semester, effectiveDate, scheduledBy } = rollover;
  await M.TermRollover.create({ batch, fromTermId, toTermId, semester, effectiveDate, scheduledBy, status: 'blocked', error: `Taken back by ${by}: ${reason}` });
  await record(rollover, 'Semester Switch Undone', `${by}: ${reason}`, 'warning');
  await openPortal(rollover);
  const text = `Batch ${batch} is back in ${ctx.from ? nameOf(ctx.from) : 'the state before its first semester'}. ${nameOf(ctx.to)} was taken back by ${by}: ${reason}`;
  await tellAdmins(text, `term-undone:${rollover.trackId}`);
  await tellHods([...new Set(ctx.classes.map(c => String(c.deptId)))], text, `term-undone-hod:${rollover.trackId}`);
}

module.exports = { BACK, finishUndo, hasRegisters };
