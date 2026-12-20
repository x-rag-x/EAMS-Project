const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const mongoose = require('mongoose');
const M = require('../models');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/studentLeave.schema');
const { sanitizeToString, escapeRegex } = require('../utils/sanitizeQuery');
const repShareRules = require('../services/repShare');
const { getSettings } = require('../utils/settingsCache');
const { getNextAcademicRequestId } = require('../utils/requestIds');
const { resolveStageApprover, recordApprovalHistory } = require('../utils/approvalWorkflow');
const { reconcileOnLeaveApproved, reconcileOnLeaveCancelled, reconcilePeriodOverride } = require('../utils/reconcileAttendance');
const { handleLeaveApprovalReversal } = require('../services/trustDailyService');
const { getTodayIST } = require('../middleware/scope');
const { buildLeaveTracker } = require('../utils/requestTracker');
const { checkModuleGuard } = require('../middleware/portalGuard');
const { leaveApplyLimiter } = require('../utils/rateLimiters');
const { isValidDriveUrl, isValidDriveFileId } = require('../utils/urlValidation');
const { isSudo } = require('../utils/access');
const { logAction } = require('../utils/logAction');
const { getDatesInRange } = require('../utils/dateRange');

router.use(authMiddleware);
router.use(checkModuleGuard('modelStudentLeave', 'Student Leave'));

function normalizeStudentLeaveCoverage(rawCoverage, datesLen) {
  const cov = String(rawCoverage || 'full_day').trim().toLowerCase();
  if (cov === 'fn') {
    return { normCoverage: 'fn', slot: 'FN', daysCount: 0.5 * datesLen };
  }
  if (cov === 'an') {
    return { normCoverage: 'an', slot: 'AN', daysCount: 0.5 * datesLen };
  }
  if (cov === 'half' || cov === 'half day') {
    return { normCoverage: 'fn', slot: 'FN', daysCount: 0.5 * datesLen };
  }
  if (cov === 'periods' || cov === 'period wise') {
    return { normCoverage: 'periods', slot: 'Custom Periods', daysCount: datesLen };
  }
  return { normCoverage: 'full_day', slot: 'Full Day', daysCount: datesLen };
}

// ── GET /api/student-leave/me — List logged-in student's own requests ──
router.get('/me', validate(S['GET /me']), async (req, res) => {
  try {
    const studentTrackId = req.user.trackId;
    if (!studentTrackId) {
      return res.status(400).json({ error: 'Missing student track ID' });
    }

    // "Mark self-absent" records are stored as leave documents for the staff attendance flow; they are not
    // leave requests, so they stay out of this list and out of the tile numbers.
    const requests = await M.StudentLeaveRequest.find({ studentTrackId, leaveType: { $ne: 'Self-Declared Absence' } })
      .sort({ createdAt: -1 })
      .lean();

    // Add tracker to each request
    const requestsWithTracker = requests.map(request => ({
      ...request,
      tracker: buildLeaveTracker(request)
    }));

    const stats = {
      approvedDays: requests.filter(r => r.status === 'Approved').reduce((n, r) => n + (Number(r.daysCount) || 0), 0),
      pending: requests.filter(r => r.status === 'Pending').length
    };

    const cfg = ((await getSettings(['academic'])).academic) || {};
    return res.json({ ok: true, requests: requestsWithTracker, stats, config: { periodsPerDay: Number(cfg.periodsPerDay) || 9 } });
  } catch (err) {
    console.error('[Student Leave Me Error]:', err);
    return res.status(500).json({ error: 'Failed to retrieve leave requests' });
  }
});

// ── Approver Authorization Check ──
async function canAuthorizeLeaveDecision(req, request) {
  if (!req || !req.user) return false;
  if (req.user.role === 'student') return false;

  // Sudo Admin / Admin / Principal have institution-wide authority
  if (req.user.isSudoAdmin || req.user.isPrincipal || req.user.role === 'principal' || req.user.role === 'admin') {
    return true;
  }

  const userTrackId = req.user.trackId;
  const userIdStr = String(req.user._id || req.user.teacherId || '');

  // 1. Direct match on request advisor trackId / advisorId
  if (userTrackId && request.advisorTrackId && userTrackId === request.advisorTrackId) {
    return true;
  }
  if (userIdStr && request.advisorId && userIdStr === String(request.advisorId)) {
    return true;
  }

  // 2. Department HOD check
  if (req.user.isHod || req.user.role === 'hod') {
    const userDeptId = String(req.scope?.deptId || req.user.deptId || req.user.departmentId || '');
    const userDeptName = String(req.scope?.deptName || req.user.department || req.user.deptName || '').trim().toLowerCase();
    const reqDeptId = String(request.deptId || '');
    const reqDeptName = String(request.deptName || '').trim().toLowerCase();

    if ((userDeptId && reqDeptId && userDeptId === reqDeptId) ||
        (userDeptName && reqDeptName && userDeptName === reqDeptName)) {
      return true;
    }
  }

  // 3. Class document check (primary or secondary advisor)
  if (request.classId) {
    try {
      const cls = await M.Class.findById(request.classId).select('advisorTeacherId advisorTeacherTrackId secondaryAdvisorTeacherId secondaryAdvisorTeacherTrackId deptId').lean();
      if (cls) {
        if (cls.advisorTeacherTrackId && userTrackId && cls.advisorTeacherTrackId === userTrackId) return true;
        if (cls.advisorTeacherId && userIdStr && String(cls.advisorTeacherId) === userIdStr) return true;
        if (cls.secondaryAdvisorTeacherTrackId && userTrackId && cls.secondaryAdvisorTeacherTrackId === userTrackId) return true;
        if (cls.secondaryAdvisorTeacherId && userIdStr && String(cls.secondaryAdvisorTeacherId) === userIdStr) return true;

        if ((req.user.isHod || req.user.role === 'hod') && cls.deptId) {
          const userDeptId = String(req.scope?.deptId || req.user.deptId || req.user.departmentId || '');
          if (userDeptId && String(cls.deptId) === userDeptId) return true;
        }
      }
    } catch (_) {}

    // 4. Acting role check (active acting advisor for this class)
    try {
      const resolved = await resolveStageApprover({
        stage: 'advisor',
        targetKey: String(request.classId),
        nominalApproverTrackId: request.advisorTrackId
      });
      if (resolved && resolved.approverTrackId && userTrackId && resolved.approverTrackId === userTrackId) {
        return true;
      }
    } catch (_) {}
  }

  return false;
}

