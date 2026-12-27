const express = require('express');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const crypto = require('crypto');
const mongoose = require('mongoose');
const M = require('../models');
const { sendNotice } = require('../services/notify/legacy');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/repShare.schema');
const { isSudoAdmin } = require('../utils/access');
const { verifyTeacherAssignment } = require('../utils/assignmentAuth');
const { logAction } = require('../utils/logAction');
const { checkAttendanceMarkGuard, checkRepShareGuard } = require('../middleware/portalGuard');
const { attendanceMarkIpLimiter, repShareRequestLimiter, repShareSubmitLimiter, attendanceUpdateLimiter } = require('../utils/rateLimiters');
const { sendError } = require('../utils/sendError');
const { resolveEntitlements } = require('../utils/attendancePolicy');
const rules = require('../services/repShare');
const { releaseForAttendance } = require('../services/boardMaterials.service');

const isValidObjId = (id) => typeof id === 'string' && mongoose.Types.ObjectId.isValid(id) && id.length === 24;

// Rep Share server-side guards (Invariant 13 & S8)
router.use(authMiddleware, checkAttendanceMarkGuard, checkRepShareGuard);

const sessionQuery = (sessionId) => (isValidObjId(sessionId)
  ? { _id: new mongoose.Types.ObjectId(sessionId) }
  : { sessionTrackId: sessionId });

const isAssigningTeacher = (session, user) =>
  (session.teacherTrackId && user.trackId && String(user.trackId) === String(session.teacherTrackId)) ||
  (session.teacherId && (String(user._id) === String(session.teacherId) || String(user.roleId) === String(session.teacherId)));

const isOpen = (session) => ['pending', 'in-progress'].includes(session.status);

/** Notify every recipient rep of a session (one Notification per rep). Failures never block the action. */
async function notifyRecipients(session, message, priority) {
  const list = (session.reps && session.reps.length)
    ? session.reps
    : [{ studentId: session.repStudentId, trackId: session.repStudentTrackId, name: session.repStudentName }];
  await Promise.all(list.map(async (r) => {
    try {
      await sendNotice('rep.delegated', {
        type: 'rep-share', from: session.teacherName || 'Teacher', fromRole: 'Teacher',
        toStudentId: r.studentId, toStudentTrackId: r.trackId, toStudentName: r.name,
        message, priority: priority || 'High', status: 'Pending', read: false, time: new Date()
      }, { reason: 'chosen' });
    } catch (e) { console.warn('Failed to send rep notification:', e.message); }
  }));
}

async function loadRoster(session) {
  return M.Student.find({ classId: session.classId, status: { $ne: 'inactive' } })
    .select('_id trackId registerNo fullName rollNo').sort({ registerNo: 1 }).lean();
}

/** Entitlements for the session's date/periods: Map trackId -> { countsAs, reason, locked, label } */
async function loadLocks(session) {
  const map = await resolveEntitlements({
    classId: String(session.classId), date: session.date,
    periodNumber: session.periodNumber, periodNumbers: session.periodNumbers
  });
  const locked = new Map();
  map.forEach((v, k) => { if (v.locked) locked.set(k, v); });
  return locked;
}

