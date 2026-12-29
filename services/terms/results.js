'use strict';

/**
 * The numbers of one student in one term. While a term runs, and during its 15 correction days, they are worked out
 * from the registers (services/students/standing.js). When it closes they are saved once as TermResult and never move.
 */
const M = require('../../models');
const { judge, minimumOf, standingsOf } = require('../students/standing');
const { getSettings } = require('../../utils/settingsCache');
const { isClosed, termsOfBatch } = require('./termOf');

const GROUP = 500;
const refsOf = s => [s.trackId, s.registerNo, String(s._id)].filter(Boolean);
const isId = v => /^[0-9a-f]{24}$/i.test(String(v));

const classesOfTerm = term => M.Class.find({ batch: { $in: [term.batch, `${term.batch.slice(0, 5)}${term.batch.slice(-2)}`] } }).select('_id trackId name').lean();

/** The trust score and lock of now, enough to put them back when a switch is undone. */
function trustOf(trust = {}) {
  const lockedUntil = trust.lockedUntil || null;
  return {
    score: trust.score ?? null, band: trust.band || '', lockedUntil, locked: Boolean(lockedUntil && new Date(lockedUntil) > new Date()),
    lockReason: trust.lockReason || '', lockEventId: trust.lockEventId || ''
  };
}

/** The minimum a term is judged by: its own once it is over, the settings of its regulation while it runs. */
async function minimumOfTerm(term) {
  if (term.status !== 'active' && Number.isFinite(term.minAttendance)) return term.minAttendance;
  const { academic } = await getSettings(['academic']) || {};
  return minimumOf(academic || {}, term.regulation);
}

/** Corrections of a term, summed per student _id. */
async function correctionsIn(termId, studentIds) {
  const rows = await M.AttendanceAdjustment.aggregate([
    { $match: { termId, ...(studentIds ? { studentId: { $in: studentIds } } : {}) } },
    { $group: { _id: '$studentId', total: { $sum: '$deltaPct' } } }
  ]);
  return new Map(rows.map(r => [String(r._id), r.total]));
}

/** Periods held and present per student and subject, from the registers of a term. */
function sumsOf(term, refs) {
  const named = refs ? { 'periods.records.studentTrackId': { $in: refs } } : {};
  return M.ClassAttendance.aggregate([
    { $match: { termId: term.trackId, ...named } },
    { $sort: { date: 1 } },
    { $project: { classId: 1, 'periods.periodNumbers': 1, 'periods.subjectTrackId': 1, 'periods.records.studentTrackId': 1, 'periods.records.status': 1 } },
    { $unwind: '$periods' },
    { $set: { n: { $max: [1, { $size: { $ifNull: ['$periods.periodNumbers', []] } }] } } },
    { $unwind: '$periods.records' },
    ...(refs ? [{ $match: named }] : []),
    { $group: {
      _id: { ref: '$periods.records.studentTrackId', subject: '$periods.subjectTrackId' },
      classId: { $last: '$classId' },
      held: { $sum: '$n' }, present: { $sum: { $cond: [{ $eq: ['$periods.records.status', 'P'] }, '$n', 0] } }
    } }
  ]).allowDiskUse(true);
}

/**
 * The numbers of a term, per student who is in one of its registers.
 * @param {object} term
 * @param {{ everyone?: boolean, students?: Array }} [options] `everyone` adds the students of its classes who have no register;
 *   `students` limits it to these
 * @returns {Promise<{ list: Array, unknown: string[] }>} `unknown`: ids in registers that belong to nobody any more
 */
async function computeResults(term, { everyone = false, students: only = null } = {}) {
  const [rows, classes, minimum] = await Promise.all([sumsOf(term, only && only.flatMap(refsOf)), classesOfTerm(term), minimumOfTerm(term)]);
  const refs = [...new Set(rows.map(r => r._id.ref))];
  const or = [{ trackId: { $in: refs } }, { registerNo: { $in: refs } }, { _id: { $in: refs.filter(isId) } }];
  if (everyone) or.push({ classId: { $in: classes.map(c => c._id) } });
  const students = only || await M.Student.find({ $or: or }).select('trackId registerNo classId trust').lean();
  const byRef = new Map(students.flatMap(s => refsOf(s).map(ref => [ref, s])));
  const classOf = new Map(classes.flatMap(c => [[String(c._id), c], [c.trackId, c]]));
  const corrections = await correctionsIn(term.trackId, only && only.map(s => s._id));

  const results = new Map(students.map(s => {
    const cls = classOf.get(String(s.classId || ''));
    return [String(s._id), { student: s, classId: cls?._id || null, className: cls?.name || '', subjects: new Map(), held: 0, present: 0 }];
  }));
  const unknown = new Set();
  for (const r of rows) {
    const student = byRef.get(r._id.ref);
    if (!student) { unknown.add(r._id.ref); continue; }
    const sum = results.get(String(student._id));
    const cls = classOf.get(r.classId);
    if (cls) Object.assign(sum, { classId: cls._id, className: cls.name });
    const subject = sum.subjects.get(r._id.subject) || { subjectTrackId: r._id.subject, held: 0, present: 0 };
    subject.held += r.held; subject.present += r.present;
    sum.held += r.held; sum.present += r.present;
    sum.subjects.set(r._id.subject, subject);
  }
  const list = [...results.values()].map(({ student, subjects, held, present, ...own }) => {
    const standing = judge({ held, present, correction: corrections.get(String(student._id)) || 0, minimum });
    return {
      studentId: student._id, studentTrackId: student.trackId || String(student._id), ...own, subjects: [...subjects.values()],
      held, present, correction: standing.correction, pct: standing.pct, minimum,
      trust: trustOf(student.trust)
    };
  });
  return { list, unknown: [...unknown] };
}