function getLeaveActorRole(req) {
  if (req.user?.isPrincipal || req.user?.role === 'principal') return 'principal';
  if (req.user?.isHod || req.user?.role === 'hod') return 'hod';
  return 'advisor';
}

// ── Helpers for permit/reject/return actions ──
async function executePermitLeave(request, req, remarks) {
  const previousStatus = request.status;
  const actorRole = getLeaveActorRole(req);
  request.status = 'Approved';
  request.advisorStatus = 'Approved';
  request.advisorRemarks = remarks || '';
  request.advisorReviewedAt = new Date();
  await request.save();

  // Reconcile attendance: marks absent with reason: 'leave' and creates entitlements
  await reconcileOnLeaveApproved({
    leaveRequestId: request.requestId,
    studentTrackId: request.studentTrackId,
    classId: String(request.classId),
    dates: request.dates,
    periodNumbers: request.periods,
    actorTrackId: req.user.trackId,
    actorRole
  });

  handleLeaveApprovalReversal(request.studentId, request.dates).catch(err => {
    console.warn('[Trust Leave Reversal Warn]:', err.message);
  });

  await recordApprovalHistory({
    requestId: request.requestId,
    requestType: 'student_leave',
    actorId: req.user.trackId,
    actorName: req.user.fullName || req.user.name || '',
    actorRole,
    action: 'permitted',
    comment: remarks || '',
    previousState: previousStatus,
    newState: 'Approved'
  });

  return request;
}

async function executeRejectLeave(request, req, reason) {
  const previousStatus = request.status;
  const actorRole = getLeaveActorRole(req);
  request.status = 'Rejected';
  request.advisorStatus = 'Rejected';
  request.advisorRemarks = reason;
  request.advisorReviewedAt = new Date();
  await request.save();

  await recordApprovalHistory({
    requestId: request.requestId,
    requestType: 'student_leave',
    actorId: req.user.trackId,
    actorName: req.user.fullName || req.user.name || '',
    actorRole,
    action: 'rejected',
    comment: reason,
    previousState: previousStatus,
    newState: 'Rejected'
  });

  return request;
}

async function executeReturnLeave(request, req, remarks) {
  const previousStatus = request.status;
  const actorRole = getLeaveActorRole(req);
  request.status = 'Returned';
  request.advisorStatus = 'Returned';
  request.advisorRemarks = remarks;
  request.advisorReviewedAt = new Date();
  await request.save();

  await recordApprovalHistory({
    requestId: request.requestId,
    requestType: 'student_leave',
    actorId: req.user.trackId,
    actorName: req.user.fullName || req.user.name || '',
    actorRole,
    action: 'returned',
    comment: remarks,
    previousState: previousStatus,
    newState: 'Returned'
  });

  return request;
}

// ── GET /api/student-leave/history — Approval queue and history for Staff/Advisors ──
router.get('/history', validate(S['GET /history']), async (req, res) => {
  try {
    const userRole = req.user.role;
    const userTrackId = req.user.trackId;
    const todayIST = getTodayIST();

    // If student, return their own history
    if (userRole === 'student') {
      const requests = await M.StudentLeaveRequest.find({ studentTrackId: userTrackId })
        .sort({ createdAt: -1 })
        .lean();
      const withTracker = requests.map(r => ({ ...r, tracker: buildLeaveTracker(r) }));
      return res.json({ ok: true, requests: withTracker, leaves: withTracker, data: withTracker });
    }

    // Build scope filter based on role
    const isInstitutionStaff = ['admin', 'principal'].includes(userRole) || req.user.isPrincipal || req.user.isAdmin;
    let scopeQuery = {};

    if (!isInstitutionStaff) {
      // Find classes where user is nominal Advisor
      const classes = await M.Class.find({
        $or: [
          { advisorTeacherTrackId: userTrackId },
          { advisorTeacherId: req.user._id }
        ]
      }).lean();

      const classIds = classes.map(c => c._id);

      // Check active ActingRole appointments
      const actingRoles = await M.ActingRole.find({
        holderTrackId: userTrackId,
        role: 'advisor',
        status: { $in: ['active', 'pending'] },
        from: { $lte: todayIST },
        to: { $gte: todayIST }
      }).lean();

      for (const ar of actingRoles) {
        if (mongoose.isValidObjectId(ar.key)) {
          classIds.push(new mongoose.Types.ObjectId(ar.key));
        }
      }

      const orConditions = [
        { advisorTrackId: userTrackId },
        { advisorId: req.user._id }
      ];

      if (classIds.length > 0) {
        orConditions.push({ classId: { $in: classIds } });
      }

      // If user is HOD, also include their department requests
      const isHodUserVal = Boolean(req.user?.isHod || userRole === 'hod' || req.access?.flags?.isHod || (Array.isArray(req.user?.specials) && req.user.specials.some(s => s?.option === 'isHod')));
      if (isHodUserVal && (req.user?.deptId || req.scope?.deptId)) {
        orConditions.push({ deptId: req.user.deptId });
      }

      // Also check teacher trackId
      const teacher = await M.Teacher.findOne({
        $or: [
          { _id: mongoose.isValidObjectId(req.user._id) ? req.user._id : undefined },
          { trackId: userTrackId }
        ].filter(Boolean)
      }).lean();

      if (teacher?.trackId && teacher.trackId !== userTrackId) {
        orConditions.push({ advisorTrackId: teacher.trackId });
      }

      scopeQuery.$or = orConditions;
    } else if (req.user.deptId && !req.user.isAdmin) {
      // Department admin scoped
      scopeQuery.deptId = req.user.deptId;
    }

    // Apply optional filters
    const finalQuery = Object.assign({}, scopeQuery);
    const statusParam = sanitizeToString(req.query.status);
    if (statusParam && statusParam.toLowerCase() !== 'all') {
      finalQuery.status = new RegExp('^' + escapeRegex(statusParam) + '$', 'i');
    }

    const fromDate = sanitizeToString(req.query.from);
    if (fromDate) finalQuery.toDate = { $gte: fromDate };

    const toDate = sanitizeToString(req.query.to);
    if (toDate) finalQuery.fromDate = { $lte: toDate };

    const category = sanitizeToString(req.query.category);
    if (category) finalQuery.category = category;

    const search = sanitizeToString(req.query.search);
    if (search) {
      const sReg = new RegExp(escapeRegex(search), 'i');
      finalQuery.$and = finalQuery.$and || [];
      finalQuery.$and.push({
        $or: [
          { studentName: sReg },
          { studentRegNo: sReg },
          { reason: sReg },
          { requestId: sReg }
        ]
      });
    }

    const limit = Math.min(Number(req.query.limit) || 200, 500);
    const requests = await M.StudentLeaveRequest.find(finalQuery)
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();

    const withTracker = requests.map(r => ({ ...r, tracker: buildLeaveTracker(r) }));

    return res.json({
      ok: true,
      requests: withTracker,
      leaves: withTracker,
      data: withTracker,
      count: withTracker.length
    });
  } catch (err) {
    console.error('[Student Leave History Error]:', err);
    return res.status(500).json({ error: 'Failed to retrieve leave history' });
  }
});

