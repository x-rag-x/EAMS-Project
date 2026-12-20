const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const M = require('../models');
const { validate } = require('../middleware/validate');
const S = require('../validation/sessions.schema');
const { authMiddleware, requireRole } = require('../middleware/auth');
const { onStartClass } = require('../utils/sessionHooks');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const { getTodayIST } = require('../middleware/scope');
const { deriveSessionState } = require('../utils/sessionState');
const { getSettings } = require('../utils/settingsCache');
const { logAction } = require('../utils/logAction');
const { isSudo, isSudoAdmin, isPrincipalUser, hasInstitutionReach, isHodUser } = require('../utils/access');
const { matchesUserDept } = require('../utils/leaveAuth');

router.use(authMiddleware);

/**
 * POST /api/sessions/start — Teacher taps ▶ Start Class with campus geofence check
 */
router.post('/start', requireRole('teacher', 'admin'), validate(S['POST /start']), asyncHandler(async (req, res, next) => {
  try {
    const sessionId = sanitizeToString(req.body.sessionId);
    const lat = req.body.lat !== undefined ? Number(req.body.lat) : null;
    const lng = req.body.lng !== undefined ? Number(req.body.lng) : null;
    const geoStatus = req.body.geo === 'denied' ? 'denied' : null;

    if (!sessionId) {
      return res.status(400).json({ error: 'sessionId is required' });
    }

    const teacherTrackId = req.user.trackId || String(req.user._id);

    const isAdminCaller = hasInstitutionReach(req.user) || isSudoAdmin(req.user) || isPrincipalUser(req.user);
    const result = await onStartClass({
      sessionId,
      teacherTrackId,
      isAdmin: isAdminCaller,
      lat,
      lng,
      geoStatus
    });

    return res.json({
      ok: true,
      message: 'Class session started successfully',
      session: result.session,
      geofence: result.geoResult
    });
  } catch (err) {
    console.error('[Session Start Error]:', err);
    return next(err);
  }
}));

/**
 * GET /api/sessions/today — Retrieve today's teaching sessions for the logged-in teacher
 */
router.get('/today', requireRole('teacher', 'admin'), validate(S['GET /today']), asyncHandler(async (req, res, next) => {
  try {
    const today = getTodayIST();
    const teacherTrackId = req.user.trackId || String(req.user._id);

    const settings = await getSettings(['controller']);
    const ctrlSettings = settings?.controller || {};
    const deadlineMin = Number(ctrlSettings.attendanceDeadlineMin) || 10;
    const hardReminderEveryMin = Number(ctrlSettings.hardReminderEveryMin) || 5;

    const rawSessions = await M.ClassSession.find({
      date: today,
      $or: [
        { 'actualTeacher.trackId': teacherTrackId },
        { 'scheduledTeacher.trackId': teacherTrackId }
      ]
    }).sort({ periodNumber: 1 }).lean();

    const now = new Date();
    const sessions = rawSessions.map(session => {
      const derived = deriveSessionState(session, now, ctrlSettings);
      return {
        ...session,
        derived
      };
    });

    const overdueSessions = sessions.filter(s => s.derived?.isOverdue && !s.problemReport && s.status === 'scheduled');

    return res.json({
      ok: true,
      date: today,
      sessions,
      overdueSessions,
      overdueCount: overdueSessions.length,
      deadlineMin,
      hardReminderEveryMin
    });
  } catch (err) {
    console.error('[Get Today Sessions Error]:', err);
    return next(err);
  }
}));

/**
 * POST /api/sessions/report-problem — Teacher reports problem for overdue session to HOD
 */
