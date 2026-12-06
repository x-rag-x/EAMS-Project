'use strict';
/**
 * utils/odTimeline.js
 * Student-facing view of an OD request: the vertical timeline Apply -> Mentor -> Advisor -> HoD -> Outcome,
 * the phase pill, what the student may do right now (edit / withdraw / upload a certificate), and the
 * numbers on the OD tiles. Pure functions over the stored ODRequest document, so they are unit-tested
 * without a database and the routes use the same functions to ENFORCE what the UI shows.
 *
 * Nothing new is stored for this: who acted, when and with what remark is already kept per step in
 * ODRequest.approvalChain[] (approverName, approverRole, decidedAt, remarks) and ODRequest.history[].
 */

const OD_APPROVED = ['approved', 'awaiting_outcome', 'evidence_overdue', 'completed'];
const CERT_MAX_BYTES = 5 * 1024 * 1024;
const CERT_EXTS = ['pdf', 'jpg', 'jpeg', 'png', 'webp'];

const PHASE_LABEL = {
  waiting_mentor: 'Waiting on mentor', waiting_advisor: 'With advisor', waiting_hod: 'With HoD',
  approved: 'Approved', certificate_due: 'Certificate due', under_verification: 'Under verification',
  completed: 'Completed', rejected: 'Rejected', returned: 'Returned', withdrawn: 'Withdrawn'
};

const iso = (d) => (d ? new Date(d).toISOString() : null);

/** The event is over when its last date is before today (institution date, 'YYYY-MM-DD'). */
function eventEnded(od, todayStr) {
  const dates = (od && od.dates) || [];
  if (!dates.length || !todayStr) return false;
  return dates.reduce((a, b) => (a > b ? a : b)) < todayStr;
}

function chainEntry(od, stage) {
  const list = (od.approvalChain || []).filter(c => c.stage === stage);
  return list.length ? list[list.length - 1] : null;
}

function isSubmitted(od) { return !!(od.outcome && od.outcome.submittedAt); }
function verificationStatus(od) { return (od.verification && od.verification.status) || 'pending'; }

/** Only while the request is still waiting at the Mentor step, untouched by anyone. */
function studentCanModify(od) {
  if (!od) return false;
  return od.status === 'pending' && od.currentStage === 'mentor' && !(od.approvalChain && od.approvalChain.length);
}

/** The Mongo filter that says the same thing: used for the atomic edit/withdraw so a mentor decision in between wins. */
function modifiableFilter(id) {
  return { _id: id, status: 'pending', currentStage: 'mentor', 'approvalChain.0': { $exists: false } };
}

/** Certificate may be uploaded only at the Outcome step. */
function canUploadCertificate(od, todayStr) {
  if (!od) return false;
  const due = od.status === 'awaiting_outcome' || od.status === 'evidence_overdue' || (od.status === 'approved' && eventEnded(od, todayStr));
  if (!due) return false;
  if (!isSubmitted(od)) return true;
  const vs = verificationStatus(od);
  return vs === 'needs_correction' || vs === 'invalid';
}

function phaseOf(od, todayStr) {
  if (od.status === 'cancelled') return 'withdrawn';
  if (od.status === 'rejected') return 'rejected';
  if (od.status === 'returned') return 'returned';
  if (od.status === 'pending') return od.currentStage === 'advisor' ? 'waiting_advisor' : (od.currentStage === 'hod' || od.currentStage === 'principal') ? 'waiting_hod' : 'waiting_mentor';
  if (od.status === 'completed' || verificationStatus(od) === 'verified') return 'completed';
  if (isSubmitted(od) && verificationStatus(od) === 'pending') return 'under_verification';
  if (canUploadCertificate(od, todayStr)) return 'certificate_due';
  return 'approved';
}

