const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const mongoose = require('mongoose');
const M = require('../models');
const { sendNotice } = require('../services/notify/legacy');
const requestNotices = require('../services/notify/requests');
const { uploadFor, inspectUploadedFile } = require('../utils/uploadPolicy');
const { authMiddleware } = require('../middleware/auth');
const { checkModuleGuard } = require('../middleware/portalGuard');
const { validate } = require('../middleware/validate');
const S = require('../validation/od.schema');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const repShareRules = require('../services/repShare');
const { getSettings } = require('../utils/settingsCache');
const { getNextRequestId, getNextAcademicRequestId } = require('../utils/requestIds');
const { resolveStageApprover, advanceWorkflowStage, recordApprovalHistory } = require('../utils/approvalWorkflow');
const {
  expandDateRange,
  generateRetroClaimId,
  previewRetroImpact,
  applyRetroactiveCredit
} = require('../services/odRetroCreditService');
const {
  reconcileOnODApproved,
  reconcileOnODRejected,
  previewODRejection,
  closedDates
} = require('../utils/reconcileAttendance');
const { periodsOf, grantOd, revokeOd } = require('../services/odEntitlements');
const { classOf, advisorContact } = require('../utils/studentAdvisor');
const { getTodayIST } = require('../middleware/scope');
const { uploadODEvidence, validateEvidenceSecurity } = require('../utils/googleDrive');

const { calculateODVerificationScore } = require('../utils/participationScore');
const { handleLeaveApprovalReversal } = require('../services/trustDailyService');
const { buildOdTracker, buildODTracker = buildOdTracker } = require('../utils/requestTracker');
const { getStudentRequestSummary } = require('../utils/studentRequestSummary');
const { buildOdWorkflowSteps, formatCoverageLabel } = require('../utils/odWorkflow');
const { sendError } = require('../utils/sendError');
const {
  buildOdTimeline,
  odStats,
  studentCanModify,
  modifiableFilter,
  canUploadCertificate,
  eventEnded,
  validateCertificateFile
} = require('../utils/odTimeline');
const { odCreateLimiter, odEventCreateLimiter, fileUploadLimiter, studentSearchLimiter } = require('../utils/rateLimiters');
const { isValidDriveUrl, isValidDriveFileId } = require('../utils/urlValidation');
const { isSudoAdmin, isPrincipalUser, hasInstitutionReach, isSuperAdminForDept } = require('../utils/access');
const { matchesUserDept } = require('../utils/leaveAuth');
const { findActingHodRole } = require('../utils/actingHod');
const { logAction } = require('../utils/logAction');
const { getDatesInRange } = require('../utils/dateRange');
const escapeRegex = s => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const certUpload = uploadFor('evidence', { maxMB: 5 });
function certificateUpload(req, res, next) {
  certUpload.single('file')(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'The certificate must be 5 MB or smaller.' : 'The upload could not be read.' });
    next();
  });
}

const upload = uploadFor('evidence', { maxMB: 10 });

router.use(authMiddleware);
router.use(checkModuleGuard('modelStudentLeave', 'Leave / OD'));

const MAX_OD_RANGE_DAYS = 60;

// Shared date-range helper (B13: capped at MAX_OD_RANGE_DAYS and rejects inverted dates)
const getOdDatesInRange = (startStr, endStr) => getDatesInRange(startStr, endStr, { maxDays: MAX_OD_RANGE_DAYS, label: 'OD' });

// ── GET /api/od/events — List Academic Events Registry ──
router.get('/events', validate(S['GET /events']), async (req, res) => {
  try {
    const q = (sanitizeToString(req.query.q) || '').trim();
    const filter = {};
    if (q) {
      const safeRegex = new RegExp(escapeRegex(q), 'i');
      filter.$or = [
        { name: safeRegex },
        { organizer: safeRegex },
        { hostCollege: safeRegex }
      ];
    }
    const events = await M.AcademicEvent.find(filter).sort({ startDate: -1 }).limit(50).lean();
    return res.json({ ok: true, events });
  } catch (err) {
    return sendError(res, err, 500, 'Failed to search events');
  }
});

// ── POST /api/od/events — Create Event in Registry ──
router.post('/events', validate(S['POST /events']), odEventCreateLimiter, async (req, res) => {
  try {
    // Audit S10: Restrict event creation in shared registry to staff
    const isStaff = ['teacher', 'admin', 'principal', 'hod', 'controller'].includes(req.user.role) || req.user.isPrincipal || req.user.isAdmin;
    if (!isStaff) {
      return res.status(403).json({ error: 'Only staff can register events in the shared registry' });
    }

    const {
      name, organizer, type, subType, level, mode, hostCollege, city, venue, websiteUrl, startDate, endDate, description
    } = req.body;

    if (!name || !organizer || !startDate || !endDate) {
      return res.status(400).json({ error: 'Name, organizer, start date, and end date are required' });
    }

    const cleanName = (sanitizeToString(name) || '').trim();
    const cleanOrganizer = (sanitizeToString(organizer) || '').trim();
    const cleanStartDate = (sanitizeToString(startDate) || '').trim();
    const cleanEndDate = (sanitizeToString(endDate) || '').trim();

    // Audit S10: De-duplication check against shared registry
    const existingEvent = await M.AcademicEvent.findOne({
      name: new RegExp(`^${escapeRegex(cleanName)}$`, 'i'),
      organizer: new RegExp(`^${escapeRegex(cleanOrganizer)}$`, 'i'),
      startDate: cleanStartDate
    }).lean();

    if (existingEvent) {
      return res.status(409).json({
        error: 'An event with this name, organizer, and start date already exists',
        event: existingEvent
      });
    }

    const eventId = await getNextRequestId('EVT');
    const newEvent = await M.AcademicEvent.create({
      eventId,
      name: cleanName,
      organizer: cleanOrganizer,
      type: sanitizeToString(type) || 'Technical',
      subType: sanitizeToString(subType) || 'Hackathon',
      level: sanitizeToString(level) || 'Inter-Collegiate',
      mode: sanitizeToString(mode) || 'Offline',
      hostCollege: sanitizeToString(hostCollege) || '',
      city: sanitizeToString(city) || '',
      venue: sanitizeToString(venue) || '',
      websiteUrl: sanitizeToString(websiteUrl) || '',
      startDate: cleanStartDate,
      endDate: cleanEndDate,
      description: sanitizeToString(description) || '',
      createdBy: {
        trackId: req.user.trackId,
        name: req.user.fullName || req.user.name || '',
        role: req.user.role
      }
    });

    return res.json({ ok: true, event: newEvent });
  } catch (err) {
    return sendError(res, err, 500, 'Failed to create event');
  }
});

// ── GET /api/od/me — List Student's Own OD Requests ──
router.get('/me', validate(S['GET /me']), async (req, res) => {
  try {
    const studentTrackId = req.user.trackId;
    const requests = await M.ODRequest.find({ studentTrackId }).sort({ createdAt: -1 }).lean();
    const ctx = { todayStr: getTodayIST() };

    // Add tracker + student-facing timeline (who acted, when, remark per step; what the student may do now)
    const requestsWithTracker = requests.map(request => ({
      ...request,
      tracker: (typeof buildODTracker === 'function' ? buildODTracker : buildOdTracker)(request),
      timeline: buildOdTimeline(request, ctx)
    }));

    return res.json({ ok: true, requests: requestsWithTracker, data: requestsWithTracker, stats: odStats(requests, ctx) });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to retrieve OD requests' });
  }
});

// ── GET /api/od/mentors — List Faculty Mentors for Student Selection ──
router.get('/mentors', validate(S['GET /mentors']), async (req, res) => {
  try {
    const filter = { active: { $ne: false } };

    // Audit S14: Scope mentors to student's department or class
    if (req.user && req.user.role === 'student') {
      const studentDeptId = req.user.deptId;
      const studentDeptName = req.user.department;

      const deptConditions = [];
      if (studentDeptId && mongoose.isValidObjectId(studentDeptId)) {
        deptConditions.push({ deptId: studentDeptId });
      }
      if (studentDeptName) {
        deptConditions.push({ department: new RegExp(`^${escapeRegex(studentDeptName)}$`, 'i') });
        deptConditions.push({ deptName: new RegExp(`^${escapeRegex(studentDeptName)}$`, 'i') });
      }

      if (deptConditions.length > 0) {
        filter.$or = deptConditions;
      }
    } else if (req.query.deptId || req.query.department) {
      const qDept = (sanitizeToString(req.query.deptId || req.query.department) || '').trim();
      if (mongoose.isValidObjectId(qDept)) {
        filter.deptId = qDept;
      } else if (qDept) {
        filter.$or = [
          { department: new RegExp(`^${escapeRegex(qDept)}$`, 'i') },
          { deptCode: new RegExp(`^${escapeRegex(qDept)}$`, 'i') }
        ];
      }
    }

    const teachers = await M.Teacher.find(
      filter,
      'trackId fullName name department deptName deptCode designation'
    ).sort({ fullName: 1, name: 1 }).lean();
    return res.json({ ok: true, teachers });
  } catch (err) {
    return sendError(res, err, 500, 'Failed to load faculty mentors');
  }
});

// ── POST /api/od — Student Submits OD Request ──
router.post('/', validate(S['POST /']), odCreateLimiter, async (req, res) => {
  try {
    if (req.user.role !== 'student') {
      return res.status(403).json({ error: 'Only students may apply for OD' });
    }

    const student = await M.Student.findOne({
      $or: [
        { _id: mongoose.isValidObjectId(req.user._id) ? req.user._id : undefined },
        { trackId: req.user.trackId }
      ].filter(Boolean)
    }).lean();

    if (!student) return res.status(404).json({ error: 'Student not found' });

    const {
      eventId, eventName, organizer, type, subType, level, mode, hostCollege, city, venue, websiteUrl,
      startDate, endDate, description, mentorTrackId, coverage, periods, evidence
    } = req.body;

    const resolvedOrganizer = sanitizeToString(organizer) || sanitizeToString(hostCollege) || 'Institution / Department';

    if (!eventName || !startDate || !endDate || !mentorTrackId) {
      return res.status(400).json({ error: 'Event name, dates, and faculty mentor are required' });
    }

    // Verify mentor is active Muster faculty
    const mentorTrack = sanitizeToString(mentorTrackId);
    const mentor = await M.Teacher.findOne({
      $or: [
        { trackId: mentorTrack },
        { _id: mongoose.isValidObjectId(mentorTrack) ? mentorTrack : undefined }
      ].filter(Boolean)
    }, 'trackId fullName name deptId deptCode').lean();

    if (!mentor) {
      return res.status(400).json({ error: 'Selected mentor is not recognized as active Muster faculty' });
    }

    const cov = sanitizeToString(coverage) || 'full_day';
    const periodList = Array.isArray(periods) ? periods.map(Number) : [];
    let dates;
    try {
      dates = getOdDatesInRange(sanitizeToString(startDate), sanitizeToString(endDate));
    } catch (rangeErr) {
      return res.status(rangeErr.status || 400).json({ error: rangeErr.message });
    }
    const todayIST = getTodayIST();

    // Inter-Collegiate mandatory host college & city validation
    const lvl = sanitizeToString(level) || 'department';
    if (lvl.toLowerCase() === 'inter-collegiate' && (!hostCollege || !city)) {
      return res.status(400).json({ error: 'Host College name and City are required for Inter-Collegiate events' });
    }

    // Overlap checks
    const existingOD = await M.ODRequest.findOne({
      studentTrackId: student.trackId,
      dates: { $in: dates },
      status: { $in: ['pending', 'approved'] }
    }).lean();
    if (existingOD) {
      return res.status(400).json({
        error: `Overlap conflict: You already have an active OD request (${existingOD.requestId}) covering these dates.`
      });
    }

    const existingLeave = await M.StudentLeaveRequest.findOne({
      studentTrackId: student.trackId,
      dates: { $in: dates },
      status: { $in: ['Pending', 'Approved'] }
    }).lean();
    if (existingLeave) {
      return res.status(400).json({
        error: `Overlap conflict: You already have an active leave request (${existingLeave.requestId}) covering these dates.`
      });
    }

    // Resolve class & Advisor
    const cls = await classOf(student);

    const { advisorTrackId, advisorName } = await advisorContact(cls);

    const resolvedAdvisor = await resolveStageApprover({
      stage: 'advisor',
      targetKey: String(cls?._id || student.classId),
      nominalApproverTrackId: advisorTrackId,
      dateStr: todayIST
    });

    // Optional substitute class rep (only a class rep may name one; checked on the server)
    const subCheck = await repShareRules.validateSubstitute(M, { applicant: student, substituteRepId: req.body.substituteRepId, dates });
    if (!subCheck.ok) return res.status(subCheck.status).json({ error: subCheck.error });
    const substituteFields = subCheck.substitute
      ? { substituteRepId: subCheck.substitute._id, substituteRepTrackId: subCheck.substitute.trackId, substituteRepName: subCheck.substitute.name }
      : {};

    const requestId = await getNextAcademicRequestId('OD');
    const resolvedStudentName = student.fullName || student.name || req.user.fullName || req.user.name || 'Student';
    const resolvedRegNo = student.registerNo || student.admissionNo || '—';

    const newOD = await M.ODRequest.create({
      ...substituteFields,
      requestId,
      trackId: requestId,
      eventId: mongoose.isValidObjectId(eventId) ? eventId : null,
      eventDetails: {
        name: sanitizeToString(eventName),
        organizer: resolvedOrganizer,
        type: sanitizeToString(type) || 'Technical',
        subType: sanitizeToString(subType) || 'Hackathon',
        level: lvl,
        mode: sanitizeToString(mode) || 'Offline',
        hostCollege: sanitizeToString(hostCollege) || '',
        city: sanitizeToString(city) || '',
        venue: sanitizeToString(venue) || '',
        websiteUrl: sanitizeToString(websiteUrl) || '',
        startDate: sanitizeToString(startDate),
        endDate: sanitizeToString(endDate),
        description: sanitizeToString(description) || ''
      },
      studentId: student._id,
      studentTrackId: student.trackId,
      studentName: resolvedStudentName,
      studentRegNo: resolvedRegNo,
      classId: cls?._id || student.classId,
      className: cls?.name || student.class || 'Class',
      deptId: student.deptId || cls?.deptId || null,
      deptCode: student.deptCode || cls?.deptCode || 'DEPT',
      year: student.year || 1,
      section: student.section || 'A',
      advisorTrackId: resolvedAdvisor.approverTrackId || advisorTrackId,
      advisorName,
      mentorTrackId: mentor.trackId,
      mentorName: mentor.fullName || mentor.name,
      mentorDept: mentor.deptCode || '',
      coverage: cov,
      periods: periodList,
      dates,
      daysCount: dates.length,
      evidenceAtRequest: (Array.isArray(evidence) ? evidence : []).map(e => ({
        driveFileId: sanitizeToString(e.driveFileId),
        webViewLink: sanitizeToString(e.webViewLink),
        md5Checksum: sanitizeToString(e.md5Checksum),
        type: ['event_proof', 'registration_proof', 'invitation', 'certificate', 'other'].includes(e.type) ? e.type : 'other'
      })),
      requestPrincipal: Boolean(req.body.requestPrincipal),
      status: 'pending',
      currentStage: 'mentor'
    });

    await recordApprovalHistory({
      requestId,
      requestType: 'od',
      actorId: student.trackId,
      actorName: resolvedStudentName,
      actorRole: 'student',
      action: 'submitted',
      comment: description || 'OD request submitted',
      newState: 'pending'
    });
    await requestNotices.odWaiting(newOD);

    return res.json({
      ok: true,
      message: `OD request ${requestId} submitted to Class Advisor`,
      request: newOD
    });
  } catch (err) {
    console.error('[OD Submit Error]:', err);
    return sendError(res, err, 500, 'Failed to submit OD request');
  }
});