// ── GET /api/student-leave/advisor/pending — Pending requests for Advisor ──
router.get('/advisor/pending', validate(S['GET /advisor/pending']), async (req, res) => {
  try {
    const userTrackId = req.user.trackId;
    const todayIST = getTodayIST();

    // Find classes where user is nominal Advisor or active Acting Advisor
    const classes = await M.Class.find({
      $or: [
        { advisorTeacherTrackId: userTrackId },
        { advisorTeacherId: req.user._id }
      ]
    }).lean();

    const classIds = classes.map(c => c._id);

    // Also check ActingRole appointments
    const actingRoles = await M.ActingRole.find({
      holderTrackId: userTrackId,
      role: 'advisor',
      status: { $in: ['active', 'pending'] },
      from: { $lte: todayIST },
      to: { $gte: todayIST }
    }).lean();

    for (const ar of actingRoles) {
      if (mongoose.isValidObjectId(ar.key)) {
        classIds.push(new mongoose.Types.ObjectId(ar.key));
      }
    }

    const query = {
      status: 'Pending',
      $or: [
        { advisorTrackId: userTrackId },
        { classId: { $in: classIds } }
      ]
    };

    const requests = await M.StudentLeaveRequest.find(query).sort({ createdAt: -1 }).lean();
    return res.json({ ok: true, requests, leaves: requests, data: requests });
  } catch (err) {
    console.error('[Advisor Pending Leave Error]:', err);
    return res.status(500).json({ error: 'Failed to load pending requests' });
  }
});

// ── GET /api/student-leave/:id — Request details ──
// A class rep's list of classmates they may name as substitute class rep. Everyone else gets { isRep: false }.
// Optional ?dates=YYYY-MM-DD,YYYY-MM-DD hides classmates who are on leave or OD on any of those dates.
router.get('/substitute-options', validate(S['GET /substitute-options']), async (req, res) => {
  try {
    if (req.user.role !== 'student') return res.status(403).json({ error: 'Students only' });
    const student = await M.Student.findOne({
      $or: [{ _id: mongoose.isValidObjectId(req.user._id) ? req.user._id : undefined }, { trackId: req.user.trackId }].filter(Boolean)
    }).lean();
    if (!student) return res.status(404).json({ error: 'Student record not found' });
    const cls = student.classId ? await M.Class.findById(student.classId).lean() : null;
    if (!(await repShareRules.isClassRep(M, student, cls))) return res.json({ isRep: false, classmates: [] });

    const dates = String(req.query.dates || '').split(',').map((d) => sanitizeToString(d)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).slice(0, 60);
    const mates = await M.Student.find({ classId: student.classId, status: { $ne: 'inactive' }, _id: { $ne: student._id } })
      .select('_id trackId registerNo fullName').sort({ registerNo: 1 }).lean();
    let busy = new Set();
    if (dates.length) {
      const [lv, od] = await Promise.all([
        M.StudentLeaveRequest.find({ classId: student.classId, dates: { $in: dates }, status: { $in: ['Pending', 'Approved'] } }).select('studentTrackId').lean(),
        M.ODRequest.find({ classId: student.classId, dates: { $in: dates }, status: { $in: ['pending', 'approved', 'awaiting_outcome', 'evidence_overdue', 'completed'] } }).select('studentTrackId').lean()
      ]);
      busy = new Set([...lv, ...od].map((r) => r.studentTrackId));
    }
    return res.json({ isRep: true, classmates: mates.filter((s) => !busy.has(s.trackId)).map((s) => ({ _id: s._id, name: s.fullName, regNo: s.registerNo })) });
  } catch (err) {
    console.error('substitute-options error:', err);
    return res.status(500).json({ error: 'Could not load classmates' });
  }
});