// Get Class Reps for a Class. With ?date= it also says who would receive the request that day.
router.get('/reps/:classId', validate(S['GET /reps/:classId']), async (req, res) => {
  if (req.user.role !== 'teacher' && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only teachers and admins can view class reps' });
  }
  try {
    const { classId } = req.params;
    const filter = {};
    if (isValidObjId(classId)) {
      filter.classId = new mongoose.Types.ObjectId(classId);
    } else {
      filter.$or = [{ classId: classId }, { trackId: classId }];
    }

    const cls = isValidObjId(classId) ? await M.Class.findById(classId).lean() : null;
    const classReps = cls ? await rules.getClassReps(M, cls) : [];

    // Legacy shape: designated reps, or (when none) the whole class so a teacher can pick one
    let reps = classReps.length ? classReps : null;
    if (!reps) {
      reps = await M.Student.find({ ...filter, isRep: true, status: { $ne: 'inactive' } })
        .select('_id trackId registerNo fullName isRep').sort({ registerNo: 1 }).lean();
    }
    if (!reps || reps.length === 0) {
      reps = await M.Student.find({ ...filter, status: { $ne: 'inactive' } })
        .select('_id trackId registerNo fullName isRep').sort({ registerNo: 1 }).lean();
    }

    const out = { success: true, reps: reps || [], classReps: classReps.length };
    const date = typeof req.query.date === 'string' ? req.query.date : '';
    if (date && classReps.length) {
      const r = await rules.resolveRecipients(M, { reps: classReps, date });
      out.recipients = r.recipients;
      out.unavailable = r.unavailable;
    }
    return res.json(out);
  } catch (err) {
    console.error('Error fetching class reps:', err);
    return sendError(res, err, 500, 'Failed to fetch class reps');
  }
});

// The teacher's own open request for a class, subject and date (so the page can resume after a reload)
router.get('/open', validate(S['GET /open']), async (req, res) => {
  if (req.user.role !== 'teacher' && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only teachers and admins can look up their requests' });
  }
  try {
    const { classId, subjectId, date } = req.query;
    if (!isValidObjId(String(classId || '')) || !isValidObjId(String(subjectId || '')) || !/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) {
      return res.status(400).json({ error: 'classId, subjectId and date are required' });
    }
    const filter = { classId: new mongoose.Types.ObjectId(classId), subjectId: new mongoose.Types.ObjectId(subjectId), date: String(date), status: { $in: ['pending', 'in-progress', 'submitted'] }, isFinalSaved: { $ne: true } };
    if (!isSudoAdmin(req.user)) filter.teacherTrackId = req.user.trackId;
    const session = await M.RepShareSession.findOne(filter).sort({ createdAt: -1 }).lean();
    return res.json({ success: true, session: session || null });
  } catch (err) {
    return sendError(res, err, 500, 'Failed to look up the request');
  }
});