/**
 * Saves the numbers of a term. A result that is final is left alone, so it can run twice.
 * @param {object} term
 * @param {{ final?: boolean, trust?: boolean, everyone?: boolean }} options `trust`: also keep the trust score and lock of now
 */
async function writeResults(term, { final = false, trust = false, everyone = false } = {}) {
  const { list, unknown } = await computeResults(term, { everyone });
  const done = new Set((await M.TermResult.find({ termId: term.trackId, final: true }).select('studentId').lean()).map(r => String(r.studentId)));
  const todo = list.filter(r => !done.has(String(r.studentId)));
  for (let i = 0; i < todo.length; i += GROUP) {
    await M.TermResult.bulkWrite(todo.slice(i, i + GROUP).map(({ studentId, trust: now, ...r }) => ({ updateOne: {
      filter: { termId: term.trackId, studentId },
      update: { $set: { ...r, semester: term.semester, final, ...(trust ? { trust: now } : {}) } },
      upsert: true
    } })));
  }
  return { results: list.length, written: todo.length, unknown };
}

const belowOf = r => r.pct !== null && r.pct < r.minimum;

/** The standing of these students in one term, by _id: saved when it is over, worked out while it can still change. */
async function standingsInTerm(students, term) {
  const known = isClosed(term) && term.status === 'closed'
    ? await M.TermResult.find({ termId: term.trackId, studentId: { $in: students.map(s => s._id) } }).lean()
    : (await computeResults(term, { students })).list;
  const byId = new Map(known.map(r => [String(r.studentId), r]));
  const minimum = await minimumOfTerm(term);
  return new Map(students.map(s => {
    const r = byId.get(String(s._id)) || { held: 0, present: 0, correction: 0, pct: null, minimum, subjects: [], className: '' };
    return [String(s._id), {
      held: r.held, present: r.present, rawPct: r.held ? Math.round(r.present / r.held * 1000) / 10 : null,
      correction: r.correction, pct: r.pct, minimum: r.minimum ?? minimum, below: belowOf({ ...r, minimum: r.minimum ?? minimum }), subjects: r.subjects || [], className: r.className || ''
    }];
  }));
}

/**
 * Every semester of a student, the running one first. The running one is what every other page shows.
 * Empty while their batch has no terms.
 */
async function semestersOf(student) {
  const cls = student.classId ? await M.Class.findById(student.classId).select('batch name').lean() : null;
  const own = await M.TermResult.find({ studentId: student._id }).select('termId').lean();
  const current = (await termsOfBatch(cls?.batch || student.batch)).filter(t => t.status !== 'scheduled');
  // Semesters spent in another batch are found through the saved results
  const others = await M.Term.find({ trackId: { $in: own.map(r => r.termId).filter(id => !current.some(t => t.trackId === id)) } }).lean();
  const terms = [...current, ...others].sort((a, b) => b.semester - a.semester);
  const running = (await standingsOf([student])).get(String(student._id));
  const out = [];
  for (const t of terms) {
    const live = t.status === 'active';
    const s = (await standingsInTerm([student], t)).get(String(student._id));
    // Semesters before a lateral-entry student joined have nothing to show
    if (!live && !s.held && !own.some(r => r.termId === t.trackId)) continue;
    const { held, present, rawPct, correction, pct, minimum, below } = live && running ? running : s;
    out.push({
      termId: t.trackId, semester: t.semester, yearOfStudy: t.yearOfStudy, academicYear: t.academicYear, status: live ? 'active' : isClosed(t) ? 'closed' : 'correcting',
      startDate: t.startDate, endDate: t.endDate, correctionClosesOn: t.correctionClosesOn, className: s.className || cls?.name || '',
      held, present, rawPct, correction, pct, minimum, below, final: !live && isClosed(t), subjects: s.subjects
    });
  }
  return out;
}

module.exports = { computeResults, writeResults, standingsInTerm, semestersOf, minimumOfTerm, classesOfTerm };
