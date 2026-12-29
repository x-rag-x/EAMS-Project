'use strict';

/**
 * The semester a timetable workspace is for. The normal workspace is for the running semester. A second one per
 * department can be made for the coming one: its classes are then in the year, semester and timing set they will have.
 *
 * A workspace holds several years, so each class has its own term: the one of its batch in the academic year and the
 * half (Odd or Even) of the workspace.
 */
const M = require('../../models');
const { isModelQueryable, safeExec } = require('../../utils/dbQuery');
const { normalizeYearRange } = require('../../utils/yearFormat');
const { toRoman, toNumber } = require('../../utils/semester');
const { timingSetCodeForYear } = require('../../utils/timingSet');
const { todayIST } = require('../../utils/institutionTime');
const { placeOf } = require('./batches');

const PUSHED = ['submitted', 'approved', 'committed'];
const COMING = ['planned', 'scheduled'];

const halfOf = semester => (semester % 2 ? 'Odd' : 'Even');
const isComing = ws => Boolean(ws && ws.targetTerm && ws.targetTerm.academicYear);
const labelOf = ({ academicYear, half }) => `${half} ${academicYear}`;
const batchOf = cls => normalizeYearRange(cls && cls.batch);
const query = async (model, filter) => (isModelQueryable(model, 'find') ? (await safeExec(model.find(filter))) || [] : []);

/** The class as it will be in a term: every check then reads the right year and timing set. */
function inTerm(cls, term) {
  if (!cls || !term) return cls;
  const place = placeOf(term.semester);
  return { ...cls, ...place, timingSetCode: timingSetCodeForYear(place.year) || cls.timingSetCode };
}

/**
 * What a workspace is for, or null for a normal one.
 * @param {object|string} workspace the workspace or its _id
 * @returns {Promise<null|{label: string, termOf: Function, asTarget: Function, dateFor: Function}>}
 */
async function targetOf(workspace) {
  let ws = workspace;
  if (ws && !ws.targetTerm && !ws.deptId) {
    ws = isModelQueryable(M.TimetableWorkspace, 'findOne') ? await safeExec(M.TimetableWorkspace.findOne({ _id: workspace })) : null;
  }
  if (!isComing(ws)) return null;
  const { academicYear, half } = ws.targetTerm;
  const terms = (await query(M.Term, { academicYear })).filter(t => halfOf(t.semester) === half);
  const byBatch = new Map(terms.map(t => [t.batch, t]));
  const termOf = cls => byBatch.get(batchOf(cls)) || null;
  return {
    label: labelOf(ws.targetTerm),
    terms,
    termOf,
    asTarget: cls => inTerm(cls, termOf(cls)),
    /** The day these classes start. Classes that start on different days are checked for the last of them. */
    dateFor: classes => classes.map(c => (termOf(c) || {}).startDate || '').sort().at(-1) || ''
  };
}

/** The term each batch will have started by this day. A planned date that has already passed moves nothing. */
async function startingBy(dateKey) {
  const today = todayIST();
  const terms = (await query(M.Term, { status: { $in: COMING }, startDate: { $lte: dateKey } }))
    .filter(t => t.status === 'scheduled' || t.startDate > today);
  terms.sort((a, b) => a.semester - b.semester);
  return new Map(terms.map(t => [t.batch, t]));
}

/** The classes whose live timetable already is the one of their new term: during the switch they go live one by one. */
async function liveInTerm(prodDocs, termOfClass) {
  const rows = await query(M.TimetableCommitClass, { commitTrackId: { $in: prodDocs.map(d => d.headTrackId).filter(Boolean) } });
  const live = new Set(rows.filter(r => r.termId).map(r => `${r.commitTrackId} ${r.classId} ${r.termId}`));
  return new Set(prodDocs.filter(d => live.has(`${d.headTrackId} ${d.classId} ${termOfClass.get(String(d.classId)).trackId}`)).map(d => String(d.classId)));
}

/**
 * The timetables of a coming day. Batches that have moved by then have their pushed timetable for the new semester, or
 * none yet; the others keep their live one.
 * @param {string} dateKey
 * @param {{classes: object[], prodDocs: object[], workspaceId?: any, moving?: Map<string, object>}} now what is live today;
 *   the drafts of `workspaceId` are left out, `moving` names the batches when the caller knows them
 */
async function timetablesOn(dateKey, { classes, prodDocs, workspaceId = null, moving = null }) {
  const terms = moving || await startingBy(dateKey);
  const termOfClass = new Map(classes.map(c => [String(c._id), terms.get(batchOf(c)) || null]));
  const isMoving = d => Boolean(termOfClass.get(String(d.classId)));
  const deployed = await liveInTerm(prodDocs.filter(isMoving), termOfClass);
  const pushed = await query(M.WorkspaceClassDraft, {
    termId: { $in: [...terms.values()].map(t => t.trackId) }, state: { $in: PUSHED },
    ...(workspaceId ? { workspaceId: { $ne: workspaceId } } : {})
  });
  return {
    termOf: cls => termOfClass.get(String(cls._id)) || null,
    classes: classes.map(c => inTerm(c, termOfClass.get(String(c._id)))),
    prodDocs: [
      ...prodDocs.filter(d => !isMoving(d) || deployed.has(String(d.classId))),
      ...pushed.filter(d => !deployed.has(String(d.classId))).map(d => ({ classId: d.classId, className: d.className, slots: d.grid || [], headTrackId: d.submittedTrackId, termId: d.termId }))
    ]
  };
}

/** Whether a subject set belongs to a term. Sets are found by batch and semester until the migration has tagged them. */
const isSetOf = (set, term) => (set.termId ? set.termId === term.trackId
  : normalizeYearRange(set.batch) === term.batch && toNumber(set.semester) === term.semester);

/** "For Sem IV, from 4 January 2027" */
const noteOf = term => (term ? `For Sem ${toRoman(term.semester)}, from ${new Date(`${term.startDate}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}` : '');

/** Which semester each draft of these workspaces is for: workspace _id to rows of { classId, note, startDate }. */
async function draftTerms(workspaces) {
  const coming = workspaces.filter(isComing);
  if (!coming.length) return new Map();
  const drafts = await M.WorkspaceClassDraft.find({ workspaceId: { $in: coming.map(w => w._id) } }).select('workspaceId classId termId').lean();
  const terms = new Map((await M.Term.find({ trackId: { $in: [...new Set(drafts.map(d => d.termId).filter(Boolean))] } }).lean()).map(t => [t.trackId, t]));
  const rows = new Map(coming.map(w => [String(w._id), []]));
  for (const d of drafts) {
    const term = terms.get(d.termId);
    if (term) rows.get(String(d.workspaceId)).push({ classId: String(d.classId), note: noteOf(term), startDate: term.startDate, term });
  }
  return rows;
}

module.exports = { targetOf, draftTerms, isComing, inTerm, timetablesOn, startingBy, halfOf, labelOf, isSetOf, noteOf, COMING, PUSHED };
