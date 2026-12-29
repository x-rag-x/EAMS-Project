'use strict';

/**
 * Moves the data of today into terms (scripts/migrateTerms.js). Nothing is written without `apply`.
 * It deletes nothing, guesses no date, and can be run again: what is already right is left alone.
 */
const M = require('../../models');
const { normalizeYearRange } = require('../../utils/yearFormat');
const { toRoman, yearOf } = require('../../utils/semester');
const { todayIST } = require('../../utils/institutionTime');
const { getSettings } = require('../../utils/settingsCache');
const { computeStudentsAttendance } = require('../../utils/attendanceCalculator');
const { standingsOf, judge, minimumOf } = require('../students/standing');
const { knownDates, runningSemesters, addDays } = require('./dates');
const { pick } = require('./termOf');
const { writeResults } = require('./results');
const { duplicateSets, linkSets } = require('./subjectSets');

const GROUP = 500;
const startOf = ymd => new Date(`${ymd}T00:00:00+05:30`);
const refsOf = s => [s.trackId, s.registerNo, String(s._id)].filter(Boolean);
const rangeOf = t => ({ $gte: startOf(t.startDate), ...(t.endDate ? { $lt: startOf(addDays(t.endDate, 1)) } : {}) });

async function inGroups(list, run) {
  for (let i = 0; i < list.length; i += GROUP) await run(list.slice(i, i + GROUP));
}

/** Registers, periods held and periods present; with `by`, one row for each value of it. */
async function totals(match, by = null) {
  const rows = await M.ClassAttendance.aggregate([
    { $match: match },
    { $project: { termId: 1, 'periods.periodNumbers': 1, 'periods.subjectTrackId': 1, 'periods.records.studentTrackId': 1, 'periods.records.status': 1 } },
    { $unwind: { path: '$periods', preserveNullAndEmptyArrays: true } },
    { $set: { n: { $max: [1, { $size: { $ifNull: ['$periods.periodNumbers', []] } }] } } },
    { $unwind: { path: '$periods.records', preserveNullAndEmptyArrays: true } },
    { $group: {
      _id: by,
      docs: { $addToSet: '$_id' },
      held: { $sum: { $cond: [{ $gt: ['$periods.records.status', null] }, '$n', 0] } },
      present: { $sum: { $cond: [{ $eq: ['$periods.records.status', 'P'] }, '$n', 0] } }
    } },
    { $project: { registers: { $size: '$docs' }, held: 1, present: 1 } }
  ]).allowDiskUse(true);
  return rows;
}
const sumOf = rows => rows.reduce((s, r) => ({ registers: s.registers + r.registers, held: s.held + r.held, present: s.present + r.present }), { registers: 0, held: 0, present: 0 });
const same = (a, b) => a.registers === b.registers && a.held === b.held && a.present === b.present;

/** The terms a batch should have, or what stops it. */
async function planBatch(batch, semesters) {
  const classes = await M.Class.find({ batch: { $in: [batch, `${batch.slice(0, 5)}${batch.slice(-2)}`] } }).select('_id trackId name status').lean();
  const refs = classes.flatMap(c => [String(c._id), c.trackId]).filter(Boolean);
  const plan = { batch, classes, refs, terms: [], problems: [] };
  const found = [...semesters];
  if (found.length !== 1 || !found[0]) {
    plan.problems.push(`The classes of the batch are in different semesters: ${found.map(s => toRoman(s) || 'none').join(', ')}. Correct them first.`);
    return plan;
  }
  plan.current = found[0];
  const known = await knownDates(batch);
  const active = [...known.values()].find(k => k.status === 'active');
  if (active && active.semester !== plan.current) {
    plan.problems.push(`The running term is semester ${toRoman(active.semester)}, but the classes are in ${toRoman(plan.current)}.`);
    return plan;
  }
  const dated = [];
  for (let s = plan.current; s >= 1 && known.has(s); s--) dated.unshift(known.get(s));
  if (!dated.length) {
    plan.problems.push(`The start date of semester ${toRoman(plan.current)} is missing.`);
    return plan;
  }
  dated.forEach((k, i) => { if (i && k.startDate <= dated[i - 1].startDate) plan.problems.push(`Semester ${toRoman(k.semester)} starts on ${k.startDate}, not after semester ${toRoman(k.semester - 1)}.`); });
  if (dated.at(-1).startDate > todayIST()) plan.problems.push(`Semester ${toRoman(plan.current)} is running, but its start date ${dated.at(-1).startDate} is still to come.`);
  const early = await M.ClassAttendance.countDocuments({ classId: { $in: refs }, date: { $lt: startOf(dated[0].startDate) } });
  if (early) plan.problems.push(`${early} registers are older than ${dated[0].startDate}, the first date known. ${dated[0].semester > 1 ? `Enter the start date of semester ${toRoman(dated[0].semester - 1)}.` : 'Correct the start date of semester I.'}`);
  plan.terms = dated.map((k, i) => ({
    ...k, batch, yearOfStudy: yearOf(k.semester),
    endDate: dated[i + 1] ? addDays(dated[i + 1].startDate, -1) : '',
    status: ['correcting', 'closed'].includes(k.status) ? k.status : k.semester === plan.current ? 'active' : 'closed'
  }));
  for (const t of plan.terms) {
    for (const d of await duplicateSets(t)) plan.problems.push(`${d.name || 'A department'} has ${d.sets.length} subject sets for semester ${toRoman(t.semester)} (${d.sets.join(', ')}). Keep one of them.`);
  }
  return plan;
}

