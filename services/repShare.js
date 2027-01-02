'use strict';
/**
 * services/repShare.js
 * Rules for Rep Share v2: who receives a request, who may act on it, the shared draft, and the
 * "substitute class rep" that a rep names when applying for leave or OD.
 *
 * Everything takes the model layer (`M`) as an argument so the rules are unit-tested with fakes.
 * Rights are never stored on a student: a substitute is a recipient only because an approved leave/OD request of the
 * rep covers that date and names them, so the access ends by itself when the date passes.
 */

const OD_DONE = ['approved', 'awaiting_outcome', 'evidence_overdue', 'completed'];
const LEAVE_BLOCKING = ['Pending', 'Approved'];
const OD_BLOCKING = ['pending', 'approved', 'awaiting_outcome', 'evidence_overdue', 'completed'];

const str = (v) => (v == null ? '' : String(v));
const same = (a, b) => str(a) !== '' && str(a) === str(b);

/** The class reps of a class: Student.isRep plus Class.classRepresentatives, de-duplicated, primary first. */
async function getClassReps(M, cls) {
  if (!cls) return [];
  const listed = Array.isArray(cls.classRepresentatives) ? cls.classRepresentatives : [];
  const ids = listed.map((r) => str(r.studentId)).filter(Boolean);
  const tracks = listed.map((r) => r.studentTrackId).filter(Boolean);
  const or = [{ isRep: true }];
  if (ids.length) or.push({ _id: { $in: ids } });
  if (tracks.length) or.push({ trackId: { $in: tracks } });
  const found = await M.Student.find({ classId: cls._id, status: { $ne: 'inactive' }, $or: or })
    .select('_id trackId registerNo fullName isRep').sort({ registerNo: 1 }).lean();
  const primary = new Set(listed.filter((r) => r.isPrimary).map((r) => str(r.studentTrackId)));
  const seen = new Set();
  return (found || []).filter((s) => { const k = str(s.trackId || s._id); if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => (primary.has(str(b.trackId)) ? 1 : 0) - (primary.has(str(a.trackId)) ? 1 : 0));
}

async function isClassRep(M, student, cls) {
  if (!student) return false;
  if (student.isRep) return true;
  const reps = await getClassReps(M, cls);
  return reps.some((r) => same(r._id, student._id) || same(r.trackId, student.trackId));
}

/** Leave/OD of a student that touch any of `dates` (used to refuse a substitute who is away too). */
async function awayOnDates(M, studentTrackId, dates) {
  if (!studentTrackId || !dates || !dates.length) return null;
  const leave = await M.StudentLeaveRequest.findOne({ studentTrackId, dates: { $in: dates }, status: { $in: LEAVE_BLOCKING } }).select('requestId').lean();
  if (leave) return { type: 'leave', requestId: leave.requestId || '' };
  const od = await M.ODRequest.findOne({ studentTrackId, dates: { $in: dates }, status: { $in: OD_BLOCKING } }).select('requestId').lean();
  if (od) return { type: 'od', requestId: od.requestId || '' };
  if (M.AttendanceEntitlement) {
    const ev = await M.AttendanceEntitlement.findOne({ sourceType: 'EVENT', status: 'active', studentTrackId, date: { $in: dates } }).select('sourceId').lean();
    if (ev) return { type: 'od', requestId: ev.sourceId || '' };
  }
  return null;
}

/**
 * Validate the optional "substitute class rep" on a leave or OD application.
 * @returns {{ok:true, substitute:null|{_id,trackId,name,regNo}} | {ok:false,status:number,error:string}}
 */
async function validateSubstitute(M, { applicant, substituteRepId, dates }) {
  if (substituteRepId === undefined || substituteRepId === null || substituteRepId === '') return { ok: true, substitute: null };
  const cls = applicant && applicant.classId ? await M.Class.findById(applicant.classId).lean() : null;
  if (!(await isClassRep(M, applicant, cls))) {
    return { ok: false, status: 403, error: 'Only a class representative can name a substitute class rep.' };
  }
  const sub = await M.Student.findById(String(substituteRepId)).lean();
  if (!sub || sub.status === 'inactive' || !same(sub.classId, applicant.classId)) {
    return { ok: false, status: 400, error: 'The substitute must be an active student of your own class.' };
  }
  if (same(sub._id, applicant._id)) return { ok: false, status: 400, error: 'You cannot be your own substitute.' };
  const away = await awayOnDates(M, sub.trackId, dates);
  if (away) {
    return { ok: false, status: 409, error: (sub.fullName || 'That classmate') + ' is on ' + (away.type === 'od' ? 'on-duty' : 'leave') + ' on one of these dates. Pick someone who will be in class.' };
  }
  return { ok: true, substitute: { _id: sub._id, trackId: sub.trackId || '', name: sub.fullName || '', regNo: sub.registerNo || '' } };
}

/** Reps who are away on `date` (approved leave or OD) and the substitute they named, if any. */
async function loadAwayReps(M, reps, date) {
  const out = new Map();
  const tracks = reps.map((r) => r.trackId).filter(Boolean);
  if (!tracks.length || !date) return out;
  const [leaves, ods, evs] = await Promise.all([
    M.StudentLeaveRequest.find({ studentTrackId: { $in: tracks }, dates: date, status: 'Approved' }).lean(),
    M.ODRequest.find({ studentTrackId: { $in: tracks }, dates: date, status: { $in: OD_DONE } }).lean(),
    M.AttendanceEntitlement ? M.AttendanceEntitlement.find({ sourceType: 'EVENT', status: 'active', studentTrackId: { $in: tracks }, date }).lean() : Promise.resolve([])
  ]);
  const take = (doc, kind) => {
    const key = doc.studentTrackId;
    const prev = out.get(key);
    // an OD wins over a leave for the label; a request that names a substitute wins over one that does not
    if (prev && prev.substituteRepId && !doc.substituteRepId) return;
    out.set(key, {
      kind,
      requestId: doc.requestId || '',
      reason: (kind === 'od' ? 'On-duty · ' : 'Approved leave · ') + (doc.requestId || ''),
      substituteRepId: doc.substituteRepId ? str(doc.substituteRepId) : '',
      substituteRepTrackId: doc.substituteRepTrackId || '',
      substituteRepName: doc.substituteRepName || ''
    });
  };
  (leaves || []).forEach((d) => take(d, 'leave'));
  (ods || []).forEach((d) => take(d, 'od'));
  (evs || []).forEach((ev) => {
    if (!out.has(ev.studentTrackId)) {
      out.set(ev.studentTrackId, {
        kind: 'od',
        requestId: ev.sourceId || '',
        reason: `Event OD · ${ev.label || ev.sourceId || ''}`,
        substituteRepId: '',
        substituteRepTrackId: '',
        substituteRepName: ''
      });
    }
  });
  return out;
}

/**
 * Who receives the request today. A rep who is away is replaced by the substitute they named in that leave/OD;
 * a rep who is away without a substitute receives nothing (and is reported).
 * @returns {{recipients: object[], unavailable: object[]}}
 */
async function resolveRecipients(M, { reps, date }) {
  const away = await loadAwayReps(M, reps, date);
  const recipients = [];
  const unavailable = [];
  const seen = new Set();
  const push = (r) => { const k = str(r.trackId || r.studentId); if (!k || seen.has(k)) return; seen.add(k); recipients.push(r); };
  for (const rep of reps) {
    const a = away.get(rep.trackId);
    if (!a) {
      push({ studentId: rep._id, trackId: rep.trackId || '', name: rep.fullName || '', regNo: rep.registerNo || '', isSubstitute: false, substituteForTrackId: '', substituteForName: '', reason: '' });
      continue;
    }
    if (!a.substituteRepId) {
      unavailable.push({ trackId: rep.trackId, name: rep.fullName || '', reason: a.reason, hasSubstitute: false });
      continue;
    }
    const sub = await M.Student.findById(a.substituteRepId).lean();
    if (!sub || sub.status === 'inactive') {
      unavailable.push({ trackId: rep.trackId, name: rep.fullName || '', reason: a.reason, hasSubstitute: false });
      continue;
    }
    push({ studentId: sub._id, trackId: sub.trackId || '', name: sub.fullName || '', regNo: sub.registerNo || '', isSubstitute: true, substituteForTrackId: rep.trackId || '', substituteForName: rep.fullName || '', reason: a.reason });
  }
  return { recipients, unavailable };
}

/** Is `user` one of the session's recipients? (old single-rep sessions keep working through repStudentId) */
function isRecipient(session, user) {
  if (!session || !user) return false;
  const uid = str(user._id), utk = str(user.trackId);
  if ((session.reps || []).some((r) => same(r.studentId, uid) || same(r.trackId, utk))) return true;
  if ((session.repStudentIds || []).some((id) => same(id, uid))) return true;
  return same(session.repStudentTrackId, utk) || same(session.repStudentId, uid);
}

/**
 * Apply edits to the shared draft. Last write wins per student; every write records who made it and when.
 * `locked` is a Set of studentTrackIds that cannot be edited (on approved OD: always present).
 * @returns {{draft: object[], applied: number, ignored: string[]}}
 */
function applyDraftEdits(draft, edits, actor, rosterTrackIds, locked, now) {
  const byId = new Map((draft || []).map((d) => [d.studentTrackId, Object.assign({}, d)]));
  const when = now || new Date();
  let applied = 0;
  const ignored = [];
  for (const e of edits || []) {
    const id = str(e && e.studentTrackId);
    const status = /^(p|o)/i.test(str(e && e.status)) ? 'Present' : /^a/i.test(str(e && e.status)) ? 'Absent' : '';
    if (!id || !status || (rosterTrackIds && !rosterTrackIds.has(id)) || (locked && locked.has(id))) { if (id) ignored.push(id); continue; }
    const prev = byId.get(id);
    byId.set(id, { studentTrackId: id, status, markedBy: prev && prev.markedBy ? prev.markedBy : actor, updatedBy: actor, updatedAt: when });
    applied += 1;
  }
  return { draft: Array.from(byId.values()), applied, ignored };
}

/**
 * Validate incoming draft edits without touching storage.
 * @returns {{accepted: {studentTrackId:string,status:'Present'|'Absent'}[], ignored: string[]}}
 */
function normalizeEdits(edits, rosterTrackIds, locked) {
  const accepted = [];
  const ignored = [];
  const seen = new Set();
  for (const e of edits || []) {
    const id = str(e && e.studentTrackId);
    const status = /^(p|o)/i.test(str(e && e.status)) ? 'Present' : /^a/i.test(str(e && e.status)) ? 'Absent' : '';
    const hasRemarks = e && Object.prototype.hasOwnProperty.call(e, 'remarks');
    const remarks = hasRemarks ? str(e.remarks).slice(0, 500) : undefined;
    if (!id || !status) { if (id) ignored.push(id); continue; }
    if ((rosterTrackIds && !rosterTrackIds.has(id)) || (locked && locked.has(id))) { ignored.push(id); continue; }
    const entry = hasRemarks ? { studentTrackId: id, status, remarks } : { studentTrackId: id, status };
    if (seen.has(id)) { const i = accepted.findIndex((a) => a.studentTrackId === id); accepted[i] = entry; continue; }
    seen.add(id);
    accepted.push(entry);
  }
  return { accepted, ignored };
}

/** Progress for the teacher's waiting screen: marked / total, and how many each rep marked. */
function draftProgress(session, total) {
  const draft = session.draft || [];
  const perRep = {};
  draft.forEach((d) => { perRep[d.markedBy || ''] = (perRep[d.markedBy || ''] || 0) + 1; });
  return {
    marked: draft.length,
    total: total || 0,
    perRep: (session.reps || []).map((r) => ({ trackId: r.trackId, name: r.name, isSubstitute: !!r.isSubstitute, count: perRep[r.trackId] || 0 }))
  };
}

module.exports = {
  OD_DONE, getClassReps, isClassRep, awayOnDates, validateSubstitute, loadAwayReps, resolveRecipients,
  isRecipient, applyDraftEdits, normalizeEdits, draftProgress
};