// Request Rep Share delegation (to both class reps, or to one rep for the old single-rep flow)
router.post('/request', validate(S['POST /request']), attendanceMarkIpLimiter, repShareRequestLimiter, async (req, res) => {
  if (req.user.role !== 'teacher' && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only teachers can delegate attendance to Class Reps' });
  }

  try {
    const { classId, subjectId, date, periodNumber = 1, repStudentId, combinedGroupId = '', topic = '', actualClassCount = 0 } = req.body;
    const targetPeriodNumbers = Array.isArray(req.body.periodNumbers) && req.body.periodNumbers.length
      ? req.body.periodNumbers.map(Number).filter(n => !isNaN(n) && n > 0)
      : [Number(periodNumber) || 1];
    const targetPeriodNumber = targetPeriodNumbers[0] || (Number(periodNumber) || 1);

    if (!classId || !subjectId || !date) {
      return res.status(400).json({ error: 'Class, Subject and Date are required' });
    }

    // Verify teacher assignment (A3, permit valid substitute)
    const assignCheck = await verifyTeacherAssignment(req.user, classId, subjectId, {
      date,
      periodNumber: targetPeriodNumber,
      periodNumbers: targetPeriodNumbers
    });
    if (!assignCheck.allowed) {
      return res.status(403).json({ error: assignCheck.reason });
    }

    const [cls, sub, teacher] = await Promise.all([
      M.Class.findById(classId).lean(),
      M.Subject.findById(subjectId).lean(),
      M.Teacher.findOne({ trackId: req.user.trackId }).lean()
    ]);
    if (!cls) return res.status(404).json({ error: 'Class not found' });

    // Recipients: one picked rep (old flow) or both class reps with substitutes for reps who are away
    let recipients = [];
    let unavailable = [];
    if (repStudentId) {
      const rep = await M.Student.findById(repStudentId).lean();
      if (!rep) return res.status(404).json({ error: 'Selected Class Representative not found' });
      const sameClass = rep.classId && String(rep.classId) === String(cls._id);
      if (!sameClass || rep.active === false) {
        return res.status(403).json({ error: 'Selected student must be an active member of this class' });
      }
      recipients = [{ studentId: rep._id, trackId: rep.trackId || '', name: rep.fullName || 'Class Rep', regNo: rep.registerNo || '', isSubstitute: false, substituteForTrackId: '', substituteForName: '', reason: '' }];
    } else {
      const classReps = await rules.getClassReps(M, cls);
      if (!classReps.length) return res.status(404).json({ error: 'This class has no class representative. Ask the admin office to set one.' });
      const r = await rules.resolveRecipients(M, { reps: classReps, date });
      recipients = r.recipients;
      unavailable = r.unavailable;
      if (!recipients.length) {
        return res.status(409).json({ error: 'Every class rep is away on this date and none named a substitute. Take attendance with roll call instead.', unavailable });
      }
    }
    const first = recipients[0];

    // Cancel any previous open session for the same class, subject, date and periods
    await M.RepShareSession.updateMany(
      { classId, subjectId, date, status: { $in: ['pending', 'in-progress'] } },
      { $set: { status: 'rejected' } }
    );

    const sessionTrackId = 'REP_' + crypto.randomBytes(6).toString('hex').toUpperCase();
    const session = await M.RepShareSession.create({
      sessionTrackId,
      teacherId: teacher ? teacher._id : (req.user._id || null),
      teacherTrackId: req.user.trackId,
      teacherName: (teacher && (teacher.fullName || teacher.name)) || req.user.fullName || req.user.name || 'Teacher',
      classId: cls._id,
      className: cls.name || cls.className || 'Class',
      combinedGroupId: combinedGroupId ? String(combinedGroupId).trim().slice(0, 64) : '',
      subjectId: sub ? sub._id : (isValidObjId(subjectId) ? new mongoose.Types.ObjectId(subjectId) : subjectId),
      subjectName: (sub && (sub.name || sub.subjectName)) || 'Subject',
      date,
      periodNumber: targetPeriodNumber,
      periodNumbers: targetPeriodNumbers,
      topic: topic || '',
      repStudentId: first.studentId,
      repStudentTrackId: first.trackId,
      repStudentName: first.name,
      repRegNo: first.regNo,
      repStudentIds: recipients.map(r => r.studentId),
      reps: recipients,
      actualClassCount: Number(actualClassCount) || 0,
      status: 'pending'
    });

    const periodLabel = targetPeriodNumbers.length > 1 ? 'Periods ' + targetPeriodNumbers[0] + '-' + targetPeriodNumbers[targetPeriodNumbers.length - 1] : 'Period ' + targetPeriodNumber;
    await notifyRecipients(session, `Attendance marking for ${session.subjectName} (${periodLabel}) has been delegated to the class reps. Mark the shared draft and verify the headcount.`);

    if (assignCheck && assignCheck.via === 'substitution') {
      try {
        await logAction(
          req.user.trackId || req.user._id, req.user.fullName || req.user.username, req.user.role || 'teacher',
          'Substitute Rep Share Assigned',
          `Rep share session assigned via substitution for Class ${classId}, Period ${periodNumber}`,
          'attendance', 'info', req.ip, req.user.sessionId,
          { module: 'attendance', subType: 'substitute-mark', classId: String(classId), date, periodNumber: Number(periodNumber) || 1,
            overrideId: assignCheck.overrideId, sessionId: session._id, sessionTrackId: session.sessionTrackId, req }
        );
      } catch (logErr) {
        console.error('[RepShare Substitute Log Error]:', logErr.message);
      }
    }

    await releaseForAttendance({ user: req.user, classId: cls._id, date, periodNumbers: targetPeriodNumbers });

    return res.status(201).json({
      success: true,
      message: `Attendance delegated to ${recipients.map(r => r.name).join(' and ')}`,
      session,
      recipients,
      unavailable
    });
  } catch (err) {
    console.error('Error initiating Rep Share request:', err);
    return sendError(res, err, 500, 'Failed to delegate attendance');
  }
});