router.get('/:id', validate(S['GET /:id']), async (req, res) => {
  try {
    const query = mongoose.isValidObjectId(req.params.id)
      ? { $or: [{ _id: req.params.id }, { requestId: req.params.id }] }
      : { requestId: req.params.id };

    const request = await M.StudentLeaveRequest.findOne(query).lean();
    if (!request) {
      return res.status(404).json({ error: 'Leave request not found' });
    }

    // Verify ownership or staff permissions
    const isOwner = req.user.trackId === request.studentTrackId;
    const isInstitutionStaff = ['admin', 'principal'].includes(req.user.role) || req.user.isPrincipal || req.user.isAdmin;
    if (!isOwner && !isInstitutionStaff) {
      const isStaff = ['teacher', 'hod'].includes(req.user.role);
      if (!isStaff) {
        return res.status(403).json({ error: 'Unauthorized to view this request' });
      }

      // Check department or class scope
      const userDeptId = req.user.deptId ? String(req.user.deptId) : null;
      const reqDeptId = request.deptId ? String(request.deptId) : null;
      const isSameDept = (userDeptId && reqDeptId && userDeptId === reqDeptId) ||
        (req.user.department && request.deptName && req.user.department.trim().toLowerCase() === request.deptName.trim().toLowerCase());

      const isAdvisor = (request.advisorTrackId && request.advisorTrackId === req.user.trackId) ||
        (request.advisorId && String(request.advisorId) === String(req.user._id));

      if (!isSameDept && !isAdvisor) {
        return res.status(403).json({ error: 'Unauthorized: request outside your class or department scope' });
      }
    }

    // Retrieve audit timeline history
    const history = await M.ApprovalHistory.find({ requestId: request.requestId }).sort({ at: 1 }).lean();

    return res.json({ ok: true, request, history });
  } catch (err) {
    console.error('[Student Leave Detail Error]:', err);
    return res.status(500).json({ error: 'Failed to retrieve leave detail' });
  }
});

