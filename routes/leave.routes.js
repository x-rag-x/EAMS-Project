const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const mongoose = require('mongoose');
const M = require('../models');
const { sendNotice, settle } = require('../services/notify/legacy');
const requestNotices = require('../services/notify/requests');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/leave.schema');
const { isSudoAdmin, isPrincipalUser, hasInstitutionReach } = require('../utils/access');
const { matchesUserDept, isFacultyLeaveOwner, canHodActOnFacultyLeave } = require('../utils/leaveAuth');
const { getDatesInRange } = require('../utils/dateRange');
const { logAction } = require('../utils/logAction');
const { sanitizeToString, escapeRegex } = require('../utils/sanitizeQuery');
const { checkModuleGuard } = require('../middleware/portalGuard');
const { getSettings, getSetting } = require('../utils/settingsCache');
const controllerRights = require('../services/controllerRights');
const {
  getTeacherIdentity,
  resolveTeacherRange,
  getTimingSets,
  hasOwnSaturday,
  buildOverrideSlot
} = require('../utils/teacherSchedule');
const { resolveSaturdayWeekday } = require('../utils/timetableResolver');
const { getNextRequestId } = require('../utils/requestIds');
const { classOf, advisorOf } = require('../utils/studentAdvisor');
const { calculateFacultyLeaveBalance, calculateLOPSplit } = require('../utils/leaveBalance');
const { syncActingRoles } = require('../jobs/actingRoles');
const { todayInInstitutionTz } = require('../utils/institutionTime');
const { buildLeaveTracker } = require('../utils/requestTracker');
const { getStudentRequestSummary, getAttendanceSnapshot } = require('../utils/studentRequestSummary');
const { getTimetable, getBatchTimetables } = require('../services/timetableEffective');
const { releaseSubstitutionsFromMatrices, syncAcceptedSubstitutionToMatrices } = require('../services/substitutionSyncService');
const { coverCounts } = require('../services/coverDuties');
const { covers: leaveCovers, forenoonPeriods } = require('../utils/staffLeave');
const TTTime = require('../public/js/shared/ttTime.shared');
const {
  addTeacherKeys,
  teacherMatchesSet,
  getTeacherWorkload,
  incrementTeacherWorkload,
  expandPeriodNumbers,
  countWorkingLeaveDays
} = require('../utils/teacherMatch');

router.use(authMiddleware);
const staffLeaveGuard = checkModuleGuard('modelStaffLeave', 'Faculty Leave');
const studentLeaveGuard = checkModuleGuard('modelStudentLeave', 'Leave Requests');

const SUDO_TEACHER_QUERY = {
  'specials.option': 'isAdmin',
  $or: [
    { 'pageRights.accessRole': 'sudoAdmin' },
    {
      pageRights: {
        $elemMatch: {
          page: '*',
          accessRole: 'sudoAdmin',
          scope: 'institution',
          enabled: { $ne: false }
        }
      }
    }
  ]
};

const nameOf = person => person.fullName || person.name;
const leaveIdOf = leaveReq => leaveReq.requestId || String(leaveReq._id);

// A notice that cannot be sent never fails the action.
const tell = (kind, body, opts) => sendNotice(kind, { ...body, time: new Date() }, opts)
  .catch(err => console.warn('[notify] failed', body.type, err.name));
const logLeave = (req, name, role, severity, action, details, opts) =>
  logAction(req.user.trackId || req.user._id, name, role, action, details, 'attendance', severity, req.ip, req.user.sessionId, opts);

const facultyLeaveById = (id, more = {}) => M.TeacherLeaveRequest.findOne({
  $or: [{ _id: mongoose.isValidObjectId(id) ? id : undefined }, { requestId: id }],
  ...more
});

const addHistory = (req, leaveReq, action, actorRole, comment) => leaveReq.history.push({
  action,
  actorId: req.user.trackId || String(req.user._id),
  actorName: nameOf(req.user),
  actorRole,
  at: new Date(),
  comment
});

/** The request an HOD may act on right now. Null when the refusal has already been sent. */
async function leaveForHod(req, res, verb) {
  const refuse = (status, error) => { res.status(status).json({ error }); return null; };
  const leaveReq = await facultyLeaveById(req.params.id);
  if (!leaveReq) return refuse(404, 'Leave request not found');
  const hodCheck = canHodActOnFacultyLeave(req.user, leaveReq);
  if (!hodCheck.allowed) return refuse(403, hodCheck.error);
  if (!['pending_hod', 'Pending'].includes(leaveReq.status)) return refuse(400, `Cannot ${verb} request in status: ${leaveReq.status}`);
  return leaveReq;
}

const studentOf = user => M.Student.findOne({
  $or: [
    { _id: mongoose.isValidObjectId(user._id) ? user._id : undefined },
    { trackId: user.trackId },
    { username: user.username },
    { registerNo: user.registerNo }
  ]
}).lean();

/** The principal's sign-in account (never falls back to Sudo Admin). */
async function findPrincipalUser() {
  const candidates = await M.Teacher.find({ 'specials.option': 'isPrincipal' }).lean();
  const principal = candidates.find(t => !isSudoAdmin(t) && isPrincipalUser(t)) || null;
  return principal ? M.User.findOne({ $or: [{ trackId: principal.trackId }, { username: principal.username }] }).lean() : null;
}

function deptFiltersOf(teacher) {
  const filters = [];
  if (teacher.deptId) filters.push({ deptId: teacher.deptId });
  if (teacher.deptCode) filters.push({ deptCode: teacher.deptCode });
  if (teacher.department) filters.push({ department: new RegExp('^' + escapeRegex(teacher.department.trim()) + '$', 'i') });
  return filters;
}

/** Splits the requested days into covered leave and loss of pay, from the balance of that leave type (LD6). */
async function splitLeaveDays(teacherTrackId, deptCode, leaveType, requestedDays) {
  const { balances } = await calculateFacultyLeaveBalance({ teacherTrackId, deptCode });
  const type = String(leaveType).toLowerCase();
  let availableBalance = 0;
  if (type.includes('casual') || type === 'cl') availableBalance = balances.casualLeave.available;
  else if (type.includes('med') || type === 'ml') availableBalance = balances.medicalLeave.available;
  else if (type.includes('earned') || type === 'el') availableBalance = balances.earnedLeave.available;
  return calculateLOPSplit({ leaveType, requestedDays, availableBalance });
}
const breakdownOf = ({ leaveType, requestedDays, available, coveredByLeave, lopDays }) => ({ leaveType, requestedDays, available, coveredByLeave, lopDays });

const appointActing = (leaveReq, role, key, holderTrackId) => M.ActingRole.create({
  role,
  key,
  holderTrackId,
  appointedBy: leaveReq.teacherTrackId,
  from: leaveReq.fromDate,
  to: leaveReq.toDate,
  sourceLeaveId: leaveIdOf(leaveReq),
  status: 'pending'
});
const cancelActingRoles = leaveReq => M.ActingRole.updateMany({ sourceLeaveId: leaveIdOf(leaveReq) }, { $set: { status: 'cancelled' } });

/** Confirms the substitutes and writes their timetable overrides. Returns how many were written. */
async function confirmSubstitutes(leaveReq, { title, sourceType, approvedBy, assignedBy, acceptedOnly = true }) {
  let written = 0;
  for (const sub of leaveReq.substitutions || []) {
    if (!sub.substituteTeacherTrackId || (acceptedOnly && sub.status !== 'accepted')) continue;
    sub.status = 'confirmed';
    if (!sub.date) continue;

    const slot = { classId: sub.classId, date: new Date(String(sub.date).slice(0, 10) + 'T00:00:00.000Z') };
    const period = Number(sub.periodNumber);
    const subject = sub.subjectName, room = sub.hallNo;
    await M.Override.findOneAndUpdate(
      { ...slot, $or: [{ period }, { periodNumber: period }] },
      {
        ...slot,
        period,
        periodNumber: period,
        type: 'substitute',
        originalSlot: buildOverrideSlot({ teacher: leaveReq.teacherName, teacherTrackId: leaveReq.teacherTrackId, teacherId: leaveReq.teacherId, subject, room }),
        newSlot: buildOverrideSlot({ teacher: sub.substituteTeacherName, teacherTrackId: sub.substituteTeacherTrackId, teacherId: sub.substituteTeacherId, subject, room }),
        reason: `${title}: ${leaveReq.teacherName} on ${leaveReq.fromDate}–${leaveReq.toDate}`,
        approvedBy,
        requestId: leaveIdOf(leaveReq),
        source: { type: sourceType, requestId: leaveIdOf(leaveReq) },
        status: 'confirmed',
        assignedBy,
        ...(acceptedOnly && {
          originalTeacher: { trackId: leaveReq.teacherTrackId, name: leaveReq.teacherName },
          substituteTeacher: { trackId: sub.substituteTeacherTrackId, name: sub.substituteTeacherName }
        })
      },
      { upsert: true, returnDocument: 'after' }
    );
    await syncAcceptedSubstitutionToMatrices({
      leaveReq,
      slot: sub,
      actor: assignedBy || { name: approvedBy }
    }).catch(err => console.warn('[confirmSubstitutes] matrix sync failed:', err.message));
    written++;
  }
  return written;
}

async function canViewStudentLeave(req, leaveReq) {
  const u = req.user;
  if (!u || !leaveReq) return false;
  if (!isSudoAdmin(u) && u.role !== 'sudo' && (u.isPrincipal || u.role === 'principal' || isPrincipalUser(u))) return true;

  const isOwner = (leaveReq.studentId && u._id && String(leaveReq.studentId) === String(u._id)) ||
    (leaveReq.studentTrackId && u.trackId && leaveReq.studentTrackId === u.trackId);
  if (isOwner) return true;
  if (u.role === 'student') return false;

  const student = leaveReq.studentId
    ? await M.Student.findById(leaveReq.studentId).select('advisorId advisorTrackId classId deptId deptCode department').lean()
    : await M.Student.findOne({ trackId: leaveReq.studentTrackId }).select('advisorId advisorTrackId classId deptId deptCode department').lean();

  if ((u.isHod || u.role === 'hod') && (matchesUserDept(u, leaveReq) || (student && matchesUserDept(u, student)))) {
    return true;
  }

  if (student) {
    if ((student.advisorId && String(student.advisorId) === String(u._id)) ||
        (student.advisorTrackId && u.trackId && student.advisorTrackId === u.trackId)) {
      return true;
    }
  }

  const classId = leaveReq.classId || student?.classId;
  if (classId) {
    const cls = await M.Class.findById(classId).select('advisorTeacherId advisorTeacherTrackId secondaryAdvisorTeacherId secondaryAdvisorTeacherTrackId deptId').lean();
    if (cls) {
      if ((cls.advisorTeacherId && String(cls.advisorTeacherId) === String(u._id)) ||
          (cls.advisorTeacherTrackId && u.trackId && cls.advisorTeacherTrackId === u.trackId) ||
          (cls.secondaryAdvisorTeacherId && String(cls.secondaryAdvisorTeacherId) === String(u._id)) ||
          (cls.secondaryAdvisorTeacherTrackId && u.trackId && cls.secondaryAdvisorTeacherTrackId === u.trackId)) {
        return true;
      }
      if ((u.isHod || u.role === 'hod') && cls.deptId && u.deptId && String(cls.deptId) === String(u.deptId)) {
        return true;
      }
    }
    if (u.trackId) {
      const today = await todayInInstitutionTz();
      const actingDoc = await M.ActingRole.findOne({
        holderTrackId: u.trackId,
        role: 'classAdvisor',
        key: String(classId),
        status: { $in: ['active', 'pending'] },
        from: { $lte: today },
        to: { $gte: today }
      }).lean();
      if (actingDoc) return true;
    }
  }
  return false;
}

// GET /api/leave/advisor-info — Get logged-in student's Class Advisor
router.get('/advisor-info', authMiddleware, studentLeaveGuard, validate(S['GET /advisor-info']), asyncHandler(async (req, res) => {
  if (req.user.role !== 'student') {
    return res.status(403).json({ error: 'Students only' });
  }

  const student = await studentOf(req.user);

  if (!student) return res.status(404).json({ error: 'Student not found' });

  const cls = await classOf(student);

  const advisor = await advisorOf(cls, '-password');

  let advisorPayload = null;
  if (advisor) {
    advisorPayload = {
      _id: advisor._id,
      name: advisor.fullName,
      trackId: advisor.trackId,
      dept: advisor.department,
      designation: advisor.designation || 'Class Advisor',
      email: advisor.email
    };
  }

  res.json({
    className: cls?.name || student.class || '—',
    classId: cls?._id || student.classId,
    advisor: advisorPayload
  });
}));

// POST /api/leave/apply — Student submits leave or permission
router.post('/apply', authMiddleware, studentLeaveGuard, validate(S['POST /apply']), asyncHandler(async (req, res, next) => {
  try {
    if (req.user.role !== 'student') {
      return res.status(403).json({ error: 'Students only' });
    }

    const { category, leaveType, slot, periods, fromDate, toDate, reason } = req.body;

    if (!fromDate) {
      return res.status(400).json({ error: 'Start date is required' });
    }
    if (!reason || !reason.trim()) {
      return res.status(400).json({ error: 'Reason for leave/permission is required' });
    }

    const reqCategory = category === 'Permission' ? 'Permission' : 'Leave';
    const effectiveEndDate = reqCategory === 'Permission' ? fromDate : (toDate || fromDate);
    let dates;
    try {
      dates = getDatesInRange(fromDate, effectiveEndDate, { maxDays: 60, label: 'Leave' });
    } catch (rangeErr) {
      return res.status(rangeErr.status || 400).json({ error: rangeErr.message });
    }

    const reqSlot = slot || (reqCategory === 'Permission' ? 'FN' : 'Full Day');

    let daysCount = dates.length;
    if (reqCategory === 'Permission' || reqSlot === 'FN' || reqSlot === 'AN') {
      daysCount = 0.5 * dates.length;
    }

    let defaultPeriods = Array.isArray(periods) ? periods : [];
    if (defaultPeriods.length === 0) {
      const forenoon = await forenoonPeriods();
      const perDay = Number((await getSetting('academic'))?.periodsPerDay) || 9;
      if (reqSlot === 'FN' || reqSlot === 'AN') {
        defaultPeriods = Array.from({ length: perDay }, (_, i) => i + 1).filter(p => leaveCovers({ slot: reqSlot }, p, forenoon));
      }
    }

    // Resolve Student
    const student = await studentOf(req.user);

    if (!student) return res.status(404).json({ error: 'Student record not found' });

    // Resolve Class
    const cls = await classOf(student);

    const className = cls?.name || student.class || 'Unknown Class';
    const classId = cls?._id || student.classId;
    const deptId = cls?.deptId || student.deptId;
    const deptName = cls?.deptName || student.department || '';

    // Resolve Class Advisor
    const advisor = await advisorOf(cls);

    if (!advisor) {
      return res.status(400).json({
        error: `No Class Advisor is assigned for your class (${className}). Please contact your department/admin to assign a Class Advisor first.`
      });
    }

    const overlapLeave = await M.LeaveRequest.findOne({
      studentTrackId: student.trackId || String(student._id),
      dates: { $in: dates },
      status: { $in: ['Pending', 'Approved'] }
    }).lean();
    if (overlapLeave) {
      return res.status(400).json({
        error: `Overlap conflict: You already have a leave request covering these dates.`
      });
    }

    const leaveRequest = await M.LeaveRequest.create({
      studentId: student._id,
      studentTrackId: student.trackId || String(student._id),
      studentName: student.fullName || req.user.name,
      studentRegNo: student.registerNo || '—',
      classId: classId,
      className: className,
      deptId: deptId,
      deptName: deptName,
      advisorId: advisor._id,
      advisorTrackId: advisor.trackId || '',
      advisorName: advisor.fullName || '',
      category: reqCategory,
      leaveType: leaveType || (reqCategory === 'Permission' ? 'Half Day Permission' : 'Casual Leave'),
      slot: reqSlot,
      coverage: ({ FN: 'fn', AN: 'an', 'Custom Periods': 'periods' })[reqSlot] || 'full_day',
      periods: defaultPeriods,
      fromDate: fromDate,
      toDate: effectiveEndDate,
      dates: dates,
      daysCount: daysCount,
      reason: reason.trim(),
      status: 'Pending'
    });

    // Create Notification specifically for the Class Advisor
    const notifMessage = `Leave Query: ${student.fullName} (${student.registerNo}) requested ${reqCategory === 'Permission' ? 'Permission (' + reqSlot + ')' : (leaveType || 'Leave')} for ${fromDate}${effectiveEndDate !== fromDate ? ' to ' + effectiveEndDate : ''} (${daysCount} day${daysCount > 1 ? 's' : ''}). Reason: "${reason.trim().slice(0, 100)}"`;
    const notif = await sendNotice('leave.requested', {
      type: 'leave-request',
      from: `${student.fullName} (${student.registerNo})`,
      fromRole: 'student',
      toTeacherId: advisor._id,
      toTeacherTrackId: advisor.trackId || '',
      toTeacherName: advisor.fullName,
      leaveRequestId: leaveRequest._id,
      message: notifMessage,
      priority: 'High',
      status: 'Pending',
      time: new Date()
    }, { reason: 'class_advisor', subject: { kind: 'leaveReview', id: leaveRequest._id } });
    leaveRequest.notificationId = notif._id;
    await leaveRequest.save();

    await logAction(
      student.trackId || student._id,
      student.fullName || req.user.name,
      'student',
      'Leave Requested',
      `${reqCategory} (${daysCount} days) from ${fromDate} to ${effectiveEndDate}`,
      'attendance',
      'info',
      req.ip,
      req.user.sessionId,
      {
        module: 'student',
        subType: 'leave',
        trackId: student.trackId,
        changes: {
          before: null,
          after: { category: reqCategory, fromDate, toDate: effectiveEndDate, daysCount, reason }
        }
      }
    );

    res.status(201).json({ success: true, leaveRequest });
  } catch (err) {
    console.error('Apply leave error:', err);
    return next(err);
  }
}));