// Get the latest open Rep Share session for the logged in student (any recipient, including a substitute rep)
router.get('/pending', validate(S['GET /pending']), async (req, res) => {
  try {
    const studentTrackId = req.user.trackId;
    if (!studentTrackId && !req.user._id) return res.json({ hasPending: false });

    const session = await M.RepShareSession.findOne({
      $or: [
        { repStudentTrackId: studentTrackId },
        { repStudentId: req.user._id },
        { 'reps.trackId': studentTrackId },
        { repStudentIds: req.user._id }
      ],
      status: { $in: ['pending', 'in-progress'] }
    }).sort({ createdAt: -1 }).lean();

    if (!session || !rules.isRecipient(session, req.user)) return res.json({ hasPending: false });

    const students = await loadRoster(session);
    return res.json({ hasPending: true, session, students: students || [], draft: session.draft || [] });
  } catch (err) {
    console.error('Error checking pending rep session:', err);
    return sendError(res, err, 500, 'Failed to check pending session');
  }
});

// Get session details / status (teacher, any recipient, admin)
router.get('/session/:sessionId', validate(S['GET /session/:sessionId']), async (req, res) => {
  try {
    const session = await M.RepShareSession.findOne(sessionQuery(req.params.sessionId)).lean();
    if (!session) return res.status(404).json({ error: 'Rep share session not found' });

    if (!rules.isRecipient(session, req.user) && !isAssigningTeacher(session, req.user) && !isSudoAdmin(req.user)) {
      return res.status(403).json({ error: 'Access denied to this session' });
    }
    const roster = await loadRoster(session);
    const locks = await loadLocks(session);
    return res.json({
      success: true, session,
      draft: session.draft || [],
      locked: Array.from(locks.entries()).map(([trackId, v]) => ({ studentTrackId: trackId, countsAs: v.countsAs, reason: v.reason, label: v.label })),
      progress: rules.draftProgress(session, roster.length),
      serverNow: new Date()
    });
  } catch (err) {
    return sendError(res, err, 500, 'Failed to fetch session');
  }
});

// Edit the shared draft. Either rep may mark any student; the last write wins per student.
router.put('/draft/:sessionId', validate(S['PUT /draft/:sessionId']), attendanceMarkIpLimiter, attendanceUpdateLimiter, async (req, res) => {
  try {
    const session = await M.RepShareSession.findOne(sessionQuery(req.params.sessionId));
    if (!session) return res.status(404).json({ error: 'Rep share session not found' });
    if (!rules.isRecipient(session, req.user)) {
      return res.status(403).json({ error: 'Only the class reps chosen for this session can edit the draft' });
    }
    if (!isOpen(session)) {
      return res.status(409).json({ error: session.status === 'submitted' ? 'This draft was already submitted to the teacher.' : 'This request is closed.' });
    }

    const [roster, locks] = await Promise.all([loadRoster(session), loadLocks(session)]);
    const rosterIds = new Set(roster.map(s => s.trackId));
    const { accepted, ignored } = rules.normalizeEdits(req.body && req.body.marks, rosterIds, new Set(locks.keys()));

    const actor = String(req.user.trackId || req.user._id);
    const now = new Date();
    for (const e of accepted) {
      // Per-student atomic write so two reps editing different students never overwrite each other.
      const setObj = { 'draft.$.status': e.status, 'draft.$.updatedBy': actor, 'draft.$.updatedAt': now };
      if (e.remarks !== undefined) setObj['draft.$.remarks'] = e.remarks;
      const upd = await M.RepShareSession.updateOne(
        { _id: session._id, status: { $in: ['pending', 'in-progress'] }, 'draft.studentTrackId': e.studentTrackId },
        { $set: setObj }
      );
      if (!upd.matchedCount) {
        const doc = { studentTrackId: e.studentTrackId, status: e.status, markedBy: actor, updatedBy: actor, updatedAt: now };
        if (e.remarks !== undefined) doc.remarks = e.remarks;
        await M.RepShareSession.updateOne(
          { _id: session._id, status: { $in: ['pending', 'in-progress'] }, 'draft.studentTrackId': { $ne: e.studentTrackId } },
          { $push: { draft: doc } }
        );
      }
    }
    await M.RepShareSession.updateOne(
      { _id: session._id, status: { $in: ['pending', 'in-progress'] }, 'reps.trackId': req.user.trackId },
      { $set: { status: 'in-progress', 'reps.$.lastSeenAt': now } }
    );

    const fresh = await M.RepShareSession.findById(session._id).lean();
    return res.json({ success: true, applied: accepted.length, ignored, draft: fresh.draft || [], progress: rules.draftProgress(fresh, roster.length) });
  } catch (err) {
    console.error('Error editing rep draft:', err);
    return sendError(res, err, 500, 'Failed to update the draft');
  }
});