// Tell the faculty mentor something happened to a request that is waiting for them (in-app notification).
async function notifyMentor(od, message) {
  if (!od || !od.mentorTrackId) return;
  try {
    await sendNotice('od.update', {
      type: 'info', from: od.studentName || 'Student', fromRole: 'Student',
      toTeacherTrackId: od.mentorTrackId, toTeacherName: od.mentorName || '',
      message, priority: 'Normal', status: 'Delivered'
    }, { reason: 'chosen', subject: { kind: 'od', id: od._id } });
  } catch (e) { console.warn('[OD notify mentor]', e.message); }
}
const MENTOR_ACTED = 'Your mentor has already responded to this request, so it can no longer be changed or withdrawn.';

// ── POST /api/od/:id/cancel — Student withdraws an OD request ──
// Students: only while the request waits at the Mentor step (enforced atomically, so a mentor decision that lands
// first wins). Admins keep the earlier behaviour.
router.post('/:id/cancel', validate(S['POST /:id/cancel']), async (req, res) => {
  try {
    const query = mongoose.isValidObjectId(req.params.id)
      ? { $or: [{ _id: req.params.id }, { requestId: req.params.id }] }
      : { requestId: req.params.id };

    const request = await M.ODRequest.findOne(query);
    if (!request) {
      return res.status(404).json({ error: 'OD request not found' });
    }

    if (request.studentTrackId !== req.user.trackId && !req.user.isAdmin) {
      return res.status(403).json({ error: 'Unauthorized to cancel this OD request' });
    }

    if (['rejected', 'cancelled'].includes(request.status.toLowerCase())) {
      return res.status(400).json({ error: `Request is already ${request.status.toLowerCase()}` });
    }

    const previousStatus = request.status;
    const actorName = req.user.fullName || req.user.name || '';
    const reason = sanitizeToString(req.body && req.body.reason) || 'Withdrawn by student';

    if (!req.user.isAdmin) {
      const updated = await M.ODRequest.findOneAndUpdate(
        modifiableFilter(request._id),
        { $set: { status: 'cancelled' }, $push: { history: { action: 'withdrawn', actorId: req.user.trackId, actorName, actorRole: 'student', at: new Date(), comment: reason } } },
        { returnDocument: 'after' }
      );
      if (!updated) return res.status(409).json({ error: MENTOR_ACTED });

      await recordApprovalHistory({
        requestId: request.requestId, requestType: 'od', actorId: req.user.trackId, actorName, actorRole: req.user.role,
        action: 'withdrawn', previousState: previousStatus, newState: 'cancelled', comment: reason
      });
      await requestNotices.odWithdrawn(updated);
      await notifyMentor(updated, `${updated.studentName} withdrew OD request ${updated.requestId} (${updated.eventDetails && updated.eventDetails.name}).`);
      return res.json({ ok: true, message: `OD request ${request.requestId} withdrawn`, request: updated });
    }

    request.status = 'cancelled';
    await request.save();

    if (['approved', 'completed'].includes(previousStatus.toLowerCase())) {
      const odPeriods = await periodsOf(request);
      await revokeOd(request);
      await reconcileOnODRejected({
        odRequestId: request.requestId,
        studentTrackId: request.studentTrackId,
        classId: String(request.classId),
        dates: request.dates || [],
        periodNumbers: odPeriods,
        actorTrackId: req.user.trackId,
        actorRole: req.user.role,
        reason
      });
    }

    await recordApprovalHistory({
      requestId: request.requestId,
      requestType: 'od',
      actorId: req.user.trackId,
      actorName,
      actorRole: req.user.role,
      action: 'cancelled',
      previousState: previousStatus,
      newState: 'cancelled',
      comment: sanitizeToString(req.body && req.body.reason) || 'Cancelled by student'
    });
    await requestNotices.odWithdrawn(request);

    return res.json({ ok: true, message: `OD request ${request.requestId} cancelled` });
  } catch (err) {
    console.error('[OD Cancel Error]:', err);
    return res.status(500).json({ error: 'Failed to cancel OD request' });
  }
});

