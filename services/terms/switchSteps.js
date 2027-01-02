'use strict';

/**
 * The steps of a semester switch, in their order. Each one can run twice and works from the present state, so a stopped
 * switch goes on where it was. The step `switch` is the point where the semester changes.
 */
const mongoose = require('mongoose');
const M = require('../../models');
const { toRoman } = require('../../utils/semester');
const { todayIST } = require('../../utils/institutionTime');
const { getSettings, invalidateSettingsCache } = require('../../utils/settingsCache');
const { applyTrustEvent, computeTrustBand } = require('../../utils/trustEngine');
const { computeStudentsAttendance } = require('../../utils/attendanceCalculator');
const { repFields, plannedReps } = require('../classReps');
const { executeDeployPipeline } = require('../timetableDeploy');
const { invalidateEffectiveCache, slotsToGrid } = require('../timetableEffective');
const { startMainAgain } = require('../devDrafts');
const classSwap = require('../classSwap.service');
const backups = require('../backupRestoreService');
const { minimumOf } = require('../students/standing');
const { writeResults } = require('./results');
const { placeOf } = require('./batches');
const { addDays } = require('./dates');
const { readinessTogether, pushesOf, LIVE } = require('./readiness');
const { partOf, withdrawOld, nameOf } = require('./pushes');
const { tellTeacher } = require('./notices');
const { copiesOf, closePortal, placeClasses, currentYear, batchInYear, remakeSessions, inGroups, isClosedClass, setAsideFor, ACTOR, PLACE, GROUP, AT_ONCE, Blocked } = require('./switchContext');

const CATCH_UP_DAYS = 7;
const SECTION = ['slots', 'headTrackId', 'prodTrackId', 'headSeq', 'headVersion', 'deployedAt'];
const pick = (from, keys) => Object.fromEntries(keys.filter(k => from && from[k] !== undefined).map(k => [k, from[k]]));

const lessonsOf = section => slotsToGrid((section && section.slots) || {}).length;
const startAt = day => new Date(`${day}T00:00:00+05:30`);
// Dates of changes to single lessons are saved as the UTC midnight of the college day
const onOrAfter = day => ({ $gte: new Date(`${day}T00:00:00Z`) });

/** The last look before anything changes. */
async function check(ctx) {
  const { rollover, from, to, classes } = ctx;
  if (todayIST() < addDays(to.startDate, -1)) throw new Blocked(`The window opened too early: ${nameOf(to)} starts on ${to.startDate}`);
  if (from && from.status !== 'active') throw new Blocked(`${nameOf(from)} of batch ${from.batch} is not running`);
  if (to.status !== 'scheduled') throw new Blocked(`${nameOf(to)} of batch ${to.batch} is not booked`);
  const others = await M.TermRollover.find({ windowTrackId: rollover.windowTrackId, effectiveDate: rollover.effectiveDate, status: 'scheduled', _id: { $ne: rollover._id } }).lean();
  const terms = await M.Term.find({ trackId: { $in: others.map(o => o.toTermId) } }).lean();
  const items = [{ term: to, forced: Boolean(rollover.forced?.at) }, ...terms.map(term => ({ term, forced: Boolean(others.find(o => o.toTermId === term.trackId).forced?.at) }))];
  const { byBatch, moving } = await readinessTogether(items);
  const found = byBatch.get(to.batch);
  const unready = found.classes.filter(c => c.problems.length);
  // A subject set that is not locked does not keep a class closed when its timetable can go live
  const closed = unready.filter(c => c.problems.some(p => p.code !== 'SUBJECTS'));
  rollover.readiness = { at: new Date(), ready: found.ready, classes: found.classes };
  rollover.movingTermIds = moving.map(t => t.trackId);
  rollover.notReady = closed.map(c => c.classId);
  await rollover.save();
  if (!found.ready && !rollover.forced?.at) {
    throw new Blocked(classes.length ? `Not ready: ${unready.map(c => `${c.name} (${c.problems[0].message})`).join('; ')}` : 'The batch has no classes');
  }
  return { classes: classes.length, notReady: closed.length };
}