// GET /api/leave/my-requests — Get all applications by logged-in student
router.get('/my-requests', authMiddleware, studentLeaveGuard, validate(S['GET /my-requests']), asyncHandler(async (req, res) => {
  if (req.user.role !== 'student') {
    return res.status(403).json({ error: 'Students only' });
  }

  const studentIdentifiers = [req.user.trackId, String(req.user._id), req.user.username].filter(Boolean);
  const requests = await M.LeaveRequest.find({
    $or: [
      { studentId: mongoose.isValidObjectId(req.user._id) ? req.user._id : undefined },
      { studentTrackId: { $in: studentIdentifiers } }
    ].filter(Boolean)
  }).sort({ createdAt: -1 }).lean();

  // Add tracker to each request
  const requestsWithTracker = requests.map(request => ({
    ...request,
    tracker: buildLeaveTracker(request)
  }));

  res.json(requestsWithTracker);
}));

// PUT /api/leave/cancel/:id — Student cancels a pending request
router.put('/cancel/:id', authMiddleware, studentLeaveGuard, validate(S['PUT /cancel/:id']), asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ error: 'Invalid leave request ID format' });
  }
  const leaveReq = await M.LeaveRequest.findById(req.params.id);
  if (!leaveReq) return res.status(404).json({ error: 'Leave request not found' });

  if (String(leaveReq.studentId) !== String(req.user._id) && leaveReq.studentTrackId !== req.user.trackId) {
    return res.status(403).json({ error: 'Unauthorized to cancel this request' });
  }

  if (leaveReq.status !== 'Pending') {
    return res.status(400).json({ error: 'Only pending requests can be cancelled' });
  }

  leaveReq.status = 'Cancelled';
  await leaveReq.save();

  // The advisor no longer has anything to answer
  await settle({ kind: 'leaveReview', id: leaveReq._id, archive: true });

  await logLeave(req, req.user.name, 'student', 'info', 'Leave Cancelled', `Cancelled leave request for ${leaveReq.fromDate}`, {
    module: 'student',
    subType: 'leave',
    trackId: req.user.trackId
  });

  res.json({ success: true, leaveRequest: leaveReq });
}));

// GET /api/leave/advisor-requests — Get requests assigned to teacher with KPI stats & filters
router.get('/advisor-requests', authMiddleware, studentLeaveGuard, validate(S['GET /advisor-requests']), asyncHandler(async (req, res) => {
  if (req.user.role !== 'teacher' && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Teachers only' });
  }

  const baseFilter = {};
  if (req.user.role === 'teacher') {
    const teacher = await M.Teacher.findById(req.user._id).lean();
    const advisedClasses = await M.Class.find({
      $or: [
        { advisorTeacherId: req.user._id },
        { advisorTeacherTrackId: req.user.trackId },
        { advisorTeacherTrackId: teacher?.trackId }
      ].filter(Boolean)
    }).select('_id').lean();
    const advisedClassIds = advisedClasses.map(c => c._id);

    const teacherOr = [
      { advisorId: req.user._id },
      req.user.trackId ? { advisorTrackId: req.user.trackId } : null,
      teacher?.trackId ? { advisorTrackId: teacher.trackId } : null,
      req.user.name ? { reviewedBy: req.user.name } : null,
      teacher?.name ? { reviewedBy: teacher.name } : null,
      advisedClassIds.length ? { classId: { $in: advisedClassIds } } : null
    ].filter(Boolean);

    baseFilter.$or = teacherOr.length ? teacherOr : [{ _id: null }];
  }

  const statusParam = sanitizeToString(req.query.status);
  if (statusParam && statusParam !== 'all') {
    baseFilter.status = statusParam;
  } else {
    baseFilter.status = { $nin: ['Cancelled', 'cancelled'] };
  }

  // Retrieve all non-cancelled requests for calculating KPI stats
  const allRequests = await M.LeaveRequest.find(baseFilter).sort({ createdAt: -1 }).lean();

  const activeRequests = allRequests.filter(r => r.status !== 'Cancelled' && r.status !== 'cancelled');

  const stats = {
    total: activeRequests.length,
    approved: allRequests.filter(r => r.status === 'Approved').length,
    rejected: allRequests.filter(r => r.status === 'Rejected').length,
    pending: allRequests.filter(r => r.status === 'Pending').length,
    cancelled: allRequests.filter(r => r.status === 'Cancelled' || r.status === 'cancelled').length,
    onDutyCount: activeRequests.filter(r => r.category === 'Permission' || (r.slot && r.slot !== 'Full Day')).length,
    totalApprovedDays: allRequests
      .filter(r => r.status === 'Approved')
      .reduce((sum, r) => sum + (r.daysCount || (r.category === 'Permission' ? 0.5 : 1)), 0)
  };

  // Filter by criteria
  let filtered = allRequests;
  const fromDate = sanitizeToString(req.query.from);
  const toDate = sanitizeToString(req.query.to);
  const category = sanitizeToString(req.query.category);
  const search = (sanitizeToString(req.query.search) || '').toLowerCase();

  if (fromDate) {
    filtered = filtered.filter(r => r.toDate >= fromDate);
  }
  if (toDate) {
    filtered = filtered.filter(r => r.fromDate <= toDate);
  }
  if (category) {
    filtered = filtered.filter(r => r.category === category);
  }
  if (statusParam && statusParam !== 'all') {
    filtered = filtered.filter(r => r.status === statusParam);
  } else {
    filtered = filtered.filter(r => r.status !== 'Cancelled' && r.status !== 'cancelled');
  }
  if (search) {
    filtered = filtered.filter(r =>
      (r.studentName && r.studentName.toLowerCase().includes(search)) ||
      (r.studentRegNo && r.studentRegNo.toLowerCase().includes(search)) ||
      (r.className && r.className.toLowerCase().includes(search))
    );
  }

  res.json({
    requests: filtered,
    stats: stats
  });
}));

// GET /api/leave/detail/:id — Get details + Student's real-time Attendance % and past leaves
router.get('/detail/:id', authMiddleware, studentLeaveGuard, validate(S['GET /detail/:id']), asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ error: 'Invalid leave request ID format' });
  }
  const leaveReq = await M.LeaveRequest.findById(req.params.id).lean();
  if (!leaveReq) return res.status(404).json({ error: 'Leave request not found' });

  if (!(await canViewStudentLeave(req, leaveReq))) {
    return res.status(403).json({ error: 'Access denied: You are not authorized to view this leave request' });
  }

  // Calculate student attendance percentage
  const studentTrackId = leaveReq.studentTrackId;
  const studentId = String(leaveReq.studentId);
  const identifiers = [studentTrackId, studentId, leaveReq.studentRegNo].filter(Boolean);

  // The percentage every page shows, for the running semester
  const { attendedClasses, totalClasses, overallPercentage } = await getAttendanceSnapshot(identifiers);

  // Count past approved leaves and permissions for this student
  const [pastLeaves, pastPermissions] = await Promise.all([
    M.LeaveRequest.find({
      studentTrackId: { $in: identifiers },
      status: 'Approved',
      category: 'Leave',
      _id: { $ne: leaveReq._id }
    }).lean(),
    M.LeaveRequest.find({
      studentTrackId: { $in: identifiers },
      status: 'Approved',
      category: 'Permission',
      _id: { $ne: leaveReq._id }
    }).lean()
  ]);

  const pastLeaveDays = pastLeaves.reduce((acc, r) => acc + (r.daysCount || 1), 0);
  const pastPermissionDays = pastPermissions.reduce((acc, r) => acc + (r.daysCount || 0.5), 0);

  const tracker = buildLeaveTracker(leaveReq);
  const summary = await getStudentRequestSummary(leaveReq.studentTrackId);

  res.json({
    leaveRequest: leaveReq,
    tracker,
    studentStats: {
      totalClasses,
      attendedClasses,
      overallPercentage,
      pastLeaveDays,
      pastPermissionDays,
      pastApprovedLeavesCount: pastLeaves.length,
      pastApprovedPermissionsCount: pastPermissions.length
    },
    studentTotals: {
      leavesTaken: summary.leavesTaken,
      odTaken: summary.odTaken
    },
    studentHistory: summary.history
  });
}));

// PUT /api/leave/review/:id — Teacher approves or rejects leave request
router.put('/review/:id', authMiddleware, studentLeaveGuard, validate(S['PUT /review/:id']), asyncHandler(async (req, res, next) => {
  try {
    if (req.user.role !== 'teacher' && req.user.role !== 'admin' && req.user.role !== 'sudo') {
      return res.status(403).json({ error: 'Teachers or admins only' });
    }

    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: 'Invalid leave request ID format' });
    }

    const rawAction = String(req.body.action || '').trim();
    const { remarks } = req.body;
    const actionMap = {
      Approved: 'Approved',
      approved: 'Approved',
      approve: 'Approved',
      Rejected: 'Rejected',
      rejected: 'Rejected',
      reject: 'Rejected',
      Returned: 'Returned',
      returned: 'Returned',
      return: 'Returned'
    };
    const action = actionMap[rawAction];
    if (!action) {
      return res.status(400).json({ error: 'Action must be "Approved", "Rejected", or "Returned"' });
    }

    const leaveReq = await M.LeaveRequest.findById(req.params.id);
    if (!leaveReq) return res.status(404).json({ error: 'Leave request not found' });

    if (leaveReq.status !== 'Pending') {
      return res.status(400).json({ error: 'Leave request is already ' + leaveReq.status + ' and cannot be reviewed again' });
    }

    // Verify approver authorization (Checklist N18)
    const hasExplicitSudo = req.user.role === 'sudo' ||
      req.user.isSudoAdmin === true ||
      (req.user.pageRights && !Array.isArray(req.user.pageRights) && req.user.pageRights.accessRole === 'sudoAdmin') ||
      (req.user.role === 'admin' && !req.user.deptId && isSudoAdmin(req.user));
    const isDeptScopedAdminAccount = Boolean(req.user.deptId) &&
      !hasExplicitSudo &&
      (req.user.role === 'admin' || req.user.adminFlag === 'subadmin' || req.user.accessRole === 'superAdmin');
    const isGlobalAdmin = hasExplicitSudo ||
      (!isDeptScopedAdminAccount && (isSudoAdmin(req.user) || Boolean(req.access?.flags?.isSudo) || hasInstitutionReach(req.user)));
    let isAuthorizedApprover = isGlobalAdmin;

    if (!isAuthorizedApprover) {
      const student = leaveReq.studentId
        ? await M.Student.findById(leaveReq.studentId).select('advisorId advisorTrackId classId deptId deptCode department').lean()
        : (leaveReq.studentTrackId
          ? await M.Student.findOne({ trackId: leaveReq.studentTrackId }).select('advisorId advisorTrackId classId deptId deptCode department').lean()
          : null);

      const isLeaveAdvisor = (leaveReq.advisorId && String(leaveReq.advisorId) === String(req.user._id)) ||
                             (leaveReq.advisorTrackId && req.user.trackId && leaveReq.advisorTrackId === req.user.trackId);

      const isStudentAdvisor = Boolean(student && (
        (student.advisorId && String(student.advisorId) === String(req.user._id)) ||
        (student.advisorTrackId && req.user.trackId && student.advisorTrackId === req.user.trackId)
      ));

      let isClassAdvisor = false;
      let isClassHod = false;
      let isActingAdvisor = false;
      const classId = leaveReq.classId || student?.classId;
      if (classId) {
        const cls = await M.Class.findById(classId).select('advisorTeacherId advisorTeacherTrackId secondaryAdvisorTeacherId secondaryAdvisorTeacherTrackId deptId').lean();
        if (cls) {
          isClassAdvisor = Boolean(
            (cls.advisorTeacherId && String(cls.advisorTeacherId) === String(req.user._id)) ||
            (cls.advisorTeacherTrackId && req.user.trackId && cls.advisorTeacherTrackId === req.user.trackId) ||
            (cls.secondaryAdvisorTeacherId && String(cls.secondaryAdvisorTeacherId) === String(req.user._id)) ||
            (cls.secondaryAdvisorTeacherTrackId && req.user.trackId && cls.secondaryAdvisorTeacherTrackId === req.user.trackId)
          );
          isClassHod = Boolean(
            (Boolean(req.access?.flags?.isHod) || req.user.isHod) &&
            cls.deptId && req.user.deptId && String(cls.deptId) === String(req.user.deptId)
          );
        }
        if (!isClassAdvisor && !isStudentAdvisor && !isLeaveAdvisor && req.user.trackId && M.ActingRole) {
          const today = await todayInInstitutionTz();
          const actingDoc = await M.ActingRole.findOne({
            holderTrackId: req.user.trackId,
            role: 'classAdvisor',
            key: String(classId),
            status: 'active',
            from: { $lte: today },
            to: { $gte: today }
          }).lean();
          isActingAdvisor = Boolean(actingDoc);
        }
      }

      const isHod = isClassHod || Boolean(
        (Boolean(req.access?.flags?.isHod) || req.user.isHod) &&
        ((student && matchesUserDept(req.user, student)) || matchesUserDept(req.user, leaveReq))
      );
      const isDeptAdmin = Boolean(
        req.user.role === 'admin' && req.user.deptId &&
        ((student && student.deptId && String(student.deptId) === String(req.user.deptId)) ||
         (leaveReq.deptId && String(leaveReq.deptId) === String(req.user.deptId)))
      );
      isAuthorizedApprover = isLeaveAdvisor || isStudentAdvisor || isClassAdvisor || isActingAdvisor || isHod || isDeptAdmin;
    }

    if (!isAuthorizedApprover) {
      return res.status(403).json({ error: 'Access denied: You are not authorized to review this student leave request' });
    }

    leaveReq.status = action;
    leaveReq.reviewedBy = req.user.fullName || req.user.name || 'Class Advisor';
    leaveReq.reviewedAt = new Date();
    leaveReq.reviewRemarks = (remarks || '').trim();
    await leaveReq.save();

    await settle({ kind: 'leaveReview', id: leaveReq._id });

    // Send Notification to the Student
    const reviewerName = nameOf(req.user);
    const studentNotifMsg = `Leave Permission ${action}: Your ${leaveReq.category} query for ${leaveReq.fromDate}${leaveReq.toDate !== leaveReq.fromDate ? ' to ' + leaveReq.toDate : ''} (${leaveReq.slot}) has been ${action} by ${reviewerName}.${remarks ? ' Note: ' + remarks : ''}`;

    await sendNotice('leave.decided', {
      type: action === 'Approved' ? 'leave-approval' : 'leave-rejection',
      from: `${reviewerName} (Class Advisor)`,
      fromRole: 'teacher',
      toStudentId: leaveReq.studentId,
      toStudentName: leaveReq.studentName,
      toStudentTrackId: leaveReq.studentTrackId,
      leaveRequestId: leaveReq._id,
      message: studentNotifMsg,
      priority: action === 'Approved' ? 'Normal' : 'High',
      status: 'Solved',
      time: new Date()
    }, { reason: 'own_request', params: { status: action.toLowerCase() } });

    await logLeave(req, reviewerName, req.user.role, action === 'Approved' ? 'info' : 'warning', `Leave Request ${action}`, `${action} leave for ${leaveReq.studentName} (${leaveReq.fromDate})`, {
      module: 'teacher',
      subType: 'leave',
      trackId: req.user.trackId,
      actingWithAdminRights: req.user.actingWithAdminRights,
      changes: { before: { status: 'Pending' }, after: { status: action, remarks: remarks || '' } }
    });

    res.json({ success: true, leaveRequest: leaveReq });
  } catch (err) {
    console.error('Review leave error:', err);
    return next(err);
  }
}));