// ── PUT /api/od/:id — Student edits an OD request (only while it waits at the Mentor step) ──
router.put('/:id', validate(S['PUT /:id']), odCreateLimiter, async (req, res) => {
  try {
    if (req.user.role !== 'student') return res.status(403).json({ error: 'Only students may edit their OD request' });
    const query = mongoose.isValidObjectId(req.params.id)
      ? { $or: [{ _id: req.params.id }, { requestId: req.params.id }] }
      : { requestId: req.params.id };
    const od = await M.ODRequest.findOne(query).lean();
    if (!od) return res.status(404).json({ error: 'OD request not found' });
    if (od.studentTrackId !== req.user.trackId) return res.status(403).json({ error: 'Unauthorized to edit this OD request' });
    if (!studentCanModify(od)) return res.status(409).json({ error: MENTOR_ACTED });

    const b = req.body || {};
    const pick = (v, cur) => (v === undefined ? cur : (sanitizeToString(v) || ''));
    const ev = od.eventDetails || {};
    const next = {
      name: pick(b.eventName, ev.name), organizer: pick(b.organizer, ev.organizer), type: pick(b.type, ev.type), subType: pick(b.subType, ev.subType),
      level: pick(b.level, ev.level), mode: pick(b.mode, ev.mode), hostCollege: pick(b.hostCollege, ev.hostCollege), city: pick(b.city, ev.city),
      venue: pick(b.venue, ev.venue), websiteUrl: pick(b.websiteUrl, ev.websiteUrl), startDate: pick(b.startDate, ev.startDate),
      endDate: pick(b.endDate, ev.endDate), description: pick(b.description, ev.description)
    };
    if (!next.name || !next.startDate || !next.endDate) return res.status(400).json({ error: 'Event name and dates are required' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(next.startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(next.endDate)) return res.status(400).json({ error: 'Dates must be in YYYY-MM-DD form' });
    if (next.endDate < next.startDate) return res.status(400).json({ error: 'The end date is before the start date' });
    if (!['Offline', 'Online', 'Hybrid'].includes(next.mode)) next.mode = ev.mode || 'Offline';
    next.organizer = next.organizer || next.hostCollege || 'Institution / Department';
    if (String(next.level).toLowerCase() === 'inter-collegiate' && (!next.hostCollege || !next.city)) {
      return res.status(400).json({ error: 'Host College name and City are required for Inter-Collegiate events' });
    }

    const coverage = b.coverage === undefined ? od.coverage : sanitizeToString(b.coverage);
    if (!['full_day', 'fn', 'an', 'periods', 'none'].includes(coverage)) return res.status(400).json({ error: 'Invalid coverage' });
    let periods = od.periods || [];
    if (b.periods !== undefined) {
      periods = Array.isArray(b.periods) ? b.periods.map(Number) : [];
      if (periods.some(n => !Number.isInteger(n) || n < 1 || n > 20)) return res.status(400).json({ error: 'Invalid periods' });
    }
    if (coverage === 'periods' && !periods.length) return res.status(400).json({ error: 'Pick the periods the OD covers' });

    let mentorFields = {};
    if (b.mentorTrackId !== undefined && sanitizeToString(b.mentorTrackId) !== od.mentorTrackId) {
      const mentorTrack = sanitizeToString(b.mentorTrackId);
      const mentor = await M.Teacher.findOne({
        $or: [{ trackId: mentorTrack }, { _id: mongoose.isValidObjectId(mentorTrack) ? mentorTrack : undefined }].filter(Boolean)
      }, 'trackId fullName name deptCode').lean();
      if (!mentor) return res.status(400).json({ error: 'Selected mentor is not recognized as active Muster faculty' });
      mentorFields = { mentorTrackId: mentor.trackId, mentorName: mentor.fullName || mentor.name, mentorDept: mentor.deptCode || '' };
    }

    let dates;
    try {
      dates = getOdDatesInRange(next.startDate, next.endDate);
    } catch (rangeErr) {
      return res.status(rangeErr.status || 400).json({ error: rangeErr.message });
    }
    const clash = await M.ODRequest.findOne({ _id: { $ne: od._id }, studentTrackId: od.studentTrackId, dates: { $in: dates }, status: { $in: ['pending', 'approved'] } }).lean();
    if (clash) return res.status(400).json({ error: `Overlap conflict: You already have an active OD request (${clash.requestId}) covering these dates.` });
    const leaveClash = await M.StudentLeaveRequest.findOne({ studentTrackId: od.studentTrackId, dates: { $in: dates }, status: { $in: ['Pending', 'Approved'] } }).lean();
    if (leaveClash) return res.status(400).json({ error: `Overlap conflict: You already have an active leave request (${leaveClash.requestId}) covering these dates.` });

    const set = Object.assign({
      'eventDetails.name': next.name, 'eventDetails.organizer': next.organizer, 'eventDetails.type': next.type || ev.type, 'eventDetails.subType': next.subType || ev.subType,
      'eventDetails.level': next.level || ev.level, 'eventDetails.mode': next.mode, 'eventDetails.hostCollege': next.hostCollege, 'eventDetails.city': next.city,
      'eventDetails.venue': next.venue, 'eventDetails.websiteUrl': next.websiteUrl, 'eventDetails.startDate': next.startDate, 'eventDetails.endDate': next.endDate,
      'eventDetails.description': next.description, coverage, periods, dates, daysCount: dates.length
    }, mentorFields);
    if (Array.isArray(b.evidence)) {
      set.evidenceAtRequest = b.evidence.map(e => ({
        driveFileId: sanitizeToString(e.driveFileId), webViewLink: sanitizeToString(e.webViewLink), md5Checksum: sanitizeToString(e.md5Checksum),
        type: ['event_proof', 'registration_proof', 'invitation', 'certificate', 'other'].includes(e.type) ? e.type : 'other'
      }));
    }

    const actorName = req.user.fullName || req.user.name || '';
    // Atomic: if the mentor responded in the meantime the filter no longer matches and nothing is written.
    const updated = await M.ODRequest.findOneAndUpdate(
      modifiableFilter(od._id),
      { $set: set, $push: { history: { action: 'edited', actorId: req.user.trackId, actorName, actorRole: 'student', at: new Date(), comment: 'Edited by student before the mentor responded' } } },
      { returnDocument: 'after' }
    );
    if (!updated) return res.status(409).json({ error: MENTOR_ACTED });

    await recordApprovalHistory({ requestId: od.requestId, requestType: 'od', actorId: req.user.trackId, actorName, actorRole: 'student', action: 'edited', comment: 'Edited by student', previousState: 'pending', newState: 'pending' });
    await notifyMentor(updated, `${updated.studentName} edited OD request ${updated.requestId}. Please review the updated details.`);
    return res.json({ ok: true, message: `OD request ${updated.requestId} updated`, request: updated });
  } catch (err) {
    console.error('[OD Edit Error]:', err);
    return sendError(res, err, 500, 'Failed to update OD request');
  }
});

// ── GET /api/od/pending — Approver's Queue (Pending, Verify, History, All) ──
router.get('/pending', validate(S['GET /pending']), async (req, res) => {
  try {
    const userTrackId = req.user.trackId;
    const todayIST = getTodayIST();
    const type = req.query.type || 'pending'; // 'pending' | 'verify' | 'history' | 'all'

    // Stage 1: Class Advisor classes
    const classes = await M.Class.find({
      $or: [{ advisorTeacherTrackId: userTrackId }, { advisorTeacherId: req.user._id }]
    }).lean();
    const classIds = classes.map(c => c._id);

    // Acting Advisor
    const actingAdvisor = await M.ActingRole.find({
      holderTrackId: userTrackId,
      role: 'advisor',
      status: { $in: ['active', 'pending'] },
      from: { $lte: todayIST },
      to: { $gte: todayIST }
    }).lean();
    for (const ar of actingAdvisor) {
      if (mongoose.isValidObjectId(ar.key)) classIds.push(new mongoose.Types.ObjectId(ar.key));
    }

    // Teacher page API serves ONLY Mentor & Class Advisor workflow stages.
    // HoD-stage and Principal-stage OD requests are routed exclusively to the Controller page (/api/controller/inbox).
    const scopeOr = [];
    if (classIds.length > 0) scopeOr.push({ classId: { $in: classIds } });
    if (userTrackId) {
      scopeOr.push({ mentorTrackId: userTrackId });
      scopeOr.push({ advisorTrackId: userTrackId });
      scopeOr.push({
        approvalChain: {
          $elemMatch: {
            approverTrackId: userTrackId,
            stage: { $in: ['mentor', 'advisor'] }
          }
        }
      });
    }

    const baseFilter = scopeOr.length > 0 ? { $or: scopeOr } : { _id: null };

    const enrichOdItem = (r) => ({
      ...r,
      eventSelection: r.eventId ? 'Registered Academic Event' : 'Custom Event Entry',
      coverageLabel: formatCoverageLabel(r.coverage, r.periods),
      workflowSteps: buildOdWorkflowSteps(r)
    });

    const buildHistoryQuery = () => {
      const statusOr = [
        { status: { $in: ['approved', 'completed', 'rejected', 'returned', 'awaiting_outcome', 'evidence_overdue'] } }
      ];
      if (userTrackId) {
        statusOr.push({
          approvalChain: {
            $elemMatch: {
              approverTrackId: userTrackId,
              stage: { $in: ['mentor', 'advisor'] }
            }
          }
        });
      }
      return { $and: [baseFilter, { $or: statusOr }] };
    };

    if (type === 'verify') {
      const verifyQuery = {
        ...baseFilter,
        'verification.status': 'pending',
        'outcome.primaryOutcome': { $exists: true, $ne: null }
      };
      const raw = await M.ODRequest.find(verifyQuery).sort({ 'outcome.submittedAt': -1, createdAt: -1 }).lean();
      const requests = raw.map(enrichOdItem);
      return res.json({ ok: true, requests, data: requests });
    }

    if (type === 'history') {
      const raw = await M.ODRequest.find(buildHistoryQuery()).sort({ updatedAt: -1, createdAt: -1 }).limit(150).lean();
      const requests = raw.map(enrichOdItem);
      return res.json({ ok: true, requests, data: requests });
    }

    // Default: 'pending' reviews (STRICTLY mentor & advisor stages — never hod or principal)
    const pendingOr = [];
    if (classIds.length > 0) {
      pendingOr.push({ currentStage: 'advisor', status: 'pending', classId: { $in: classIds } });
    }
    if (userTrackId) {
      pendingOr.push({ currentStage: 'mentor', status: 'pending', mentorTrackId: userTrackId });
      pendingOr.push({ currentStage: 'advisor', status: 'pending', advisorTrackId: userTrackId });
    }

    const pendingQuery = pendingOr.length > 0 ? { $or: pendingOr } : { _id: null };
    const rawPending = await M.ODRequest.find(pendingQuery).sort({ createdAt: -1 }).lean();
    const requests = rawPending.map(enrichOdItem);

    if (type === 'all') {
      const [rawVerify, rawHistory] = await Promise.all([
        M.ODRequest.find({
          ...baseFilter,
          'verification.status': 'pending',
          'outcome.primaryOutcome': { $exists: true, $ne: null }
        }).sort({ createdAt: -1 }).lean(),
        M.ODRequest.find(buildHistoryQuery()).sort({ updatedAt: -1, createdAt: -1 }).limit(150).lean()
      ]);

      const verifyRequests = rawVerify.map(enrichOdItem);
      const historyRequests = rawHistory.map(enrichOdItem);
      const approvedCount = historyRequests.filter(r =>
        ['approved', 'completed', 'awaiting_outcome', 'evidence_overdue'].includes(r.status) ||
        (userTrackId && Array.isArray(r.approvalChain) && r.approvalChain.some(a => a.approverTrackId === userTrackId && a.status === 'approved'))
      ).length;

      return res.json({
        ok: true,
        requests,
        pending: requests,
        verify: verifyRequests,
        history: historyRequests,
        counts: {
          pending: requests.length,
          verify: verifyRequests.length,
          approved: approvedCount,
          total: requests.length + verifyRequests.length + historyRequests.length
        }
      });
    }

    return res.json({ ok: true, requests, data: requests });
  } catch (err) {
    console.error('[OD Pending Queue Error]:', err);
    return res.status(500).json({ error: 'Failed to retrieve pending OD requests' });
  }
});

// ── GET /api/od/students-search — Search Students for Team Head and Member Dropdowns ──
router.get('/students-search', validate(S['GET /students-search']), studentSearchLimiter, async (req, res) => {
  try {
    const q = sanitizeToString(req.query.q || '').trim();
    if (!q || q.length < 3) {
      return res.status(400).json({ error: 'Search query must be at least 3 characters' });
    }

    const escapedQ = escapeRegex(q);
    const qRegex = new RegExp(escapedQ, 'i');

    const filter = {
      active: { $ne: false },
      $or: [
        { name: qRegex },
        { fullName: qRegex },
        { registerNo: qRegex },
        { admissionNo: qRegex },
        { trackId: qRegex },
        { class: qRegex },
        { deptCode: qRegex }
      ]
    };

    const isStudent = req.user.role === 'student';
    let projection = 'trackId name fullName registerNo admissionNo class deptCode year section';

    if (isStudent) {
      // S4: Scope student search strictly to caller's own class and return minimal projection
      if (req.user.classId) {
        filter.classId = req.user.classId;
      } else if (req.user.class) {
        filter.class = req.user.class;
      }
      projection = 'trackId name fullName class deptCode';
    } else {
      // Staff: limit to own department unless possessing institution reach
      const hasReach = req.user.hasInstitutionReach || req.user.isAdmin || req.user.isSudoAdmin || req.user.isPrincipal;
      if (!hasReach && (req.user.department || req.user.deptId)) {
        if (req.user.deptId) {
          filter.deptId = req.user.deptId;
        } else if (req.user.department) {
          filter.department = new RegExp(`^${escapeRegex(req.user.department)}$`, 'i');
        }
      }
    }

    const students = await M.Student.find(filter, projection)
      .sort({ name: 1, registerNo: 1 })
      .limit(20)
      .lean();

    return res.json({ ok: true, students, data: students });
  } catch (err) {
    console.error('[Students Search Error]:', err);
    return res.status(500).json({ error: 'Failed to search students' });
  }
});

// Helper to determine if a user has review/view permissions for an OD request
function canReviewOd(user, request) {
  if (!user || !request) return false;
  if (user.role === 'student') return false;

  // Principal and unscoped non-sudo admin have institution-wide review scope (strict separation from Sudo Admin)
  if (
    !isSudoAdmin(user) &&
    user.role !== 'sudo' &&
    (user.isPrincipal || user.role === 'principal' || isPrincipalUser(user) || (user.role === 'admin' && !user.deptId))
  ) {
    return true;
  }

  // Department Super Admin (only for their own department, never sub-admins or other depts)
  if (isSuperAdminForDept(user, request.deptId) || (user.role === 'admin' && user.deptId && request.deptId && String(user.deptId) === String(request.deptId))) {
    return true;
  }

  // Staff (teacher / hod) in scope: assigned mentor, advisor, group faculty, approval chain, or dept HOD
  if (['teacher', 'hod'].includes(user.role) || user.isHod) {
    const userTrackId = user.trackId || '';
    if (
      userTrackId &&
      (request.mentorTrackId === userTrackId ||
       request.advisorTrackId === userTrackId ||
       request.groupFacultyTrackId === userTrackId ||
       request.approvalChain?.some(a => a.approverTrackId === userTrackId))
    ) {
      return true;
    }
    // HOD of department
    if (
      (user.isHod || user.role === 'hod') &&
      ((user.deptCode && request.deptCode && user.deptCode.toUpperCase() === request.deptCode.toUpperCase()) ||
       (user.deptId && request.deptId && String(user.deptId) === String(request.deptId)))
    ) {
      return true;
    }
  }

  return false;
}

// Helper to verify if user is authorized approver for the current OD stage
async function isStageApprover(user, request, stage) {
  if (!user || !request) return false;
  if (user.role === 'student') return false;

  const currentStage = (stage || request.currentStage || '').toLowerCase();

  // Principal stage: strictly Principal only (Sudo Admin is blocked)
  if (currentStage === 'principal') {
    return !isSudoAdmin(user) && user.role !== 'sudo' && Boolean(isPrincipalUser(user) || user.isPrincipal || user.role === 'principal');
  }

  // Principal can approve any stage; Dept Super Admin for own dept (Sudo Admin is never treated as Principal)
  if (
    (!isSudoAdmin(user) && user.role !== 'sudo' && (user.isPrincipal || user.role === 'principal' || isPrincipalUser(user) || (user.role === 'admin' && !user.deptId))) ||
    isSuperAdminForDept(user, request.deptId) ||
    (user.role === 'admin' && user.deptId && request.deptId && String(user.deptId) === String(request.deptId))
  ) {
    return true;
  }

  const userTrackId = user.trackId || '';

  // HOD stage: caller must be HOD of the department
  if (currentStage === 'hod') {
    if (user.isHod || user.role === 'hod') {
      const uDeptCode = String(user.deptCode || user.department || '').trim().toUpperCase();
      const rDeptCode = String(request.deptCode || '').trim().toUpperCase();
      const uDeptId = String(user.deptId || user.departmentId || '');
      const rDeptId = String(request.deptId || '');
      if ((uDeptId && rDeptId && uDeptId === rDeptId) || (uDeptCode && rDeptCode && uDeptCode === rDeptCode)) {
        return true;
      }
    }
    return false;
  }

  // Advisor stage: caller must be assigned advisor, class advisor, or department HOD
  if (currentStage === 'advisor') {
    if (userTrackId && request.advisorTrackId && userTrackId === request.advisorTrackId) {
      return true;
    }
    if (request.classId) {
      try {
        const cls = await M.Class.findById(request.classId).select('advisorTeacherTrackId secondaryAdvisorTeacherTrackId advisorTeacherId secondaryAdvisorTeacherId deptId').lean();
        if (cls) {
          if (cls.advisorTeacherTrackId && userTrackId && cls.advisorTeacherTrackId === userTrackId) return true;
          if (cls.secondaryAdvisorTeacherTrackId && userTrackId && cls.secondaryAdvisorTeacherTrackId === userTrackId) return true;
          if (user._id && cls.advisorTeacherId && String(cls.advisorTeacherId) === String(user._id)) return true;
          if (user._id && cls.secondaryAdvisorTeacherId && String(cls.secondaryAdvisorTeacherId) === String(user._id)) return true;
          if ((user.isHod || user.role === 'hod') && cls.deptId && String(user.deptId) === String(cls.deptId)) return true;
        }
      } catch (_) {}
    }
    if (user.isHod || user.role === 'hod') {
      const uDeptId = String(user.deptId || '');
      const rDeptId = String(request.deptId || '');
      if (uDeptId && rDeptId && uDeptId === rDeptId) return true;
    }
    return false;
  }

  // Mentor stage: caller must be assigned mentor, class advisor, or department HOD
  if (currentStage === 'mentor') {
    if (userTrackId && request.mentorTrackId && userTrackId === request.mentorTrackId) {
      return true;
    }
    if (userTrackId && request.advisorTrackId && userTrackId === request.advisorTrackId) {
      return true;
    }
    if (user.isHod || user.role === 'hod') {
      const uDeptId = String(user.deptId || '');
      const rDeptId = String(request.deptId || '');
      if (uDeptId && rDeptId && uDeptId === rDeptId) return true;
    }
    return false;
  }

  // Fallback for non-staged decisions (e.g. general reject/return by assigned approver)
  if (!currentStage || currentStage === 'pending') {
    if (userTrackId && (userTrackId === request.advisorTrackId || userTrackId === request.mentorTrackId)) {
      return true;
    }
    if (user.isHod || user.role === 'hod') {
      const uDeptId = String(user.deptId || '');
      const rDeptId = String(request.deptId || '');
      if (uDeptId && rDeptId && uDeptId === rDeptId) return true;
    }
  }

  return false;
}

// ── GET /api/od/:id — Request Detail with Timeline & Verification Score ──
// ═══════════════════════════════════════════════════════════════════════════
// RETROACTIVE OD / MEDICAL LEAVE BULK CLAIMS & ATTENDANCE CREDIT
// ═══════════════════════════════════════════════════════════════════════════
function isRetroApprover(user) {
  if (!user) return false;
  if (isSudoAdmin(user) || user.role === 'sudo') return false;
  const role = String(user.role || '').toLowerCase();
  if (['principal', 'admin', 'superadmin', 'controller', 'hod'].includes(role)) return true;
  if (user.isHod || user.isPrincipal || user.isController) return true;
  if (Array.isArray(user.specials) && user.specials.some(s => ['isHod', 'isPrincipal', 'isController'].includes(s))) return true;
  return false;
}

async function resolveUserDeptScope(user) {
  const role = String(user?.role || '').toLowerCase();
  if (!isSudoAdmin(user) && role !== 'sudo' && (['principal', 'admin', 'superadmin', 'controller'].includes(role) || user?.isPrincipal)) {
    return null; // Institution-wide
  }
  const dept = user?.deptCode || user?.departmentCode || user?.department || '';
  if (dept) return String(dept).trim();
  return '';
}

// Who may review retroactive claims, and for which department (null = the whole college). A teacher who is Acting
// HOD today reviews that department's claims, except ones they submitted.
async function retroReviewAccess(user) {
  if (isRetroApprover(user)) return { allowed: true, acting: false, deptScope: await resolveUserDeptScope(user) };
  const role = await findActingHodRole(user?.trackId);
  return { allowed: Boolean(role), acting: Boolean(role), deptScope: role ? String(role.key).toUpperCase() : '' };
}

function isOwnClaim(review, user, claim) {
  return review.acting && claim.submittedBy?.trackId === user.trackId;
}

router.get('/retro-claims', validate(S['GET /retro-claims']), asyncHandler(async (req, res) => {
  const user = req.user;
  const role = String(user.role || '').toLowerCase();
  const filter = {};
  if (req.query.status && req.query.status !== 'all') filter.status = req.query.status;
  if (req.query.claimType && req.query.claimType !== 'all') filter.claimType = req.query.claimType;

  const review = role === 'student' ? { allowed: false } : await retroReviewAccess(user);
  if (role === 'student') {
    filter['students.studentTrackId'] = user.trackId;
  } else if (review.allowed) {
    const { deptScope } = review;
    if (deptScope === '') return res.json({ ok: true, claims: [] });
    if (deptScope) {
      filter.deptCode = deptScope;
    } else if (req.query.deptCode) {
      filter.deptCode = String(req.query.deptCode).trim();
    }
  } else {
    // Class advisor / teacher: show claims they submitted or for classes they advise
    const advisedClasses = await M.Class.find({
      $or: [
        { advisorTrackId: user.trackId },
        { classAdvisorTrackId: user.trackId },
        { advisor: user._id }
      ]
    }).select('_id classTrackId').lean();
    const classIds = [];
    for (const c of advisedClasses) {
      if (c._id) classIds.push(String(c._id));
      if (c.classTrackId) classIds.push(String(c.classTrackId));
    }
    filter.$or = [
      { 'submittedBy.trackId': user.trackId },
      ...(classIds.length ? [{ classId: { $in: classIds } }, { 'students.classId': { $in: classIds } }] : [])
    ];
  }

  const claims = await M.OdRetroClaim.find(filter).sort({ createdAt: -1 }).limit(150).lean();
  res.json({ ok: true, claims });
}));

router.post('/retro-claims', validate(S['POST /retro-claims']), odCreateLimiter, asyncHandler(async (req, res) => {
  const user = req.user;
  const role = String(user.role || '').toLowerCase();
  const {
    claimType = 'OD',
    title,
    organizerOrDoctor = '',
    remarks = '',
    evidenceUrl = '',
    startDate,
    endDate,
    periodNumbers = [],
    classId = '',
    studentIdentifiers = []
  } = req.body;

  const dates = expandDateRange(startDate, endDate);
  let studentDocs = [];

  if (role === 'student') {
    const stu = await M.Student.findOne({
      $or: [
        { trackId: user.trackId },
        ...(mongoose.isValidObjectId(user._id) ? [{ _id: user._id }] : [])
      ]
    }).select('_id trackId fullName name registerNo regNo classId class className deptCode departmentCode').lean();
    if (!stu) return res.status(404).json({ error: 'Student profile not found' });
    studentDocs = [stu];
  } else {
    const cleanIds = (studentIdentifiers || []).map(v => String(v || '').trim()).filter(Boolean);
    if (cleanIds.length > 0) {
      const objIds = cleanIds.filter(v => mongoose.isValidObjectId(v));
      studentDocs = await M.Student.find({
        $or: [
          { trackId: { $in: cleanIds } },
          { registerNo: { $in: cleanIds } },
          { regNo: { $in: cleanIds } },
          ...(objIds.length ? [{ _id: { $in: objIds } }] : [])
        ]
      }).select('_id trackId fullName name registerNo regNo classId class className deptCode departmentCode').limit(150).lean();
    } else if (classId) {
      const cls = await M.Class.findOne({
        $or: [
          ...(mongoose.isValidObjectId(classId) ? [{ _id: classId }] : []),
          { classTrackId: classId },
          { trackId: classId }
        ]
      }).select('_id classTrackId name deptCode').lean();
      if (!cls) return res.status(404).json({ error: 'Selected class not found' });
      studentDocs = await M.Student.find({
        $or: [
          { classId: String(cls._id) },
          { classId: cls.classTrackId },
          { class: cls._id }
        ]
      }).select('_id trackId fullName name registerNo regNo classId class className deptCode departmentCode').limit(150).lean();
    } else {
      return res.status(400).json({ error: 'Select a class or provide at least one student Register No / Track ID' });
    }
  }

  if (!studentDocs.length) {
    return res.status(404).json({ error: 'No matching students found for this bulk claim' });
  }

  // Enrich class names & dept codes
  const clsIds = [...new Set(studentDocs.map(s => String(s.classId || s.class || '')).filter(Boolean))];
  const clsObjIds = clsIds.filter(v => mongoose.isValidObjectId(v));
  const clsDocs = clsIds.length ? await M.Class.find({
    $or: [
      ...(clsObjIds.length ? [{ _id: { $in: clsObjIds } }] : []),
      { classTrackId: { $in: clsIds } }
    ]
  }).select('_id classTrackId name deptCode departmentCode').lean() : [];
  const clsMap = new Map();
  for (const c of clsDocs) {
    clsMap.set(String(c._id), c);
    if (c.classTrackId) clsMap.set(String(c.classTrackId), c);
  }

  const normalizedStudents = studentDocs.map(s => {
    const rawCls = String(s.classId || s.class || '');
    const cInfo = clsMap.get(rawCls);
    return {
      studentId: s._id,
      studentTrackId: s.trackId || String(s._id),
      studentName: s.fullName || s.name || s.registerNo || s.trackId,
      registerNo: s.registerNo || s.regNo || '',
      classId: cInfo ? (cInfo.classTrackId || String(cInfo._id)) : rawCls,
      className: s.className || (cInfo ? cInfo.name : ''),
      deptCode: s.deptCode || s.departmentCode || (cInfo ? (cInfo.deptCode || cInfo.departmentCode || '') : '')
    };
  });

  const primaryDept = normalizedStudents[0]?.deptCode || user.deptCode || user.departmentCode || '';
  const primaryClassId = normalizedStudents[0]?.classId || String(classId || '');
  const primaryClassName = normalizedStudents[0]?.className || '';

  const claim = await M.OdRetroClaim.create({
    claimId: await generateRetroClaimId(),
    claimType,
    title: sanitizeToString(title),
    organizerOrDoctor: sanitizeToString(organizerOrDoctor),
    remarks: sanitizeToString(remarks),
    evidenceUrl: String(evidenceUrl || '').trim(),
    startDate,
    endDate,
    dates,
    periodNumbers: Array.isArray(periodNumbers) ? periodNumbers : [],
    deptCode: primaryDept,
    classId: primaryClassId,
    className: primaryClassName,
    students: normalizedStudents,
    submittedBy: {
      trackId: user.trackId || String(user._id),
      name: user.fullName || user.name || user.trackId || 'User',
      role
    },
    status: 'pending'
  });

  res.status(201).json({
    ok: true,
    message: `Retroactive ${claimType} claim ${claim.claimId} submitted for ${normalizedStudents.length} student(s) and queued for HOD approval.`,
    claim
  });
}));

router.get('/retro-claims/:id/preview', validate(S['GET /retro-claims/:id/preview']), asyncHandler(async (req, res) => {
  const review = await retroReviewAccess(req.user);
  if (!review.allowed) {
    return res.status(403).json({ error: 'Only HOD, Controller, Principal, or Admin can preview retroactive credit impact' });
  }
  const q = mongoose.isValidObjectId(req.params.id)
    ? { $or: [{ _id: req.params.id }, { claimId: req.params.id }] }
    : { claimId: req.params.id };
  const claim = await M.OdRetroClaim.findOne(q).lean();
  if (!claim) return res.status(404).json({ error: 'Retroactive claim not found' });

  const { deptScope } = review;
  const isInst = Boolean(!isSudoAdmin(req.user) && req.user.role !== 'sudo' && (req.user.isPrincipal || req.user.role === 'principal' || isPrincipalUser(req.user)));
  if (!isInst && (!deptScope || !claim.deptCode || claim.deptCode !== deptScope)) {
    return res.status(403).json({ error: 'Access denied: claim belongs to another department' });
  }

  const preview = await previewRetroImpact({
    students: claim.students || [],
    dates: claim.dates || [],
    periodNumbers: claim.periodNumbers || []
  });
  res.json({ ok: true, claimId: claim.claimId, preview });
}));

router.post('/retro-claims/:id/approve', validate(S['POST /retro-claims/:id/approve']), asyncHandler(async (req, res) => {
  const review = await retroReviewAccess(req.user);
  if (!review.allowed) {
    return res.status(403).json({ error: 'Only HOD, Acting HOD, Controller, Principal, or Admin can approve retroactive credit claims' });
  }
  const q = mongoose.isValidObjectId(req.params.id)
    ? { $or: [{ _id: req.params.id }, { claimId: req.params.id }] }
    : { claimId: req.params.id };
  const claim = await M.OdRetroClaim.findOne(q);
  if (!claim) return res.status(404).json({ error: 'Retroactive claim not found' });
  if (claim.status !== 'pending') {
    return res.status(400).json({ error: `Cannot approve claim with status '${claim.status}'` });
  }

  const { deptScope } = review;
  const isInst = Boolean(!isSudoAdmin(req.user) && req.user.role !== 'sudo' && (req.user.isPrincipal || req.user.role === 'principal' || isPrincipalUser(req.user)));
  if (!isInst && (!deptScope || !claim.deptCode || claim.deptCode !== deptScope)) {
    return res.status(403).json({ error: 'Access denied: claim belongs to another department' });
  }

  if (isOwnClaim(review, req.user, claim)) {
    return res.status(403).json({ error: 'You submitted this claim, so someone else has to decide it' });
  }

  const actorTrackId = req.user.trackId || String(req.user._id);
  const actorName = req.user.fullName || req.user.name || 'HOD';
  const actorRole = req.user.role || 'hod';
  const remarks = sanitizeToString(req.body.remarks) || '';

  const claimed = await M.OdRetroClaim.findOneAndUpdate(
    { _id: claim._id, status: 'pending' },
    { $set: { status: 'approved', reviewedBy: { trackId: actorTrackId, name: actorName, role: actorRole, at: new Date(), remarks } } },
    { returnDocument: 'after' }
  );
  if (!claimed) {
    return res.status(409).json({ error: 'Claim has already been processed by another reviewer' });
  }

  const summary = await applyRetroactiveCredit({ claim: claimed, actorTrackId, actorName, actorRole });
  claimed.creditSummary = summary;
  await claimed.save();

  res.json({
    ok: true,
    message: `Approved ${claimed.claimId}: converted ${summary.periodsConverted} absent period(s) across ${summary.affectedSubjects.length} subject(s) for ${summary.studentsCredited} student(s).${summary.frozenDates.length ? ` ${summary.frozenDates.join(', ')} did not change: that semester is closed.` : ''}`,
    claim: claimed,
    summary
  });
}));

router.post('/retro-claims/:id/reject', validate(S['POST /retro-claims/:id/reject']), asyncHandler(async (req, res) => {
  const review = await retroReviewAccess(req.user);
  if (!review.allowed) {
    return res.status(403).json({ error: 'Only HOD, Acting HOD, Controller, Principal, or Admin can reject retroactive credit claims' });
  }
  const q = mongoose.isValidObjectId(req.params.id)
    ? { $or: [{ _id: req.params.id }, { claimId: req.params.id }] }
    : { claimId: req.params.id };
  const claim = await M.OdRetroClaim.findOne(q);
  if (!claim) return res.status(404).json({ error: 'Retroactive claim not found' });
  if (claim.status !== 'pending') {
    return res.status(400).json({ error: `Cannot reject claim with status '${claim.status}'` });
  }

  const { deptScope } = review;
  const isInst = Boolean(!isSudoAdmin(req.user) && req.user.role !== 'sudo' && (req.user.isPrincipal || req.user.role === 'principal' || isPrincipalUser(req.user)));
  if (!isInst && (!deptScope || !claim.deptCode || claim.deptCode !== deptScope)) {
    return res.status(403).json({ error: 'Access denied: claim belongs to another department' });
  }

  if (isOwnClaim(review, req.user, claim)) {
    return res.status(403).json({ error: 'You submitted this claim, so someone else has to decide it' });
  }

  claim.status = 'rejected';
  claim.reviewedBy = {
    trackId: req.user.trackId || String(req.user._id),
    name: req.user.fullName || req.user.name || 'HOD',
    role: req.user.role || 'hod',
    at: new Date(),
    remarks: sanitizeToString(req.body.remarks || req.body.reason || '')
  };
  await claim.save();

  await logAction({
    action: 'RETRO_CREDIT_CLAIM_REJECTED',
    category: 'attendance',
    user: req.user,
    req,
    targetId: claim.claimId,
    targetType: 'OdRetroClaim',
    deptCode: claim.deptCode || '',
    details: `${claim.claimId} (${claim.claimType}): ${claim.title}. ${claim.reviewedBy.remarks}`.trim()
  });

  res.json({ ok: true, message: `Rejected retroactive claim ${claim.claimId}.`, claim });
}));

router.get('/:id', validate(S['GET /:id']), async (req, res) => {
  try {
    const idParam = String(req.params.id || '').trim();
    if (!idParam) {
      return res.status(400).json({ error: 'Request ID required' });
    }

    const query = mongoose.isValidObjectId(idParam)
      ? { $or: [{ _id: idParam }, { requestId: idParam }, { trackId: idParam }] }
      : { $or: [{ requestId: idParam }, { trackId: idParam }] };

    const request = await M.ODRequest.findOne(query).lean();
    if (!request) {
      return res.status(404).json({ error: 'OD request not found' });
    }

    // Security check: Only request owner or reviewer in scope may view OD details
    const isOwner = (request.studentTrackId && req.user.trackId && request.studentTrackId === req.user.trackId) ||
                    (request.studentId && req.user._id && String(request.studentId) === String(req.user._id));

    if (!isOwner && !canReviewOd(req.user, request)) {
      return res.status(403).json({ error: 'Not your request' });
    }

    const history = await M.ApprovalHistory.find({
      $or: [{ requestId: request.requestId }, { requestId: request.trackId }]
    }).sort({ at: 1 }).lean();

    // Compute OD verification score for reviewers (advisor, mentor, hod, principal, admin)
    let verificationScore = null;
    const isReviewer = ['teacher', 'admin', 'hod', 'principal'].includes(req.user.role) || req.user.isPrincipal;
    if (isReviewer) {
      try {
        verificationScore = await calculateODVerificationScore(request.studentTrackId, request);
      } catch (scoreErr) {
        console.warn('[OD Verification Score calculation error]:', scoreErr.message);
      }
    }

    const tracker = (typeof buildODTracker === 'function' ? buildODTracker : buildOdTracker)(request);
    let studentSummary = null;
    try {
      studentSummary = await getStudentRequestSummary(request.studentTrackId);
    } catch (sumErr) {
      console.warn('[OD Student Summary calculation error]:', sumErr.message);
    }

    const enrichedRequest = {
      ...request,
      // The approver is told before confirming: these days no longer change a percentage
      closedDates: isReviewer && request.status === 'pending' ? await closedDates(String(request.classId || ''), request.dates) : [],
      eventSelection: request.eventId ? 'Registered Academic Event' : 'Custom Event Entry',
      coverageLabel: formatCoverageLabel(request.coverage, request.periods),
      workflowSteps: buildOdWorkflowSteps(request)
    };
    return res.json({ ok: true, request: enrichedRequest, history, verificationScore, tracker, studentSummary });
  } catch (err) {
    console.error('[OD Detail Error]:', err);
    return res.status(500).json({ error: 'Failed to retrieve OD detail' });
  }
});

// ── POST /api/od/:id/approve — Advance Stage & Automatic Stage Merge ──
router.post('/:id/approve', validate(S['POST /:id/approve']), asyncHandler(async (req, res, next) => {
  try {
    const query = mongoose.isValidObjectId(req.params.id)
      ? { $or: [{ _id: req.params.id }, { requestId: req.params.id }] }
      : { requestId: req.params.id };

    const od = await M.ODRequest.findOne(query);
    if (!od) return res.status(404).json({ error: 'OD request not found' });
    if (od.status !== 'pending') {
      return res.status(400).json({ error: `Cannot approve request with status '${od.status}'` });
    }

    if (!canReviewOd(req.user, od) || !(await isStageApprover(req.user, od, od.currentStage))) {
      return res.status(403).json({ error: `Access denied: You are not authorized to approve the '${od.currentStage}' stage for this OD request` });
    }

    const currentStage = od.currentStage;
    const actorTrackId = req.user.trackId;
    const actorName = req.user.fullName || req.user.name || 'Approver';
    const actorRole = currentStage;
    const remarks = sanitizeToString(req.body.remarks) || '';

    // Record decision in approval chain
    od.approvalChain.push({
      stage: currentStage,
      approverTrackId: actorTrackId,
      approverName: actorName,
      approverRole: actorRole,
      status: 'approved',
      decidedAt: new Date(),
      remarks
    });

    // Advance workflow using engine (handles stage merge)
    const stageApproverMap = {
      mentor: od.mentorTrackId,
      advisor: od.advisorTrackId,
      hod: od.deptCode
    };

    const advanceResult = advanceWorkflowStage({
      requestType: 'od',
      currentStage,
      stageApproverMap,
      actorTrackId,
      actorName,
      requestPrincipal: od.requestPrincipal
    });

    // Record history for current approval
    await recordApprovalHistory({
      requestId: od.requestId,
      requestType: 'od',
      actorId: actorTrackId,
      actorName,
      actorRole,
      action: 'stage_approved',
      comment: remarks,
      previousState: currentStage,
      newState: advanceResult.isComplete ? 'approved' : advanceResult.nextStage
    });

    // Handle any merged stages
    if (advanceResult.mergedStages && advanceResult.mergedStages.length > 0) {
      for (const merged of advanceResult.mergedStages) {
        od.approvalChain.push({
          stage: merged,
          approverTrackId: actorTrackId,
          approverName: actorName,
          approverRole: merged,
          status: 'skipped_merged',
          decidedAt: new Date(),
          remarks: `Auto-approved: same actor as ${currentStage}`
        });

        await recordApprovalHistory({
          requestId: od.requestId,
          requestType: 'od',
          actorId: actorTrackId,
          actorName,
          actorRole: merged,
          action: 'stage_merged',
          comment: `Auto-approved as ${merged}`,
          previousState: merged,
          newState: advanceResult.isComplete ? 'approved' : advanceResult.nextStage
        });
      }
    }

    if (advanceResult.isComplete) {
      od.status = 'approved';
      od.currentStage = 'completed';
      await od.save();

      // Final approval: Create entitlements & reconcile existing attendance
      let frozenDates = [];
      if (od.coverage !== 'none') {
        const { periodNumbers: odPeriods } = await grantOd(od);
        const recResult = await reconcileOnODApproved({
          odRequestId: od.requestId,
          studentTrackId: od.studentTrackId,
          classId: String(od.classId),
          dates: od.dates,
          periodNumbers: odPeriods,
          actorTrackId,
          actorRole
        });
        frozenDates = recResult.frozenDates || [];
      }


      handleLeaveApprovalReversal(od.studentId, od.dates).catch(err => {
        console.warn('[Trust OD Reversal Warn]:', err.message);
      });
      await requestNotices.odDecided(od, { outcome: 'approved', by: actorName, note: remarks });

      return res.json({
        ok: true,
        message: `OD request ${od.requestId} fully approved and locked as Present${frozenDates.length ? `. The attendance of ${frozenDates.join(', ')} did not change: that semester is closed` : ''}`,
        request: od
      });
    }

    od.currentStage = advanceResult.nextStage;
    await od.save();
    await requestNotices.odWaiting(od);

    return res.json({
      ok: true,
      message: `OD request advanced to ${advanceResult.nextStage} stage`,
      request: od
    });
  } catch (err) {
    console.error('[OD Stage Approve Error]:', err);
    return next(err);
  }
}));

// ── POST /api/od/:id/reject — Reject Current Stage ──
router.post('/:id/reject', validate(S['POST /:id/reject']), asyncHandler(async (req, res) => {
  const query = mongoose.isValidObjectId(req.params.id)
    ? { $or: [{ _id: req.params.id }, { requestId: req.params.id }] }
    : { requestId: req.params.id };

  const od = await M.ODRequest.findOne(query);
  if (!od) return res.status(404).json({ error: 'OD request not found' });
  if (od.status !== 'pending') {
    return res.status(400).json({ error: `Cannot reject request with status '${od.status}'` });
  }

  if (!canReviewOd(req.user, od) || !(await isStageApprover(req.user, od, od.currentStage))) {
    return res.status(403).json({ error: 'Access denied: You are not authorized to reject this OD request' });
  }

  const reason = sanitizeToString(req.body.reason || req.body.remarks);
  if (!reason) return res.status(400).json({ error: 'Rejection reason is required' });

  const previousStage = od.currentStage;
  od.status = 'rejected';
  od.currentStage = 'rejected';

  od.approvalChain.push({
    stage: previousStage,
    approverTrackId: req.user.trackId,
    approverName: req.user.fullName || req.user.name || '',
    approverRole: previousStage,
    status: 'rejected',
    decidedAt: new Date(),
    remarks: reason
  });

  await od.save();

  await recordApprovalHistory({
    requestId: od.requestId,
    requestType: 'od',
    actorId: req.user.trackId,
    actorName: req.user.fullName || req.user.name || '',
    actorRole: previousStage,
    action: 'rejected',
    comment: reason,
    previousState: previousStage,
    newState: 'rejected'
  });
  await requestNotices.odDecided(od, { outcome: 'rejected', by: req.user.fullName || req.user.name, note: reason });

  return res.json({ ok: true, message: `OD request ${od.requestId} rejected`, request: od });
}));

// ── POST /api/od/:id/return — Return for Correction ──
router.post('/:id/return', validate(S['POST /:id/return']), asyncHandler(async (req, res) => {
  const query = mongoose.isValidObjectId(req.params.id)
    ? { $or: [{ _id: req.params.id }, { requestId: req.params.id }] }
    : { requestId: req.params.id };

  const od = await M.ODRequest.findOne(query);
  if (!od) return res.status(404).json({ error: 'OD request not found' });
  if (od.status !== 'pending') {
    return res.status(400).json({ error: `Cannot return request with status '${od.status}'` });
  }

  if (!canReviewOd(req.user, od) || !(await isStageApprover(req.user, od, od.currentStage))) {
    return res.status(403).json({ error: 'Access denied: You are not authorized to return this OD request' });
  }

  const remarks = sanitizeToString(req.body.remarks || req.body.reason);
  if (!remarks) return res.status(400).json({ error: 'Remarks required for return' });

  od.status = 'returned';
  await od.save();

  await recordApprovalHistory({
    requestId: od.requestId,
    requestType: 'od',
    actorId: req.user.trackId,
    actorName: req.user.fullName || req.user.name || '',
    actorRole: od.currentStage,
    action: 'returned',
    comment: remarks,
    previousState: od.currentStage,
    newState: 'returned'
  });
  await requestNotices.odDecided(od, { outcome: 'returned', by: req.user.fullName || req.user.name, note: remarks });

  return res.json({ ok: true, message: `OD request returned for correction`, request: od });
}));

// ── POST /api/od/:id/request-principal — Flag for Principal Escalation ──
router.post('/:id/request-principal', validate(S['POST /:id/request-principal']), asyncHandler(async (req, res) => {
  const query = mongoose.isValidObjectId(req.params.id)
    ? { $or: [{ _id: req.params.id }, { requestId: req.params.id }] }
    : { requestId: req.params.id };

  const od = await M.ODRequest.findOne(query);
  if (!od) return res.status(404).json({ error: 'OD request not found' });
  if (od.status !== 'pending') {
    return res.status(400).json({ error: `Cannot request principal approval for request with status '${od.status}'` });
  }

  if (!canReviewOd(req.user, od) || !(await isStageApprover(req.user, od, od.currentStage))) {
    return res.status(403).json({ error: 'Access denied: You are not authorized to request Principal approval for this OD request' });
  }

  od.requestPrincipal = true;
  await od.save();

  await recordApprovalHistory({
    requestId: od.requestId,
    requestType: 'od',
    actorId: req.user.trackId,
    actorName: req.user.fullName || req.user.name || '',
    actorRole: req.user.role,
    action: 'requested_principal_approval',
    comment: sanitizeToString(req.body.remarks) || 'Escalated to require Principal approval'
  });

  return res.json({ ok: true, message: 'Principal approval will be required', request: od });
}));

// ── POST /api/od/group — Faculty Creates Group OD ──
router.post('/group', validate(S['POST /group']), odCreateLimiter, async (req, res) => {
  try {
    const isFaculty = ['teacher', 'admin', 'hod', 'principal'].includes(req.user.role) || req.user.isPrincipal;
    if (!isFaculty) {
      return res.status(403).json({ error: 'Only faculty members may create Group OD requests' });
    }

    const {
      eventId, eventName, organizer, type, subType, level, mode, hostCollege, city, startDate, endDate,
      description, mentorTrackId, coverage, periods, studentTrackIds, students, event, dates: datesInput, reason
    } = req.body;

    const studentIdentifiers = Array.isArray(studentTrackIds) && studentTrackIds.length > 0
      ? studentTrackIds
      : (Array.isArray(students) ? students : []);

    if (!studentIdentifiers.length) {
      return res.status(400).json({ error: 'At least one student must be selected' });
    }
    if (studentIdentifiers.length > 200) {
      return res.status(400).json({ error: 'Group OD cannot include more than 200 students in a single batch' });
    }

    const evtObj = event || {};
    const finalEventName = sanitizeToString(eventName || evtObj.title || evtObj.name || 'Academic Event');
    const finalOrganizer = sanitizeToString(organizer || evtObj.organizer || 'Host Institution');
    const finalType = sanitizeToString(type || evtObj.type || 'Technical');
    const finalSubType = sanitizeToString(subType || evtObj.subType || 'Symposium');
    const finalLevel = sanitizeToString(level || evtObj.level || 'Inter-Collegiate');
    const finalMode = sanitizeToString(mode || (evtObj.mode === 'in-person' ? 'Offline' : (evtObj.mode || 'Offline')));
    const finalHostCollege = sanitizeToString(hostCollege || evtObj.hostCollege || '');
    const finalCity = sanitizeToString(city || evtObj.city || '');
    const finalDesc = sanitizeToString(description || reason || evtObj.description || '');

    const datesObj = datesInput || {};
    const finalStartDate = sanitizeToString(startDate || datesObj.from || datesObj.startDate || getTodayIST());
    const finalEndDate = sanitizeToString(endDate || datesObj.to || datesObj.endDate || finalStartDate);

    let dates;
    try {
      dates = getOdDatesInRange(finalStartDate, finalEndDate);
    } catch (rangeErr) {
      return res.status(rangeErr.status || 400).json({ error: rangeErr.message });
    }

    const hasInstReach = isSudoAdmin(req.user) || isPrincipalUser(req.user) || hasInstitutionReach(req.user);
    const resolvedStudents = [];
    const outOfScopeStudents = [];

    for (const rawId of studentIdentifiers) {
      const idStr = String(rawId).trim();
      if (!idStr) continue;

      const student = await M.Student.findOne({
        $or: [
          { trackId: idStr },
          { registerNo: idStr },
          { admissionNo: idStr },
          ...(mongoose.isValidObjectId(idStr) ? [{ _id: idStr }] : [])
        ]
      }).lean();

      if (!student) continue;

      const cls = await classOf(student);

      if (!hasInstReach) {
        const sameDept = matchesUserDept(req.user, {
          deptId: student.deptId || cls?.deptId,
          deptCode: student.deptCode || cls?.deptCode,
          deptName: cls?.deptName
        });
        const isAdvisor = Boolean(
          req.user.trackId && cls && (cls.advisorTeacherTrackId === req.user.trackId || cls.secondaryAdvisorTeacherTrackId === req.user.trackId)
        );
        if (!sameDept && !isAdvisor) {
          outOfScopeStudents.push(student.registerNo || student.trackId || String(student._id));
          continue;
        }
      }

      resolvedStudents.push({ student, cls });
    }

    if (outOfScopeStudents.length > 0) {
      return res.status(403).json({
        error: 'Access denied: One or more selected students are outside your department or advisor scope'
      });
    }

    const createdRequests = [];
    for (const { student, cls } of resolvedStudents) {

      const requestId = await getNextAcademicRequestId('OD');
      const od = await M.ODRequest.create({
        requestId,
        trackId: requestId,
        eventId: mongoose.isValidObjectId(eventId) ? eventId : null,
        eventDetails: {
          name: finalEventName,
          organizer: finalOrganizer,
          type: finalType,
          subType: finalSubType,
          level: finalLevel,
          mode: finalMode,
          hostCollege: finalHostCollege,
          city: finalCity,
          startDate: finalStartDate,
          endDate: finalEndDate,
          description: finalDesc
        },
        studentId: student._id,
        studentTrackId: student.trackId,
        studentName: student.fullName || student.name || (student.firstName ? `${student.firstName} ${student.lastName || ''}`.trim() : '') || 'Student',
        studentRegNo: student.registerNo || student.admissionNo || student.trackId || '',
        classId: cls?._id || student.classId,
        className: cls?.name || student.class || 'Class',
        deptId: student.deptId || cls?.deptId || null,
        deptCode: student.deptCode || cls?.deptCode || 'DEPT',
        year: student.year || 1,
        section: student.section || 'A',
        advisorTrackId: cls?.advisorTeacherTrackId || '',
        advisorName: '',
        mentorTrackId: mentorTrackId || req.user.trackId,
        mentorName: req.user.fullName || req.user.name || '',
        coverage: sanitizeToString(coverage) || 'full_day',
        periods: Array.isArray(periods) ? periods.map(Number) : [],
        dates,
        daysCount: dates.length,
        isGroupOD: true,
        groupFacultyTrackId: req.user.trackId,
        status: 'pending',
        currentStage: 'mentor'
      });

      await recordApprovalHistory({
        requestId,
        requestType: 'od',
        actorId: req.user.trackId,
        actorName: req.user.fullName || req.user.name || '',
        actorRole: req.user.role,
        action: 'group_od_created',
        comment: `Group OD created by faculty for ${student.name} (${finalEventName})`
      });

      // Send in-app notification to the student (LD18)
      try {
        if (M.Notification) {
          await sendNotice('od.update', {
            type: 'info',
            from: req.user.fullName || req.user.name || 'Faculty',
            fromRole: 'Teacher',
            toStudentId: student._id,
            toStudentTrackId: student.trackId,
            toStudentName: student.name,
            message: `You were added to a Group OD for "${finalEventName}" (${finalStartDate} to ${finalEndDate}). View in My Participation.`,
            priority: 'Normal',
            status: 'Pending',
            time: new Date()
          }, { reason: 'chosen' });
        }
      } catch (notifErr) {
        console.warn('[Group OD Notification Error]:', notifErr.message);
      }

      createdRequests.push(od);
    }
    await requestNotices.odGroupWaiting(createdRequests, req.user);

    return res.json({
      ok: true,
      message: `Group OD created for ${createdRequests.length} students`,
      count: createdRequests.length,
      requests: createdRequests,
      data: { created: createdRequests }
    });
  } catch (err) {
    console.error('[Group OD Error]:', err);
    return sendError(res, err, 500, 'Failed to create group OD');
  }
});

// ── POST /api/od/group-invite — Faculty Sends Invite to Student Team Head ──
router.post('/group-invite', validate(S['POST /group-invite']), asyncHandler(async (req, res, next) => {
  try {
    const isFaculty = ['teacher', 'admin', 'hod', 'principal'].includes(req.user.role) || req.user.isPrincipal;
    if (!isFaculty) {
      return res.status(403).json({ error: 'Only faculty members may send Group OD invitations' });
    }

    const { teamHeadTrackId, eventName, notes } = req.body;
    if (!teamHeadTrackId) {
      return res.status(400).json({ error: 'Team head student is required' });
    }

    const student = await M.Student.findOne({
      $or: [
        { trackId: sanitizeToString(teamHeadTrackId) },
        { registerNo: sanitizeToString(teamHeadTrackId) },
        ...(mongoose.isValidObjectId(teamHeadTrackId) ? [{ _id: teamHeadTrackId }] : [])
      ]
    }).lean();

    if (!student) {
      return res.status(404).json({ error: 'Selected student not found' });
    }

    const inviteId = await getNextRequestId('GOD');
    const invite = await M.GroupODInvite.create({
      inviteId,
      facultyTrackId: req.user.trackId,
      facultyName: req.user.fullName || req.user.name || 'Faculty',
      teamHeadTrackId: student.trackId,
      teamHeadName: student.fullName || student.name || 'Student',
      teamHeadRegNo: student.registerNo || student.admissionNo || '',
      teamHeadDept: student.deptCode || '',
      teamHeadClass: student.class || '',
      status: 'invited',
      eventDetails: {
        name: sanitizeToString(eventName) || 'Group OD Event'
      },
      members: [{
        studentTrackId: student.trackId,
        studentName: student.fullName || student.name || 'Student',
        studentRegNo: student.registerNo || student.admissionNo || '',
        className: student.class || '',
        deptCode: student.deptCode || ''
      }],
      notes: sanitizeToString(notes) || ''
    });

    // In-app notification to the student team head
    if (M.Notification) {
      try {
        await sendNotice('od.update', {
          type: 'info',
          from: req.user.fullName || req.user.name || 'Faculty',
          fromRole: 'Teacher',
          toStudentId: student._id,
          toStudentTrackId: student.trackId,
          toStudentName: student.name,
          message: `Prof. ${req.user.fullName || req.user.name} selected you as Team Head for a Group OD ("${invite.eventDetails.name}"). Open OD Tab to add team members & event details.`,
          priority: 'High',
          status: 'Pending',
          time: new Date()
        }, { reason: 'chosen' });
      } catch (ne) {}
    }

    return res.json({
      ok: true,
      message: `Invitation sent to ${student.fullName || student.name} (Team Head)`,
      invite,
      data: invite
    });
  } catch (err) {
    console.error('[Group OD Invite Error]:', err);
    return next(err);
  }
}));

// ── GET /api/od/group-invites/my-invites — Student Head Checks Pending Invites ──
router.get('/group-invites/my-invites', validate(S['GET /group-invites/my-invites']), async (req, res) => {
  try {
    const studentTrackId = req.user.trackId;
    const invites = await M.GroupODInvite.find({
      teamHeadTrackId: studentTrackId,
      status: { $in: ['invited', 'submitted_by_student'] }
    }).sort({ createdAt: -1 }).lean();

    return res.json({ ok: true, invites, data: invites });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to retrieve group invites' });
  }
});

// ── POST /api/od/group-invites/:id/student-submit — Student Head Fills Team & Event Details ──
router.post('/group-invites/:id/student-submit', validate(S['POST /group-invites/:id/student-submit']), asyncHandler(async (req, res, next) => {
  try {
    const invite = await M.GroupODInvite.findOne({
      $or: [{ inviteId: req.params.id }, ...(mongoose.isValidObjectId(req.params.id) ? [{ _id: req.params.id }] : [])]
    });

    if (!invite) return res.status(404).json({ error: 'Group OD invite not found' });
    if (invite.teamHeadTrackId !== req.user.trackId && !isSudoAdmin(req.user)) {
      return res.status(403).json({ error: 'Only the assigned Team Head can fill this invite' });
    }
    if (invite.status !== 'invited') {
      return res.status(409).json({ error: 'This Group OD invite has already been submitted or finalized' });
    }

    const { eventDetails, members, notes } = req.body;
    if (!eventDetails?.name || !eventDetails?.startDate || !eventDetails?.endDate) {
      return res.status(400).json({ error: 'Event name, start date, and end date are required' });
    }

    const startStr = sanitizeToString(eventDetails.startDate);
    const endStr = sanitizeToString(eventDetails.endDate);
    try {
      getOdDatesInRange(startStr, endStr);
    } catch (rangeErr) {
      return res.status(rangeErr.status || 400).json({ error: rangeErr.message });
    }

    if (!Array.isArray(members) || members.length === 0) {
      return res.status(400).json({ error: 'At least one team member must be included' });
    }

    invite.eventDetails = {
      name: sanitizeToString(eventDetails.name),
      organizer: sanitizeToString(eventDetails.organizer) || 'Institution',
      type: sanitizeToString(eventDetails.type) || 'Technical',
      subType: sanitizeToString(eventDetails.subType) || 'Symposium',
      level: sanitizeToString(eventDetails.level) || 'Inter-Collegiate',
      mode: sanitizeToString(eventDetails.mode) || 'Offline',
      hostCollege: sanitizeToString(eventDetails.hostCollege) || '',
      city: sanitizeToString(eventDetails.city) || '',
      venue: sanitizeToString(eventDetails.venue) || '',
      startDate: startStr,
      endDate: endStr,
      description: sanitizeToString(eventDetails.description) || ''
    };

    const seenMembers = new Set();
    invite.members = [];
    for (const m of members) {
      const mTrack = sanitizeToString(m.studentTrackId || m.trackId || m.regNo);
      if (!mTrack || seenMembers.has(mTrack)) continue;
      seenMembers.add(mTrack);
      invite.members.push({
        studentTrackId: mTrack,
        studentName: sanitizeToString(m.studentName || m.name || ''),
        studentRegNo: sanitizeToString(m.studentRegNo || m.registerNo || ''),
        className: sanitizeToString(m.className || m.class || ''),
        deptCode: sanitizeToString(m.deptCode || '')
      });
    }

    invite.notes = sanitizeToString(notes) || invite.notes;
    invite.status = 'submitted_by_student';
    invite.submittedAt = new Date();
    await invite.save();

    // Notify teacher
    if (M.Notification) {
      try {
        await sendNotice('od.update', {
          type: 'info',
          from: req.user.fullName || req.user.name || 'Student Head',
          fromRole: 'Student',
          toTeacherTrackId: invite.facultyTrackId,
          message: `Team Head ${invite.teamHeadName} filled details for "${invite.eventDetails.name}" (${invite.members.length} members). Ready for your final request submission.`,
          priority: 'Normal',
          status: 'Pending',
          time: new Date()
        }, { reason: 'chosen' });
      } catch (ne) {}
    }

    return res.json({
      ok: true,
      message: 'Details submitted to faculty for final review and request submission',
      invite
    });
  } catch (err) {
    console.error('[Student Submit Group Invite Error]:', err);
    return next(err);
  }
}));

// ── GET /api/od/group-invites/teacher-queue — Teacher Views Group OD Invites & Drafts ──
router.get('/group-invites/teacher-queue', validate(S['GET /group-invites/teacher-queue']), async (req, res) => {
  try {
    const invites = await M.GroupODInvite.find({
      facultyTrackId: req.user.trackId
    }).sort({ updatedAt: -1 }).lean();

    return res.json({ ok: true, invites, data: invites });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to retrieve teacher group invites' });
  }
});

// ── POST /api/od/group-invites/:id/faculty-finalize — Teacher Finalizes Draft & Creates OD Requests ──
router.post('/group-invites/:id/faculty-finalize', validate(S['POST /group-invites/:id/faculty-finalize']), asyncHandler(async (req, res, next) => {
  let claimedInviteId = null;
  try {
    const invite = await M.GroupODInvite.findOne({
      $or: [{ inviteId: req.params.id }, ...(mongoose.isValidObjectId(req.params.id) ? [{ _id: req.params.id }] : [])]
    });

    if (!invite) return res.status(404).json({ error: 'Invite not found' });
    const canOverrideInvite = !isSudoAdmin(req.user) && req.user.role !== 'sudo' && (isPrincipalUser(req.user) || req.user.isPrincipal);
    if (invite.facultyTrackId !== req.user.trackId && !canOverrideInvite) {
      return res.status(403).json({ error: 'Unauthorized to finalize this invite' });
    }
    if (invite.status !== 'submitted_by_student') {
      return res.status(409).json({ error: 'Invite is not ready or has already been finalized' });
    }

    const { eventDetails, members } = invite;
    const finalStartDate = eventDetails.startDate || getTodayIST();
    const finalEndDate = eventDetails.endDate || finalStartDate;
    let dates;
    try {
      dates = getOdDatesInRange(finalStartDate, finalEndDate);
    } catch (rangeErr) {
      return res.status(rangeErr.status || 400).json({ error: rangeErr.message });
    }

    // Atomic transition guard to prevent double-submit creating duplicate Group ODs (B13)
    const claimed = await M.GroupODInvite.findOneAndUpdate(
      { _id: invite._id, status: 'submitted_by_student' },
      { $set: { status: 'finalizing' } },
      { returnDocument: 'before' }
    );
    if (!claimed) {
      return res.status(409).json({ error: 'Invite has already been finalized or is currently processing' });
    }
    claimedInviteId = claimed._id;

    const createdRequests = [];

    // Ensure team head is included in members
    const allMembers = [...(members || [])];
    if (!allMembers.some(m => m.studentTrackId === invite.teamHeadTrackId)) {
      allMembers.unshift({
        studentTrackId: invite.teamHeadTrackId,
        studentName: invite.teamHeadName,
        studentRegNo: invite.teamHeadRegNo,
        className: invite.teamHeadClass,
        deptCode: invite.teamHeadDept
      });
    }

    for (const mem of allMembers) {
      const student = await M.Student.findOne({
        $or: [
          { trackId: mem.studentTrackId },
          { registerNo: mem.studentRegNo || mem.studentTrackId },
          ...(mongoose.isValidObjectId(mem.studentTrackId) ? [{ _id: mem.studentTrackId }] : [])
        ]
      }).lean();

      if (!student) continue;

      let cls = null;
      if (student.classId) {
        if (mongoose.isValidObjectId(student.classId)) cls = await M.Class.findById(student.classId).lean();
        if (!cls) cls = await M.Class.findOne({ trackId: student.classId }).lean();
      }

      const requestId = await getNextAcademicRequestId('OD');
      const od = await M.ODRequest.create({
        requestId,
        trackId: requestId,
        eventDetails: {
          name: eventDetails.name,
          organizer: eventDetails.organizer || 'Institution',
          type: eventDetails.type || 'Technical',
          subType: eventDetails.subType || 'Symposium',
          level: eventDetails.level || 'Inter-Collegiate',
          mode: eventDetails.mode || 'Offline',
          hostCollege: eventDetails.hostCollege || '',
          city: eventDetails.city || '',
          venue: eventDetails.venue || '',
          startDate: finalStartDate,
          endDate: finalEndDate,
          description: eventDetails.description || ''
        },
        studentId: student._id,
        studentTrackId: student.trackId,
        studentName: student.fullName || student.name || 'Student',
        studentRegNo: student.registerNo || student.admissionNo || '',
        classId: cls?._id || student.classId,
        className: cls?.name || student.class || 'Class',
        deptId: student.deptId || cls?.deptId || null,
        deptCode: student.deptCode || cls?.deptCode || 'DEPT',
        year: student.year || 1,
        section: student.section || 'A',
        advisorTrackId: cls?.advisorTeacherTrackId || '',
        advisorName: '',
        mentorTrackId: req.user.trackId,
        mentorName: req.user.fullName || req.user.name || '',
        coverage: 'full_day',
        periods: [],
        dates,
        daysCount: dates.length,
        isGroupOD: true,
        groupFacultyTrackId: req.user.trackId,
        status: 'pending',
        currentStage: 'mentor'
      });

      await recordApprovalHistory({
        requestId,
        requestType: 'od',
        actorId: req.user.trackId,
        actorName: req.user.fullName || req.user.name || 'Faculty',
        actorRole: req.user.role,
        action: 'group_od_submitted',
        comment: `Group OD submitted by faculty after student head review (${eventDetails.name})`
      });

      createdRequests.push(od);
    }

    invite.status = 'completed';
    await invite.save();
    await requestNotices.odGroupWaiting(createdRequests, req.user);

    return res.json({
      ok: true,
      message: `Group OD created successfully for ${createdRequests.length} student(s) and routed to Faculty Mentor`,
      requests: createdRequests,
      data: createdRequests
    });
  } catch (err) {
    if (claimedInviteId) {
      await M.GroupODInvite.updateOne(
        { _id: claimedInviteId, status: 'finalizing' },
        { $set: { status: 'submitted_by_student' } }
      ).catch(() => {});
    }
    console.error('[Faculty Finalize Group OD Error]:', err);
    return next(err);
  }
}));

// ── POST /api/od/upload-evidence — Upload Evidence File (IMG/JPG/PDF <= 10MB) to Google Drive ──
router.post('/upload-evidence', fileUploadLimiter, upload.single('file'), validate(S['POST /upload-evidence']), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    const odTrackId = sanitizeToString(req.body.odTrackId || req.body.requestId || req.body.id || '');
    let dept = sanitizeToString(req.body.dept || req.body.deptCode || '');
    let className = sanitizeToString(req.body.class || req.body.className || '');
    const requestedStudentTrackId = sanitizeToString(req.body.studentTrackId || '');
    let studentTrackId = requestedStudentTrackId || sanitizeToString(req.user.trackId || '');

    const isInstReach = isSudoAdmin(req.user) || isPrincipalUser(req.user) || hasInstitutionReach(req.user);

    // M16: Students cannot upload evidence under another student's trackId
    if (req.user.role === 'student' && !isSudoAdmin(req.user)) {
      if (requestedStudentTrackId && req.user.trackId && requestedStudentTrackId !== req.user.trackId) {
        return res.status(403).json({ error: 'You can only upload evidence for your own student profile' });
      }
      studentTrackId = req.user.trackId || String(req.user._id);
    }

    let od = null;
    if (odTrackId) {
      od = await M.ODRequest.findOne({
        $or: [
          { requestId: odTrackId },
          { trackId: odTrackId },
          ...(mongoose.isValidObjectId(odTrackId) ? [{ _id: odTrackId }] : [])
        ]
      });
      if (!od) {
        return res.status(404).json({ error: 'OD request not found' });
      }

      if (req.user.role === 'student' && !isSudoAdmin(req.user)) {
        const isOdOwner = Boolean(
          (od.studentTrackId && req.user.trackId && od.studentTrackId === req.user.trackId) ||
          (od.studentId && req.user._id && String(od.studentId) === String(req.user._id))
        );
        if (!isOdOwner) {
          return res.status(403).json({ error: 'You can only upload evidence for your own OD requests' });
        }
        if (!canUploadCertificate(od, getTodayIST())) {
          return res.status(409).json({ error: 'Files can be added to an OD request only at the Outcome step.' });
        }
      } else if (!isInstReach) {
        const isReviewer = Boolean(
          (od.advisorTrackId && req.user.trackId && od.advisorTrackId === req.user.trackId) ||
          (od.mentorTrackId && req.user.trackId && od.mentorTrackId === req.user.trackId) ||
          matchesUserDept(req.user, od)
        );
        if (!isReviewer) {
          return res.status(403).json({ error: 'You do not have permission to upload evidence to this OD request' });
        }
      }

      dept = od.deptCode || dept;
      className = od.className || className;
      studentTrackId = od.studentTrackId || studentTrackId;
    }

    if (!dept || !className) {
      const student = await M.Student.findOne({ trackId: studentTrackId }).lean();
      if (student) {
        dept = dept || student.deptCode || 'DEPT';
        className = className || student.class || 'CLASS';
      }
    }

    dept = dept || 'GENERAL';
    className = className || 'CLASS';

    const evSettings = await getSettings(['evidence']);
    const evCfg = evSettings?.evidence || {};
    const maxMB = Number(evCfg.maxMB ?? 5);
    if (req.file.size > maxMB * 1024 * 1024) {
      return res.status(400).json({ error: `Evidence file exceeds maximum allowed size of ${maxMB} MB.` });
    }
    const allowedTypes = Array.isArray(evCfg.types) && evCfg.types.length ? evCfg.types : ['pdf', 'jpg', 'png'];
    const evCheck = inspectUploadedFile(req.file, 'evidence', { allowedTypes });
    if (!evCheck.ok) {
      return res.status(400).json({ error: evCheck.error });
    }

    const result = await uploadODEvidence({
      buffer: req.file.buffer,
      originalName: evCheck.safeDisplayName,
      mimeType: evCheck.mimeType,
      dept,
      className,
      studentTrackId,
      odTrackId: odTrackId || (od?.requestId || 'OD_TEMP')
    });

    if (!result.success) {
      return res.status(result.status || 400).json({ error: result.error || 'Security verification failed or upload error', ...(result.code ? { code: result.code } : {}) });
    }

    if (od) {
      if (!od.outcome) od.outcome = {};
      od.outcome.evidence = {
        driveFileId: result.fileId,
        webViewLink: result.driveUrl,
        md5Checksum: result.md5Checksum,
        fileName: result.fileName,
        mimeType: result.mimeType,
        sizeBytes: result.sizeBytes
      };
      await od.save();
    }

    return res.status(200).json({
      ok: true,
      message: 'Evidence uploaded and verified successfully',
      data: {
        fileId: result.fileId,
        driveFileId: result.fileId,
        driveUrl: result.driveUrl,
        webViewLink: result.driveUrl,
        fileName: result.fileName,
        mimeType: result.mimeType,
        sizeBytes: result.sizeBytes,
        md5Checksum: result.md5Checksum,
        folderPath: result.folderPath
      },
      file: {
        driveFileId: result.fileId,
        driveUrl: result.driveUrl,
        webViewLink: result.driveUrl,
        fileName: result.fileName,
        mimeType: result.mimeType,
        sizeBytes: result.sizeBytes,
        md5Checksum: result.md5Checksum,
        folderPath: result.folderPath
      }
    });
  } catch (err) {
    console.error('[OD Upload Evidence Error]:', err);
    return sendError(res, err, 500, 'Failed to upload evidence file');
  }
});