async function backUp() {
  const res = await backups.createFullBackup({ user: { name: 'System', username: 'system', role: 'sudo', trackId: 'SYS-SWITCH' }, ip: '127.0.0.1', userAgent: 'Muster semester switch', kind: 'Safety', type: 'safety' });
  if (res.status !== 'completed') throw new Error(`The backup failed. ${res.failureReason || ''}`.trim());
  return { backupId: res.backupId || '' };
}

/** The numbers of the old semester, and a copy of each class as it is now. */
async function saveResults(ctx) {
  const { from, classes, classIds, savedIn, rollover } = ctx;
  const { results } = from ? await writeResults(from, { trust: true, everyone: true }) : { results: 0 };
  const [sections, students, assignments, perClass] = await Promise.all([
    M.SectionTimetable.find({ classId: { $in: classIds } }).lean(),
    M.Student.aggregate([{ $match: { classId: { $in: classIds } } }, { $group: { _id: '$classId', n: { $sum: 1 } } }]),
    M.Assignment.find({ classId: { $in: classIds.map(String) }, endedAt: null }).select('classId').lean(),
    M.TermResult.aggregate([{ $match: { termId: savedIn } }, { $group: { _id: '$classId', n: { $sum: 1 } } }])
  ]);
  const countIn = (rows, id) => rows.find(r => String(r._id) === String(id))?.n || 0;
  await M.ClassTerm.bulkWrite(classes.map(cls => {
    const section = sections.find(s => String(s.classId) === String(cls._id));
    const mine = assignments.filter(a => a.classId === String(cls._id));
    return { updateOne: { filter: { classId: cls._id, termId: savedIn }, upsert: true, update: { $set: { closing: {
      rolloverId: rollover.trackId, savedAt: new Date(), year: cls.year, sem: cls.sem, advisorTeacherId: cls.advisorTeacherId || null, secondaryAdvisorTeacherId: cls.secondaryAdvisorTeacherId || null,
      place: pick(cls, PLACE), section: section ? pick(section, SECTION) : null,
      assignmentIds: mine.map(a => String(a._id)), students: countIn(students, cls._id), slots: lessonsOf(section), results: countIn(perClass, cls._id)
    } } } } };
  }));
  return { results, classes: classes.length };
}