// ── POST /api/student-leave — Student submits leave request ──
router.post('/', checkModuleGuard('modelStudentLeave', 'Student Leave'), validate(S['POST /']), leaveApplyLimiter, asyncHandler(async (req, res, next) => {
  try {
    if (req.user.role !== 'student') {
      return res.status(403).json({ error: 'Only students may apply through this endpoint' });
    }

    const student = await M.Student.findOne({
      $or: [
        { _id: mongoose.isValidObjectId(req.user._id) ? req.user._id : undefined },
        { trackId: req.user.trackId }
      ].filter(Boolean)
    }).lean();

    if (!student) {
      return res.status(404).json({ error: 'Student record not found' });
    }

    const category = sanitizeToString(req.body.category) || 'Personal';
    const fromDate = sanitizeToString(req.body.fromDate);
    const toDate = sanitizeToString(req.body.toDate);
    const coverage = sanitizeToString(req.body.coverage) || 'full_day';
    const periods = Array.isArray(req.body.periods) ? req.body.periods.map(Number) : [];
    const reason = sanitizeToString(req.body.reason);
    const certLink = sanitizeToString(req.body.certificateLink);
    const certDriveId = sanitizeToString(req.body.certificateDriveId);
    const certToFollow = Boolean(req.body.certificateToFollow);

    if (certLink && !isValidDriveUrl(certLink)) {
      return res.status(400).json({ error: 'Invalid certificate link. Only Google Drive or Google Docs https links are accepted.' });
    }
    if (certDriveId && !isValidDriveFileId(certDriveId)) {
      return res.status(400).json({ error: 'Invalid certificate drive ID format.' });
    }

    if (!fromDate || !toDate || !reason) {
      return res.status(400).json({ error: 'From date, to date, and reason are required' });
    }
    if (reason.length > 300) {
      return res.status(400).json({ error: 'The reason can be at most 300 characters.' });
    }

    let dates;
    try {
      dates = getDatesInRange(fromDate, toDate, { maxDays: 60, label: 'Leave' });
    } catch (rangeErr) {
      return res.status(rangeErr.status || 400).json({ error: rangeErr.message });
    }
    const todayIST = getTodayIST();
    const settings = await getSettings(['studentLeave']);
    const leaveConfig = settings.studentLeave || {};
    const maxDays = leaveConfig.maxDaysByStudent !== undefined ? Number(leaveConfig.maxDaysByStudent) : 3;
    const backdateDays = leaveConfig.backdateDays !== undefined ? Number(leaveConfig.backdateDays) : 3;
    const certDueDays = leaveConfig.certificateDueDays !== undefined ? Number(leaveConfig.certificateDueDays) : 3;

    // Rule 1: Max 3 days for student application (supports half/fn/an = 0.5x)
    const { normCoverage, slot: resolvedSlot, daysCount } = normalizeStudentLeaveCoverage(coverage, dates.length);
    if (daysCount > maxDays) {
      return res.status(400).json({
        error: `Students may apply for a maximum of ${maxDays} consecutive days. For longer leaves, please contact your Class Advisor to file on your behalf.`
      });
    }

    // Rule 2: Backdated application check
    if (fromDate < todayIST) {
      if (!['Medical', 'Emergency'].includes(category)) {
        return res.status(400).json({
          error: 'Past dates can only be applied under Medical or Emergency leave categories.'
        });
      }
      const diffMs = new Date(todayIST).getTime() - new Date(fromDate).getTime();
      const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
      if (diffDays > backdateDays) {
        return res.status(400).json({
          error: `Backdated leave cannot be applied more than ${backdateDays} days in the past.`
        });
      }
    }

    // Rule 3: Exam dates restriction
    const examSchedules = M.Exam ? await M.Exam.find({ Dates: { $in: dates }, status: { $in: ['upcoming', 'ongoing'] } }).lean() : [];
    if (examSchedules.length > 0 && category !== 'Emergency') {
      return res.status(400).json({
        error: 'Examinations are scheduled on the selected date(s). Only Emergency leave may be applied during exams.'
      });
    }

    // Rule 4: Overlap check with existing active leaves or ODs
    const existingLeave = await M.StudentLeaveRequest.findOne({
      studentTrackId: student.trackId,
      dates: { $in: dates },
      status: { $in: ['Pending', 'Approved'] }
    }).lean();

    if (existingLeave) {
      return res.status(400).json({
        error: `Overlap conflict: You already have a leave request (${existingLeave.requestId || existingLeave._id}) covering these dates.`
      });
    }

    const existingOD = await M.ODRequest.findOne({
      studentTrackId: student.trackId,
      dates: { $in: dates },
      status: { $in: ['pending', 'approved'] }
    }).lean();

    if (existingOD) {
      return res.status(400).json({
        error: `Overlap conflict: You already have an On-Duty (OD) request (${existingOD.requestId}) covering these dates.`
      });
    }

    // Resolve class and Class Advisor
    let cls = null;
    if (student.classId) {
      if (mongoose.isValidObjectId(student.classId)) cls = await M.Class.findById(student.classId).lean();
      if (!cls) cls = await M.Class.findOne({ trackId: student.classId }).lean();
    }
    if (!cls && student.class) {
      cls = await M.Class.findOne({ $or: [{ name: student.class }, { trackId: student.class }] }).lean();
    }

    let advisorTrackId = cls?.advisorTeacherTrackId || '';
    let advisorName = '';
    let advisorId = cls?.advisorTeacherId || null;
    if (cls?.advisorTeacherId) {
      const adv = await M.Teacher.findById(cls.advisorTeacherId, 'trackId fullName name').lean();
      if (adv) {
        advisorTrackId = adv.trackId;
        advisorName = adv.fullName || adv.name;
        advisorId = adv._id;
      }
    }
    if (!advisorTrackId && cls?.advisorTeacherTrackId) {
      const adv = await M.Teacher.findOne({ trackId: cls.advisorTeacherTrackId }, 'trackId fullName name').lean();
      if (adv) {
        advisorTrackId = adv.trackId;
        advisorName = adv.fullName || adv.name;
        advisorId = adv._id;
      }
    }
    if (!advisorTrackId && cls) {
      const adv = await M.Teacher.findOne({
        'specials.option': 'isClassAdvisor',
        $or: [
          { 'specials.key': cls.name },
          { 'specials.key': cls.trackId },
          { 'specials.value': cls.name },
          { 'specials.value': cls.trackId },
          { 'specials.value': true, 'specials.key': cls.name }
        ]
      }, 'trackId fullName name').lean();
      if (adv) {
        advisorTrackId = adv.trackId;
        advisorName = adv.fullName || adv.name;
        advisorId = adv._id;
      }
    }

    // Resolve acting advisor if normal advisor is on leave
    const resolvedAdvisor = await resolveStageApprover({
      stage: 'advisor',
      targetKey: String(cls?._id || student.classId),
      nominalApproverTrackId: advisorTrackId,
      dateStr: todayIST
    });

    const requestId = await getNextAcademicRequestId('LEAVE');

    // Certificate handling
    let certObj = { status: 'not_required', dueAt: null };
    // A supporting document is kept whatever the category (the form offers it for every leave); only Medical can defer it.
    if (certLink || certDriveId || category === 'Medical') {
      if (certLink || certDriveId) {
        certObj = {
          driveFileId: certDriveId || null,
          webViewLink: certLink || null,
          status: 'uploaded',
          dueAt: null
        };
      } else if (certToFollow) {
        certObj = {
          status: 'to_follow',
          dueAt: new Date(Date.now() + certDueDays * 24 * 60 * 60 * 1000)
        };
      }
    }

    // Optional substitute class rep (only a class rep may name one; checked on the server)
    const subCheck = await repShareRules.validateSubstitute(M, { applicant: student, substituteRepId: req.body.substituteRepId, dates });
    if (!subCheck.ok) return res.status(subCheck.status).json({ error: subCheck.error });
    const substituteFields = subCheck.substitute
      ? { substituteRepId: subCheck.substitute._id, substituteRepTrackId: subCheck.substitute.trackId, substituteRepName: subCheck.substitute.name }
      : {};

    const resolvedStudentName = student.fullName || student.name || req.user.fullName || req.user.name || 'Student';
    const resolvedRegNo = student.registerNo || student.admissionNo || '—';

    const newRequest = await M.StudentLeaveRequest.create({
      ...substituteFields,
      requestId,
      studentId: student._id,
      studentTrackId: student.trackId,
      studentName: resolvedStudentName,
      studentRegNo: resolvedRegNo,
      classId: cls?._id || student.classId,
      className: cls?.name || student.class || 'Unknown Class',
      deptId: student.deptId || cls?.deptId || null,
      deptName: student.deptName || '',
      advisorId: advisorId,
      advisorTrackId: resolvedAdvisor.approverTrackId || advisorTrackId,
      advisorName: advisorName,
      category: 'Leave',
      leaveCategory: category,
      slot: resolvedSlot,
      coverage: normCoverage,
      periods,
      fromDate,
      toDate,
      dates,
      daysCount,
      reason,
      isEmergency: category === 'Emergency',
      status: 'Pending',
      advisorStatus: 'Pending',
      certificate: certObj,
      filedByAdvisor: false
    });

    // Record initial history
    await recordApprovalHistory({
      requestId,
      requestType: 'student_leave',
      actorId: student.trackId,
      actorName: resolvedStudentName,
      actorRole: 'student',
      action: 'submitted',
      comment: reason,
      newState: 'Pending'
    });

    return res.json({
      ok: true,
      message: `Leave request ${requestId} submitted to Class Advisor`,
      request: newRequest
    });
  } catch (err) {
    console.error('[Student Leave Submit Error]:', err);
    return next(err);
  }
}));