// ── POST /api/od/:id/outcome — Student Submits Outcome & Evidence ──
// Students: only at the Outcome step (approved, event over, no certificate waiting). Send the certificate as multipart
// field "file" (PDF/image, max 5 MB); the earlier JSON form with a Drive id/link still works for the same step.
router.post('/:id/outcome', certificateUpload, validate(S['POST /:id/outcome']), asyncHandler(async (req, res) => {
  const query = mongoose.isValidObjectId(req.params.id)
    ? { $or: [{ _id: req.params.id }, { requestId: req.params.id }] }
    : { requestId: req.params.id };

  const od = await M.ODRequest.findOne(query);
  if (!od) return res.status(404).json({ error: 'OD request not found' });

  const isOwner = req.user.trackId === od.studentTrackId;
  if (!isOwner && !req.user.isAdmin) {
    return res.status(403).json({ error: 'Only the participant student may submit outcome' });
  }

  const today = getTodayIST();
  if (!req.user.isAdmin && !canUploadCertificate(od, today)) {
    let why = 'The certificate can be uploaded once the request is fully approved and the event is over.';
    if (od.status === 'approved' && !eventEnded(od, today)) why = 'The event is not over yet. Upload the certificate after it has ended.';
    else if (od.outcome && od.outcome.submittedAt) why = 'A certificate has already been uploaded for this request.';
    return res.status(409).json({ error: why });
  }

  const { primaryOutcome, driveFileId, webViewLink, md5Checksum, fileName, mimeType, sizeBytes } = req.body || {};
  let evidence;
  if (req.file) {
    const evSettings = await getSettings(['evidence']);
    const evCfg = evSettings?.evidence || {};
    const maxMB = Number(evCfg.maxMB ?? 5);
    if (req.file.size > maxMB * 1024 * 1024) {
      return res.status(400).json({ error: `Certificate file exceeds maximum allowed size of ${maxMB} MB.` });
    }
    const allowedTypes = Array.isArray(evCfg.types) && evCfg.types.length ? evCfg.types : ['pdf', 'jpg', 'png'];
    const check = validateCertificateFile(req.file, validateEvidenceSecurity);
    if (!check.ok) return res.status(400).json({ error: check.error });
    const evCheck = inspectUploadedFile(req.file, 'evidence', { allowedTypes });
    if (!evCheck.ok) return res.status(400).json({ error: evCheck.error });
    const up = await uploadODEvidence({
      buffer: req.file.buffer, originalName: evCheck.safeDisplayName, mimeType: evCheck.mimeType,
      dept: od.deptCode, className: od.className, studentTrackId: od.studentTrackId, odTrackId: od.requestId
    });
    if (!up.success) return res.status(400).json({ error: up.error || 'The file could not be stored' });
    evidence = {
      driveFileId: up.fileId, webViewLink: up.driveUrl, md5Checksum: evCheck.md5Checksum,
      fileName: evCheck.safeDisplayName,
      mimeType: evCheck.mimeType, sizeBytes: evCheck.sizeBytes
    };
  } else {
    if (!primaryOutcome) {
      return res.status(400).json({ error: 'Choose a certificate file to upload.' });
    }
    if (webViewLink && !isValidDriveUrl(webViewLink)) {
      return res.status(400).json({ error: 'Invalid evidence link. Only Google Drive or Google Docs https links are accepted.' });
    }
    if (driveFileId && !isValidDriveFileId(driveFileId)) {
      return res.status(400).json({ error: 'Invalid evidence drive ID format.' });
    }
    evidence = {
      driveFileId: sanitizeToString(driveFileId) || null,
      webViewLink: sanitizeToString(webViewLink) || null,
      md5Checksum: sanitizeToString(md5Checksum) || null,
      fileName: sanitizeToString(fileName) || null,
      mimeType: sanitizeToString(mimeType) || null,
      sizeBytes: Number(sizeBytes) || 0
    };
  }

  const outcomeLabel = sanitizeToString(primaryOutcome) || 'Participated';
  if (od.status === 'approved') od.status = 'awaiting_outcome'; // event is over; the nightly job has not moved it yet

  od.outcome = {
    primaryOutcome: outcomeLabel,
    submittedAt: new Date(),
    dueAt: od.outcome?.dueAt || null,
    evidence
  };

  od.verification = {
    status: 'pending',
    verifiedByTrackId: null,
    verifiedByName: null,
    verifiedByRole: null,
    verifiedAt: null,
    comment: '',
    duplicateFlag: null
  };

  od.history.push({ action: 'certificate_uploaded', actorId: req.user.trackId, actorName: req.user.fullName || req.user.name || '', actorRole: 'student', at: new Date(), comment: evidence.fileName || '' });
  await od.save();

  await recordApprovalHistory({
    requestId: od.requestId,
    requestType: 'od',
    actorId: req.user.trackId,
    actorName: req.user.fullName || req.user.name || '',
    actorRole: 'student',
    action: 'outcome_submitted',
    comment: `Outcome submitted: ${outcomeLabel}`
  });
  await notifyMentor(od, `${od.studentName} uploaded the participation certificate for ${od.requestId}. It is waiting for verification.`);

  return res.json({ ok: true, message: 'Certificate uploaded. It is now under verification.', request: od });
}));