/** The point where the semester changes: all of it, or nothing. */
async function switchTerm(ctx) {
  const { from, to, classes, classIds, rollover } = ctx;
  if (to.status === 'active') return { already: true };
  const place = placeOf(to.semester);
  const sets = rollover.readiness?.classes || [];
  const [{ academic }, year, plans, pushes] = await Promise.all([
    getSettings(['academic']), currentYear(),
    M.ClassTerm.find({ termId: to.trackId, classId: { $in: classIds } }).lean(), pushesOf([to])
  ]);
  const regulation = to.regulation || (from && from.regulation) || batchInYear(year, to.batch)[0]?.regulation || '';
  const today = todayIST();
  const missed = today >= to.startDate ? { from: to.startDate, to: today, until: addDays(today, CATCH_UP_DAYS) } : null;
  const entry = (change, extra) => ({ at: new Date(), by: rollover.forced?.by || rollover.scheduledBy?.name || 'System', change, reason: rollover.forced?.reason || '', ...extra });
  const planOf = new Map(plans.map(p => [String(p.classId), p.plan || {}]));
  const reps = new Map(await Promise.all(classes.map(async c => [String(c._id), await plannedReps(c._id, planOf.get(String(c._id))?.repTrackIds)])));

  await mongoose.connection.transaction(async session => {
    const own = { session };
    // The old one first: the database allows one running semester per batch
    if (from) {
      await M.Term.updateOne({ trackId: from.trackId }, { $set: { status: 'correcting', endDate: addDays(to.startDate, -1), correctionClosesOn: addDays(to.startDate, 14), minAttendance: minimumOf(academic || {}, from.regulation) }, $push: { history: entry('ended', { from: from.startDate, to: addDays(to.startDate, -1) }) } }, own);
    }
    await M.Term.updateOne({ trackId: to.trackId }, { $set: { status: 'active', regulation, minAttendance: minimumOf(academic || {}, regulation), ...(missed ? { catchUp: missed } : {}) }, $push: { history: entry('started', { to: to.startDate }) } }, own);
    await placeClasses(session, { batch: to.batch, place, year, fields: new Map(classes.map(c => {
      const plan = planOf.get(String(c._id)) || {};
      return [String(c._id), { roomId: plan.roomId || null, hallNo: plan.hallNo || '', ...repFields(reps.get(String(c._id))) }];
    })) });
    await M.ClassTerm.bulkWrite(classes.map(c => {
      const id = String(c._id);
      const closed = isClosedClass(ctx, id);
      return { updateOne: { filter: { classId: c._id, termId: to.trackId }, upsert: true, update: { $set: {
        subjectSetId: sets.find(x => x.classId === id)?.subjectSetId || null, commitTrackId: closed ? '' : pushes.get(id)?.commit.trackId || '',
        attendanceOpen: !closed, closedReason: closed ? 'The timetable is not published yet' : ''
      } } } };
    }), own);
  });
  invalidateSettingsCache();
  return { classes: classes.length };
}

/** The assignments of the old semester end with its last day, hand-made ones included. */
async function endAssignments(ctx) {
  if (!ctx.from) return { ended: 0 };
  const ids = (await copiesOf(ctx)).flatMap(c => c.closing?.assignmentIds || []);
  const last = new Date(startAt(ctx.to.startDate).getTime() - 1000);
  await M.Assignment.updateMany({ _id: { $in: ids }, termId: null, endedAt: null }, { $set: { termId: ctx.from.trackId } });
  await M.Assignment.updateMany({ _id: { $in: ids }, endedAt: null }, { $set: { endedAt: last } });
  return { ended: ids.length };
}

/**
 * Takes the old timetable of a class out of use when there is no new one. The old one stays in the history, so a day
 * of the old semester still shows it.
 */
async function leaveWithoutTimetable(ctx, cls) {
  const section = await M.SectionTimetable.findOne({ classId: cls._id }).lean();
  if (!section || section.headTrackId === ctx.rollover.trackId) return;
  const base = { type: 'production', classId: cls._id, className: cls.name, status: 'published' };
  const version = section.headVersion || 1;
  if (!await M.TimetableVersion.exists({ classId: cls._id, type: 'production', version, status: 'published' })) {
    await M.TimetableVersion.create({ ...base, version, versionName: `Baseline v${version}`, label: `v${version}`, publishedBy: 'Initial Baseline', publishedAt: section.deployedAt || new Date(), commitTrackId: section.headTrackId || '', effectiveDateKey: section.effectiveDateKey || '', termId: ctx.from ? ctx.from.trackId : null, snapshot: { slots: section.slots } });
  }
  if (!await M.TimetableVersion.exists({ classId: cls._id, commitTrackId: ctx.rollover.trackId, status: 'published' })) {
    await M.TimetableVersion.create({ ...base, version: version + 1, versionName: 'Not published yet', label: `v${version + 1}`, publishedBy: ACTOR.name, publishedAt: new Date(), commitTrackId: ctx.rollover.trackId, effectiveDateKey: ctx.to.startDate, termId: ctx.to.trackId, changeSummary: `${nameOf(ctx.to)} began before the timetable of the class was ready`, snapshot: { slots: {} } });
  }
  await M.SectionTimetable.updateOne({ classId: cls._id }, { $set: { slots: {}, headTrackId: ctx.rollover.trackId, headVersion: version + 1, prodTrackId: null, updatedBy: ACTOR.name } });
  await M.DayInstance.deleteMany({ classId: cls._id });
}