router.post('/report-problem', requireRole('teacher', 'admin'), validate(S['POST /report-problem']), asyncHandler(async (req, res, next) => {
  try {
    const sessionId = sanitizeToString(req.body.sessionId);
    const reason = sanitizeToString(req.body.reason) || 'Class not held';
    const note = sanitizeToString(req.body.note) || '';
    const teacherTrackId = req.user.trackId || String(req.user._id);

    let session = null;
    if (sessionId) {
      session = await M.ClassSession.findById(sessionId);
    }
    if (!session) {
      const today = getTodayIST();
      session = await M.ClassSession.findOne({
        date: today,
        status: 'scheduled',
        $or: [
          { 'actualTeacher.trackId': teacherTrackId },
          { 'scheduledTeacher.trackId': teacherTrackId }
        ],
        'attendance.savedAt': { $exists: false }
      }).sort({ periodNumber: 1 });
    }

    if (!session) {
      return res.status(404).json({ error: 'No active or overdue class session found' });
    }

    // Ownership & scope check: only the assigned teacher, Sudo/Principal, or same-department HOD/Admin may report on this session
    const isSessionOwner =
      (session.actualTeacher?.trackId && String(session.actualTeacher.trackId) === String(teacherTrackId)) ||
      (session.scheduledTeacher?.trackId && String(session.scheduledTeacher.trackId) === String(teacherTrackId)) ||
      (session.actualTeacher?.teacherId && String(session.actualTeacher.teacherId) === String(req.user._id)) ||
      (session.scheduledTeacher?.teacherId && String(session.scheduledTeacher.teacherId) === String(req.user._id));
    const isInstitutionAdmin = Boolean(req.user.isSudoAdmin || req.user.isPrincipal || req.user.role === 'sudo' || req.user.accessRole === 'sudoAdmin');
    const isSameDeptManager = Boolean(
      (req.user.isHod || req.user.isSuperAdmin || req.user.role === 'admin' || req.user.role === 'hod') &&
      req.user.deptId && session.deptId && String(req.user.deptId) === String(session.deptId)
    );
    if (!isSessionOwner && !isInstitutionAdmin && !isSameDeptManager) {
      return res.status(403).json({ error: 'Access denied: you are not assigned to this class session' });
    }

    session.problemReport = {
      reportedAt: new Date(),
      reportedBy: teacherTrackId,
      reportedByName: req.user.name || 'Teacher',
      reason,
      note
    };
    session.updatedAt = new Date();
    await session.save();

    // Acknowledge any active A1 alert
    const alertKey = `A1:${session.date}:${session.classId}:${session.periodNumber}`;
    await M.Alert.findOneAndUpdate(
      { alertKey, status: 'active' },
      {
        status: 'acknowledged',
        notes: `Problem reported by teacher (${reason}): ${note}`,
        acknowledgedAt: new Date(),
        acknowledgedBy: req.user.name || 'Teacher'
      }
    );

    await logAction(
      req.user._id,
      req.user.name,
      req.user.role,
      'Class Problem Reported',
      `Problem reported for ${session.className} P${session.periodNumber}: ${reason}`,
      'attendance',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'attendance', subType: 'problem-report', sessionId: session._id, reason, note }
    );

    return res.json({
      ok: true,
      message: 'Problem report submitted to HOD successfully',
      session
    });
  } catch (err) {
    console.error('[Session Report Problem Error]:', err);
    return next(err);
  }
}));

/**
 * GET /api/sessions/:id — Retrieve specific class session (L9: scoped to session participants, class students, or managers)
 */
router.get('/:id', validate(S['GET /:id']), asyncHandler(async (req, res, next) => {
  try {
    const session = await M.ClassSession.findById(req.params.id).lean();
    if (!session) {
      return res.status(404).json({ error: 'Class session not found' });
    }

    const isInst = isSudo(req) || isSudoAdmin(req.user) || isPrincipalUser(req.user) || hasInstitutionReach(req.user);
    if (!isInst) {
      if (req.user.role === 'student') {
        let studentClassId = req.user.classId;
        if (!studentClassId) {
          const stu = await M.Student.findOne({
            $or: [
              ...(req.user.trackId ? [{ trackId: req.user.trackId }] : []),
              ...(req.user._id ? [{ _id: req.user._id }] : [])
            ]
          }).select('classId').lean();
          studentClassId = stu?.classId;
        }
        if (!studentClassId || !session.classId || String(session.classId) !== String(studentClassId)) {
          return res.status(403).json({ error: 'Access denied to this class session' });
        }
      } else {
        const teacherTrackId = req.user.trackId || String(req.user._id);
        const isSessionTeacher = Boolean(
          session.actualTeacher?.trackId === teacherTrackId ||
          session.scheduledTeacher?.trackId === teacherTrackId
        );
        const isDeptManager = Boolean(
          (isHodUser(req.user) || req.user.isHod || req.user.role === 'hod' || req.user.isAdmin || req.user.role === 'admin') &&
          matchesUserDept(req.user, session)
        );
        let isAssignedOrAdvisor = false;
        if (!isSessionTeacher && !isDeptManager && session.classId) {
          let cls = null;
          try {
            cls = await M.Class.findOne({
              $or: [{ _id: session.classId }, { trackId: session.classId }]
            }).select('_id classTrackId trackId advisorTeacherTrackId secondaryAdvisorTeacherTrackId').lean();
          } catch (_) {
            cls = null;
          }
          if (cls && (cls.advisorTeacherTrackId === teacherTrackId || cls.secondaryAdvisorTeacherTrackId === teacherTrackId)) {
            isAssignedOrAdvisor = true;
          } else {
            const teacherIds = [req.user.trackId, String(req.user._id)].filter(Boolean);
            const classIds = [session.classId, cls?._id ? String(cls._id) : null, cls?.classTrackId, cls?.trackId].filter(Boolean);
            let assignment = null;
            try {
              assignment = await M.Assignment.findOne({
                $and: [
                  { $or: [{ teacherId: { $in: teacherIds } }, { teacherTrackId: { $in: teacherIds } }] },
                  { $or: [{ classId: { $in: classIds } }, { classTrackId: { $in: classIds } }] }
                ]
              }).select('_id').lean();
            } catch (_) {
              assignment = null;
            }
            if (assignment) isAssignedOrAdvisor = true;
          }
        }
        if (!isSessionTeacher && !isDeptManager && !isAssignedOrAdvisor) {
          return res.status(403).json({ error: 'Access denied to this class session' });
        }
      }
    }

    return res.json({ ok: true, session });
  } catch (err) {
    return next(err);
  }
}));

module.exports = router;