// ── POST /api/od/:id/verify — Advisor / Mentor Verifies Evidence ──
router.post('/:id/verify', validate(S['POST /:id/verify']), asyncHandler(async (req, res) => {
  const query = mongoose.isValidObjectId(req.params.id)
    ? { $or: [{ _id: req.params.id }, { requestId: req.params.id }] }
    : { requestId: req.params.id };

  const od = await M.ODRequest.findOne(query);
  if (!od) return res.status(404).json({ error: 'OD request not found' });

  if (['rejected', 'cancelled'].includes(od.status)) {
    return res.status(400).json({ error: `Cannot verify OD request with status '${od.status}'` });
  }

  const isApproverOrAdmin =
    req.user.isPrincipal || req.user.role === 'principal' ||
    isSudoAdmin(req.user) || req.user.role === 'sudo' ||
    (req.user.role === 'admin' && !req.user.deptId) ||
    isSuperAdminForDept(req.user, od.deptId) ||
    (req.user.role === 'admin' && req.user.deptId && od.deptId && String(req.user.deptId) === String(od.deptId)) ||
    (req.user.trackId && (req.user.trackId === od.advisorTrackId || req.user.trackId === od.mentorTrackId)) ||
    ((req.user.isHod || req.user.role === 'hod') && (
      (req.user.deptId && od.deptId && String(req.user.deptId) === String(od.deptId)) ||
      (req.user.deptCode && od.deptCode && req.user.deptCode.toUpperCase() === od.deptCode.toUpperCase()) ||
      (req.user.department && od.deptCode && req.user.department.toUpperCase() === od.deptCode.toUpperCase())
    ));
  if (!isApproverOrAdmin) {
    return res.status(403).json({ error: 'Access denied: Only the assigned Class Advisor, Mentor, HOD, or Administrator may verify OD outcomes' });
  }

  const status = sanitizeToString(req.body.status) || 'verified'; // 'verified' | 'invalid' | 'needs_correction'
  const comment = sanitizeToString(req.body.comment) || '';

  // Check for duplicate evidence MD5 checksums across all other OD requests
  let duplicateFlag = null;
  const md5 = od.outcome?.evidence?.md5Checksum;
  if (md5) {
    const duplicate = await M.ODRequest.findOne({
      _id: { $ne: od._id },
      'outcome.evidence.md5Checksum': md5
    }).lean();

    if (duplicate) {
      duplicateFlag = `Duplicate file detected: Also submitted for ${duplicate.requestId} by ${duplicate.studentName}`;
    }
  }

  od.verification = {
    status,
    verifiedByTrackId: req.user.trackId,
    verifiedByName: req.user.fullName || req.user.name || '',
    verifiedByRole: req.user.role,
    verifiedAt: new Date(),
    comment,
    duplicateFlag
  };

  if (status === 'verified') {
    od.status = 'completed';
  }

  await od.save();

  await recordApprovalHistory({
    requestId: od.requestId,
    requestType: 'od',
    actorId: req.user.trackId,
    actorName: req.user.fullName || req.user.name || '',
    actorRole: req.user.role,
    action: `outcome_${status}`,
    comment: duplicateFlag ? `${comment} [${duplicateFlag}]` : comment
  });
  await requestNotices.odOutcomeChecked(od, { status, by: req.user.fullName || req.user.name, note: comment });

  return res.json({
    ok: true,
    message: `Outcome verification recorded as ${status}`,
    duplicateWarning: duplicateFlag,
    request: od
  });
}));

