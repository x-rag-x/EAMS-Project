'use strict';

/** Batches, readiness and drafts (card A1.1). */
const M = require('../../models');
const { normalizeYearRange } = require('../../utils/yearFormat');
const { percentagesByTrackId } = require('../students/attendance');
const { logAction } = require('../../utils/logAction');
const { buildContext } = require('./context');

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];
const EDITABLE = ['draft', 'reviewing', 'ready'];

class ArchiveError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
    this.publicMessage = message;
  }
}

/** The last semester of a batch such as "2022-2026", and the academic year it falls in. */
function finalSemester(batch) {
  const m = /^(\d{4})-(\d{2}|\d{4})$/.exec(String(batch || '').trim());
  if (!m) return null;
  const start = Number(m[1]);
  const end = Number(m[2].length === 2 ? m[1].slice(0, 2) + m[2] : m[2]);
  const years = end - start;
  if (years < 1 || years > 4) return null;
  return { academicYear: `${end - 1}-${end}`, year: ROMAN[years - 1], semester: ROMAN[years * 2 - 1], number: years * 2 };
}

const semNumber = value => {
  const text = String(value || '').trim().toUpperCase();
  const roman = ROMAN.indexOf(text);
  return roman >= 0 ? roman + 1 : Number(text.replace(/\D/g, '')) || null;
};

async function endOfCourse(batch, classes) {
  const final = finalSemester(batch);
  if (!final) return null;
  if (classes.some(c => semNumber(c.sem) && semNumber(c.sem) < final.number)) return null;
  const years = await M.Year.find({}).lean();
  const doc = years.find(y => normalizeYearRange(y.academicYear) === normalizeYearRange(final.academicYear));
  const entry = doc && (doc.semesterDates || []).find(s => s.year === final.year && s.semester === final.semester);
  return entry && entry.endDate ? new Date(entry.endDate) : null;
}

const openClasses = () => M.Class.find({ status: { $ne: 'archived' } }).lean();
const openJobOf = batch => M.ArchiveJob.findOne({ batch, status: { $in: [...EDITABLE, 'running', 'failed'] } }).lean();

async function list(now = new Date()) {
  const classes = await openClasses();
  const byBatch = new Map();
  for (const c of classes) byBatch.set(c.batch, [...(byBatch.get(c.batch) || []), c]);
  // A run that stopped near the end has already marked its classes; it must still be found.
  const unfinished = await M.ArchiveJob.find({ status: { $in: ['running', 'failed'] } }).lean();
  for (const job of unfinished) {
    if (!byBatch.has(job.batch)) byBatch.set(job.batch, await M.Class.find({ _id: { $in: job.classIds } }).lean());
  }
  const out = [];
  for (const [batch, list_] of byBatch) {
    const [ends, job, students] = await Promise.all([
      endOfCourse(batch, list_),
      openJobOf(batch),
      M.Student.countDocuments({ classId: { $in: list_.map(c => c._id) } })
    ]);
    out.push({
      batch,
      classes: list_.length,
      students,
      depts: [...new Set(list_.map(c => c.deptCode || c.deptName).filter(Boolean))],
      endsAt: ends,
      jobId: job ? String(job._id) : null,
      jobStatus: job ? job.status : null,
      arrears: job ? (job.outcomes || []).filter(o => o.outcome === 'arrear').length : null,
      draftBy: job ? job.createdBy || '' : '',
      draftAt: job ? job.updatedAt || job.createdAt || null : null,
      state: job ? 'draft' : ends && ends <= now ? 'ready' : 'not_yet'
    });
  }
  return out.sort((a, b) => a.batch.localeCompare(b.batch));
}

async function loadJob(jobId) {
  const job = await M.ArchiveJob.findById(jobId).lean();
  if (!job) throw new ArchiveError(404, 'NOT_FOUND', 'No such archive draft');
  return job;
}

async function editableJob(jobId) {
  const job = await loadJob(jobId);
  if (!EDITABLE.includes(job.status)) throw new ArchiveError(409, 'NOT_EDITABLE', 'This archive can no longer be changed');
  return job;
}