/** Puts a push live. Answers '' or what went wrong. */
async function deployPush(commit, classIds, termSwitch) {
  const part = await partOf(commit, classIds);
  if (part.status.startsWith('deployed')) return '';
  // A run that stopped half way, or failed before, starts again
  if (part.status !== 'committed') await M.TimetableCommit.updateOne({ trackId: part.trackId }, { $set: { status: 'committed' } });
  try {
    const res = await executeDeployPipeline(part.trackId, { termSwitch, actor: ACTOR });
    return res.ok ? '' : res.error || 'The timetable could not go live';
  } catch (err) {
    return err.message;
  }
}

async function deploy(ctx) {
  const { classes, to, rollover } = ctx;
  const pushes = await pushesOf([to]);
  const groups = new Map();
  for (const cls of classes.filter(c => !isClosedClass(ctx, c._id))) {
    const push = pushes.get(String(cls._id));
    if (!push || !LIVE.includes(push.commit.status)) throw new Error(`The timetable push of ${cls.name} is not there any more`);
    const id = push.commit.trackId;
    groups.set(id, { commit: push.commit, classes: [...(groups.get(id)?.classes || []), cls] });
  }
  const failed = [];
  for (const group of groups.values()) {
    const problem = await deployPush(group.commit, group.classes.map(c => c._id), ctx.termSwitch);
    if (problem) failed.push(...group.classes.map(cls => ({ cls, problem })));
  }
  if (failed.length) {
    await M.ClassTerm.updateMany({ termId: to.trackId, classId: { $in: failed.map(f => f.cls._id) } }, { $set: { attendanceOpen: false, closedReason: failed[0].problem.slice(0, 500) } });
    rollover.notReady = [...new Set([...rollover.notReady, ...failed.map(f => String(f.cls._id))])];
    rollover.error = `Not live: ${failed.map(f => `${f.cls.name} (${f.problem})`).join('; ')}`.slice(0, 2000);
    await rollover.save();
  }
  const without = classes.filter(c => isClosedClass(ctx, c._id));
  for (const cls of without) await leaveWithoutTimetable(ctx, cls);
  // The live number of a push that was split differs from the one saved at the switch
  for (const [classId, push] of await pushesOf([to])) {
    if (push.commit.status.startsWith('deployed')) await M.ClassTerm.updateOne({ classId, termId: to.trackId }, { $set: { commitTrackId: push.commit.trackId } });
  }
  return { live: classes.length - without.length, notLive: without.length };
}

/** Trust scores and device locks start again. The history of each student stays. */
async function resetTrust(ctx) {
  if (!ctx.from) return { students: 0 }; // the first semester of a batch: there is nothing to start again from
  const { trust } = await getSettings(['trust']) || {};
  const start = Number.isFinite(Number(trust?.startScore)) ? Math.min(100, Math.max(0, Number(trust.startScore))) : 100;
  const students = await M.Student.find({ classId: { $in: ctx.classIds } }).select('_id trackId trust').lean();
  const refKey = `TERM_RESET:${ctx.to.trackId}:${ctx.rollover.trackId}`;
  await inGroups(students, GROUP, async group => {
    await inGroups(group, AT_ONCE, few => Promise.all(few.map(s => applyTrustEvent({
      studentId: s._id, studentTrackId: s.trackId || String(s._id), type: 'ADMIN_RESET', delta: start - (s.trust?.score ?? start), refKey, reason: `${nameOf(ctx.to)} began`, actor: 'system'
    }))));
    // The event is saved before the student. A server that stopped in between left the old score on the student
    await M.Student.updateMany({ _id: { $in: group.map(s => s._id) }, $or: [{ 'trust.score': { $ne: start } }, { 'trust.lockedUntil': { $ne: null } }] },
      { $set: { 'trust.score': start, 'trust.band': computeTrustBand(start, trust?.bands), 'trust.lockedUntil': null, 'trust.lockReason': '', 'trust.lockEventId': '' } });
  });
  return { students: students.length };
}