/** Each correction of the students of a batch with the term of the day it was made. */
async function correctionsOf(plan, students) {
  const rows = await M.AttendanceAdjustment.find({ studentId: { $in: students.map(s => s._id) } }).select('studentId deltaPct semester termId appliedAt createdAt').lean();
  return rows.map(r => {
    const term = pick(plan.terms, todayIST(r.appliedAt || r.createdAt));
    return { ...r, saved: { semester: r.semester, termId: r.termId }, term, semester: term ? term.semester : null };
  });
}

/** The percentage a student has today, and the one of the running term alone. Lists only those that differ. */
async function changedPercentages(plan, students, corrections) {
  const term = plan.terms.find(t => t.semester === plan.current);
  const [before, now] = await Promise.all([
    standingsOf(students),
    totals({ classId: { $in: plan.refs }, date: { $gte: startOf(term.startDate), $lt: startOf(todayIST()) } }, '$periods.records.studentTrackId')
  ]);
  const sums = new Map(now.map(r => [r._id, r]));
  return students.flatMap(s => {
    const mine = refsOf(s).map(ref => sums.get(ref)).filter(Boolean);
    const correction = corrections.filter(c => c.semester === plan.current && String(c.studentId) === String(s._id)).reduce((n, c) => n + (Number(c.deltaPct) || 0), 0);
    const after = judge({ held: mine.reduce((n, r) => n + r.held, 0), present: mine.reduce((n, r) => n + r.present, 0), correction, minimum: term.minAttendance }).pct;
    const old = before.get(String(s._id))?.pct ?? null;
    return old === after ? [] : [{ registerNo: s.registerNo, name: s.fullName, before: old, after }];
  });
}

async function saveTerms(plan) {
  // The closed ones first: only one term of a batch may be running
  for (const t of [...plan.terms].sort((a, b) => (a.status === 'active') - (b.status === 'active'))) {
    const doc = await M.Term.findOne({ batch: plan.batch, semester: t.semester }) || new M.Term({ batch: plan.batch, semester: t.semester });
    const fresh = doc.isNew || doc.status === 'planned';
    doc.startDate = t.startDate;
    doc.plannedEnd = t.plannedEnd || '';
    doc.endDate = t.endDate;
    if (fresh) Object.assign(doc, { status: t.status, regulation: t.regulation, minAttendance: t.minAttendance });
    if (doc.isModified()) {
      doc.history.push({ at: new Date(), by: 'Term migration', change: 'migrated', to: t.startDate });
      await doc.save();
    }
    t.trackId = doc.trackId;
  }
}

async function tag(plan, corrections) {
  const counts = { registers: 0, corrections: 0, versions: 0, commits: 0, assignments: 0, subjectSets: 0, exams: 0 };
  const classIds = plan.classes.map(c => c._id);
  for (const t of plan.terms) {
    const id = t.trackId;
    const set = { termId: id, sem: t.semester, year: t.yearOfStudy };
    counts.registers += (await M.ClassAttendance.updateMany(
      { classId: { $in: plan.refs }, date: rangeOf(t), $or: [{ termId: { $ne: id } }, { sem: { $ne: t.semester } }, { year: { $ne: t.yearOfStudy } }] }, { $set: set }
    )).modifiedCount;
    const where = { batch: plan.batch, semester: toRoman(t.semester), termId: { $ne: id } };
    counts.subjectSets += await linkSets({ batch: plan.batch, semester: t.semester, trackId: id });
    counts.exams += (await M.Exam.updateMany(where, { $set: { termId: id } })).modifiedCount;
  }
  const todo = corrections.filter(c => c.term && (c.saved.termId !== c.term.trackId || c.saved.semester !== c.semester));
  await inGroups(todo, group => M.AttendanceAdjustment.bulkWrite(group.map(c => ({ updateOne: { filter: { _id: c._id }, update: { $set: { termId: c.term.trackId, semester: c.semester } } } }))));
  counts.corrections = todo.length;

  const dayOf = v => v.effectiveDateKey || todayIST(v.effectiveDate || v.publishedAt || v.committedAt || v.createdAt);
  const tagEach = async (Model, rows) => {
    const ops = rows.flatMap(r => {
      const term = pick(plan.terms, dayOf(r));
      return term && r.termId !== term.trackId ? [{ updateOne: { filter: { _id: r._id }, update: { $set: { termId: term.trackId } } } }] : [];
    });
    await inGroups(ops, group => Model.bulkWrite(group));
    return ops.length;
  };
  const fields = 'classId classIds termId effectiveDateKey effectiveDate publishedAt committedAt createdAt';
  counts.versions = await tagEach(M.TimetableVersion, await M.TimetableVersion.find({ classId: { $in: classIds }, type: 'production' }).select(fields).lean());
  // A push that covers several batches belongs to no single term
  const own = new Set(classIds.map(String));
  const commits = await M.TimetableCommit.find({ classIds: { $in: classIds } }).select(fields).lean();
  counts.commits = await tagEach(M.TimetableCommit, commits.filter(c => c.classIds.every(id => own.has(String(id)))));
  const running = plan.terms.find(t => t.status === 'active');
  if (running) counts.assignments = (await M.Assignment.updateMany({ classId: { $in: plan.refs }, termId: { $in: [null, ''] }, endedAt: null }, { $set: { termId: running.trackId } })).modifiedCount;
  return counts;
}