// GET /api/leave/approved-for-date — Query approved leaves for attendance sheet
router.get('/approved-for-date', authMiddleware, studentLeaveGuard, validate(S['GET /approved-for-date']), asyncHandler(async (req, res) => {
  if (!req.user || req.user.role === 'student') {
    return res.status(403).json({ error: 'Access denied: Students are not authorized to view leave records' });
  }

  const { classId, date } = req.query;
  if (!date) return res.status(400).json({ error: 'Date is required' });

  const isInstStaff = !isSudoAdmin(req.user) &&
    req.user.role !== 'sudo' &&
    (req.user.role === 'principal' || req.user.isPrincipal === true || isPrincipalUser(req.user));

  const query = {
    status: 'Approved',
    dates: sanitizeToString(date)
  };

  if (classId) {
    const clsIdStr = sanitizeToString(classId);
    const classQuery = [{ className: clsIdStr }, { classTrackId: clsIdStr }, { trackId: clsIdStr }];
    if (mongoose.isValidObjectId(clsIdStr)) {
      classQuery.push({ classId: clsIdStr });
    }
    const clsDoc = await M.Class.findOne({
      $or: [
        ...(mongoose.isValidObjectId(clsIdStr) ? [{ _id: clsIdStr }] : []),
        { trackId: clsIdStr },
        { classTrackId: clsIdStr },
        { name: clsIdStr }
      ]
    }).select('_id classTrackId trackId name deptId departmentCode deptCode advisorTeacherTrackId').lean();

    if (clsDoc) {
      if (!isInstStaff) {
        const inSameDept = (req.user.deptId && clsDoc.deptId && String(req.user.deptId) === String(clsDoc.deptId)) ||
          (req.user.deptCode && (clsDoc.departmentCode || clsDoc.deptCode) && String(req.user.deptCode).toUpperCase() === String(clsDoc.departmentCode || clsDoc.deptCode).toUpperCase());
        const isAdvisor = req.user.trackId && clsDoc.advisorTeacherTrackId && String(req.user.trackId) === String(clsDoc.advisorTeacherTrackId);
        let isAssignedTeacher = false;
        if (!inSameDept && !isAdvisor && M.Assignment && (req.user.roleId || req.user._id || req.user.trackId)) {
          const teacherFilter = req.user.trackId
            ? { classId: clsDoc._id, endedAt: null, $or: [{ teacherId: req.user.roleId || req.user._id }, { teacherTrackId: req.user.trackId }] }
            : { classId: clsDoc._id, endedAt: null, teacherId: req.user.roleId || req.user._id };
          isAssignedTeacher = Boolean(await M.Assignment.exists(teacherFilter));
        }
        if (!inSameDept && !isAdvisor && !isAssignedTeacher) {
          return res.status(403).json({ error: 'Access denied: Class is outside your department or teaching scope' });
        }
      }
      classQuery.push({ classId: String(clsDoc._id) });
      if (clsDoc.trackId) classQuery.push({ classTrackId: clsDoc.trackId });
      if (clsDoc.name) classQuery.push({ className: clsDoc.name });
    } else if (!isInstStaff) {
      return res.status(403).json({ error: 'Access denied: Unrecognized class outside scope' });
    }
    query.$or = classQuery;
  } else if (!isInstStaff) {
    // Non-institution staff without explicit classId are restricted to classes in their department
    const clsScope = {};
    if (req.user.deptId) clsScope.deptId = req.user.deptId;
    else if (req.user.deptCode) clsScope.departmentCode = req.user.deptCode;
    else return res.status(403).json({ error: 'Access denied: classId or department scope required' });
    const scopedClasses = await M.Class.find(clsScope).select('_id trackId name').lean();
    const ids = scopedClasses.map(c => String(c._id));
    const names = scopedClasses.map(c => c.name).filter(Boolean);
    const tids = scopedClasses.map(c => c.trackId).filter(Boolean);
    query.$or = [
      { classId: { $in: ids.length ? ids : ['__none__'] } },
      ...(names.length ? [{ className: { $in: names } }] : []),
      ...(tids.length ? [{ classTrackId: { $in: tids } }] : [])
    ];
  }

  const [approvedLeaves, fnPeriods] = await Promise.all([M.LeaveRequest.find(query).lean(), forenoonPeriods()]);
  const list = approvedLeaves.map(l => ({
    _id: l._id,
    studentId: l.studentId,
    studentTrackId: l.studentTrackId,
    studentName: l.studentName,
    studentRegNo: l.studentRegNo,
    category: l.category,
    leaveType: l.leaveType,
    slot: l.slot,
    periods: l.periods || [],
    fnPeriods, // for the FN and AN leaves
    fromDate: l.fromDate,
    toDate: l.toDate
  }));

  res.json(list);
}));

// ─
// PLAN 4 (FEATURE 6): TEACHER LEAVE & SUBSTITUTION INTEGRATION
// ─


// Not every way of ending a leave marks its substitutes as released
const ENDED_LEAVE = ['draft', 'rejected', 'withdrawn', 'cancelled', 'returned', 'Rejected', 'Cancelled', 'Returned'];

// GET /api/leave/substitutes/available — Find available faculty for a date and a period, or for all `periods` of a double class or lab
router.get('/substitutes/available', authMiddleware, staffLeaveGuard, validate(S['GET /substitutes/available']), asyncHandler(async (req, res) => {
  if (!req.user || req.user.role === 'student') {
    return res.status(403).json({ error: 'Access denied: Staff authorization required' });
  }
  const dateStr = sanitizeToString(req.query.date) || await todayInInstitutionTz();
  const wanted = expandPeriodNumbers(req.query.periodNumber || req.query.period, 1, String(req.query.periods || '').split(',').filter(Boolean));
  if (!wanted.length) {
    return res.status(400).json({ error: 'Valid periodNumber is required' });
  }

  const dateObj = new Date(dateStr + 'T00:00:00.000Z');
  const daysOfWeek = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const dayName = isNaN(dateObj.getTime()) ? 'Monday' : daysOfWeek[dateObj.getUTCDay()];

  const callerTrackId = req.user?.trackId || '';
  const teacherFilter = { status: { $ne: 'Inactive' } };
  if (callerTrackId) {
    teacherFilter.trackId = { $ne: callerTrackId };
  }

  const teachers = await M.Teacher.find(teacherFilter)
    .select('_id trackId fullName department deptCode deptId')
    .lean();

  const leaves = await M.TeacherLeaveRequest.find({
    status: { $in: ['Approved', 'approved'] },
    $or: [
      { dates: dateStr },
      { fromDate: { $lte: dateStr }, toDate: { $gte: dateStr } }
    ]
  }).select('teacherTrackId teacherId coverage slot periods').lean();

  const forenoon = await forenoonPeriods();
  const onLeaveSet = new Set();
  leaves.forEach(l => {
    // Away for half a day or for single periods only: free in the others
    if (wanted.some(p => leaveCovers(l, p, forenoon))) addTeacherKeys(onLeaveSet, l);
  });

  const classes = M.Class && typeof M.Class.find === 'function' ? await M.Class.find({}).select('_id').lean() : [];
  const [resolvedTts, overrides, promised, followedDay, covers] = await Promise.all([
    typeof getBatchTimetables === 'function' ? getBatchTimetables(classes.map(c => c._id), dateStr) : Promise.all(classes.map(c => getTimetable(c._id, dateStr))),
    M.Override.find({ date: dateStr, status: { $nin: ['released', 'cancelled'] } }).lean(),
    // Said yes to another class that day; there is no override until that leave is approved
    M.TeacherLeaveRequest.find({ status: { $nin: ENDED_LEAVE }, substitutions: { $elemMatch: { date: dateStr, status: { $in: ['accepted', 'confirmed'] } } } }).select('substitutions').lean(),
    dayName === 'Saturday' ? resolveSaturdayWeekday(dateStr, await M.CalendarDay.findOne({ date: dateObj }).lean()).catch(() => null) : null,
    coverCounts(dateStr)
  ]);

  const busyTeacherKeys = new Set();
  const dailyWorkload = new Map();

  const spans = new Map(); // `${classId}_${period}` -> length of the class that starts there: a double is one entry
  const inPeriod = (start, span) => wanted.some(p => p >= Number(start) && p < Number(start) + (Number(span) || 1));
  const takes = (entity, classId, period) => {
    if (entity && inPeriod(period, spans.get(`${classId}_${period}`))) addTeacherKeys(busyTeacherKeys, entity);
  };

  const resolvedList = Array.isArray(resolvedTts) ? resolvedTts.map((st, i) => [String(classes[i]?._id), st]) : Object.entries(resolvedTts || {});
  resolvedList.forEach(([classId, st]) => {
    const slots = st?.slots || {};
    // A working Saturday runs one weekday's timetable, unless the class has its own Saturday column (SAT-1, SAT-2)
    const day = followedDay && !hasOwnSaturday(slots) ? followedDay : dayName;
    Object.values(slots).forEach(slot => {
      if (!slot || slot.isSpanContinuation || Number(slot.spanIndex) > 0 || String(slot.day || '').slice(0, 3) !== String(day).slice(0, 3)) return;
      const period = slot.periodNumber || slot.period;
      spans.set(`${classId}_${period}`, slot.span || slot.duration);
      const hasTeacher = Boolean(slot.teacherTrackId || slot.teacherId);
      if (!hasTeacher) return;
      incrementTeacherWorkload(dailyWorkload, slot, 1);
      if (inPeriod(period, slot.span || slot.duration)) addTeacherKeys(busyTeacherKeys, slot);
    });
  });

  overrides.forEach(ov => {
    if (ov.type === 'substitute') {
      takes(ov.substituteTeacher, ov.classId, ov.period);
      takes(ov.newSlot, ov.classId, ov.period);
    }
  });
  promised.forEach(l => l.substitutions.forEach(s => {
    if (s.date === dateStr && ['accepted', 'confirmed'].includes(s.status)) {
      takes(s, s.classId, s.periodNumber);
    }
  }));

  const availableTeachers = teachers
    .filter(t => !teacherMatchesSet(onLeaveSet, t) && !teacherMatchesSet(busyTeacherKeys, t))
    .map(t => ({
      _id: t._id,
      trackId: t.trackId,
      name: t.fullName,
      fullName: t.fullName,
      deptCode: t.deptCode || '',
      department: t.department || '',
      workloadToday: getTeacherWorkload(dailyWorkload, t),
      covers: covers.get(t.trackId) || 0
    }));

  return res.json({
    ok: true,
    date: dateStr,
    periodNumber: wanted[0],
    periods: wanted,
    count: availableTeachers.length,
    availableTeachers
  });
}));

// GET /api/leave/affected-slots — Auto-fetch scheduled slots requiring substitutes for date range
router.get('/affected-slots', authMiddleware, staffLeaveGuard, validate(S['GET /affected-slots']), asyncHandler(async (req, res, next) => {
  try {
    if (req.user.role !== 'teacher' && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Teachers only' });
    }

    const fromDate = sanitizeToString(req.query.fromDate);
    const toDate = sanitizeToString(req.query.toDate) || fromDate;
    if (!fromDate || !/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
      return res.status(400).json({ error: 'Valid fromDate and toDate (YYYY-MM-DD) are required' });
    }

    const dFrom = new Date(fromDate + 'T00:00:00.000Z');
    const dTo = new Date(toDate + 'T00:00:00.000Z');
    if (isNaN(dFrom.getTime()) || isNaN(dTo.getTime()) || dTo < dFrom) {
      return res.status(400).json({ error: 'toDate cannot be before fromDate' });
    }
    const diffDays = Math.round((dTo - dFrom) / (24 * 60 * 60 * 1000)) + 1;
    if (diffDays > 14) {
      return res.status(400).json({ error: 'Date range cannot exceed 14 days' });
    }

    const slotType = sanitizeToString(req.query.slot) || 'Full Day';
    let targetPeriods = [];
    if (req.query.periods) {
      targetPeriods = Array.isArray(req.query.periods) 
        ? req.query.periods.map(Number) 
        : String(req.query.periods).split(',').map(Number);
    }

    let teacherTrackId = req.user.trackId;
    if (isSudoAdmin(req.user) && req.query.teacherTrackId) {
      teacherTrackId = sanitizeToString(req.query.teacherTrackId);
    }

    const idn = await getTeacherIdentity(req.user, teacherTrackId);
    if (!idn) {
      return res.status(404).json({ error: 'Teacher record not found' });
    }

    const resolvedDays = await resolveTeacherRange(idn, fromDate, toDate);
    const timingSets = await getTimingSets();
    const forenoon = await forenoonPeriods();
    const affectedSlots = [];

    for (const dayObj of resolvedDays) {
      if (dayObj.isHoliday) continue;

      for (const slot of (dayObj.slots || [])) {
        // Keep only owned, scheduled slots (automatically ignores cancelled, substituted, holiday, leave)
        if (slot.role !== 'owner' || slot.status !== 'scheduled') {
          continue;
        }

        // Of a double class or lab, only the periods the teacher is away for need cover
        const all = expandPeriodNumbers(slot.periodNumber, slot.span, slot.periods);
        const away = all.filter(p => (!targetPeriods.length || targetPeriods.includes(p)) && leaveCovers({ slot: slotType }, p, forenoon));
        if (!away.length) continue;
        const pNum = away[0];
        const span = away[away.length - 1] - pNum + 1;
        let { start, end } = slot;
        if (away.length < all.length) {
          const tSet = timingSets.find(ts => (slot.timingSetCode && ts.code === slot.timingSetCode) || (slot.timingSetName && ts.name === slot.timingSetName))
            || timingSets.find(ts => ts.isDefault)
            || timingSets[0];
          ({ startTime: start, endTime: end } = TTTime.getSlotInterval({ day: slot.day, period: pNum, span }, tSet));
        }

        affectedSlots.push({
          date: slot.date,
          day: dayObj.dayFull || slot.day,
          periodNumber: pNum,
          span,
          periods: away,
          isLab: Boolean(slot.isLab || slot.type === 'Lab'),
          classId: slot.classId,
          className: slot.className,
          subjectId: slot.subjectId,
          subjectName: slot.subjectName,
          subjectCode: slot.subjectCode || '',
          hallNo: slot.room || '',
          start,
          end,
          timingSetName: slot.timingSetName || '',
          slotKey: `${dayObj.dayFull || slot.day}_${pNum}`,
          currentSubstitute: slot.substituteTeacher || ''
        });
      }
    }

    affectedSlots.sort((a, b) => a.date.localeCompare(b.date) || a.periodNumber - b.periodNumber);

    res.json({
      teacherTrackId: idn.trackId,
      teacherName: idn.fullName,
      fromDate,
      toDate,
      slotType,
      slotsCount: affectedSlots.length,
      affectedSlots
    });
  } catch (err) {
    console.error('Affected slots error:', err);
    return next(err);
  }
}));