// ── POST /api/od/:id/reject-approved — Reject already approved OD ──
router.post('/:id/reject-approved', validate(S['POST /:id/reject-approved']), asyncHandler(async (req, res, next) => {
  try {
    const query = mongoose.isValidObjectId(req.params.id)
      ? { $or: [{ _id: req.params.id }, { requestId: req.params.id }] }
      : { requestId: req.params.id };

    const od = await M.ODRequest.findOne(query);
    if (!od) return res.status(404).json({ error: 'OD request not found' });

    if (!canReviewOd(req.user, od)) {
      return res.status(403).json({ error: 'Access denied: Only the assigned Class Advisor, Mentor, Department HOD, Principal, or Sudo Admin may revoke this approved OD' });
    }

    if (!['approved', 'completed'].includes(od.status)) {
      return res.status(400).json({ error: `Cannot revoke OD request with status '${od.status}'` });
    }

    const dryRun = req.query.dryRun === '1' || req.query.dryRun === 'true';
    const dates = Array.isArray(req.body.dates) && req.body.dates.length > 0 ? req.body.dates : od.dates;
    const odPeriods = await periodsOf(od);
    const periods = Array.isArray(req.body.periods) && req.body.periods.length > 0 ? req.body.periods : odPeriods;
    const reason = sanitizeToString(req.body.reason);

    if (!reason) return res.status(400).json({ error: 'Rejection reason is required' });

    const allowedDates = new Set((od.dates || []).map(String));
    const outOfRangeDates = (dates || []).filter(d => !allowedDates.has(String(d)));
    if (outOfRangeDates.length > 0) {
      return res.status(400).json({ error: `Dates [${outOfRangeDates.join(', ')}] are outside this OD request's dates` });
    }

    if (Array.isArray(odPeriods) && odPeriods.length > 0) {
      const allowedPeriods = new Set(odPeriods.map(Number));
      const outOfRangePeriods = (periods || []).filter(p => !allowedPeriods.has(Number(p)));
      if (outOfRangePeriods.length > 0) {
        return res.status(400).json({ error: `Periods [${outOfRangePeriods.join(', ')}] are outside this OD request's periods` });
      }
    }

    if (dryRun) {
      const preview = await previewODRejection({
        odRequestId: od.requestId,
        studentTrackId: od.studentTrackId,
        classId: String(od.classId),
        dates,
        periodNumbers: periods
      });
      return res.json({ ok: true, preview });
    }

    // Revoke entitlements and turn OD-Present records back to Absent
    await revokeOd(od, dates, periods);
    await reconcileOnODRejected({
      odRequestId: od.requestId,
      studentTrackId: od.studentTrackId,
      classId: String(od.classId),
      dates,
      periodNumbers: periods,
      actorTrackId: req.user.trackId,
      actorRole: req.user.role,
      reason
    });

    if (!Array.isArray(od.partialRejections)) od.partialRejections = [];
    od.partialRejections.push({
      dates,
      periods,
      rejectedBy: req.user.trackId,
      rejectedAt: new Date(),
      reason
    });

    // If no active entitlements remain (or all dates rejected on a no-OD log), mark request rejected
    const remainingActive = od.coverage === 'none'
      ? (dates.length >= od.dates.length ? 0 : 1)
      : await M.AttendanceEntitlement.countDocuments({ studentTrackId: od.studentTrackId, sourceId: od.requestId, status: 'active' });
    if (remainingActive === 0) {
      od.status = 'rejected';
    }

    await od.save();

    await recordApprovalHistory({
      requestId: od.requestId,
      requestType: 'od',
      actorId: req.user.trackId,
      actorName: req.user.fullName || req.user.name || '',
      actorRole: req.user.role,
      action: 'approved_od_rejected',
      comment: `Approved OD rejected for dates [${dates.join(', ')}]: ${reason}`
    });
    await requestNotices.odDecided(Object.assign({}, od.toObject(), { dates }), { outcome: 'revoked', by: req.user.fullName || req.user.name, note: reason });

    return res.json({
      ok: true,
      message: `OD approval revoked for dates [${dates.join(', ')}]. Affected periods converted to Absent.`,
      request: od
    });
  } catch (err) {
    console.error('[Reject Approved OD Error]:', err);
    return next(err);
  }
}));

module.exports = router;