/**
 * @param {{ apply?: boolean, backup?: () => Promise<any> }} [options] `backup` runs before the first write
 * @returns {Promise<{ applied: boolean, ok: boolean, batches: Array, problems: string[] }>}
 */
async function migrateTerms({ apply = false, backup = null } = {}) {
  const plans = [];
  for (const [batch, semesters] of await runningSemesters()) plans.push(await planBatch(batch, semesters));
  const problems = plans.flatMap(p => p.problems.map(text => `${p.batch}: ${text}`));

  // Registers of a class that no longer exists, or of an archived batch, belong to no batch here
  const known = plans.flatMap(p => p.refs);
  const orphans = await M.ClassAttendance.countDocuments({ classId: { $nin: known } });
  if (orphans) problems.push(`${orphans} registers belong to a class that no longer exists or whose batch has ended.`);

  const [settings, year] = await Promise.all([getSettings(['academic']), M.Year.findOne({ isCurrent: true }).select('batches').lean()]);
  const regulations = new Map((year?.batches || []).map(b => [normalizeYearRange(b.batch), b.regulation || '']));
  const report = { applied: false, ok: !problems.length, problems, batches: [] };

  for (const plan of plans) {
    const before = sumOf(await totals({ classId: { $in: plan.refs } }));
    const row = { batch: plan.batch, current: plan.current || null, before, terms: [], problems: plan.problems };
    report.batches.push(row);
    plan.row = row;
    if (plan.problems.length) continue;
    const regulation = regulations.get(plan.batch) || '';
    plan.terms.forEach(t => Object.assign(t, { regulation, minAttendance: minimumOf(settings?.academic || {}, regulation) }));
    plan.students = await M.Student.find({ classId: { $in: plan.classes.map(c => c._id) } }).select('trackId registerNo fullName').lean();
    plan.corrections = await correctionsOf(plan, plan.students);
    for (const t of plan.terms) {
      const where = { classId: { $in: plan.refs }, date: rangeOf(t) };
      const [sum, repaired] = await Promise.all([totals(where).then(sumOf), M.ClassAttendance.countDocuments({ ...where, sem: { $ne: t.semester } })]);
      row.terms.push({ semester: t.semester, startDate: t.startDate, endDate: t.endDate, status: t.status, ...sum, repaired });
    }
    row.after = sumOf(row.terms);
    row.equal = same(row.before, row.after);
    row.correctionsWithoutTerm = plan.corrections.filter(c => !c.term).length;
    row.changed = await changedPercentages(plan, plan.students, plan.corrections);
    if (!row.equal) problems.push(`${plan.batch}: the totals of the terms differ from the totals of the batch.`);
  }
  report.ok = !problems.length;
  if (!apply || !report.ok) return report;

  if (backup) await backup();
  for (const plan of plans) {
    await saveTerms(plan);
    plan.row.tagged = await tag(plan, plan.corrections);
    plan.row.results = 0;
    plan.row.unknownStudents = 0;
    for (const t of plan.terms.filter(x => x.status === 'closed')) {
      const { results, unknown } = await writeResults(t, { final: true });
      plan.row.unknownStudents += unknown.length;
      plan.row.results += results;
    }
    await inGroups(plan.students.map(s => s.trackId || String(s._id)), group => computeStudentsAttendance(group));
    plan.row.after = sumOf(await totals({ classId: { $in: plan.refs }, termId: { $in: plan.terms.map(t => t.trackId) } }));
    plan.row.equal = same(plan.row.before, plan.row.after);
    if (!plan.row.equal) problems.push(`${plan.batch}: the totals after the migration differ from those before.`);
  }
  return { ...report, applied: true, ok: !problems.length };
}

module.exports = { migrateTerms };