// POST /api/leave/teacher/apply — Teacher applies for leave with substitutions or saves draft
// POST /api/leave/teacher/apply — Teacher applies for leave with substitutions or saves draft
router.post('/teacher/apply', authMiddleware, staffLeaveGuard, validate(S['POST /teacher/apply']), asyncHandler(async (req, res, next) => {
  try {
    if (req.user.role !== 'teacher' && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Teachers only' });
    }

    const { category, leaveType, slot, fromDate, toDate, reason, isEmergency, substitutions, isDraft, draftId } = req.body;
    const isDraftMode = Boolean(isDraft);

    if (!fromDate || !/^\d{4}-\d{2}-\d{2}$/.test(fromDate)) {
      return res.status(400).json({ error: 'Valid start date (YYYY-MM-DD) is required' });
    }
    const effectiveEndDate = toDate && /^\d{4}-\d{2}-\d{2}$/.test(toDate) ? toDate : fromDate;
    if (effectiveEndDate < fromDate) {
      return res.status(400).json({ error: 'End date (To Date) cannot be earlier than Start date (From Date)' });
    }

    const todayIST = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    if (!isEmergency && !isDraftMode && fromDate < todayIST) {
      return res.status(400).json({ error: 'Leave cannot be applied for past dates unless marked as Emergency Leave' });
    }

    if (!isDraftMode && (!reason || !reason.trim())) {
      return res.status(400).json({ error: 'Reason is required' });
    }

    let dates;
    try {
      dates = getDatesInRange(fromDate, effectiveEndDate, { maxDays: 60, label: 'Leave' });
    } catch (rangeErr) {
      return res.status(rangeErr.status || 400).json({ error: rangeErr.message });
    }
    const normCoverage = slot === 'FN' ? 'fn' : (slot === 'AN' ? 'an' : (slot === 'Custom Hours' || slot === 'periods' ? 'periods' : 'full_day'));
    const byPeriod = normCoverage === 'periods';
    // Single periods: the listed ones, else those the substitutes are asked for. They use up no leave days (LD7).
    const listed = Array.isArray(req.body.periods) && req.body.periods.length ? req.body.periods : (substitutions || []).map(s => s.periodNumber);
    const periods = byPeriod ? [...new Set(listed.map(Number))].sort((a, b) => a - b) : [];
    if (byPeriod && !isDraftMode && !periods.length) {
      return res.status(400).json({ error: 'Choose the periods this request is for.' });
    }
    const storedSlot = byPeriod ? 'Custom Hours' : (slot || 'Full Day');
    const forenoon = await forenoonPeriods();
    const isAway = (p) => leaveCovers({ coverage: normCoverage, periods }, Number(p), forenoon);
    const workingDays = byPeriod ? 0 : await countWorkingLeaveDays(dates, req.user.deptCode || '');
    const daysCount = byPeriod ? 0 : (slot === 'FN' || slot === 'AN' || category === 'Permission' ? (0.5 * workingDays) : workingDays);

    const settingsMap = await getSettings(['teachers', 'substitution']);
    const teacherCfg = settingsMap?.teachers || {};
    const subCfg = settingsMap?.substitution || {};
    if (byPeriod && teacherCfg.allowPeriodLeave === false) {
      return res.status(400).json({ error: 'Period-wise / custom-hour faculty leave is disabled by institutional policy.' });
    }
    const maxCons = Number(teacherCfg.maxConsecutiveLeaveDays ?? 3);
    if (!isDraftMode && !isEmergency && maxCons > 0 && dates.length > maxCons) {
      return res.status(400).json({ error: `Faculty leave cannot exceed ${maxCons} consecutive day(s).` });
    }
    const medThresh = Number(teacherCfg.medicalDocThresholdDays ?? 3);
    const hasDocEarly = Boolean(req.body.document?.driveFileId || req.body.document?.webViewLink || req.body.document?.url);
    if (!isDraftMode && !isEmergency && /medical|ml/i.test(String(leaveType || '')) && medThresh >= 0 && daysCount > medThresh && !hasDocEarly) {
      return res.status(400).json({ error: `Medical certificate is required for Medical Leave exceeding ${medThresh} day(s).` });
    }

    // Resolve Teacher
    const teacher = await M.Teacher.findOne({
      $or: [
        { _id: mongoose.isValidObjectId(req.user._id) ? req.user._id : undefined },
        { trackId: req.user.trackId },
        { username: req.user.username }
      ].filter(Boolean)
    }).lean();

    if (!teacher) return res.status(404).json({ error: 'Teacher record not found' });

    // Validate substitutions list against production resolver (expand multi-period blocks into 1 entry per period)
    const validSubs = [];
    const seenSubKeys = new Set();
    const idn = await getTeacherIdentity(req.user);
    const resolvedDaysCache = idn ? await resolveTeacherRange(idn, fromDate, effectiveEndDate) : [];
    const ownedSlotPeriodsMap = new Map();
    const ownedSlotByKey = new Map();
    resolvedDaysCache.forEach(d => {
      (d.slots || []).forEach(s => {
        if (s.role === 'owner' && s.status === 'scheduled') {
          const pList = expandPeriodNumbers(s.periodNumber, s.span, s.periods);
          pList.forEach(p => {
            const exact = `${s.date}_${p}_${String(s.classId || '')}`;
            const generic = `${s.date}_${p}`;
            ownedSlotByKey.set(exact, s);
            ownedSlotByKey.set(generic, s);
          });
          ownedSlotPeriodsMap.set(`${s.date}_${Number(s.periodNumber)}_${String(s.classId || '')}`, pList);
          ownedSlotPeriodsMap.set(`${s.date}_${Number(s.periodNumber)}`, pList);
        }
      });
    });

    if (Array.isArray(substitutions) && substitutions.length > 0) {
      if (!idn) return res.status(404).json({ error: 'Teacher identity not resolved' });

      const subTrackIds = [...new Set(substitutions.map(s => s && s.substituteTeacherTrackId).filter(Boolean))];
      const subDocs = subTrackIds.length
        ? await M.Teacher.find({ trackId: { $in: subTrackIds }, status: { $ne: 'Inactive' } }).select('_id trackId').lean()
        : [];
      const subDocByTrack = new Map(subDocs.map(d => [String(d.trackId), d]));

      for (const s of substitutions) {
        if (!s.substituteTeacherTrackId || !s.substituteTeacherName) continue;
        if (String(s.substituteTeacherTrackId) === String(teacher.trackId)) {
          return res.status(400).json({ error: 'You cannot assign yourself as a substitute teacher.' });
        }
        const subDoc = subDocByTrack.get(String(s.substituteTeacherTrackId));
        if (!subDoc) {
          return res.status(400).json({ error: `Substitute teacher ${s.substituteTeacherTrackId} not found or inactive.` });
        }
        const pNum = Number(s.periodNumber);
        const keyExact = `${s.date}_${pNum}_${String(s.classId || '')}`;
        const keyGeneric = `${s.date}_${pNum}`;
        const matchedSlot = ownedSlotByKey.get(keyExact) || ownedSlotByKey.get(keyGeneric);
        if (!matchedSlot) {
          return res.status(400).json({
            error: `Invalid substitution: slot on ${s.date} (Period ${pNum}) does not exist or does not belong to you.`
          });
        }

        // Expand multi-period blocks ONLY when caller passed a single start entry without explicit per-period entries
        const hasBlockSpan = Number(s.span) > 1 || (Array.isArray(s.periods) && s.periods.length > 1);
        const blockPeriods = ownedSlotPeriodsMap.get(keyExact) || ownedSlotPeriodsMap.get(keyGeneric) || [pNum];
        const hasExplicitSplit = !hasBlockSpan && blockPeriods.length > 1 && substitutions.some(other =>
          other !== s &&
          other &&
          other.date === s.date &&
          blockPeriods.includes(Number(other.periodNumber)) &&
          (!s.classId || !other.classId || String(other.classId) === String(s.classId))
        );
        const targetPeriods = hasBlockSpan
          ? expandPeriodNumbers(pNum, s.span, s.periods)
          : ((Number(s.span) === 1 || hasExplicitSplit) ? [pNum] : blockPeriods);

        for (const tp of targetPeriods) {
          if (!isAway(tp)) continue; // the teacher takes this period
          const dedupeKey = `${s.date}_${tp}_${String(s.classId || matchedSlot.classId || '')}`;
          if (seenSubKeys.has(dedupeKey)) continue;
          seenSubKeys.add(dedupeKey);
          validSubs.push({
            date: s.date,
            day: s.day || matchedSlot.dayFull || '',
            periodNumber: tp,
            classId: s.classId || matchedSlot.classId || null,
            className: s.className || matchedSlot.className || '',
            subjectName: s.subjectName || matchedSlot.subjectName || '',
            subjectCode: s.subjectCode || matchedSlot.subjectCode || '',
            hallNo: s.hallNo || matchedSlot.room || '',
            substituteTeacherId: s.substituteTeacherId || subDoc._id || null,
            substituteTeacherTrackId: s.substituteTeacherTrackId,
            substituteTeacherName: s.substituteTeacherName,
            status: 'pending',
            notes: s.notes || ''
          });
        }
      }
    }

    if (!isDraftMode && !isEmergency && teacherCfg.requireSubstitution !== false) {
      const uncovered = [];
      for (const d of resolvedDaysCache) {
        if (d.isHoliday) continue;
        for (const s of (d.slots || [])) {
          if (s.role !== 'owner' || s.status !== 'scheduled') continue;
          const pList = expandPeriodNumbers(s.periodNumber, s.span, s.periods);
          for (const p of pList) {
            if (!isAway(p)) continue;
            const exact = `${s.date}_${p}_${String(s.classId || '')}`;
            const covered = seenSubKeys.has(exact) || validSubs.some(vs => vs.date === s.date && Number(vs.periodNumber) === p);
            if (!covered) uncovered.push(`${s.date} P${p}${s.className ? ' (' + s.className + ')' : ''}`);
          }
        }
      }
      if (uncovered.length > 0) {
        return res.status(400).json({
          error: `Period substitutions are required for all scheduled classes during your leave. Missing cover for: ${uncovered.slice(0, 6).join(', ')}${uncovered.length > 6 ? ` (+${uncovered.length - 6} more)` : ''}.`
        });
      }
    }
    if (!isDraftMode && !isEmergency && subCfg.requireAcceptBeforeSubmit === true && validSubs.some(s => s.status && s.status !== 'accepted')) {
      return res.status(400).json({ error: 'All requested substitutes must accept before submitting faculty leave.' });
    }

    const isHod = teacher.isHod || (Array.isArray(teacher.specials) && teacher.specials.some(s => s.option === 'isHod' || s.option === 'isHOD'));

    let initialStatus = 'Pending';
    let initialEscalation = 'hod';
    let initialHodStatus = 'Pending';
    let initialPrincipalStatus = 'Pending'; // Default: ALL leaves require HOD AND Principal approval

    if (isDraftMode) {
      initialStatus = 'draft';
      initialEscalation = 'hod';
      initialHodStatus = 'Pending';
      initialPrincipalStatus = 'Pending';
    } else if (isHod) {
      // HOD's own leave has no departmental HOD, goes straight to Principal
      initialStatus = 'pending_principal';
      initialEscalation = 'principal';
      initialHodStatus = 'N/A';
      initialPrincipalStatus = 'Pending';
    } else if (isEmergency) {
      // Emergency leave: Requires ONLY HOD approval (Except emergency - LD9 emergency single-tier)
      initialStatus = 'Pending';
      initialEscalation = 'hod';
      initialHodStatus = 'Pending';
      initialPrincipalStatus = 'N/A';
    } else {
      // Regular leave: Requires BOTH HOD AND Principal approval
      initialStatus = 'Pending';
      initialEscalation = 'hod';
      initialHodStatus = 'Pending';
      initialPrincipalStatus = 'Pending';
    }

    let leaveReq = null;
    if (draftId) {
      leaveReq = await facultyLeaveById(draftId, { teacherTrackId: teacher.trackId, status: 'draft' });
    }

    if (leaveReq) {
      // Update existing draft document
      leaveReq.category = category || 'Leave';
      leaveReq.leaveType = leaveType || 'Casual Leave';
      leaveReq.slot = storedSlot;
      leaveReq.coverage = normCoverage;
      leaveReq.periods = periods;
      leaveReq.fromDate = fromDate;
      leaveReq.toDate = effectiveEndDate;
      leaveReq.dates = dates;
      leaveReq.daysCount = daysCount;
      leaveReq.reason = (reason || (isDraftMode ? 'Draft' : '')).trim();
      leaveReq.isEmergency = Boolean(isEmergency);
      leaveReq.status = initialStatus;
      leaveReq.escalationLevel = initialEscalation;
      leaveReq.hodStatus = initialHodStatus;
      leaveReq.principalStatus = initialPrincipalStatus;
      leaveReq.substitutions = validSubs;
      leaveReq.substituteTeacherTrackId = validSubs[0]?.substituteTeacherTrackId || '';
      leaveReq.substituteTeacherName = validSubs.map(s => s.substituteTeacherName).join(', ');
      await leaveReq.save();
    } else {
      const requestId = await getNextRequestId('FL');
      leaveReq = await M.TeacherLeaveRequest.create({
        requestId,
        teacherId: teacher._id,
        teacherTrackId: teacher.trackId,
        teacherName: nameOf(teacher),
        employeeNo: teacher.employeeNo || '',
        deptId: teacher.deptId,
        deptCode: teacher.deptCode || '',
        deptName: teacher.department || '',
        category: category || 'Leave',
        leaveType: leaveType || 'Casual Leave',
        slot: storedSlot,
        coverage: normCoverage,
        periods,
        fromDate,
        toDate: effectiveEndDate,
        dates,
        daysCount,
        reason: (reason || (isDraftMode ? 'Draft' : '')).trim(),
        isEmergency: Boolean(isEmergency),
        status: initialStatus,
        escalationLevel: initialEscalation,
        hodStatus: initialHodStatus,
        principalStatus: initialPrincipalStatus,
        substitutions: validSubs,
        substituteTeacherTrackId: validSubs[0]?.substituteTeacherTrackId || '',
        substituteTeacherName: validSubs.map(s => s.substituteTeacherName).join(', ')
      });
    }

    if (isDraftMode) {
      await logLeave(req, nameOf(teacher), 'teacher', 'info', 'Teacher Leave Draft Saved', `Saved draft for ${leaveReq.category} [${leaveReq.requestId}] from ${fromDate} to ${effectiveEndDate}`, {
        module: 'teacher',
        subType: 'leave-draft',
        leaveRequestId: leaveReq._id,
        requestId: leaveReq.requestId
      });

      return res.status(200).json({
        success: true,
        ok: true,
        isDraft: true,
        message: 'Leave application draft saved successfully.',
        leaveRequest: leaveReq,
        requestId: leaveReq.requestId
      });
    }

    // Regular submission — Notify approver, substitutes, and audit log concurrently
    const notifyTasks = [];
    if (isHod) {
      const principalUser = await findPrincipalUser();
      if (principalUser) {
        notifyTasks.push(tell('leave.requested', {
          type: 'leave-request',
          leaveRequestId: leaveReq._id,
          from: nameOf(teacher),
          fromRole: 'hod',
          toUserId: principalUser._id,
          message: `HOD ${teacher.fullName} submitted a leave request [${leaveReq.requestId}] (${fromDate} to ${effectiveEndDate}) awaiting your final approval.`,
          priority: isEmergency ? 'High' : 'Normal'
        }, { reason: 'chosen', subject: { kind: 'facultyLeavePrincipal', id: leaveReq._id } }));
      }
    } else {
      // Notify HOD
      const deptFilters = deptFiltersOf(teacher);
      let hodTeacher = null;
      if (deptFilters.length > 0) {
        hodTeacher = await M.Teacher.findOne({
          'specials.option': { $in: ['isHod', 'isHOD'] },
          $or: deptFilters
        }).lean();
      }

      if (hodTeacher) {
        const msgPrefix = isEmergency ? 'EMERGENCY Leave: ' : '';
        notifyTasks.push(tell('leave.requested', {
          type: 'leave-request',
          leaveRequestId: leaveReq._id,
          from: nameOf(teacher),
          fromRole: 'teacher',
          toTeacherId: hodTeacher._id,
          toTeacherTrackId: hodTeacher.trackId,
          toTeacherName: nameOf(hodTeacher),
          message: `${msgPrefix}${teacher.fullName} submitted a ${leaveReq.category} request [${leaveReq.requestId}] (${fromDate} to ${effectiveEndDate}) with ${validSubs.length} substitutions.`,
          priority: isEmergency ? 'High' : 'Normal'
        }, { reason: 'hod_of', subject: { kind: 'facultyLeaveHod', id: leaveReq._id } }));
      }
    }

    notifyTasks.push(
      requestNotices.askSubstitutes(leaveReq).catch(err => console.warn('[notify] askSubstitutes failed', err.name)),
      logLeave(req, nameOf(teacher), 'teacher', 'info', 'Teacher Leave Applied', `Applied for ${leaveReq.category} [${leaveReq.requestId}] from ${fromDate} to ${effectiveEndDate} with ${validSubs.length} substitutions`, {
        module: 'teacher',
        subType: 'leave-apply',
        leaveRequestId: leaveReq._id,
        requestId: leaveReq.requestId,
        substitutionsCount: validSubs.length
      }).catch(err => console.warn('[logLeave] failed', err.name))
    );
    await Promise.allSettled(notifyTasks);

    res.status(201).json({
      success: true,
      ok: true,
      isDraft: false,
      message: 'Faculty leave request submitted successfully.',
      leaveRequest: leaveReq,
      requestId: leaveReq.requestId
    });
  } catch (err) {
    console.error('Teacher leave apply error:', err);
    return next(err);
  }
}));