// Submit the shared draft (any recipient). Anti-fraud headcount check is kept.
router.post('/submit/:sessionId', validate(S['POST /submit/:sessionId']), attendanceMarkIpLimiter, repShareSubmitLimiter, async (req, res) => {
  try {
    const { records, repConfirmedCount } = req.body || {};
    const session = await M.RepShareSession.findOne(sessionQuery(req.params.sessionId));
    if (!session) return res.status(404).json({ error: 'Rep share session not found' });
    if (!rules.isRecipient(session, req.user)) {
      return res.status(403).json({ error: 'Only the class reps chosen for this session can submit attendance' });
    }
    if (!isOpen(session)) {
      return res.status(400).json({ error: 'This session has already been submitted' });
    }

    const [roster, locks] = await Promise.all([loadRoster(session), loadLocks(session)]);
    const actor = String(req.user.trackId || req.user._id);

    // Old clients send the whole list; fold it into the shared draft first (last write wins)
    let draft = (session.draft || []).map(d => (d.toObject ? d.toObject() : d));
    if (Array.isArray(records) && records.length) {
      const { accepted } = rules.normalizeEdits(
        records.map(r => ({ studentTrackId: r.studentTrackId, status: r.status })),
        new Set(roster.map(s => s.trackId)), new Set(locks.keys())
      );
      draft = rules.applyDraftEdits(draft, accepted, actor, null, null, new Date()).draft;
    }
    const byId = new Map(draft.map(d => [d.studentTrackId, d]));

    const final = [];
    const unmarked = [];
    for (const s of roster) {
      const lock = locks.get(s.trackId);
      const d = byId.get(s.trackId);
      if (lock) {
        final.push({ studentId: s._id, studentTrackId: s.trackId, regNo: s.registerNo || '', studentName: s.fullName || '',
          status: lock.countsAs === 'present' ? 'Present' : 'Absent', remarks: lock.reason === 'od' ? 'On-duty (auto)' : 'Approved leave (auto)', markedBy: 'system', markedAt: new Date() });
      } else if (d) {
        final.push({ studentId: s._id, studentTrackId: s.trackId, regNo: s.registerNo || '', studentName: s.fullName || '',
          status: d.status, remarks: '', markedBy: d.updatedBy || d.markedBy || actor, markedAt: d.updatedAt || new Date() });
      } else {
        unmarked.push(s.fullName || s.trackId);
      }
    }
    if (unmarked.length) {
      return res.status(400).json({ error: `${unmarked.length} student${unmarked.length === 1 ? '' : 's'} not marked yet. Mark everyone before submitting.`, unmarked: unmarked.slice(0, 10) });
    }

    // ANTI-FRAUD VERIFICATION CHECK: the physical headcount must equal the marked-present count
    const markedPresentCount = final.filter(r => r.status === 'Present').length;
    const enteredCount = Number(repConfirmedCount);
    if (isNaN(enteredCount) || enteredCount !== markedPresentCount) {
      return res.status(400).json({
        error: `Anti-fraud verification failed: Entered physical count (${enteredCount}) does not match marked present count (${markedPresentCount}). Please verify the classroom headcount and try again.`
      });
    }

    // One submit wins: the status guard makes a second concurrent submit fail
    const updated = await M.RepShareSession.findOneAndUpdate(
      { _id: session._id, status: { $in: ['pending', 'in-progress'] } },
      { $set: { records: final, draft, repConfirmedCount: enteredCount, actualClassCount: final.length, status: 'submitted', submittedAt: new Date() } },
      { returnDocument: 'after' }
    );
    if (!updated) return res.status(400).json({ error: 'This session has already been submitted' });

    try {
      await sendNotice('rep.submitted', {
        type: 'info', from: req.user.fullName || session.repStudentName || 'Class Rep', fromRole: 'Student',
        toTeacherId: session.teacherId, toTeacherTrackId: session.teacherTrackId, toTeacherName: session.teacherName,
        message: `Class rep ${req.user.fullName || ''} has submitted the attendance draft for ${session.subjectName || 'class'} (${enteredCount} Present). Click to review and finalize.`,
        priority: 'High', status: 'Pending', read: false, time: new Date()
      }, { reason: 'chosen' });
    } catch (notifErr) {
      console.warn('Failed to send teacher notification:', notifErr.message);
    }

    return res.json({ success: true, message: 'Attendance successfully submitted for teacher review!', session: updated });
  } catch (err) {
    console.error('Error submitting rep attendance:', err);
    return sendError(res, err, 500, 'Failed to submit rep attendance');
  }
});