async function createJob({ batch, readyReason }, by, now = new Date()) {
  const classes = (await openClasses()).filter(c => c.batch === normalizeYearRange(batch));
  if (!classes.length) throw new ArchiveError(404, 'NOT_FOUND', 'No such batch');
  const name = classes[0].batch;
  const existing = await openJobOf(name);
  if (existing) return existing;

  const ends = await endOfCourse(name, classes);
  const ready = ends && ends <= now;
  const reason = String(readyReason || '').trim();
  if (!ready && !reason) throw new ArchiveError(409, 'NOT_READY', 'The course has not ended. Give a reason to mark it ready by hand');

  const job = await M.ArchiveJob.create({
    batch: name,
    classIds: classes.map(c => c._id),
    outcomes: [],
    status: 'draft',
    createdBy: by.name,
    ...(ready ? {} : { readyByHand: { reason, by: by.name, at: now } })
  });
  if (!ready) {
    await logAction(by.id, by.name, 'teacher', 'Batch Marked Ready By Hand', name, 'security', 'warn', by.ip || '', by.sessionId || '', { module: 'control', subType: 'action' });
  }
  return job.toObject ? job.toObject() : job;
}

async function view(jobId) {
  const job = await loadJob(jobId);
  const ctx = await buildContext(job);
  const percentages = await percentagesByTrackId(ctx.students.map(s => s.trackId).filter(Boolean));
  const outcome = new Map((job.outcomes || []).map(o => [String(o.studentId), o.outcome]));
  const className = new Map(ctx.classes.map(c => [String(c._id), c.name]));
  const students = ctx.students.map(s => ({
    id: String(s._id),
    name: s.fullName,
    regNo: s.registerNo,
    classId: String(s.classId),
    className: className.get(String(s.classId)) || '',
    attendance: percentages.has(s.trackId) ? percentages.get(s.trackId) : null,
    outcome: outcome.get(String(s._id)) || null
  }));
  return {
    id: String(job._id),
    batch: job.batch,
    status: job.status,
    depts: [...new Set(ctx.classes.map(c => c.deptCode || c.deptName).filter(Boolean))],
    endsAt: await endOfCourse(job.batch, ctx.classes),
    createdBy: job.createdBy || '',
    updatedAt: job.updatedAt || null,
    archiveId: job.archiveId || null,
    readyByHand: job.readyByHand && job.readyByHand.reason ? job.readyByHand : null,
    dryRun: job.dryRun || null,
    classes: ctx.classes.map(c => ({
      id: String(c._id),
      name: c.name,
      students: students.filter(s => s.classId === String(c._id)).length,
      arrears: students.filter(s => s.classId === String(c._id) && s.outcome === 'arrear').length
    })),
    students
  };
}

async function saveOutcomes(job, wanted, by) {
  const merged = new Map((job.outcomes || []).map(o => [String(o.studentId), o]));
  for (const [studentId, outcome] of wanted) merged.set(studentId, { studentId, outcome, setBy: by.name, setAt: new Date() });
  await M.ArchiveJob.updateOne({ _id: job._id }, { $set: { outcomes: [...merged.values()], status: 'draft' } });
}

async function setOutcomes(jobId, changes, by) {
  const job = await editableJob(jobId);
  const ctx = await buildContext(job);
  const inBatch = new Set(ctx.students.map(s => String(s._id)));
  if (changes.some(c => !inBatch.has(String(c.studentId)))) {
    throw new ArchiveError(400, 'NOT_IN_BATCH', 'A student does not belong to this batch');
  }
  await saveOutcomes(job, changes.map(c => [String(c.studentId), c.outcome]), by);
  return { changed: changes.length };
}

/** Marks the listed register numbers as arrears. Answers counts only. */
async function importArrears(jobId, registerNos, by) {
  const job = await editableJob(jobId);
  const ctx = await buildContext(job);
  const byReg = new Map(ctx.students.map(s => [String(s.registerNo).toUpperCase(), String(s._id)]));
  const wanted = [...new Set(registerNos.map(r => String(r).trim().toUpperCase()).filter(Boolean))];
  const matched = wanted.filter(r => byReg.has(r));
  if (matched.length) await saveOutcomes(job, matched.map(r => [byReg.get(r), 'arrear']), by);
  return { matched: matched.length, notFound: wanted.length - matched.length };
}

module.exports = { list, createJob, view, setOutcomes, importArrears, loadJob, finalSemester, endOfCourse, ArchiveError, EDITABLE };