// GET /api/leave/teacher/my-requests or /faculty/my-requests — Teacher's own leave requests
router.get(['/teacher/my-requests', '/faculty/my-requests'], authMiddleware, staffLeaveGuard, validate(S['GET /teacher/my-requests']), asyncHandler(async (req, res) => {
  if (req.user.role !== 'teacher' && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Teachers only' });
  }

  const teacher = await M.Teacher.findOne({
    $or: [
      { _id: mongoose.isValidObjectId(req.user._id) ? req.user._id : undefined },
      { trackId: req.user.trackId },
      { username: req.user.username }
    ].filter(Boolean)
  }).lean();

  const filter = {
    $or: [
      { teacherId: teacher?._id || req.user._id },
      { teacherTrackId: teacher?.trackId || req.user.trackId }
    ]
  };

  const requests = await M.TeacherLeaveRequest.find(filter)
    .sort({ createdAt: -1 })
    .lean();

  res.json(requests);
}));

// PUT /api/leave/teacher/cancel/:id — Teacher cancels a pending request
// PUT /api/leave/teacher/cancel/:id — Teacher cancels pending or draft faculty leave
router.put('/teacher/cancel/:id', authMiddleware, staffLeaveGuard, validate(S['PUT /teacher/cancel/:id']), asyncHandler(async (req, res) => {
  const leaveReq = await facultyLeaveById(req.params.id);
  if (!leaveReq) return res.status(404).json({ error: 'Request not found' });

  if (String(leaveReq.teacherId) !== String(req.user._id) && leaveReq.teacherTrackId !== req.user.trackId && !isSudoAdmin(req.user)) {
    return res.status(403).json({ error: 'Unauthorized to cancel this request' });
  }

  if (!['Pending', 'pending_hod', 'pending_principal', 'draft'].includes(leaveReq.status)) {
    return res.status(400).json({ error: 'Only pending or draft requests can be cancelled' });
  }

  leaveReq.status = 'Cancelled';
  if (Array.isArray(leaveReq.substitutions)) {
    for (const sub of leaveReq.substitutions) {
      const st = String(sub.status || '').toLowerCase();
      if (['pending', 'requested', 'accepted', 'confirmed'].includes(st)) {
        sub.status = 'released';
      }
    }
    leaveReq.markModified('substitutions');
  }
  await leaveReq.save();
  await releaseSubstitutionsFromMatrices({ leaveReq, actor: req.user });
  await requestNotices.facultyLeaveClosed(leaveReq, { archive: true, off: true });

  await logLeave(req, req.user.name, 'teacher', 'info', 'Teacher Leave Cancelled', `Cancelled leave request for ${leaveReq.fromDate}`, { module: 'teacher', subType: 'leave-cancel' });

  res.json({ success: true, leaveRequest: leaveReq });
}));

// ─
// ─
// STAGE 6: FACULTY LEAVE & SUBSTITUTIONS WORKFLOW (L7 & L8)
// ─

// GET /api/leave/policy — Get department leave policy
router.get('/policy', authMiddleware, staffLeaveGuard, validate(S['GET /policy']), asyncHandler(async (req, res) => {
  const deptCode = sanitizeToString(req.query.deptCode || req.query.dept);
  const isPrincipal = !isSudoAdmin(req.user) && req.user.role !== 'sudo' && Boolean(isPrincipalUser(req.user) || req.user.isPrincipal);
  if (isPrincipal && !deptCode) {
    const policies = await M.FacultyLeavePolicy.find({}).lean();
    return res.json({ ok: true, policies });
  }
  const targetDept = deptCode || req.user.deptCode;
  const settingsMap = await getSettings(['teachers']);
  const teacherDefaults = settingsMap?.teachers || {};

  let policy = await M.FacultyLeavePolicy.findOne({ deptCode: String(targetDept || '').toUpperCase() }).lean();
  if (!policy) {
    policy = {
      deptCode: String(targetDept || '').toUpperCase(),
      annualLeaveQuota: teacherDefaults.annualLeaveQuota !== undefined ? Number(teacherDefaults.annualLeaveQuota) : 15,
      allowances: {
        casualLeave: teacherDefaults.casualLeaveAllowance !== undefined ? Number(teacherDefaults.casualLeaveAllowance) : 12,
        medicalLeave: teacherDefaults.medicalLeaveAllowance !== undefined ? Number(teacherDefaults.medicalLeaveAllowance) : 10,
        earnedLeave: teacherDefaults.earnedLeaveAllowance !== undefined ? Number(teacherDefaults.earnedLeaveAllowance) : 15
      },
      carryForwardEarned: teacherDefaults.carryForward !== undefined ? Boolean(teacherDefaults.carryForward) : true,
      medicalDocThresholdDays: teacherDefaults.medicalDocThresholdDays !== undefined ? Number(teacherDefaults.medicalDocThresholdDays) : 3,
      maxConsecutiveLeaveDays: teacherDefaults.maxConsecutiveLeaveDays !== undefined ? Number(teacherDefaults.maxConsecutiveLeaveDays) : 3,
      requireSubstitution: teacherDefaults.requireSubstitution !== undefined ? Boolean(teacherDefaults.requireSubstitution) : true,
      allowPeriodLeave: teacherDefaults.allowPeriodLeave !== undefined ? Boolean(teacherDefaults.allowPeriodLeave) : true,
      autoEscalatePrincipal: teacherDefaults.autoEscalatePrincipal !== undefined ? Boolean(teacherDefaults.autoEscalatePrincipal) : false,
      revision: 1,
      isDefault: true
    };
  } else {
    // Ensure defaults for any missing fields in existing record
    if (policy.annualLeaveQuota === undefined) policy.annualLeaveQuota = teacherDefaults.annualLeaveQuota ?? 15;
    if (policy.maxConsecutiveLeaveDays === undefined) policy.maxConsecutiveLeaveDays = teacherDefaults.maxConsecutiveLeaveDays ?? 3;
    if (policy.requireSubstitution === undefined) policy.requireSubstitution = teacherDefaults.requireSubstitution ?? true;
    if (policy.allowPeriodLeave === undefined) policy.allowPeriodLeave = teacherDefaults.allowPeriodLeave ?? true;
    if (policy.autoEscalatePrincipal === undefined) policy.autoEscalatePrincipal = teacherDefaults.autoEscalatePrincipal ?? false;
    if (policy.carryForwardEarned === undefined) policy.carryForwardEarned = teacherDefaults.carryForward ?? true;
    if (policy.medicalDocThresholdDays === undefined) policy.medicalDocThresholdDays = teacherDefaults.medicalDocThresholdDays ?? 3;
  }
  res.json({ ok: true, policy, defaults: teacherDefaults });
}));

// PUT /api/leave/policy — HOD modifies department leave policy (creates new revision)
router.put('/policy', authMiddleware, staffLeaveGuard, validate(S['PUT /policy']), asyncHandler(async (req, res, next) => {
  try {
    const {
      deptCode,
      allowances,
      annualLeaveQuota,
      carryForwardEarned,
      carryForward,
      allowCarryForward,
      medicalDocThresholdDays,
      maxConsecutiveLeaveDays,
      requireSubstitution,
      allowPeriodLeave,
      autoEscalatePrincipal,
      reason
    } = req.body;
    const cleanDept = String(deptCode || req.user.deptCode || '').toUpperCase().trim();
    if (!cleanDept) {
      return res.status(400).json({ error: 'deptCode is required' });
    }

    // Acting HOD check: Acting HOD cannot change policy per LD8 / Permission Matrix
    const today = await todayInInstitutionTz();
    const actingRole = await M.ActingRole.findOne({
      holderTrackId: req.user.trackId,
      role: 'hod',
      status: { $in: ['active', 'pending'] },
      from: { $lte: today },
      to: { $gte: today }
    }).lean();

    const isPrincipalStrict = !isSudoAdmin(req.user) && req.user.role !== 'sudo' && Boolean(isPrincipalUser(req.user) || req.user.isPrincipal);
    if (actingRole && !isPrincipalStrict) {
      return res.status(403).json({ error: 'Acting HOD is not permitted to modify department leave policy' });
    }

    const isHodForDept = (req.user.isHod && String(req.user.deptCode || '').toUpperCase() === cleanDept) ||
      isPrincipalStrict;
    if (!isHodForDept) {
      return res.status(403).json({ error: `Only the HOD of ${cleanDept} or Principal can modify policy` });
    }
    // The Sudo Admin can take this right away from HODs (Controller, Management, Rights)
    if (!isPrincipalStrict && !controllerRights.resolve('hod', await getSetting('controllerRights')).setDeptLeavePolicy) {
      return res.status(403).json({ error: 'The Sudo Admin has turned off changing the leave policy for HODs' });
    }

    const settingsMap = await getSettings(['teachers']);
    const teacherDefaults = settingsMap?.teachers || {};

    const resolvedCarryForward = carryForwardEarned !== undefined ? Boolean(carryForwardEarned) :
      (carryForward !== undefined ? Boolean(carryForward) :
      (allowCarryForward !== undefined ? Boolean(allowCarryForward) : (teacherDefaults.carryForward ?? true)));

    let policy = await M.FacultyLeavePolicy.findOne({ deptCode: cleanDept });
    if (!policy) {
      policy = new M.FacultyLeavePolicy({
        deptCode: cleanDept,
        annualLeaveQuota: annualLeaveQuota !== undefined ? Number(annualLeaveQuota) : (teacherDefaults.annualLeaveQuota ?? 15),
        allowances: {
          casualLeave: allowances?.casualLeave !== undefined ? Number(allowances.casualLeave) : (teacherDefaults.casualLeaveAllowance ?? 12),
          medicalLeave: allowances?.medicalLeave !== undefined ? Number(allowances.medicalLeave) : (teacherDefaults.medicalLeaveAllowance ?? 10),
          earnedLeave: allowances?.earnedLeave !== undefined ? Number(allowances.earnedLeave) : (teacherDefaults.earnedLeaveAllowance ?? 15)
        },
        carryForwardEarned: resolvedCarryForward,
        medicalDocThresholdDays: medicalDocThresholdDays !== undefined ? Number(medicalDocThresholdDays) : (teacherDefaults.medicalDocThresholdDays ?? 3),
        maxConsecutiveLeaveDays: maxConsecutiveLeaveDays !== undefined ? Number(maxConsecutiveLeaveDays) : (teacherDefaults.maxConsecutiveLeaveDays ?? 3),
        requireSubstitution: requireSubstitution !== undefined ? Boolean(requireSubstitution) : (teacherDefaults.requireSubstitution ?? true),
        allowPeriodLeave: allowPeriodLeave !== undefined ? Boolean(allowPeriodLeave) : (teacherDefaults.allowPeriodLeave ?? true),
        autoEscalatePrincipal: autoEscalatePrincipal !== undefined ? Boolean(autoEscalatePrincipal) : (teacherDefaults.autoEscalatePrincipal ?? false),
        revision: 1,
        revisedBy: {
          trackId: req.user.trackId || String(req.user._id),
          name: nameOf(req.user),
          role: isSudoAdmin(req.user) ? 'admin' : (req.user.isPrincipal ? 'principal' : 'hod')
        },
        history: []
      });
    } else {
      // BUG-092: Record each reason on the revision it actually caused (apply updates first, then archive the resulting revision)
      const prevSnapshot = {
        revision: policy.revision,
        annualLeaveQuota: policy.annualLeaveQuota,
        allowances: { ...policy.allowances.toObject() },
        carryForwardEarned: policy.carryForwardEarned,
        medicalDocThresholdDays: policy.medicalDocThresholdDays,
        maxConsecutiveLeaveDays: policy.maxConsecutiveLeaveDays,
        requireSubstitution: policy.requireSubstitution,
        allowPeriodLeave: policy.allowPeriodLeave,
        autoEscalatePrincipal: policy.autoEscalatePrincipal,
        revisedBy: { ...policy.revisedBy },
        revisedAt: policy.revisedAt,
        reason: 'Initial / prior policy version'
      };
      if (!Array.isArray(policy.history) || policy.history.length === 0) {
        policy.history.push(prevSnapshot);
      }

      policy.revision += 1;
      if (annualLeaveQuota !== undefined) policy.annualLeaveQuota = Number(annualLeaveQuota);
      if (allowances?.casualLeave !== undefined) policy.allowances.casualLeave = Number(allowances.casualLeave);
      if (allowances?.medicalLeave !== undefined) policy.allowances.medicalLeave = Number(allowances.medicalLeave);
      if (allowances?.earnedLeave !== undefined) policy.allowances.earnedLeave = Number(allowances.earnedLeave);
      if (carryForwardEarned !== undefined || carryForward !== undefined || allowCarryForward !== undefined) {
        policy.carryForwardEarned = resolvedCarryForward;
      }
      if (medicalDocThresholdDays !== undefined) policy.medicalDocThresholdDays = Number(medicalDocThresholdDays);
      if (maxConsecutiveLeaveDays !== undefined) policy.maxConsecutiveLeaveDays = Number(maxConsecutiveLeaveDays);
      if (requireSubstitution !== undefined) policy.requireSubstitution = Boolean(requireSubstitution);
      if (allowPeriodLeave !== undefined) policy.allowPeriodLeave = Boolean(allowPeriodLeave);
      if (autoEscalatePrincipal !== undefined) policy.autoEscalatePrincipal = Boolean(autoEscalatePrincipal);
      policy.revisedBy = {
        trackId: req.user.trackId || String(req.user._id),
        name: nameOf(req.user),
        role: isSudoAdmin(req.user) ? 'admin' : (req.user.isPrincipal ? 'principal' : 'hod')
      };
      policy.revisedAt = new Date();
      policy.history.push({
        revision: policy.revision,
        annualLeaveQuota: policy.annualLeaveQuota,
        allowances: { ...policy.allowances.toObject() },
        carryForwardEarned: policy.carryForwardEarned,
        medicalDocThresholdDays: policy.medicalDocThresholdDays,
        maxConsecutiveLeaveDays: policy.maxConsecutiveLeaveDays,
        requireSubstitution: policy.requireSubstitution,
        allowPeriodLeave: policy.allowPeriodLeave,
        autoEscalatePrincipal: policy.autoEscalatePrincipal,
        revisedBy: { ...policy.revisedBy },
        revisedAt: policy.revisedAt,
        reason: reason || 'Policy revised by Department Controller'
      });
    }

    await policy.save();

    await logLeave(req, nameOf(req.user), 'controller', 'info', 'Leave Policy Updated', `Updated department leave policy for ${cleanDept} (Revision ${policy.revision})`, { deptCode: cleanDept, revision: policy.revision });

    res.json({ ok: true, message: 'Department leave policy updated successfully', policy });
  } catch (err) {
    console.error('Update leave policy error:', err);
    return next(err);
  }
}));