// ── POST /api/student-leave/:id/cancel — Student cancels leave ──
router.post('/:id/cancel', validate(S['POST /:id/cancel']), asyncHandler(async (req, res, next) => {
  try {
    const query = mongoose.isValidObjectId(req.params.id)
      ? { $or: [{ _id: req.params.id }, { requestId: req.params.id }] }
      : { requestId: req.params.id };

    const request = await M.StudentLeaveRequest.findOne(query);
    if (!request) {
      return res.status(404).json({ error: 'Leave request not found' });
    }

    if (request.studentTrackId !== req.user.trackId && !req.user.isAdmin) {
      return res.status(403).json({ error: 'Unauthorized to cancel this request' });
    }

    if (['Rejected', 'Cancelled'].includes(request.status)) {
      return res.status(400).json({ error: `Request is already ${request.status.toLowerCase()}` });
    }

    const previousStatus = request.status;
    request.status = 'Cancelled';
    await request.save();

    // If was approved, remove entitlements and unlock affected records
    if (previousStatus === 'Approved') {
      await reconcileOnLeaveCancelled({
        leaveRequestId: request.requestId,
        studentTrackId: request.studentTrackId,
        classId: String(request.classId),
        dates: request.dates,
        actorTrackId: req.user.trackId,
        actorRole: req.user.role
      });
    }

    await recordApprovalHistory({
      requestId: request.requestId,
      requestType: 'student_leave',
      actorId: req.user.trackId,
      actorName: req.user.fullName || req.user.name || '',
      actorRole: req.user.role,
      action: 'cancelled',
      previousState: previousStatus,
      newState: 'Cancelled',
      comment: sanitizeToString(req.body.reason) || 'Cancelled by student'
    });

    return res.json({ ok: true, message: `Leave request ${request.requestId} cancelled` });
  } catch (err) {
    console.error('[Student Leave Cancel Error]:', err);
    return next(err);
  }
}));

// ── POST /api/student-leave/:id/permit — Advisor permits leave ──
router.post('/:id/permit', validate(S['POST /:id/permit']), asyncHandler(async (req, res, next) => {
  try {
    const query = mongoose.isValidObjectId(req.params.id)
      ? { $or: [{ _id: req.params.id }, { requestId: req.params.id }] }
      : { requestId: req.params.id };

    const request = await M.StudentLeaveRequest.findOne(query);
    if (!request) {
      return res.status(404).json({ error: 'Leave request not found' });
    }

    if (request.status !== 'Pending') {
      return res.status(400).json({ error: `Cannot permit leave request in '${request.status}' status` });
    }

    if (!await canAuthorizeLeaveDecision(req, request)) {
      return res.status(403).json({ error: 'Access denied: You are not authorized to permit this leave request' });
    }

    const remarks = sanitizeToString(req.body.remarks) || '';
    const updated = await executePermitLeave(request, req, remarks);

    return res.json({
      ok: true,
      message: `Leave request ${updated.requestId} approved and locked as Absent`,
      request: updated
    });
  } catch (err) {
    console.error('[Advisor Permit Leave Error]:', err);
    return next(err);
  }
}));

// ── POST /api/student-leave/:id/reject — Advisor rejects leave ──
router.post('/:id/reject', validate(S['POST /:id/reject']), asyncHandler(async (req, res, next) => {
  try {
    const query = mongoose.isValidObjectId(req.params.id)
      ? { $or: [{ _id: req.params.id }, { requestId: req.params.id }] }
      : { requestId: req.params.id };

    const request = await M.StudentLeaveRequest.findOne(query);
    if (!request) {
      return res.status(404).json({ error: 'Leave request not found' });
    }

    if (request.status !== 'Pending') {
      return res.status(400).json({ error: `Cannot reject leave request in '${request.status}' status` });
    }

    if (!await canAuthorizeLeaveDecision(req, request)) {
      return res.status(403).json({ error: 'Access denied: You are not authorized to reject this leave request' });
    }

    const reason = sanitizeToString(req.body.reason || req.body.remarks);
    if (!reason) {
      return res.status(400).json({ error: 'Rejection reason is required' });
    }

    const updated = await executeRejectLeave(request, req, reason);
    return res.json({ ok: true, message: `Leave request ${updated.requestId} rejected`, request: updated });
  } catch (err) {
    console.error('[Advisor Reject Leave Error]:', err);
    return next(err);
  }
}));

// ── POST /api/student-leave/:id/return — Advisor returns for correction ──
router.post('/:id/return', validate(S['POST /:id/return']), asyncHandler(async (req, res, next) => {
  try {
    const query = mongoose.isValidObjectId(req.params.id)
      ? { $or: [{ _id: req.params.id }, { requestId: req.params.id }] }
      : { requestId: req.params.id };

    const request = await M.StudentLeaveRequest.findOne(query);
    if (!request) {
      return res.status(404).json({ error: 'Leave request not found' });
    }

    if (request.status !== 'Pending') {
      return res.status(400).json({ error: `Cannot return leave request in '${request.status}' status` });
    }

    if (!await canAuthorizeLeaveDecision(req, request)) {
      return res.status(403).json({ error: 'Access denied: You are not authorized to return this leave request' });
    }

    const remarks = sanitizeToString(req.body.remarks || req.body.reason);
    if (!remarks) {
      return res.status(400).json({ error: 'Correction instructions are required' });
    }

    const updated = await executeReturnLeave(request, req, remarks);
    return res.json({ ok: true, message: `Leave request ${updated.requestId} returned for correction`, request: updated });
  } catch (err) {
    console.error('[Advisor Return Leave Error]:', err);
    return next(err);
  }
}));