// Draft for the teacher's review: the draft, per-rep counts and the flags to resolve before approving
router.get('/draft/:sessionId', validate(S['GET /draft/:sessionId']), async (req, res) => {
  try {
    const session = await M.RepShareSession.findOne(sessionQuery(req.params.sessionId)).lean();
    if (!session) return res.status(404).json({ error: 'Rep share session not found' });
    if (!isSudoAdmin(req.user) && !isAssigningTeacher(session, req.user)) {
      return res.status(403).json({ error: 'Only the assigning teacher can review drafts' });
    }

    const [roster, locks, leaves] = await Promise.all([
      loadRoster(session), loadLocks(session),
      M.LeaveRequest.find({ classId: session.classId, dates: session.date, status: 'Approved' }).lean().catch(() => [])
    ]);
    const marks = new Map();
    (session.records && session.records.length ? session.records : (session.draft || [])).forEach(r => marks.set(r.studentTrackId, r));
    const covers = (l) => {
      const periods = session.periodNumbers && session.periodNumbers.length ? session.periodNumbers : [session.periodNumber];
      if (l.leaveType === 'Self-Declared Absence') return Array.isArray(l.periods) && l.periods.some(p => periods.includes(Number(p)));
      if (!l.slot || l.slot === 'Full Day' || l.coverage === 'full_day') return true;
      if (l.slot === 'FN') return periods.some(p => p <= 4);
      if (l.slot === 'AN') return periods.some(p => p >= 5);
      return Array.isArray(l.periods) && l.periods.some(p => periods.includes(Number(p)));
    };
    const away = new Map();
    (leaves || []).filter(covers).forEach(l => away.set(l.studentTrackId, l));

    const flags = [];
    roster.forEach(s => {
      const m = marks.get(s.trackId);
      const lock = locks.get(s.trackId);
      if (lock && lock.reason === 'od') {
        flags.push({ type: 'od', studentTrackId: s.trackId, regNo: s.registerNo, name: s.fullName, resolved: true, label: lock.label || 'On-duty', detail: 'On approved OD. Filled in as present and locked.' });
        return;
      }
      const l = away.get(s.trackId);
      if (l && m && m.status === 'Present' && !lock) {
        const self = l.leaveType === 'Self-Declared Absence';
        flags.push({ type: self ? 'self_absent' : 'leave', studentTrackId: s.trackId, regNo: s.registerNo, name: s.fullName, resolved: false,
          label: self ? 'Self-absent' : 'Approved leave', detail: self ? 'Marked present by the reps, but marked themselves absent.' : 'Marked present by the reps, but has approved leave.' });
      }
    });

    return res.json({
      success: true, session,
      roster: roster.map(s => ({ _id: s._id, trackId: s.trackId, regNo: s.registerNo, name: s.fullName })),
      records: session.records || [],
      draft: session.draft || [],
      flags,
      progress: rules.draftProgress(session, roster.length),
      serverNow: new Date()
    });
  } catch (err) {
    return sendError(res, err, 500, 'Failed to load draft records');
  }
});

