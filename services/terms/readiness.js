'use strict';

/**
 * What is still missing before a batch can move to its next semester, class by class. Reads only.
 *
 * A problem blocks the switch, a warning does not. The same list is shown on Manage, on the HOD desk and is checked once
 * more when the maintenance window opens.
 */
const M = require('../../models');
const { normalizeYearRange } = require('../../utils/yearFormat');
const { toRoman } = require('../../utils/semester');
const { detectConflictsV2 } = require('../timetableConflicts');
const { isSetOf } = require('./target');

const LIVE = ['committed', 'deploying', 'failed', 'deployed', 'deployed_with_warnings'];
const WAITING = { pending_approval: 'The timetable is waiting for approval', approved: 'The timetable is approved, and the coordinator has not confirmed it yet' };
const SHOWN_CLASHES = 3;

const classesOf = batch => {
  const norm = normalizeYearRange(batch);
  return M.Class.find({ batch: { $in: [norm, norm.replace(/-\d\d(\d\d)$/, '-$1')] }, status: { $ne: 'archived' } }).sort({ name: 1 }).lean();
};
const written = day => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });

/** Lessons without a subject or a teacher. Fixed activities such as Library need neither (rule ROLE-4). */
function unstaffed(grid) {
  return grid.filter(s => s && !(s.activityId || s.activityLabel || s.kind === 'activity')
    && (!(s.subjectId || s.subject) || /^reserved[:\s-]/i.test(s.subject || '') || !(s.teacherId || s.teacherTrackId || (s.teacher && !/^(tba|unassigned|reserved)$/i.test(s.teacher)))));
}

/** The timetable push of each class for its new semester, the newest first: Map classId -> { row, commit }. */
async function pushesOf(terms) {
  const rows = await M.TimetableCommitClass.find({ termId: { $in: terms.map(t => t.trackId) } }).lean();
  const commits = new Map((await M.TimetableCommit.find({ trackId: { $in: [...new Set(rows.map(r => r.commitTrackId))] }, forNewTerm: true, status: { $nin: ['rejected', 'withdrawn'] } }).lean()).map(c => [c.trackId, c]));
  const best = new Map();
  for (const row of rows) {
    const commit = commits.get(row.commitTrackId);
    const held = best.get(String(row.classId));
    if (commit && (!held || commit.seq > held.commit.seq)) best.set(String(row.classId), { row, commit });
  }
  return best;
}

function subjectProblem(set, term) {
  if (!set) return `No subject set for Sem ${toRoman(term.semester)} yet`;
  return set.status === 'Locked' ? null : `The subject set is not locked yet (${set.status.replace('_', ' ')})`;
}

function pushProblem(push, term) {
  if (!push) return 'No timetable was submitted';
  if (!LIVE.includes(push.commit.status)) return WAITING[push.commit.status] || 'The timetable is not approved';
  if (push.commit.effectiveDateKey !== term.startDate) return `The timetable is for ${written(push.commit.effectiveDateKey)}, the semester starts on ${written(term.startDate)}`;
  return null;
}

/** Teacher and room clashes on the first day, across every batch that moves and the live timetables of the others. */
async function clashesOf(rows, dateKey, moving) {
  const byPush = new Map();
  for (const r of rows.filter(x => x.push && LIVE.includes(x.push.commit.status))) {
    const id = r.push.commit.trackId;
    if (!byPush.has(id)) byPush.set(id, { workspaceId: r.push.commit.workspaceId, classIds: [] });
    byPush.get(id).classIds.push(r.classId);
  }
  const found = new Map();
  for (const { workspaceId, classIds } of byPush.values()) {
    const all = await detectConflictsV2({ workspaceId, classIds, checkUnresolved: true, on: { dateKey, moving } });
    for (const c of all.filter(x => x.severity === 'hard')) {
      const id = String(c.classId);
      found.set(id, [...(found.get(id) || []), c.message]);
    }
  }
  return found;
}

/**
 * The list for some batches that start on the same day.
 * @param {Array<{batch: string, term: object}>} items every batch that moves in the same window
 * @returns {Promise<Map<string, {ready: boolean, classes: Array}>>} by batch
 */
async function readinessOf(items) {
  const terms = items.map(i => i.term);
  const moving = new Map(items.map(i => [i.term.batch, i.term]));
  const [pushes, sets, plans, lists] = await Promise.all([
    pushesOf(terms),
    M.SemesterSubjectSet.find({ batch: { $in: terms.map(t => t.batch) } }).select('trackId termId batch semester deptId classIds status').lean(),
    M.ClassTerm.find({ termId: { $in: terms.map(t => t.trackId) } }).select('classId plan').lean(),
    Promise.all(terms.map(t => classesOf(t.batch)))
  ]);
  const planOf = new Map(plans.map(p => [String(p.classId), p.plan || {}]));
  const out = new Map();
  for (const [i, term] of terms.entries()) {
    const rows = lists[i].map(cls => {
      const set = sets.find(s => isSetOf(s, term) && String(s.deptId) === String(cls.deptId) && (!(s.classIds || []).length || s.classIds.some(id => String(id) === String(cls._id))));
      return { classId: String(cls._id), name: cls.name, deptId: String(cls.deptId), deptName: cls.deptName, cls, set, push: pushes.get(String(cls._id)) || null };
    });
    const clashes = await clashesOf(rows, term.startDate, moving);
    const classes = rows.map(({ cls, set, push, ...row }) => {
      const problems = [];
      const add = (code, message) => { if (message) problems.push({ code, message }); };
      add('SUBJECTS', subjectProblem(set, term));
      add('TIMETABLE', pushProblem(push, term));
      const grid = push ? push.row.grid || [] : [];
      const empty = unstaffed(grid).length;
      if (push && !grid.length) add('SLOTS', 'The timetable has no lessons');
      if (empty) add('SLOTS', `${empty} ${empty === 1 ? 'lesson has' : 'lessons have'} no subject or no teacher`);
      const own = clashes.get(row.classId) || [];
      if (own.length) add('CLASH', [...own.slice(0, SHOWN_CLASHES), ...(own.length > SHOWN_CLASHES ? [`and ${own.length - SHOWN_CLASHES} more`] : [])].join('; '));
      const plan = planOf.get(row.classId) || {};
      const warnings = [
        !cls.advisorTeacherId && 'No class advisor',
        !plan.hallNo && 'No home hall chosen',
        !(plan.repTrackIds || []).length && 'No class reps chosen. Rep Share cannot be used until they are set'
      ].filter(Boolean);
      return { ...row, problems, warnings, commitTrackId: push ? push.commit.trackId : '', subjectSetId: set ? String(set._id) : null, slots: grid.length };
    });
    out.set(term.batch, { ready: classes.length > 0 && classes.every(c => !c.problems.length), classes });
  }
  return out;
}

/**
 * The same for one window, where a batch that cannot move keeps its old timetable, which can clash with the others.
 * So the batches that are not ready are taken out, and the rest is checked again until nothing changes.
 * @param {Array<{batch, term, forced: boolean}>} items
 */
async function readinessTogether(items) {
  let going = items;
  const out = new Map();
  while (going.length) {
    const found = await readinessOf(going);
    const staying = going.filter(i => !found.get(i.term.batch).ready && !i.forced);
    for (const i of staying.length ? staying : going) out.set(i.term.batch, found.get(i.term.batch));
    if (!staying.length) break;
    going = going.filter(i => !staying.includes(i));
  }
  return { byBatch: out, moving: going.map(i => i.term) };
}

module.exports = { readinessOf, readinessTogether, classesOf, pushesOf, LIVE };