// GET /api/leave/balance — Get leave balance and LOP status for faculty member
router.get('/balance', authMiddleware, staffLeaveGuard, validate(S['GET /balance']), asyncHandler(async (req, res, next) => {
  try {
    let targetTrackId = req.user.trackId;
    if (req.query.teacherTrackId && (isSudoAdmin(req.user) || req.user.isHod || req.user.isPrincipal)) {
      targetTrackId = sanitizeToString(req.query.teacherTrackId);
    }
    const deptCode = sanitizeToString(req.query.deptCode || req.user.deptCode || '');
    const year = req.query.year ? Number(req.query.year) : null;

    const balanceData = await calculateFacultyLeaveBalance({
      teacherTrackId: targetTrackId,
      deptCode,
      year
    });

    res.json({ ok: true, data: balanceData });
  } catch (err) {
    console.error('Leave balance error:', err);
    return next(err);
  }
}));

async function handleApplyFacultyLeave(req, res, next) {
  try {
    if (req.user.role !== 'teacher' && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Faculty members only' });
    }

    const teacher = await M.Teacher.findOne({
      $or: [
        { trackId: req.user.trackId },
        { _id: mongoose.isValidObjectId(req.user._id) ? req.user._id : undefined }
      ].filter(Boolean)
    }).lean();

    if (!teacher) {
      return res.status(404).json({ error: 'Teacher record not found' });
    }

    const {
      leaveType = 'Casual Leave',
      coverage = 'full_day',
      periods = [],
      fromDate,
      toDate,
      reason,
      isEmergency = false,
      actingAdvisor = null,
      actingHod = null,
      document = null,
      substitutions = [],
      isDraft = false
    } = req.body;

    if (!fromDate || !/^\d{4}-\d{2}-\d{2}$/.test(fromDate)) {
      return res.status(400).json({ error: 'Valid fromDate (YYYY-MM-DD) is required' });
    }
    const effectiveToDate = toDate && /^\d{4}-\d{2}-\d{2}$/.test(toDate) ? toDate : fromDate;
    if (effectiveToDate < fromDate) {
      return res.status(400).json({ error: 'toDate cannot be before fromDate' });
    }
    if (!isDraft && (!reason || !reason.trim())) {
      return res.status(400).json({ error: 'Leave reason is required' });
    }

    let dates;
    try {
      dates = getDatesInRange(fromDate, effectiveToDate, { maxDays: 60, label: 'Faculty Leave' });
    } catch (rangeErr) {
      return res.status(rangeErr.status || 400).json({ error: rangeErr.message });
    }

    // Normalize coverage
    let normCoverage = 'full_day';
    const rawCov = String(coverage || req.body.slot || 'full_day').toLowerCase();
    if (rawCov.includes('period') || rawCov.includes('custom') || rawCov.includes('hour')) {
      normCoverage = 'periods';
    } else if (rawCov === 'fn' || rawCov.includes('forenoon')) {
      normCoverage = 'fn';
    } else if (rawCov === 'an' || rawCov.includes('afternoon')) {
      normCoverage = 'an';
    } else {
      normCoverage = 'full_day';
    }

    const forenoon = await forenoonPeriods();
    const isAway = (p) => leaveCovers({ coverage: normCoverage, periods }, Number(p), forenoon);

    // Calculate working daysCount (BUG-057: exclude Sundays & college/dept holidays)
    const workingFacDays = normCoverage === 'periods' ? 0 : await countWorkingLeaveDays(dates, teacher.deptCode || '');
    let daysCount = 0;
    if (normCoverage === 'periods') {
      daysCount = 0; // LD7: 0 units
    } else if (normCoverage === 'fn' || normCoverage === 'an') {
      daysCount = 0.5 * workingFacDays;
    } else {
      daysCount = workingFacDays;
    }

    const facSettings = await getSettings(['teachers', 'substitution']);
    const facTeacherCfg = facSettings?.teachers || {};
    const facSubCfg = facSettings?.substitution || {};
    if (normCoverage === 'periods' && facTeacherCfg.allowPeriodLeave === false) {
      return res.status(400).json({ error: 'Period-wise / custom-hour faculty leave is disabled by institutional policy.' });
    }
    const maxConsFac = Number(facTeacherCfg.maxConsecutiveLeaveDays ?? 3);
    if (!isDraft && !isEmergency && maxConsFac > 0 && dates.length > maxConsFac) {
      return res.status(400).json({ error: `Faculty leave cannot exceed ${maxConsFac} consecutive day(s).` });
    }
    const medThreshFac = Number(facTeacherCfg.medicalDocThresholdDays ?? 3);
    const hasFacDoc = Boolean(document && (document.driveFileId || document.webViewLink || document.url));
    if (!isDraft && !isEmergency && /medical|ml/i.test(String(leaveType || '')) && medThreshFac >= 0 && daysCount > medThreshFac && !hasFacDoc) {
      return res.status(400).json({ error: `Medical certificate is required for Medical Leave exceeding ${medThreshFac} day(s).` });
    }
    if (!isDraft && !isEmergency && facTeacherCfg.requireSubstitution !== false) {
      try {
        const idnFac = await getTeacherIdentity(req.user);
        if (idnFac) {
          const schedFac = await resolveTeacherRange(idnFac, fromDate, effectiveToDate);
          const coveredSet = new Set((substitutions || []).map(s => `${s.date}_${Number(s.periodNumber)}`));
          const uncovered = [];
          for (const d of schedFac) {
            if (d.isHoliday) continue;
            for (const s of (d.slots || [])) {
              if (s.role !== 'owner' || s.status !== 'scheduled') continue;
              const pList = expandPeriodNumbers(s.periodNumber, s.span, s.periods);
              for (const p of pList) {
                if (!isAway(p)) continue;
                if (!coveredSet.has(`${s.date}_${p}`)) {
                  uncovered.push(`${s.date} P${p}`);
                }
              }
            }
          }
          if (uncovered.length > 0) {
            return res.status(400).json({
              error: `Period substitutions are required for all scheduled classes before submitting faculty leave. Missing cover for: ${uncovered.slice(0, 6).join(', ')}.`
            });
          }
        }
      } catch (_) {}
    }
    if (!isDraft && !isEmergency && facSubCfg.requireAcceptBeforeSubmit === true && Array.isArray(substitutions) && substitutions.length > 0 && substitutions.some(s => !s.status || s.status !== 'accepted')) {
      return res.status(400).json({ error: 'All requested substitutes must accept before submitting faculty leave.' });
    }

    // Balance check & automatic LOP split calculation (LD6)
    const lopSplit = await splitLeaveDays(teacher.trackId, teacher.deptCode || teacher.department, leaveType, daysCount);

    // Check Class Advisor appointment requirement (LD16)
    const classAdvisorOf = await M.Class.findOne({
      $or: [
        { advisorTeacherId: teacher._id },
        { advisorTeacherTrackId: teacher.trackId }
      ]
    }).lean();

    const advisorTrackId = actingAdvisor?.teacherTrackId || actingAdvisor?.trackId || req.body.actingAdvisorTrackId;
    if (classAdvisorOf && !advisorTrackId && !isEmergency && !isDraft) {
      return res.status(400).json({
        error: `As Class Advisor of ${classAdvisorOf.name}, you must appoint an Acting Class Advisor for the leave period.`
      });
    }

    // Check HOD appointment requirement (LD16)
    const isHod = teacher.isHod || (Array.isArray(teacher.specials) && teacher.specials.some(s => s.option === 'isHod'));
    const hodTrackId = actingHod?.teacherTrackId || actingHod?.trackId || req.body.actingHodTrackId;
    if (isHod && !hodTrackId && !isEmergency && !isDraft) {
      return res.status(400).json({
        error: 'As HOD, you must appoint an Acting HOD for your leave period.'
      });
    }

    let finalActingAdvisor = null;
    if (advisorTrackId) {
      let advName = actingAdvisor?.teacherName || actingAdvisor?.name || req.body.actingAdvisorName;
      if (!advName) {
        const found = await M.Teacher.findOne({ trackId: advisorTrackId }).lean();
        if (found) advName = nameOf(found);
      }
      finalActingAdvisor = {
        classId: actingAdvisor?.classId || classAdvisorOf?._id || null,
        className: actingAdvisor?.className || classAdvisorOf?.name || '',
        teacherTrackId: advisorTrackId,
        teacherName: advName || advisorTrackId
      };
    }

    let finalActingHod = null;
    if (hodTrackId) {
      let hName = actingHod?.teacherName || actingHod?.name || req.body.actingHodName;
      if (!hName) {
        const found = await M.Teacher.findOne({ trackId: hodTrackId }).lean();
        if (found) hName = nameOf(found);
      }
      finalActingHod = {
        deptCode: teacher.deptCode || '',
        teacherTrackId: hodTrackId,
        teacherName: hName || hodTrackId
      };
    }

    // Format substitutions (always force server-side initial status 'requested' to prevent bypassing substitute acceptance)
    const formattedSubs = (substitutions || []).filter(s => isAway(s.periodNumber)).map(s => ({
      date: s.date,
      day: s.day || '',
      periodNumber: Number(s.periodNumber),
      classId: s.classId || null,
      className: s.className || '',
      subjectName: s.subjectName || '',
      subjectCode: s.subjectCode || '',
      hallNo: s.hallNo || '',
      substituteTeacherId: s.substituteTeacherId || null,
      substituteTeacherTrackId: s.substituteTeacherTrackId,
      substituteTeacherName: s.substituteTeacherName,
      status: 'requested',
      assignedBy: 'teacher',
      isUnresolved: Boolean(s.isUnresolved),
      notes: s.notes || ''
    }));

    const requestId = await getNextRequestId('FL');
    let initialStatus = 'pending_hod';
    let escalationLevel = 'hod';

    if (isDraft) {
      initialStatus = 'draft';
    } else if (isHod) {
      // HOD's own leave skips HOD stage and goes straight to Principal
      initialStatus = 'pending_principal';
      escalationLevel = 'principal';
    }

    const leaveReq = await M.TeacherLeaveRequest.create({
      requestId,
      teacherId: teacher._id,
      teacherTrackId: teacher.trackId,
      teacherName: nameOf(teacher),
      employeeNo: teacher.employeeNo || '',
      deptId: teacher.deptId,
      deptCode: teacher.deptCode || '',
      deptName: teacher.department || '',
      category: 'Leave',
      leaveType,
      slot: normCoverage === 'periods' ? 'Custom Hours' : (normCoverage === 'fn' ? 'FN' : (normCoverage === 'an' ? 'AN' : 'Full Day')),
      coverage: normCoverage,
      periods: Array.isArray(periods) ? periods.map(Number) : [],
      fromDate,
      toDate: effectiveToDate,
      dates,
      daysCount,
      balanceBreakdown: breakdownOf(lopSplit),
      reason: (reason || (isDraft ? 'Draft' : '')).trim(),
      isEmergency: Boolean(isEmergency),
      actingAdvisor: finalActingAdvisor,
      actingHod: finalActingHod,
      document: document ? {
        driveFileId: document.driveFileId || null,
        webViewLink: document.webViewLink || document.url || null,
        name: document.name || ''
      } : null,
      status: initialStatus,
      escalationLevel,
      hodStatus: isHod ? 'N/A' : (isDraft ? 'Pending' : 'Pending'),
      principalStatus: 'Pending',
      substitutions: formattedSubs,
      substituteTeacherTrackId: formattedSubs[0]?.substituteTeacherTrackId || '',
      substituteTeacherName: formattedSubs.map(s => s.substituteTeacherName).filter(Boolean).join(', '),
      history: [{
        action: isDraft ? 'draft_created' : 'applied',
        actorId: teacher.trackId,
        actorName: nameOf(teacher),
        actorRole: 'teacher',
        at: new Date(),
        comment: isDraft ? 'Saved leave application draft' : `Submitted leave application (${lopSplit.splitDescription})`
      }]
    });

    // Notify approver and substitutes if submitted
    if (!isDraft) {
      if (initialStatus === 'pending_principal') {
        // Notify Principal (isPrincipal special, fallback to Sudo Admin)
        const principalUser = await findPrincipalUser();
        if (principalUser) {
          await tell('leave.requested', {
            type: 'leave-request',
            from: nameOf(teacher),
            fromRole: 'hod',
            toUserId: principalUser._id,
            message: `HOD ${teacher.fullName} submitted a leave request (${fromDate} to ${effectiveToDate}) awaiting your final approval.`,
            priority: isEmergency ? 'High' : 'Normal'
          }, { reason: 'chosen', subject: { kind: 'facultyLeavePrincipal', id: leaveReq._id } });
        }
      } else {
        // Notify HOD (T11 lookup)
        const deptFilters = deptFiltersOf(teacher);
        const hodTeacher = await M.Teacher.findOne({
          'specials.option': { $in: ['isHod', 'isHOD'] },
          $or: deptFilters
        }).lean();

        if (hodTeacher) {
          await tell('leave.requested', {
            type: 'leave-request',
            from: nameOf(teacher),
            fromRole: 'teacher',
            toTeacherId: hodTeacher._id,
            toTeacherTrackId: hodTeacher.trackId,
            toTeacherName: nameOf(hodTeacher),
            message: `${teacher.fullName} submitted a leave request (${fromDate} to ${effectiveToDate}) with ${formattedSubs.length} substitutions.`,
            priority: isEmergency ? 'High' : 'Normal'
          }, { reason: 'hod_of', subject: { kind: 'facultyLeaveHod', id: leaveReq._id } });
        }
      }

      await requestNotices.askSubstitutes(leaveReq);
    }

    await logAction(
      teacher.trackId || teacher._id,
      nameOf(teacher),
      'teacher',
      isDraft ? 'Faculty Leave Draft Saved' : 'Faculty Leave Applied',
      `${isDraft ? 'Saved draft' : 'Applied'} for ${leaveType} from ${fromDate} to ${effectiveToDate}`,
      'attendance',
      'info',
      req.ip,
      req.user.sessionId,
      { requestId: leaveReq.requestId, daysCount, lopDays: lopSplit.lopDays }
    );

    return res.status(201).json({ ok: true, leaveRequest: leaveReq, lopSplit });
  } catch (err) {
    return next(err);
  }
}