// ── POST /api/student-leave/:id/status — Unified status update for Approvals Inbox ──
router.post('/:id/status', validate(S['POST /:id/status']), asyncHandler(async (req, res, next) => {
  try {
    const query = mongoose.isValidObjectId(req.params.id)
      ? { $or: [{ _id: req.params.id }, { requestId: req.params.id }] }
      : { requestId: req.params.id };

    const request = await M.StudentLeaveRequest.findOne(query);
    if (!request) {
      return res.status(404).json({ error: 'Leave request not found' });
    }

    if (request.status !== 'Pending') {
      return res.status(400).json({ error: `Cannot update leave request in '${request.status}' status` });
    }

    if (!await canAuthorizeLeaveDecision(req, request)) {
      return res.status(403).json({ error: 'Access denied: You are not authorized to update this leave request' });
    }

    const targetStatus = sanitizeToString(req.body.status || req.body.action || '');
    if (!targetStatus) {
      return res.status(400).json({ error: 'Status is required' });
    }

    const s = targetStatus.toLowerCase();
    const remarks = sanitizeToString(req.body.remarks || req.body.reason || '');

    if (s === 'approved' || s === 'permit' || s === 'approve') {
      const updated = await executePermitLeave(request, req, remarks || 'Approved via Approvals Inbox');
      return res.json({ ok: true, message: `Leave request ${updated.requestId} approved`, request: updated });
    } else if (s === 'rejected' || s === 'reject') {
      const updated = await executeRejectLeave(request, req, remarks || 'Rejected via Approvals Inbox');
      return res.json({ ok: true, message: `Leave request ${updated.requestId} rejected`, request: updated });
    } else if (s === 'returned' || s === 'return') {
      const updated = await executeReturnLeave(request, req, remarks || 'Returned for correction via Approvals Inbox');
      return res.json({ ok: true, message: `Leave request ${updated.requestId} returned for correction`, request: updated });
    } else {
      return res.status(400).json({ error: `Unsupported status '${targetStatus}'. Use Approved, Rejected, or Returned.` });
    }
  } catch (err) {
    console.error('[Student Leave Status Update Error]:', err);
    return next(err);
  }
}));


