'use strict';

/** The Review screen (card A1.2): what would move, and what looks unfinished. Counts only. */
const M = require('../../models');
const map = require('./dataMap');
const { buildContext, modelByName } = require('./context');
const { loadJob, EDITABLE, ArchiveError, finalSemester } = require('./batches');
const { normalizeYearRange } = require('../../utils/yearFormat');

/** Map entries a batch run removes or takes rows out of. */
const moving = () => map.filter(e => e.action === 'delete' || e.action === 'pull');

async function countAll(ctx) {
  const counts = {};
  for (const entry of moving()) counts[entry.model] = await modelByName(entry.model).countDocuments(entry.select(ctx));
  return counts;
}

async function finalSemesterStart(batch) {
  const final = finalSemester(batch);
  if (!final) return null;
  const years = await M.Year.find({}).lean();
  const doc = years.find(y => normalizeYearRange(y.academicYear) === normalizeYearRange(final.academicYear));
  const entry = doc && (doc.semesterDates || []).find(s => s.year === final.year && s.semester === final.semester);
  return entry && entry.startDate ? new Date(entry.startDate).toISOString().slice(0, 10) : null;
}

/** Scheduled periods of the final semester that nobody marked. */
async function unmarkedSessions(ctx, batch, now) {
  const from = await finalSemesterStart(batch);
  const to = now.toISOString().slice(0, 10);
  const filter = { classId: { $in: ctx.classRefs }, status: 'scheduled', date: from ? { $gte: from, $lte: to } : { $lte: to } };
  const sessions = await M.ClassSession.find(filter).select('_id').lean();
  if (!sessions.length) return 0;
  const marked = await M.ClassAttendance.find({ classId: { $in: ctx.classRefs } }).select('periods.sessionId').lean();
  const done = new Set(marked.flatMap(d => (d.periods || []).map(p => String(p.sessionId || ''))));
  return sessions.filter(s => !done.has(String(s._id))).length;
}

async function run(jobId, now = new Date()) {
  const job = await loadJob(jobId);
  if (!EDITABLE.includes(job.status)) throw new ArchiveError(409, 'NOT_EDITABLE', 'This archive can no longer be changed');
  const ctx = await buildContext(job);

  const [counts, leaves, onDuty, unmarked] = await Promise.all([
    countAll(ctx),
    M.LeaveRequest.countDocuments({ studentId: { $in: ctx.graduateIds }, status: 'Pending' }),
    M.ODRequest.countDocuments({ studentId: { $in: ctx.graduateIds }, status: { $in: ['pending', 'awaiting_outcome'] } }),
    unmarkedSessions(ctx, job.batch, now)
  ]);
  const undecided = ctx.students.length - ctx.graduates.length - ctx.arrears.length;
  const warnings = [
    { code: 'NO_OUTCOME', count: undecided },
    { code: 'PENDING_LEAVES', count: leaves + onDuty },
    { code: 'UNMARKED_SESSIONS', count: unmarked }
  ].filter(w => w.count > 0);
  const ready = undecided === 0 && ctx.graduates.length > 0;

  const result = { counts, warnings, graduates: ctx.graduates.length, arrears: ctx.arrears.length, classes: ctx.classes.length, ready };
  await M.ArchiveJob.updateOne({ _id: job._id }, { $set: {
    status: ready ? 'ready' : 'reviewing',
    dryRun: { counts, warnings: warnings.map(w => w.code), at: now }
  } });
  return result;
}

module.exports = { run, countAll, moving };