function buildOdTimeline(od, ctx) {
  const todayStr = ctx && ctx.todayStr;
  const phase = phaseOf(od, todayStr);
  const stages = ['mentor', 'advisor', 'hod'].concat(od.requestPrincipal ? ['principal'] : []);
  const expected = { mentor: od.mentorName || '', advisor: od.advisorName || '', hod: od.deptCode ? 'HoD, ' + od.deptCode : 'HoD', principal: 'Principal' };

  const steps = [{ key: 'apply', state: 'done', actor: od.studentName || '', role: 'student', at: iso(od.createdAt), remark: '' }];
  let blocked = false; // after a rejection / return nothing further is "current"
  stages.forEach(stage => {
    const e = chainEntry(od, stage);
    let state = 'pending';
    if (e && (e.status === 'approved' || e.status === 'skipped_merged')) state = 'done';
    else if (e && e.status === 'rejected') { state = 'rejected'; blocked = true; }
    else if (e && e.status === 'returned') { state = 'returned'; blocked = true; }
    else if (!blocked && od.status === 'pending' && od.currentStage === stage) state = 'current';
    steps.push({
      key: stage, state, expected: expected[stage],
      actor: e ? (e.approverName || '') : '', role: e ? (e.approverRole || stage) : stage,
      at: e ? iso(e.decidedAt) : (state === 'current' ? iso(od.updatedAt || od.createdAt) : null),
      remark: e ? (e.remarks || '') : '', merged: !!(e && e.status === 'skipped_merged')
    });
  });

  const vs = verificationStatus(od);
  let oState = 'pending', hint = 'after_event';
  if (phase === 'completed') { oState = 'done'; hint = 'verified'; }
  else if (phase === 'under_verification') { oState = 'current'; hint = 'under_verification'; }
  else if (phase === 'certificate_due') { oState = 'current'; hint = (isSubmitted(od) && (vs === 'needs_correction' || vs === 'invalid')) ? 'needs_correction' : 'upload'; }
  else if (phase === 'approved') { hint = 'after_event'; }
  else { hint = 'waiting'; }
  const ev = (od.outcome && od.outcome.evidence) || {};
  steps.push({
    key: 'outcome', state: oState, hint, actor: '', role: 'student',
    at: iso(od.outcome && od.outcome.submittedAt), remark: (vs === 'needs_correction' || vs === 'invalid') ? ((od.verification && od.verification.comment) || '') : '',
    file: isSubmitted(od) ? { name: ev.fileName || '', link: ev.webViewLink || '', mimeType: ev.mimeType || '', sizeBytes: ev.sizeBytes || 0 } : null,
    verifiedBy: vs === 'verified' ? ((od.verification && od.verification.verifiedByName) || '') : '',
    verifiedAt: vs === 'verified' ? iso(od.verification && od.verification.verifiedAt) : null
  });

  let withdrawn = null;
  if (phase === 'withdrawn') {
    const h = (od.history || []).filter(x => /withdr|cancel/i.test(x.action || '')).pop();
    withdrawn = { at: iso((h && h.at) || od.updatedAt), by: (h && h.actorName) || od.studentName || '' };
  }

  return {
    phase, phaseLabel: PHASE_LABEL[phase], steps,
    doneCount: steps.filter(s => s.state === 'done').length, totalSteps: steps.length,
    canEdit: studentCanModify(od), canWithdraw: studentCanModify(od), canUpload: canUploadCertificate(od, todayStr),
    active: ['waiting_mentor', 'waiting_advisor', 'waiting_hod', 'approved', 'certificate_due', 'under_verification', 'returned'].includes(phase),
    withdrawn
  };
}

/** Numbers for the OD tiles. `requests` are the student's ODRequest docs (any status). */
function odStats(requests, ctx) {
  const todayStr = ctx && ctx.todayStr;
  let approvedDays = 0, pending = 0, awaiting = 0, active = 0, total = 0, certs = 0, verified = 0;
  (requests || []).forEach(od => {
    const phase = phaseOf(od, todayStr);
    if (OD_APPROVED.includes(od.status) && od.coverage !== 'none') approvedDays += Number(od.daysCount) || 0;
    if (OD_APPROVED.includes(od.status)) {
      total++;
      if (isSubmitted(od)) certs++;
      if (verificationStatus(od) === 'verified') verified++;
    }
    if (phase === 'waiting_mentor' || phase === 'waiting_advisor' || phase === 'waiting_hod') pending++;
    if (phase === 'certificate_due') awaiting++;
    if (['waiting_mentor', 'waiting_advisor', 'waiting_hod', 'approved', 'certificate_due', 'under_verification', 'returned'].includes(phase)) active++;
  });
  return {
    approvedDays, pending, awaitingOutcome: awaiting, active,
    participation: { total, certificates: certs, verified, pct: total ? Math.round(verified / total * 100) : 0 }
  };
}

/**
 * Certificate file checks on top of utils/googleDrive.validateEvidenceSecurity (type, MIME, magic bytes):
 * at most 5 MB, PDF or image.
 * @returns {{ok:true}|{ok:false,error:string}}
 */
function validateCertificateFile(file, securityValidator) {
  if (!file || !file.buffer || !file.buffer.length) return { ok: false, error: 'Choose a certificate file to upload.' };
  if (file.buffer.length > CERT_MAX_BYTES) return { ok: false, error: 'The certificate must be 5 MB or smaller.' };
  const ext = String(file.originalname || '').split('.').pop().toLowerCase();
  if (!CERT_EXTS.includes(ext)) return { ok: false, error: 'The certificate must be a PDF or an image (PDF, JPG, PNG).' };
  const v = securityValidator ? securityValidator({ buffer: file.buffer, originalName: file.originalname, mimeType: file.mimetype }) : { valid: true };
  if (!v.valid) return { ok: false, error: v.error || 'The file failed the security check.' };
  return { ok: true };
}

module.exports = {
  OD_APPROVED, CERT_MAX_BYTES, PHASE_LABEL,
  eventEnded, studentCanModify, modifiableFilter, canUploadCertificate, phaseOf,
  buildOdTimeline, odStats, validateCertificateFile
};
