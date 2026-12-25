'use strict';

/**
 * Notices for leave and on-duty requests: tell the person who has to answer, tell the person who asked,
 * and close the approver's notice once somebody has decided. Every function is safe to await in a route:
 * a notice that fails never fails the request.
 */
const { sendNotice, settle } = require('./legacy');
const audience = require('./audience');

const LEAVE = 'studentLeave';
const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

function day(value) {
  const at = new Date(`${String(value || '').slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(at.getTime()) ? '' : DAY.format(at);
}
function dateRange(dates) {
  const list = [...new Set((dates || []).filter(Boolean))].sort();
  if (!list.length) return '';
  return list.length === 1 ? day(list[0]) : `${day(list[0])} to ${day(list[list.length - 1])}`;
}
const eventName = od => (od.eventDetails && od.eventDetails.name) || od.requestId;
const because = text => (text ? ` Reason: ${text}` : '');

/** A student asked for leave: the class advisor has to answer. */
async function leaveFiled(request) {
  const to = request.advisorTrackId ? audience.teacherByTrackId(request.advisorTrackId, 'approver') : audience.classAdvisor(request.classId);
  return sendNotice('leave.requested', {
    from: request.studentName, fromRole: 'student',
    message: `${request.leaveCategory || 'Leave'} · ${dateRange(request.dates)} · ${request.className}.${because(request.reason)}`,
    priority: request.isEmergency ? 'High' : 'Normal'
  }, { to: [to], subject: { kind: LEAVE, id: request._id } });
}

/** outcome: approved, rejected or returned. */
async function leaveDecided(request, { outcome, by, note }) {
  await settle({ kind: LEAVE, id: request._id });
  const returned = outcome === 'returned';
  return sendNotice(returned ? 'leave.returned' : 'leave.decided', {
    from: by || 'Class Advisor', fromRole: 'teacher', toStudentId: request.studentId,
    message: `${request.leaveCategory || 'Leave'} for ${dateRange(request.dates)}.${because(note)}`,
    priority: outcome === 'approved' ? 'Normal' : 'High'
  }, { reason: 'own_request', params: { status: outcome }, subject: { kind: LEAVE, id: request._id } });
}

const leaveWithdrawn = request => settle({ kind: LEAVE, id: request._id, archive: true });

function odApprovers(od) {
  if (od.currentStage === 'mentor') return audience.teacherByTrackId(od.mentorTrackId, 'approver');
  if (od.currentStage === 'advisor') return od.advisorTrackId ? audience.teacherByTrackId(od.advisorTrackId, 'approver') : audience.classAdvisor(od.classId);
  if (od.currentStage === 'hod') return audience.hodOf(od.deptId);
  if (od.currentStage === 'principal') return audience.principals();
  return [];
}

/** The request is waiting at `currentStage`: tell that approver. Closes the earlier stage's notice first. */
async function odWaiting(od) {
  await settle({ kind: 'od', id: od._id });
  return sendNotice('od.requested', {
    from: od.studentName, fromRole: 'student',
    message: `${eventName(od)} · ${dateRange(od.dates)} · ${od.className}`
  }, { to: [odApprovers(od)], subject: { kind: 'od', id: od._id } });
}

/** A group request filed by staff: one notice per mentor, not one per student. */
async function odGroupWaiting(ods, filer) {
  const byMentor = new Map();
  for (const od of ods) {
    if (!od.mentorTrackId || od.mentorTrackId === (filer && filer.trackId)) continue;
    byMentor.set(od.mentorTrackId, (byMentor.get(od.mentorTrackId) || []).concat(od));
  }
  for (const [mentor, list] of byMentor) {
    await sendNotice('od.update', {
      from: (filer && (filer.fullName || filer.name)) || 'Faculty', fromRole: 'teacher',
      message: `A group on-duty request for ${list.length} student${list.length === 1 ? '' : 's'} is waiting for your approval: ${eventName(list[0])}, ${dateRange(list[0].dates)}.`
    }, { to: [audience.teacherByTrackId(mentor, 'approver')] });
  }
}

/** outcome: approved, rejected, returned or revoked. */
async function odDecided(od, { outcome, by, note }) {
  await settle({ kind: 'od', id: od._id });
  return sendNotice(outcome === 'returned' ? 'od.returned' : 'od.decided', {
    from: by || 'Approver', fromRole: 'teacher', toStudentId: od.studentId,
    message: `${eventName(od)}, ${dateRange(od.dates)}.${because(note)}`,
    priority: outcome === 'approved' ? 'Normal' : 'High'
  }, { reason: 'own_request', params: { status: outcome }, subject: { kind: 'od', id: od._id } });
}

const odWithdrawn = od => settle({ kind: 'od', id: od._id, archive: true });

/** The certificate a student uploaded after the event was checked. */
async function odOutcomeChecked(od, { status, by, note }) {
  const said = { verified: 'was verified', invalid: 'was not accepted', needs_correction: 'needs a correction' }[status];
  if (!said) return null;
  return sendNotice('od.update', {
    from: by || 'Approver', fromRole: 'teacher', toStudentId: od.studentId,
    message: `Your certificate for ${eventName(od)} ${said}.${because(note)}`,
    priority: status === 'verified' ? 'Normal' : 'High'
  }, { reason: 'own_request', subject: { kind: 'od', id: od._id } });
}

/** Asks each substitute to accept or decline their own period. Asking the same person for the same period again is silent. */
async function askSubstitutes(leave) {
  for (const slot of leave.substitutions || []) {
    if (!slot.substituteTeacherTrackId || !['pending', 'requested'].includes(slot.status || 'pending')) continue;
    await sendNotice('sub.requested', {
      from: leave.teacherName, fromRole: 'teacher', toTeacherTrackId: slot.substituteTeacherTrackId,
      message: `${leave.teacherName} asked you to cover ${slot.className || 'a class'} on ${day(slot.date) || slot.date}, period ${slot.periodNumber}.`,
      priority: leave.isEmergency ? 'High' : 'Normal',
      dedupeKey: `sub-ask:${slot._id}:${slot.substituteTeacherTrackId}`
    }, { reason: 'chosen', once: true, subject: { kind: 'substitution', id: slot._id } });
  }
}

/** Nobody answered in time: take the question back and tell the teacher who is still without a substitute. */
async function substitutionsExpired(leave, slots) {
  await settle({ kind: 'substitution', id: slots.map(s => s._id), archive: true });
  for (const slot of slots) {
    await sendNotice('sub.expired', {
      from: 'Muster', fromRole: 'system', toTeacherTrackId: leave.teacherTrackId, priority: 'High',
      message: `${slot.substituteTeacherName} did not answer for ${slot.className || 'your class'} on ${day(slot.date)}, period ${slot.periodNumber}. Please ask someone else.`,
      dedupeKey: `sub-expired:${slot._id}:${slot.substituteTeacherTrackId}`
    }, { reason: 'own_request', once: true });
  }
}

/** Staff leave waiting for its next answer: the HOD, or the Principal once it is `pending_principal`. */
async function facultyLeaveSubmitted(leave) {
  const principal = leave.status === 'pending_principal';
  await settle({ kind: ['facultyLeaveHod', 'facultyLeavePrincipal'], id: leave._id });
  return sendNotice('leave.requested', {
    from: leave.teacherName, fromRole: 'teacher',
    message: `${leave.leaveType || 'Leave'} · ${dateRange(leave.dates)}.${because(leave.reason)}`,
    priority: leave.isEmergency ? 'High' : 'Normal'
  }, {
    to: [principal ? audience.principals() : audience.hodOf(leave.deptId)],
    subject: { kind: principal ? 'facultyLeavePrincipal' : 'facultyLeaveHod', id: leave._id }
  });
}

/** Staff leave decided, cancelled or withdrawn. Substitutes are only released when the leave is off. */
async function facultyLeaveClosed(leave, { archive = false, off = false } = {}) {
  await settle({ kind: ['facultyLeaveHod', 'facultyLeavePrincipal', 'teacherLeave'], id: leave._id, archive });
  if (off) await settle({ kind: 'substitution', id: (leave.substitutions || []).map(s => s._id), archive: true });
}

module.exports = {
  leaveFiled, leaveDecided, leaveWithdrawn, odWaiting, odGroupWaiting, odDecided, odWithdrawn, odOutcomeChecked,
  facultyLeaveSubmitted, facultyLeaveClosed, askSubstitutes, substitutionsExpired, dateRange
};