// POST /api/leave/faculty — Apply for Faculty Leave (Wizard Step 4 submit or Step 2 draft)
router.post('/faculty', authMiddleware, staffLeaveGuard, validate(S['POST /faculty']), asyncHandler(async (req, res, next) => {
  return handleApplyFacultyLeave(req, res, next);
}));

// GET /api/leave/faculty/pending — Get faculty leaves pending review for HOD or Principal
router.get('/faculty/pending', authMiddleware, staffLeaveGuard, validate(S['GET /faculty/pending']), asyncHandler(async (req, res) => {
  const isPrincipal = !isSudoAdmin(req.user) && req.user.role !== 'sudo' && Boolean(isPrincipalUser(req.user) || req.user.isPrincipal);
  const filter = {};

  if (isPrincipal) {
    filter.status = { $in: ['pending_principal', 'Pending'] };
    if (req.query.deptCode) {
      filter.deptCode = String(req.query.deptCode).toUpperCase();
    }
  } else if (req.user.isHod) {
    filter.status = { $in: ['pending_hod', 'Pending'] };
    filter.escalationLevel = 'hod';
    if (req.user.deptCode) {
      filter.deptCode = String(req.user.deptCode).toUpperCase();
    }
  } else {
    return res.status(403).json({ error: 'HOD or Principal privileges required' });
  }

  const pendingRequests = await M.TeacherLeaveRequest.find(filter)
    .sort({ isEmergency: -1, createdAt: -1 })
    .lean();

  res.json({ ok: true, requests: pendingRequests });
}));

// GET /api/leave/faculty/:id — Get details of a single faculty leave request
router.get('/faculty/:id', authMiddleware, staffLeaveGuard, validate(S['GET /faculty/:id']), asyncHandler(async (req, res) => {
  const leaveReq = await facultyLeaveById(req.params.id).lean();

  if (!leaveReq) {
    return res.status(404).json({ error: 'Faculty leave request not found' });
  }

  const canView =
    isFacultyLeaveOwner(req.user, leaveReq) ||
    (!isSudoAdmin(req.user) && req.user.role !== 'sudo' && (req.user.isPrincipal || req.user.role === 'principal' || isPrincipalUser(req.user))) ||
    ((req.user.isHod || req.user.role === 'hod') && matchesUserDept(req.user, leaveReq));
  if (!canView) {
    return res.status(403).json({ error: 'Access denied: You are not authorized to view this faculty leave request' });
  }

  res.json({ ok: true, leaveRequest: leaveReq });
}));

// PUT /api/leave/faculty/:id — Update draft or returned faculty leave request
router.put('/faculty/:id', authMiddleware, staffLeaveGuard, validate(S['PUT /faculty/:id']), asyncHandler(async (req, res, next) => {
  try {
    const leaveReq = await facultyLeaveById(req.params.id);

    if (!leaveReq) return res.status(404).json({ error: 'Leave request not found' });
    if (!isFacultyLeaveOwner(req.user, leaveReq) && !isSudoAdmin(req.user)) {
      return res.status(403).json({ error: 'Unauthorized to edit this request' });
    }
    if (!['draft', 'returned'].includes(leaveReq.status)) {
      return res.status(400).json({ error: `Cannot edit request in status: ${leaveReq.status}` });
    }

    const {
      leaveType,
      coverage,
      periods,
      fromDate,
      toDate,
      reason,
      isEmergency,
      actingAdvisor,
      actingHod,
      document,
      substitutions
    } = req.body;

    if (fromDate) leaveReq.fromDate = fromDate;
    if (toDate) leaveReq.toDate = toDate;
    const effectiveToDate = leaveReq.toDate || leaveReq.fromDate;
    const dates = getDatesInRange(leaveReq.fromDate, effectiveToDate);
    leaveReq.dates = dates;

    if (coverage) leaveReq.coverage = coverage;
    if (periods) leaveReq.periods = Array.isArray(periods) ? periods.map(Number) : [];
    if (reason) leaveReq.reason = reason.trim();
    if (typeof isEmergency === 'boolean') leaveReq.isEmergency = isEmergency;
    if (leaveType) leaveReq.leaveType = leaveType;

    // Recalculate working daysCount (BUG-057)
    const workingEditDays = leaveReq.coverage === 'periods' ? 0 : await countWorkingLeaveDays(dates, leaveReq.deptCode || '');
    let daysCount = workingEditDays;
    if (leaveReq.coverage === 'periods') daysCount = 0;
    else if (leaveReq.coverage === 'fn' || leaveReq.coverage === 'an') daysCount = 0.5 * workingEditDays;
    leaveReq.daysCount = daysCount;

    // Recalculate balanceBreakdown
    const lopSplit = await splitLeaveDays(leaveReq.teacherTrackId, leaveReq.deptCode, leaveReq.leaveType, daysCount);
    leaveReq.balanceBreakdown = breakdownOf(lopSplit);

    if (actingAdvisor !== undefined) leaveReq.actingAdvisor = actingAdvisor;
    if (actingHod !== undefined) leaveReq.actingHod = actingHod;
    if (document !== undefined) leaveReq.document = document;
    if (substitutions !== undefined) leaveReq.substitutions = substitutions;

    addHistory(req, leaveReq, 'draft_updated', 'teacher', 'Updated draft details');

    await leaveReq.save();
    res.json({ ok: true, message: 'Draft updated successfully', leaveRequest: leaveReq, lopSplit });
  } catch (err) {
    console.error('Update faculty leave draft error:', err);
    return next(err);
  }
}));

// POST /api/leave/faculty/:id/submit — Submit draft leave request
router.post('/faculty/:id/submit', authMiddleware, staffLeaveGuard, validate(S['POST /faculty/:id/submit']), asyncHandler(async (req, res) => {
  const leaveReq = await facultyLeaveById(req.params.id);

  if (!leaveReq) return res.status(404).json({ error: 'Leave request not found' });
  if (!isFacultyLeaveOwner(req.user, leaveReq) && !isSudoAdmin(req.user)) {
    return res.status(403).json({ error: 'Unauthorized to submit this request' });
  }
  if (!['draft', 'returned'].includes(leaveReq.status)) {
    return res.status(400).json({ error: `Cannot submit request in status: ${leaveReq.status}` });
  }

  const isHod = req.user.isHod || (Array.isArray(req.user.specials) && req.user.specials.some(s => s.option === 'isHod'));
  leaveReq.status = isHod ? 'pending_principal' : 'pending_hod';
  leaveReq.escalationLevel = isHod ? 'principal' : 'hod';

  addHistory(req, leaveReq, 'submitted', 'teacher', 'Submitted leave request');

  await leaveReq.save();
  await requestNotices.facultyLeaveSubmitted(leaveReq);
  await requestNotices.askSubstitutes(leaveReq);
  res.json({ ok: true, message: 'Leave request submitted successfully', leaveRequest: leaveReq });
}));

// POST /api/leave/faculty/:id/withdraw — Withdraw/cancel faculty leave
router.post('/faculty/:id/withdraw', authMiddleware, staffLeaveGuard, validate(S['POST /faculty/:id/withdraw']), asyncHandler(async (req, res) => {
  const leaveReq = await facultyLeaveById(req.params.id);

  if (!leaveReq) return res.status(404).json({ error: 'Leave request not found' });
  if (!isFacultyLeaveOwner(req.user, leaveReq) && !isSudoAdmin(req.user)) {
    return res.status(403).json({ error: 'Unauthorized to withdraw this request' });
  }

  leaveReq.status = 'withdrawn';
  // Release any substitutions
  for (const sub of leaveReq.substitutions || []) sub.status = 'released';

  // Cancel acting roles if created
  await cancelActingRoles(leaveReq);

  addHistory(req, leaveReq, 'withdrawn', 'teacher', 'Withdrawn by applicant');

  await leaveReq.save();
  await releaseSubstitutionsFromMatrices({ leaveReq, actor: req.user });
  await requestNotices.facultyLeaveClosed(leaveReq, { archive: true, off: true });
  res.json({ ok: true, message: 'Leave request withdrawn', leaveRequest: leaveReq });
}));

// POST /api/leave/faculty/:id/hod-permit — HOD permits / recommends faculty leave to Principal
// POST /api/leave/faculty/:id/hod-permit — Forward leave to Principal
router.post('/faculty/:id/hod-permit', authMiddleware, staffLeaveGuard, validate(S['POST /faculty/:id/hod-permit']), asyncHandler(async (req, res) => {
  if (!req.user.isHod && req.user.role !== 'hod' && !isSudoAdmin(req.user)) {
    return res.status(403).json({ error: 'HOD or Sudo Admin authorization required' });
  }

  const leaveReq = await leaveForHod(req, res, 'permit');
  if (!leaveReq) return;

  const comment = sanitizeToString(req.body.comment || req.body.remarks || 'Permitted by HOD');
  leaveReq.status = 'pending_principal';
  leaveReq.escalationLevel = 'principal';
  leaveReq.hodStatus = 'Permitted';
  leaveReq.hodReviewedBy = nameOf(req.user);
  leaveReq.hodReviewedAt = new Date();
  leaveReq.hodRemarks = comment;

  addHistory(req, leaveReq, 'hod_permitted', 'hod', comment);

  await leaveReq.save();
  await settle({ kind: 'facultyLeaveHod', id: leaveReq._id });

  // Notify Principal
  await tell('leave.requested', {
    type: 'leave-request',
    from: nameOf(req.user),
    fromRole: 'hod',
    message: `HOD endorsed faculty leave for ${leaveReq.teacherName} (${leaveReq.fromDate} to ${leaveReq.toDate}). Awaiting your final approval.`,
    priority: leaveReq.isEmergency ? 'High' : 'Normal'
  }, { reason: 'chosen', params: { name: leaveReq.teacherName }, to: [require('../services/notify/audience').principals()], subject: { kind: 'facultyLeavePrincipal', id: leaveReq._id } });

  await logLeave(req, nameOf(req.user), 'hod', 'info', 'Faculty Leave Permitted', `Permitted leave for ${leaveReq.teacherName} (${leaveReq.fromDate} to ${leaveReq.toDate})`, { requestId: leaveReq.requestId, teacherTrackId: leaveReq.teacherTrackId });

  res.json({ ok: true, message: 'Leave permitted and forwarded to Principal', leaveRequest: leaveReq });
}));

// POST /api/leave/faculty/:id/hod-reject — HOD rejects faculty leave
router.post('/faculty/:id/hod-reject', authMiddleware, staffLeaveGuard, validate(S['POST /faculty/:id/hod-reject']), asyncHandler(async (req, res) => {
  if (!req.user.isHod && req.user.role !== 'hod' && !isSudoAdmin(req.user)) {
    return res.status(403).json({ error: 'HOD or Sudo Admin authorization required' });
  }

  const reason = sanitizeToString(req.body.reason || req.body.remarks);
  if (!reason || !reason.trim()) {
    return res.status(400).json({ error: 'Rejection reason is required' });
  }

  const leaveReq = await leaveForHod(req, res, 'review');
  if (!leaveReq) return;

  leaveReq.status = 'rejected';
  leaveReq.hodStatus = 'Rejected';
  leaveReq.hodReviewedBy = nameOf(req.user);
  leaveReq.hodReviewedAt = new Date();
  leaveReq.hodRemarks = reason.trim();

  // Release substitutions
  for (const sub of leaveReq.substitutions || []) sub.status = 'released';

  addHistory(req, leaveReq, 'hod_rejected', 'hod', reason.trim());

  await leaveReq.save();
  await releaseSubstitutionsFromMatrices({ leaveReq, actor: req.user });
  await requestNotices.facultyLeaveClosed(leaveReq, { off: true });

  // Notify teacher
  await tell('leave.decided', {
    type: 'leave-rejection',
    from: nameOf(req.user),
    fromRole: 'hod',
    toTeacherTrackId: leaveReq.teacherTrackId,
    message: `Your leave request (${leaveReq.fromDate} to ${leaveReq.toDate}) was rejected by HOD: "${reason.trim()}".`,
    priority: 'High'
  }, { reason: 'own_request', params: { status: 'rejected' } });

  res.json({ ok: true, message: 'Leave rejected by HOD', leaveRequest: leaveReq });
}));

// POST /api/leave/faculty/:id/hod-return — HOD returns faculty leave for correction
router.post('/faculty/:id/hod-return', authMiddleware, staffLeaveGuard, validate(S['POST /faculty/:id/hod-return']), asyncHandler(async (req, res) => {
  if (!req.user.isHod && req.user.role !== 'hod' && !isSudoAdmin(req.user)) {
    return res.status(403).json({ error: 'HOD or Sudo Admin authorization required' });
  }

  const note = sanitizeToString(req.body.note || req.body.remarks || 'Returned for correction');
  const leaveReq = await leaveForHod(req, res, 'return');
  if (!leaveReq) return;

  leaveReq.status = 'returned';
  leaveReq.hodStatus = 'Returned';
  leaveReq.hodRemarks = note;

  addHistory(req, leaveReq, 'hod_returned', 'hod', note);

  await leaveReq.save();
  await requestNotices.facultyLeaveClosed(leaveReq);

  // Notify teacher
  await tell('leave.returned', {
    type: 'leave-returned',
    from: nameOf(req.user),
    fromRole: 'hod',
    toTeacherTrackId: leaveReq.teacherTrackId,
    message: `Your leave request (${leaveReq.fromDate} to ${leaveReq.toDate}) was returned for correction: "${note}".`,
    priority: 'Normal'
  }, { reason: 'own_request' });

  res.json({ ok: true, message: 'Leave request returned for correction', leaveRequest: leaveReq });
}));