/** Everything that was arranged for lessons of the old timetable, from the first day on. Leave and OD requests stay. */
async function clearAhead(ctx) {
  const { classIds, to } = ctx;
  const from = to.startDate;
  const reason = `${nameOf(to)} of batch ${to.batch} begins on ${from}, with a new timetable.`;
  const pushes = await withdrawOld(classIds, to.trackId, reason);
  const swaps = await classSwap.endFrom(classIds, from, reason);
  if (M.CampusEventSlot) {
    await M.CampusEventSlot.updateMany(
      { classIds: { $in: classIds.map(String) }, date: { $gte: from }, status: { $in: ['planned', 'applied', 'refused'] } },
      { $set: { status: 'released', skipReason: reason } }
    );
  }

  const changes = await M.Override.find({ classId: { $in: classIds }, date: onOrAfter(from), status: { $in: ['tentative', 'confirmed'] } }).lean();
  await M.Override.updateMany({ _id: { $in: changes.map(o => o._id) } }, { $set: { status: 'released' } });
  const told = new Set(changes.map(o => o.substituteTeacher?.trackId).filter(Boolean));

  const inside = new Set(classIds.map(String));
  const waiting = { $in: ['pending', 'requested', 'accepted', 'confirmed'] };
  const affected = s => s.date >= from && inside.has(String(s.classId || '')) && waiting.$in.includes(s.status);
  const leaves = await M.TeacherLeaveRequest.find({ substitutions: { $elemMatch: { classId: { $in: classIds }, date: { $gte: from }, status: waiting } } }).select('teacherTrackId substitutions').lean();
  let duties = 0;
  for (const leave of leaves) {
    const mine = leave.substitutions.filter(affected);
    mine.forEach(s => told.add(s.substituteTeacherTrackId));
    duties += mine.length;
    // Only these rows: an old request that lacks a field must not stop the switch
    await M.TeacherLeaveRequest.updateOne({ _id: leave._id }, { $set: { 'substitutions.$[s].status': 'cancelled', 'substitutions.$[s].rejectionReason': reason } },
      { arrayFilters: [{ 's.date': { $gte: from }, 's.classId': { $in: classIds }, 's.status': waiting }] });
    await tellTeacher(leave.teacherTrackId, `The substitutes for your leave from ${from} on were released: ${reason} Check which classes you have on those days now.`, `term-ahead:${ctx.rollover.trackId}:leave:${leave._id}`);
  }
  for (const trackId of told) await tellTeacher(trackId, `You no longer cover classes of batch ${to.batch} from ${from} on. ${reason}`, `term-ahead:${ctx.rollover.trackId}:cover:${trackId}`);

  // Made again from the new timetable when somebody opens the month
  const month = await M.MxmDay.deleteMany({ classId: { $in: classIds }, date: { $gte: from }, env: 'production' });
  await M.DayInstance.deleteMany({ classId: { $in: classIds }, date: { $gte: from } });
  const sections = new Map((await M.SectionTimetable.find({ classId: { $in: classIds } }).lean()).map(s => [String(s.classId), s]));
  const draftsLeft = [];
  for (const cls of ctx.classes) {
    try {
      await startMainAgain({ cls, section: sections.get(String(cls._id)) || {}, reason: setAsideFor(ctx), actor: ACTOR });
    } catch (err) { // a draft is not live: the portal does not stay closed for it
      console.warn('[semester switch] main draft not renewed', cls.name, err.name);
      draftsLeft.push(cls.name);
    }
  }
  return { pushes: pushes.length, swaps, changes: changes.length, duties, monthDays: month.deletedCount, draftsLeft };
}