// ── POST /api/student-leave/advisor/file-for-student — Advisor files leave (e.g. >3 days) ──
router.post('/advisor/file-for-student', checkModuleGuard('modelStudentLeave', 'Student Leave'), validate(S['POST /advisor/file-for-student']), leaveApplyLimiter, asyncHandler(async (req, res, next) => {
  try {
    if (req.user.role !== 'teacher' && !isSudo(req)) {
      return res.status(403).json({ error: 'Staff only' });
    }

    const studentInput = sanitizeToString(req.body.studentTrackId || req.body.registerNo || req.body.regNo);
    const category = sanitizeToString(req.body.category) || 'Personal';
    const fromDate = sanitizeToString(req.body.fromDate);
    const toDate = sanitizeToString(req.body.toDate);
    const coverage = sanitizeToString(req.body.coverage) || 'full_day';
    const periods = Array.isArray(req.body.periods) ? req.body.periods.map(Number) : [];
    const reason = sanitizeToString(req.body.reason);

    if (!studentInput || !fromDate || !toDate || !reason) {
      return res.status(400).json({ error: 'Student, from date, to date, and reason are required' });
    }

    const trimmedInput = studentInput.trim();
    const student = await M.Student.findOne({
      $or: [
        { trackId: trimmedInput },
        { registerNo: new RegExp(`^${trimmedInput.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
        { admissionNo: new RegExp(`^${trimmedInput.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
        ...(mongoose.isValidObjectId(trimmedInput) ? [{ _id: trimmedInput }] : [])
      ]
    }).lean();

    if (!student) {
      return res.status(404).json({ error: `Student '${studentInput}' not found by Register No or Track ID` });
    }

    // Resolve class
    let cls = null;
    if (student.classId) {
      if (mongoose.isValidObjectId(student.classId)) cls = await M.Class.findById(student.classId).lean();
      if (!cls) cls = await M.Class.findOne({ $or: [{ trackId: student.classId }, { classTrackId: student.classId }] }).lean();
    }
    if (!cls && student.class) {
      cls = await M.Class.findOne({ $or: [{ name: student.class }, { trackId: student.class }, { classTrackId: student.class }] }).lean();
    }

    // Verify caller is the class advisor (primary/secondary/acting), department HOD, or Sudo Admin
    const me = req.user.trackId;
    const meId = String(req.user._id || '');
    let isAdvisor = Boolean(cls && (
      (me && (cls.advisorTeacherTrackId === me || cls.secondaryAdvisorTeacherTrackId === me)) ||
      (meId && (String(cls.advisorTeacherId || '') === meId || String(cls.secondaryAdvisorTeacherId || '') === meId))
    ));
    if (!isAdvisor && cls && me) {
      try {
        const resolved = await resolveStageApprover({
          stage: 'advisor',
          targetKey: String(cls._id),
          nominalApproverTrackId: cls.advisorTeacherTrackId
        });
        if (resolved && resolved.approverTrackId && resolved.approverTrackId === me) {
          isAdvisor = true;
        }
      } catch (_) {}
    }
    const targetDeptId = student.deptId || cls?.deptId;
    const isHod = Boolean(
      (req.user.isHod || req.user.role === 'hod') &&
      targetDeptId &&
      req.user.deptId &&
      String(targetDeptId) === String(req.user.deptId)
    );
    if (!isAdvisor && !isHod && !isSudo(req)) {
      return res.status(403).json({ error: 'You are not authorized to file leave for this student' });
    }

    let dates;
    try {
      dates = getDatesInRange(fromDate, toDate, { maxDays: 90, label: 'Advisor Leave' });
    } catch (rangeErr) {
      return res.status(rangeErr.status || 400).json({ error: rangeErr.message });
    }

    const existingLeave = await M.StudentLeaveRequest.findOne({
      studentTrackId: student.trackId,
      dates: { $in: dates },
      status: { $in: ['Pending', 'Approved'] }
    }).lean();
    if (existingLeave) {
      return res.status(400).json({
        error: `Overlap conflict: Student already has a leave request (${existingLeave.requestId || existingLeave._id}) covering these dates.`
      });
    }
    const existingOD = await M.ODRequest.findOne({
      studentTrackId: student.trackId,
      dates: { $in: dates },
      status: { $in: ['pending', 'approved'] }
    }).lean();
    if (existingOD) {
      return res.status(400).json({
        error: `Overlap conflict: Student already has an OD request (${existingOD.requestId}) covering these dates.`
      });
    }

    const requestId = await getNextAcademicRequestId('LEAVE');
    const { normCoverage, slot: resolvedSlot, daysCount } = normalizeStudentLeaveCoverage(coverage, dates.length);

    const resolvedStudentName = student.fullName || student.name || (student.firstName ? `${student.firstName} ${student.lastName || ''}`.trim() : '') || 'Student';
    const resolvedStudentRegNo = student.registerNo || student.admissionNo || student.trackId || trimmedInput;
    const resolvedClassId = cls?._id || (mongoose.isValidObjectId(student.classId) ? student.classId : null);
    const resolvedClassName = cls?.name || student.class || 'Class';

    const newRequest = await M.StudentLeaveRequest.create({
      requestId,
      studentId: student._id,
      studentTrackId: student.trackId,
      studentName: resolvedStudentName,
      studentRegNo: resolvedStudentRegNo,
      classId: resolvedClassId,
      className: resolvedClassName,
      deptId: student.deptId || cls?.deptId || null,
      deptName: student.deptName || cls?.deptName || '',
      advisorId: req.user._id,
      advisorTrackId: req.user.trackId,
      advisorName: req.user.fullName || req.user.name || '',
      category: 'Leave',
      leaveCategory: category,
      slot: resolvedSlot,
      coverage: normCoverage,
      periods,
      fromDate,
      toDate,
      dates,
      daysCount,
      reason,
      status: 'Approved', // Auto-approved since Advisor is the authority
      advisorStatus: 'Approved',
      advisorRemarks: 'Filed directly by Class Advisor',
      advisorReviewedAt: new Date(),
      filedByAdvisor: true
    });

    // Reconcile attendance & entitlements immediately
    await reconcileOnLeaveApproved({
      leaveRequestId: requestId,
      studentTrackId: student.trackId,
      classId: String(resolvedClassId),
      dates,
      periodNumbers: periods,
      actorTrackId: req.user.trackId,
      actorRole: 'advisor'
    });


    handleLeaveApprovalReversal(student._id, dates).catch(err => {
      console.warn('[Trust Leave Reversal Warn]:', err.message);
    });

    await recordApprovalHistory({
      requestId,
      requestType: 'student_leave',
      actorId: req.user.trackId,
      actorName: req.user.fullName || req.user.name || '',
      actorRole: isHod ? 'hod' : (isSudo(req) ? 'admin' : 'advisor'),
      action: 'filed_by_advisor',
      comment: reason,
      newState: 'Approved'
    });

    await logAction(
      req.user.trackId || req.user._id,
      req.user.fullName || req.user.name || req.user.username,
      req.user.role,
      'Advisor Filed Student Leave',
      `Filed auto-approved leave ${requestId} for ${resolvedStudentName} (${resolvedStudentRegNo}) from ${fromDate} to ${toDate}`,
      'attendance',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'student-leave', subType: 'advisor-file-for-student', requestId, studentTrackId: student.trackId }
    );

    return res.json({
      ok: true,
      message: `Leave ${requestId} filed and approved for ${resolvedStudentName}`,
      request: newRequest
    });
  } catch (err) {
    console.error('[Advisor File Leave Error]:', err);
    return next(err);
  }
}));

// ── POST /api/student-leave/:id/override-period — Advisor overrides leave-locked period ──
router.post('/:id/override-period', validate(S['POST /:id/override-period']), asyncHandler(async (req, res, next) => {
  try {
    const query = mongoose.isValidObjectId(req.params.id)
      ? { $or: [{ _id: req.params.id }, { requestId: req.params.id }] }
      : { requestId: req.params.id };

    const request = await M.StudentLeaveRequest.findOne(query);
    if (!request) {
      return res.status(404).json({ error: 'Leave request not found' });
    }

    if (request.status !== 'Approved') {
      return res.status(400).json({ error: 'Period override can only be performed on approved leave requests' });
    }

    if (!await canAuthorizeLeaveDecision(req, request)) {
      return res.status(403).json({ error: 'Access denied: You are not authorized to override periods for this leave request' });
    }

    const dateStr = sanitizeToString(req.body.date);
    const periodNumber = Number(req.body.periodNumber);
    const newStatus = sanitizeToString(req.body.newStatus) || 'P'; // 'P' or 'A'
    const note = sanitizeToString(req.body.note);

    if (!dateStr || !periodNumber || !note) {
      return res.status(400).json({ error: 'Date, period number, and reason note are required' });
    }
    const reqDates = Array.isArray(request.dates) ? request.dates.map(String) : [];
    if (reqDates.length > 0 && !reqDates.includes(dateStr)) {
      return res.status(403).json({ error: 'Requested date is outside the approved leave window' });
    }
    const reqPeriods = Array.isArray(request.periods) ? request.periods.map(Number).filter(Number.isFinite) : [];
    if (reqPeriods.length > 0 && !reqPeriods.includes(periodNumber)) {
      return res.status(403).json({ error: 'Requested period is outside the approved leave periods' });
    }

    await reconcilePeriodOverride({
      classId: String(request.classId),
      dateStr,
      periodNumber,
      studentTrackId: request.studentTrackId,
      newStatus,
      reasonNote: note,
      actorTrackId: req.user.trackId,
      actorRole: req.user.role
    });

    if (!Array.isArray(request.overriddenPeriods)) request.overriddenPeriods = [];
    request.overriddenPeriods.push({
      date: dateStr,
      periodNumber,
      by: req.user.trackId,
      at: new Date(),
      note
    });
    await request.save();

    await recordApprovalHistory({
      requestId: request.requestId,
      requestType: 'student_leave',
      actorId: req.user.trackId,
      actorName: req.user.fullName || req.user.name || '',
      actorRole: req.user.role,
      action: 'period_override',
      comment: `Period ${periodNumber} on ${dateStr} changed to ${newStatus}: ${note}`
    });

    return res.json({ ok: true, message: `Period ${periodNumber} on ${dateStr} overridden to ${newStatus}` });
  } catch (err) {
    console.error('[Override Period Error]:', err);
    return next(err);
  }
}));

module.exports = router;