// Remind the reps (teacher). At most once a minute so it cannot be used to spam students.
router.post('/remind/:sessionId', validate(S['POST /remind/:sessionId']), attendanceUpdateLimiter, async (req, res) => {
  try {
    const session = await M.RepShareSession.findOne(sessionQuery(req.params.sessionId));
    if (!session) return res.status(404).json({ error: 'Rep share session not found' });
    if (!isSudoAdmin(req.user) && !isAssigningTeacher(session, req.user)) return res.status(403).json({ error: 'Only the assigning teacher can send a reminder' });
    if (!isOpen(session)) return res.status(409).json({ error: 'This request is no longer waiting for the reps.' });
    if (session.remindedAt && Date.now() - new Date(session.remindedAt).getTime() < 60 * 1000) {
      return res.status(429).json({ error: 'A reminder was sent a moment ago. Wait a minute before sending another.' });
    }
    await M.RepShareSession.updateOne({ _id: session._id }, { $set: { remindedAt: new Date() } });
    await notifyRecipients(session, `Reminder: attendance for ${session.subjectName || 'your class'} is waiting for you. Please finish the shared draft.`);
    return res.json({ success: true, message: 'Reminder sent' });
  } catch (err) {
    return sendError(res, err, 500, 'Failed to send the reminder');
  }
});

// Send a submitted draft back to the reps (teacher)
router.post('/send-back/:sessionId', validate(S['POST /send-back/:sessionId']), attendanceUpdateLimiter, async (req, res) => {
  try {
    const session = await M.RepShareSession.findOne(sessionQuery(req.params.sessionId));
    if (!session) return res.status(404).json({ error: 'Rep share session not found' });
    if (!isSudoAdmin(req.user) && !isAssigningTeacher(session, req.user)) return res.status(403).json({ error: 'Only the assigning teacher can send a draft back' });
    const moved = await M.RepShareSession.findOneAndUpdate(
      { _id: session._id, status: 'submitted', isFinalSaved: { $ne: true } },
      { $set: { status: 'in-progress', sentBackAt: new Date() } },
      { returnDocument: 'after' }
    );
    if (!moved) return res.status(409).json({ error: 'Only a submitted, unsaved draft can be sent back.' });
    await notifyRecipients(moved, `The teacher sent the attendance draft for ${moved.subjectName || 'your class'} back for another check. Please recheck and submit again.`);
    return res.json({ success: true, message: 'Sent back to the reps', session: moved });
  } catch (err) {
    return sendError(res, err, 500, 'Failed to send the draft back');
  }
});

// Cancel / Reject session
router.post('/cancel/:sessionId', validate(S['POST /cancel/:sessionId']), async (req, res) => {
  if (req.user.role !== 'teacher' && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only teachers and admins can cancel sessions' });
  }
  try {
    const session = await M.RepShareSession.findOne(sessionQuery(req.params.sessionId));
    if (!session) return res.status(404).json({ error: 'Rep share session not found' });
    if (!isSudoAdmin(req.user) && !isAssigningTeacher(session, req.user)) {
      return res.status(403).json({ error: 'Only the assigning teacher can cancel this session' });
    }
    const wasOpen = isOpen(session);
    session.status = 'rejected';
    await session.save();
    if (wasOpen) await notifyRecipients(session, `The attendance request for ${session.subjectName || 'your class'} was cancelled by the teacher.`, 'Normal');
    return res.json({ success: true, message: 'Session cancelled' });
  } catch (err) {
    return sendError(res, err, 500, 'Failed to cancel session');
  }
});

module.exports = router;