// POST /api/leave/faculty/:id/principal-approve — Principal final approval (LD9: Overrides written & roles activated only now)
// POST /api/leave/faculty/:id/principal-approve — Principal grants final approval
router.post('/faculty/:id/principal-approve', authMiddleware, staffLeaveGuard, validate(S['POST /faculty/:id/principal-approve']), asyncHandler(async (req, res, next) => {
  try {
    const isPrincipal = !isSudoAdmin(req.user) && req.user.role !== 'sudo' && Boolean(isPrincipalUser(req.user) || req.user.isPrincipal);
    if (!isPrincipal) {
      return res.status(403).json({ error: 'Principal authorization required' });
    }

    const leaveReq = await facultyLeaveById(req.params.id);

    if (!leaveReq) return res.status(404).json({ error: 'Leave request not found' });

    if (isFacultyLeaveOwner(req.user, leaveReq)) {
      return res.status(403).json({ error: 'Access denied: Cannot give Principal approval to your own leave request' });
    }
    if (!['pending_principal', 'pending_hod', 'Pending', 'pending'].includes(leaveReq.status)) {
      return res.status(400).json({ error: `Cannot approve leave request in status: ${leaveReq.status}` });
    }

    leaveReq.status = 'approved';
    leaveReq.principalStatus = 'Approved';
    leaveReq.principalReviewedBy = nameOf(req.user);
    leaveReq.principalReviewedAt = new Date();
    leaveReq.principalRemarks = sanitizeToString(req.body.remarks || 'Approved by Principal');

    // Confirm only accepted substitutions and write Override documents (A2)
    const overridesCreated = await confirmSubstitutes(leaveReq, {
      title: 'Faculty Leave Substitution',
      sourceType: leaveReq.isEmergency ? 'EMERGENCY' : 'FACULTY_LEAVE',
      approvedBy: nameOf(req.user),
      assignedBy: { trackId: req.user.trackId || String(req.user._id), role: 'principal' },
      acceptedOnly: true
    });

    // Activate Acting Roles if appointed
    if (leaveReq.actingAdvisor?.teacherTrackId) {
      await appointActing(leaveReq, 'advisor', String(leaveReq.actingAdvisor.classId || ''), leaveReq.actingAdvisor.teacherTrackId);
    }

    if (leaveReq.actingHod?.teacherTrackId) {
      await appointActing(leaveReq, 'hod', String(leaveReq.actingHod.deptCode || leaveReq.deptCode || '').toUpperCase(), leaveReq.actingHod.teacherTrackId);
    }

    // Sync acting roles immediately for today's active date
    await syncActingRoles();

    addHistory(req, leaveReq, 'principal_approved', 'principal', `Final approval granted. ${overridesCreated} timetable override(s) activated.`);

    await leaveReq.save();
    await requestNotices.facultyLeaveClosed(leaveReq);

    // Dispatch notifications
    // Notify Applicant
    await tell('leave.decided', {
      type: 'leave-approval',
      from: nameOf(req.user),
      fromRole: 'principal',
      toTeacherTrackId: leaveReq.teacherTrackId,
      message: `Your ${leaveReq.leaveType} (${leaveReq.fromDate} to ${leaveReq.toDate}) has been APPROVED by Principal.`,
      priority: 'Normal'
    }, { reason: 'own_request', params: { status: 'approved' } });

    // Notify only CONFIRMED substitutes (BUG-054: never send confirmation to declined/unanswered)
    for (const sub of (leaveReq.substitutions || [])) {
      if (sub.substituteTeacherTrackId && sub.status === 'confirmed') {
        await tell('sub.confirmed', {
          type: 'substitution-confirmed',
          from: nameOf(req.user),
          fromRole: 'principal',
          toTeacherTrackId: sub.substituteTeacherTrackId,
          message: `Substitution CONFIRMED for ${leaveReq.teacherName} on ${sub.date} (Period ${sub.periodNumber}, ${sub.className}). You are authorised to take attendance.`,
          priority: 'Normal'
        }, { reason: 'chosen' });
      }
    }

    await logLeave(req, nameOf(req.user), 'principal', 'info', 'Faculty Leave Approved', `Principal approved faculty leave for ${leaveReq.teacherName} (${leaveReq.fromDate} to ${leaveReq.toDate}). ${overridesCreated} overrides written.`, { requestId: leaveReq.requestId, overridesCreated });

    res.json({ ok: true, message: 'Faculty leave approved by Principal', leaveRequest: leaveReq, overridesCreated });
  } catch (err) {
    console.error('Principal approval error:', err);
    return next(err);
  }
}));

// POST /api/leave/faculty/:id/principal-reject — Principal rejects faculty leave
router.post('/faculty/:id/principal-reject', authMiddleware, staffLeaveGuard, validate(S['POST /faculty/:id/principal-reject']), asyncHandler(async (req, res) => {
  const isPrincipal = !isSudoAdmin(req.user) && req.user.role !== 'sudo' && Boolean(isPrincipalUser(req.user) || req.user.isPrincipal);
  if (!isPrincipal) {
    return res.status(403).json({ error: 'Principal authorization required' });
  }

  const reason = sanitizeToString(req.body.reason || req.body.remarks);
  if (!reason || !reason.trim()) {
    return res.status(400).json({ error: 'Rejection reason is required' });
  }

  const leaveReq = await facultyLeaveById(req.params.id);

  if (!leaveReq) return res.status(404).json({ error: 'Leave request not found' });

  if (req.user.isHod && !req.user.isAdmin && !isSudoAdmin(req.user)) {
    if (leaveReq.deptId && req.user.deptId && String(leaveReq.deptId) !== String(req.user.deptId)) {
      return res.status(403).json({ error: 'Access denied: You can only review leave requests in your department' });
    }
    if (String(leaveReq.teacherId) === String(req.user._id) || (leaveReq.teacherTrackId && leaveReq.teacherTrackId === req.user.trackId)) {
      return res.status(403).json({ error: 'Access denied: HODs cannot review their own leave requests' });
    }
  }

  if (!['pending_hod', 'Pending'].includes(leaveReq.status)) {
    return res.status(400).json({ error: 'Cannot review request in status: ' + leaveReq.status });
  }

  leaveReq.status = 'rejected';
  leaveReq.principalStatus = 'Rejected';
  leaveReq.principalReviewedBy = nameOf(req.user);
  leaveReq.principalReviewedAt = new Date();
  leaveReq.principalRemarks = reason.trim();

  // Release substitutions
  for (const sub of leaveReq.substitutions || []) sub.status = 'released';

  // Cancel acting roles
  await cancelActingRoles(leaveReq);

  addHistory(req, leaveReq, 'principal_rejected', 'principal', reason.trim());

  await leaveReq.save();
  await releaseSubstitutionsFromMatrices({ leaveReq, actor: req.user });
  await requestNotices.facultyLeaveClosed(leaveReq, { off: true });

  // Notify teacher & HOD
  await tell('leave.decided', {
    type: 'leave-rejection',
    from: nameOf(req.user),
    fromRole: 'principal',
    toTeacherTrackId: leaveReq.teacherTrackId,
    message: `Your leave request (${leaveReq.fromDate} to ${leaveReq.toDate}) was rejected by Principal: "${reason.trim()}".`,
    priority: 'High'
  }, { reason: 'own_request', params: { status: 'rejected' } });

  res.json({ ok: true, message: 'Leave rejected by Principal', leaveRequest: leaveReq });
}));

// POST /api/leave/faculty/emergency — Fast-track Emergency Faculty Leave
router.post('/faculty/emergency', authMiddleware, staffLeaveGuard, validate(S['POST /faculty/emergency']), asyncHandler(async (req, res, next) => {
  req.body.isEmergency = true;
  return handleApplyFacultyLeave(req, res, next);
}));

// ─
// LEGACY COMPATIBILITY HANDLERS
// ─

// GET /api/leave/teacher/pending-hod — List teacher leave requests awaiting HOD
router.get('/teacher/pending-hod', authMiddleware, staffLeaveGuard, validate(S['GET /teacher/pending-hod']), asyncHandler(async (req, res) => {
  if (!req.user.isHod && !req.user.isAdmin) {
    return res.status(403).json({ error: 'HOD or Admin authorization required' });
  }
  const filter = { status: { $in: ['Pending', 'pending_hod'] }, escalationLevel: 'hod' };
  if (req.user.deptId && !req.user.isAdmin) {
    filter.deptId = req.user.deptId;
  }
  const requests = await M.TeacherLeaveRequest.find(filter)
    .sort({ createdAt: -1 })
    .lean();
  res.json(requests);
}));

// PUT /api/leave/teacher/:id/hod-approve — Alias to HOD permit / approve
router.put('/teacher/:id/hod-approve', authMiddleware, staffLeaveGuard, validate(S['PUT /teacher/:id/hod-approve']), asyncHandler(async (req, res) => {
  if (!req.user.isHod && req.user.role !== 'hod' && !isSudoAdmin(req.user)) {
    return res.status(403).json({ error: 'HOD or Sudo Admin authorization required' });
  }
  const leaveReq = await leaveForHod(req, res, 'approve');
  if (!leaveReq) return;

  const reviewerName = nameOf(req.user);

  if (leaveReq.isEmergency) {
    // Emergency leave: HOD approval is final! Overrides created immediately.
    leaveReq.status = 'Approved';
    leaveReq.hodStatus = 'Approved';
    leaveReq.principalStatus = 'N/A';
    leaveReq.escalationLevel = 'hod';
    leaveReq.hodReviewedBy = reviewerName;
    leaveReq.hodReviewedAt = new Date();

    await confirmSubstitutes(leaveReq, {
      title: 'Emergency Faculty Leave',
      sourceType: 'EMERGENCY',
      approvedBy: reviewerName,
      assignedBy: { role: 'hod', trackId: req.user.trackId || String(req.user._id), name: reviewerName },
      acceptedOnly: true
    });

    await leaveReq.save();
    await requestNotices.facultyLeaveClosed(leaveReq);

    // Notify Teacher
    await tell('leave.decided', {
      type: 'leave-status',
      leaveRequestId: leaveReq._id,
      from: reviewerName,
      fromRole: 'hod',
      toTeacherTrackId: leaveReq.teacherTrackId,
      message: `Your emergency leave request [${leaveReq.requestId}] (${leaveReq.fromDate} to ${leaveReq.toDate}) has been APPROVED by HOD ${reviewerName}.`,
      priority: 'High'
    }, { reason: 'own_request', params: { status: 'approved' } });

    return res.json({
      success: true,
      ok: true,
      message: 'Emergency leave approved and timetable substitutions registered.',
      leaveRequest: leaveReq
    });
  } else {
    // Regular leave: Requires BOTH HOD AND Principal approval!
    leaveReq.status = 'pending_principal';
    leaveReq.escalationLevel = 'principal';
    leaveReq.hodStatus = 'Approved';
    leaveReq.principalStatus = 'Pending';
    leaveReq.hodReviewedBy = reviewerName;
    leaveReq.hodReviewedAt = new Date();
    await leaveReq.save();
    await settle({ kind: ['facultyLeaveHod', 'teacherLeave'], id: leaveReq._id });

    // Notify Principal
    const principalUser = await findPrincipalUser();
    if (principalUser) {
      await tell('leave.requested', {
        type: 'leave-request',
        leaveRequestId: leaveReq._id,
        from: reviewerName,
        fromRole: 'hod',
        toUserId: principalUser._id,
        message: `HOD ${reviewerName} recommended faculty leave for ${leaveReq.teacherName} [${leaveReq.requestId}] (${leaveReq.fromDate} to ${leaveReq.toDate}). Awaiting your final approval.`,
        priority: 'Normal'
      }, { reason: 'chosen', params: { name: leaveReq.teacherName }, subject: { kind: 'facultyLeavePrincipal', id: leaveReq._id } });
    }

    // Notify Teacher
    await tell('leave.decided', {
      type: 'leave-status',
      leaveRequestId: leaveReq._id,
      from: reviewerName,
      fromRole: 'hod',
      toTeacherTrackId: leaveReq.teacherTrackId,
      message: `Your leave request [${leaveReq.requestId}] has been endorsed by HOD ${reviewerName} and forwarded to Principal for final approval.`,
      priority: 'Normal'
    }, { reason: 'own_request', params: { status: 'endorsed by your HOD' } });

    return res.json({
      success: true,
      ok: true,
      message: 'Leave endorsed by HOD and forwarded to Principal for final approval.',
      leaveRequest: leaveReq
    });
  }
}));

// PUT /api/leave/teacher/:id/hod-reject — HOD rejects leave
router.put('/teacher/:id/hod-reject', authMiddleware, staffLeaveGuard, validate(S['PUT /teacher/:id/hod-reject']), asyncHandler(async (req, res) => {
  if (!req.user.isHod && req.user.role !== 'hod' && !isSudoAdmin(req.user)) {
    return res.status(403).json({ error: 'HOD or Sudo Admin authorization required' });
  }
  const leaveReq = await leaveForHod(req, res, 'reject');
  if (!leaveReq) return;

  const reviewerName = nameOf(req.user);
  const remarks = (req.body.remarks || '').trim();
  leaveReq.status = 'Rejected';
  leaveReq.hodStatus = 'Rejected';
  leaveReq.hodReviewedBy = reviewerName;
  leaveReq.hodReviewedAt = new Date();
  leaveReq.hodRemarks = remarks;
  await leaveReq.save();
  await releaseSubstitutionsFromMatrices({ leaveReq, actor: req.user });
  await requestNotices.facultyLeaveClosed(leaveReq, { off: true });

  // Notify Teacher
  await tell('leave.decided', {
    type: 'leave-status',
    leaveRequestId: leaveReq._id,
    from: reviewerName,
    fromRole: 'hod',
    toTeacherTrackId: leaveReq.teacherTrackId,
    message: `Your leave request [${leaveReq.requestId}] has been rejected by HOD ${reviewerName}.${remarks ? ' Reason: ' + remarks : ''}`,
    priority: 'Normal'
  }, { reason: 'own_request', params: { status: 'rejected' } });

  res.json({ success: true, ok: true, message: 'Leave rejected.', leaveRequest: leaveReq });
}));

// DELETE /api/leave/teacher/draft/:id — Teacher deletes draft
router.delete('/teacher/draft/:id', authMiddleware, staffLeaveGuard, validate(S['DELETE /teacher/draft/:id']), asyncHandler(async (req, res) => {
  const leaveReq = await facultyLeaveById(req.params.id, { status: 'draft' });
  if (!leaveReq) return res.status(404).json({ error: 'Draft not found' });
  if (!isFacultyLeaveOwner(req.user, leaveReq) && !isSudoAdmin(req.user)) {
    return res.status(403).json({ error: 'Unauthorized to delete this draft' });
  }
  await M.TeacherLeaveRequest.deleteOne({ _id: leaveReq._id });
  res.json({ success: true, ok: true, message: 'Draft deleted successfully' });
}));

module.exports = router;