async function refresh(ctx) {
  invalidateSettingsCache();
  invalidateEffectiveCache();
  await remakeSessions(ctx);
  const students = await M.Student.find({ classId: { $in: ctx.classIds } }).select('_id trackId').lean();
  await inGroups(students, GROUP, group => computeStudentsAttendance(group.map(s => s.trackId || String(s._id))));
  // Boards read the room of the new timetable. The ones of the old rooms are told too
  const rooms = new Set((await copiesOf(ctx)).flatMap(c => Object.values(c.closing?.section?.slots || {}).map(s => s && String(s.roomId || ''))).filter(Boolean));
  const { forcePushRoomContext } = require('../bellScheduler');
  await inGroups([...rooms], AT_ONCE, few => Promise.allSettled(few.map(id => forcePushRoomContext(id))));
  return { students: students.length, rooms: rooms.size };
}

/** Compares each class with its copy and with its push. Any difference keeps the portal closed. */
async function verify(ctx) {
  const { classes, classIds, from, to } = ctx;
  const [copies, sections, students, current, results, pushes, terms, own] = await Promise.all([
    copiesOf(ctx), M.SectionTimetable.find({ classId: { $in: classIds } }).lean(),
    M.Student.aggregate([{ $match: { classId: { $in: classIds } } }, { $group: { _id: '$classId', n: { $sum: 1 } } }]),
    M.Assignment.find({ classId: { $in: classIds.map(String) }, endedAt: null }).select('classId termId subjectId teacherId').lean(),
    M.TermResult.aggregate([{ $match: { termId: ctx.savedIn } }, { $group: { _id: '$classId', n: { $sum: 1 } } }]),
    pushesOf([to]), M.Term.find({ batch: to.batch }).lean(), M.ClassTerm.find({ termId: to.trackId, classId: { $in: classIds } }).lean()
  ]);
  const wrong = [];
  const same = (name, what, is, should) => { if (is !== should) wrong.push(`${name}: ${what} ${is}, expected ${should}`); };
  const nOf = (rows, id) => rows.find(r => String(r._id) === String(id))?.n || 0;
  const status = id => terms.find(t => t.trackId === id)?.status;
  same(to.batch, nameOf(to), status(to.trackId), 'active');
  if (from) same(to.batch, nameOf(from), status(from.trackId), 'correcting');
  for (const cls of classes) {
    const id = String(cls._id);
    const copy = copies.find(c => String(c.classId) === id)?.closing || {};
    const section = sections.find(s => String(s.classId) === id);
    const open = own.find(c => String(c.classId) === id)?.attendanceOpen !== false;
    const grid = (open && pushes.get(id)?.row.grid) || [];
    same(cls.name, 'semester', cls.sem, toRoman(to.semester));
    same(cls.name, 'students', nOf(students, id), copy.students);
    if (from) same(cls.name, 'results', nOf(results, id), copy.results);
    same(cls.name, 'lessons', lessonsOf(section), slotsToGrid(grid).length);
    const mine = current.filter(a => a.classId === id);
    if (from) same(cls.name, 'assignments of an old semester', mine.filter(a => a.termId !== to.trackId).length, 0);
    const pairs = new Set(grid.filter(s => s.subjectId && s.teacherId).map(s => `${s.subjectId} ${s.teacherId}`));
    const missing = [...pairs].filter(p => !mine.some(a => `${a.subjectId} ${a.teacherId}` === p));
    same(cls.name, 'missing assignments', missing.length, 0);
  }
  if (wrong.length) throw new Error(`The counts do not match. ${wrong.join('; ')}`);
  return { classes: classes.length };
}

const FORWARD = [
  ['lock', closePortal], ['check', check], ['backup', backUp], ['results', saveResults], ['switch', switchTerm], ['assignments', endAssignments],
  ['deploy', deploy], ['trust', resetTrust], ['ahead', clearAhead], ['refresh', refresh], ['verify', verify]
];

module.exports = { FORWARD, SECTION, deployPush, CATCH_UP_DAYS };
