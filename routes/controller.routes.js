const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const mongoose = require('mongoose');
const M = require('../models');
const { sendNotice, sendNotices, settle } = require('../services/notify/legacy');
const requestNotices = require('../services/notify/requests');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/controller.schema');
const { controllerAuth } = require('../middleware/hodAuth');
const { scopeMiddleware } = require('../middleware/scope');
const { buildControllerCapabilities, requireCan } = require('../middleware/controllerCapabilities');
const { hasInstitutionReach, isSudoAdmin } = require('../utils/access');
const { controllerNoticeLimiter } = require('../utils/rateLimiters');
const { logAction } = require('../utils/logAction');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const { getLiveBoardSnapshot, getDayMatrixSnapshot } = require('../utils/liveBoard');
const { dashboardCockpit } = require('./timetable.routes');
const { createStreamTicket, consumeStreamTicket, registerClient, broadcastSSE } = require('../utils/eventBus');
const { generateDailyClassSessions } = require('../jobs/dayStart');
const sessionChange = require('../services/sessionChange.service');
const deptHolidays = require('../services/deptHolidays');
const { getSettings, invalidateSettingsCache } = require('../utils/settingsCache');
const { covers: leaveCovers, forenoonPeriods } = require('../utils/staffLeave');
const { resolveBroadcastCategory, getBroadcastCategoryLabel, resolveBroadcastMeta } = require('../utils/broadcastCategory');
const { broadcastBoardBroadcast } = require('../services/board.socket');
const { overview: buildStudentOverview } = require('../services/students/overview');
const { buildOdFullDetails } = require('../utils/odWorkflow');
const { getStudentRequestSummary } = require('../utils/studentRequestSummary');
const { standingsOf, judge, minimumOf, countedDays } = require('../services/students/standing');
const { assertWritable, correctionTerm, runningTerms } = require('../services/terms/termOf');
const { standingsInTerm } = require('../services/terms/results');
const { marginOf } = require('../services/studentPortal/attendanceSummary');
const { getTeacherIdentity, resolveTeacherRange } = require('../utils/teacherSchedule');
const { expandPeriodNumbers } = require('../utils/teacherMatch');

async function getControllerAttendancePolicy() {
  const s = await getSettings(['controller', 'academic']);
  const ctrl = s?.controller || {};
  const acad = s?.academic || {};
  const minThreshold = minimumOf(acad);
  const band = Array.isArray(ctrl.condonationBandPct) && ctrl.condonationBandPct.length >= 2
    ? ctrl.condonationBandPct.map(Number)
    : [Number(acad.lowAttendanceThreshold ?? Math.max(0, minThreshold - 10)), minThreshold];
  return {
    minThreshold,
    condonationMin: Number(band[0] ?? Math.max(0, minThreshold - 10)),
    condonationBand: [Number(band[0] ?? Math.max(0, minThreshold - 10)), minThreshold]
  };
}

/** The attendance of these students by track id, with the names the pages of this portal use (services/students/standing.js). */
async function attendanceByTrackId(students, standings = null) {
  standings = standings || await standingsOf(students);
  return new Map(students.map(s => {
    const st = standings.get(String(s._id)) || judge({});
    return [s.trackId, {
      totalHeld: st.held, totalAtt: st.present, rawPct: st.rawPct, pct: st.pct, minimum: st.minimum, below: st.below,
      adjustmentPct: st.correction, manualAdjustmentPct: st.manualCorrection || 0, manualAdjustmentCount: st.manualCount || 0
    }];
  }));
}

function csvCell(val) {
  let s = val === null || val === undefined ? '' : String(val);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

async function getScopedDeptSets(req) {
  const deptCodes = Array.isArray(req.scope?.deptCodes) ? req.scope.deptCodes : [];
  if (deptCodes.includes('ALL')) return null;
  const upperCodes = deptCodes.map(c => String(c).trim().toUpperCase()).filter(Boolean);
  const depts = await M.Department.find({ code: { $in: upperCodes } }).select('_id code').lean();
  return {
    codes: new Set(upperCodes),
    ids: new Set((depts || []).map(d => String(d._id)))
  };
}

function isEntityInDeptScope(entity, cls, scopeSets) {
  if (!scopeSets) return true;
  const eDeptId = entity?.deptId ? String(entity.deptId._id || entity.deptId) : '';
  const cDeptId = cls?.deptId ? String(cls.deptId._id || cls.deptId) : '';
  if (eDeptId && scopeSets.ids.has(eDeptId)) return true;
  if (cDeptId && scopeSets.ids.has(cDeptId)) return true;
  const code = String(
    cls?.departmentCode || cls?.deptCode || entity?.deptCode || entity?.departmentCode || entity?.department || ''
  ).trim().toUpperCase();
  return Boolean(code && scopeSets.codes.has(code));
}

function isAlertInScope(alert, req) {
  const deptCodes = Array.isArray(req.scope?.deptCodes) ? req.scope.deptCodes : [];
  if (deptCodes.includes('ALL')) return true;
  const alertDept = String(alert?.deptCode || '').trim().toUpperCase();
  if (!alertDept) return false;
  return deptCodes.map(c => String(c).trim().toUpperCase()).includes(alertDept);
}
const { evaluateLiveAlerts, generatePrincipalDigest, getCurrentTimeHM, timeToMinutes } = require('../utils/alertRules');
const { getFreeTeachers } = require('../utils/freeTeachers');
const { calculateAttendancePct, calculateDefaulterBand, calculateClassesNeeded } = require('../utils/attendanceMath');
const { getTodayIST } = require('../middleware/scope');
const { decryptLog } = require('../utils/logCrypto');
const { todayIST } = require('../utils/institutionTime');
const { buildSearch, escapeRegex } = require('../utils/search');
const ttAccess = require('../services/ttAccess');
const commitApproval = require('../services/commitApproval');
const controllerDesk = require('../services/controllerDesk');
const unavailable = require('../services/unavailableSlots');
const { getTimetable, getEffective } = require('../services/timetableEffective');
const { releaseSubstitutionsFromMatrices, syncAcceptedSubstitutionToMatrices } = require('../services/substitutionSyncService');
const { findFreeTeachersByClock } = require('../services/freeTeachersClock');
const { buildAttendanceBoard } = require('../services/attendanceBoard');
const { isFacultyLeaveOwner, canHodActOnFacultyLeave, cancelLeaveOverridesAndActing } = require('../utils/leaveAuth');

// GET /api/controller/stream — Browser EventSource stream (authenticated via one-time ticket)
router.get('/stream', validate(S['GET /stream']), async (req, res) => {
  const ticket = sanitizeToString(req.query.ticket);
  const clientInfo = consumeStreamTicket(ticket);
  if (!clientInfo) {
    return res.status(401).send('Invalid or expired stream ticket');
  }

  res.setHeader('Content-Type', 'text/event-stream');
  // no-transform keeps compression() off this response; it would hold every event back in its buffer.
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  res.write(': connected\n\n');
  registerClient(res, clientInfo);
});

// Apply base authentication to all remaining controller routes;
// scopeMiddleware + controllerAuth run after validate() so malformed inputs return 400 before DB queries.
router.use(authMiddleware);

// POST /api/controller/stream-ticket — Issue one-time ticket for EventSource connection
router.post('/stream-ticket', validate(S['POST /stream-ticket']), scopeMiddleware, controllerAuth, async (req, res) => {
  try {
    const ticket = createStreamTicket({
      trackId: req.user.trackId,
      role: req.scope.asRole,
      deptCodes: req.scope.deptCodes
    });
    return res.json({ ok: true, ticket });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to issue stream ticket' });
  }
});

// GET /api/controller/board — Live Board real-time snapshot with KPI counters & tile states
router.get('/board', validate(S['GET /board']), scopeMiddleware, controllerAuth, async (req, res) => {
  try {
    const dateStr = sanitizeToString(req.query.date) || null;
    const atTime = sanitizeToString(req.query.at) || null;

    const snapshot = await getLiveBoardSnapshot({
      asRole: req.scope.asRole,
      deptCodes: req.scope.deptCodes,
      dateStr,
      atTime
    });

    return res.json({ ok: true, ...snapshot });
  } catch (err) {
    console.error('[Live Board Error]:', err);
    return res.status(500).json({ error: 'Failed to generate Live Board snapshot' });
  }
});

// GET /api/controller/day-dashboard — today's timetable dashboard, limited to the departments this person controls
router.get('/day-dashboard', validate(S['GET /day-dashboard']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  const { isPrincipalUser, deptFiltered, deptCodes } = req.scope;
  if (isPrincipalUser && !deptFiltered) {
    req.cockpitScope = { deptIds: null, logFilter: null };
  } else {
    const { ids } = await getScopedDeptSets(req);
    req.cockpitScope = {
      deptIds: [...ids],
      logFilter: { $or: [{ 'details.deptCode': { $in: deptCodes } }, { 'opts.deptCode': { $in: deptCodes } }, { trackId: req.user.trackId }] }
    };
  }
  return dashboardCockpit(req, res, next);
}));

// GET /api/controller/day-matrix — Day matrix view (sections × today's periods)
router.get('/day-matrix', validate(S['GET /day-matrix']), scopeMiddleware, controllerAuth, async (req, res) => {
  try {
    const dateStr = sanitizeToString(req.query.date) || null;
    const matrix = await getDayMatrixSnapshot({
      deptCodes: req.scope.deptCodes,
      dateStr
    });
    return res.json({ ok: true, ...matrix });
  } catch (err) {
    console.error('[Day Matrix Error]:', err);
    return res.status(500).json({ error: 'Failed to generate day matrix' });
  }
});

// POST /api/controller/sessions/generate — Generate today's ClassSession records from timetables
router.post('/sessions/generate', controllerNoticeLimiter, validate(S['POST /sessions/generate']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const targetDate = sanitizeToString(req.body.date) || null;
    const result = await generateDailyClassSessions(targetDate, { deptCodes: req.scope?.deptCodes });
    await logAction(
      req.user.trackId || req.user._id,
      req.user.fullName || req.user.name || 'Controller',
      req.user.role || 'teacher',
      'Generate Class Sessions',
      `Generated class sessions for ${targetDate || 'today'} (scope: ${(req.scope?.deptCodes || []).join(',') || 'ALL'})`,
      'controller',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'controller', subType: 'sessions-generate', date: targetDate || 'today', deptCodes: req.scope?.deptCodes || [] }
    );
    return res.json({ ok: true, message: 'Class sessions generated successfully', ...result });
  } catch (err) {
    console.error('[Generate Sessions Error]:', err);
    return next(err);
  }
}));

// Alerts Endpoints (GET /alerts, POST /alerts/:id/ack, snooze, resolve)
router.get('/alerts', validate(S['GET /alerts']), scopeMiddleware, controllerAuth, async (req, res) => {
  try {
    const status = sanitizeToString(req.query.status) || 'active';
    const query = { status };
    if (!req.scope.deptCodes.includes('ALL')) {
      query.deptCode = { $in: req.scope.deptCodes };
    }
    const alerts = await M.Alert.find(query).sort({ severity: 1, createdAt: -1 }).limit(200).lean();
    return res.json({ ok: true, alerts });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to retrieve alerts' });
  }
});

router.post('/alerts/:id/ack', validate(S['POST /alerts/:id/ack']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const alert = await M.Alert.findById(req.params.id);
    if (!alert) return res.status(404).json({ error: 'Alert not found' });
    if (!isAlertInScope(alert, req)) {
      return res.status(403).json({ error: 'Access denied: Alert belongs to another department' });
    }
    alert.status = 'acknowledged';
    alert.acknowledgedBy = {
      trackId: req.user.trackId,
      name: req.user.fullName || req.user.name,
      at: new Date()
    };
    await alert.save();
    await logAction(
      req.user.trackId || req.user._id,
      req.user.fullName || req.user.name || 'Controller',
      req.user.role || 'teacher',
      'Alert Acknowledged',
      `Acknowledged alert ${alert._id} (${alert.deptCode || 'ALL'})`,
      'controller',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'controller', subType: 'alert-ack', entityId: alert._id, deptCode: alert.deptCode || '' }
    );
    return res.json({ ok: true, alert });
  } catch (err) {
    return next(err);
  }
}));

router.post('/alerts/:id/snooze', validate(S['POST /alerts/:id/snooze']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const alert = await M.Alert.findById(req.params.id);
    if (!alert) return res.status(404).json({ error: 'Alert not found' });
    if (!isAlertInScope(alert, req)) {
      return res.status(403).json({ error: 'Access denied: Alert belongs to another department' });
    }
    const mins = Number(req.body.minutes) || 10;
    alert.status = 'snoozed';
    alert.snoozedUntil = new Date(Date.now() + mins * 60 * 1000);
    await alert.save();
    await logAction(
      req.user.trackId || req.user._id,
      req.user.fullName || req.user.name || 'Controller',
      req.user.role || 'teacher',
      'Alert Snoozed',
      `Snoozed alert ${alert._id} for ${mins} mins`,
      'controller',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'controller', subType: 'alert-snooze', entityId: alert._id, deptCode: alert.deptCode || '' }
    );
    return res.json({ ok: true, alert });
  } catch (err) {
    return next(err);
  }
}));

router.post('/alerts/:id/resolve', validate(S['POST /alerts/:id/resolve']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const alert = await M.Alert.findById(req.params.id);
    if (!alert) return res.status(404).json({ error: 'Alert not found' });
    if (!isAlertInScope(alert, req)) {
      return res.status(403).json({ error: 'Access denied: Alert belongs to another department' });
    }
    alert.status = 'resolved';
    alert.resolvedAt = new Date();
    await alert.save();
    await logAction(
      req.user.trackId || req.user._id,
      req.user.fullName || req.user.name || 'Controller',
      req.user.role || 'teacher',
      'Alert Resolved',
      `Resolved alert ${alert._id} (${alert.deptCode || 'ALL'})`,
      'controller',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'controller', subType: 'alert-resolve', entityId: alert._id, deptCode: alert.deptCode || '' }
    );
    return res.json({ ok: true, alert });
  } catch (err) {
    return next(err);
  }
}));

// ── C4. Class Live View & Drawer Endpoints ─

// GET /api/controller/class/:classId/live — Detailed Live View Drawer / Full Page
// POST /api/controller/alerts/bulk — Bulk acknowledge, resolve, or snooze alerts (strict fail-closed scope)
router.post('/alerts/bulk', validate(S['POST /alerts/bulk']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const { ids, action, minutes } = req.body;
    const candidates = await M.Alert.find({ _id: { $in: ids } }).select('_id deptCode status').lean();
    const scopedIds = candidates.filter(a => isAlertInScope(a, req)).map(a => a._id);
    if (!scopedIds.length) {
      return res.status(403).json({ error: 'No matching alerts within your authorized scope.' });
    }
    const now = new Date();
    const update = {};
    if (action === 'ack') {
      update.status = 'acknowledged';
      update.acknowledgedBy = {
        trackId: req.user.trackId || String(req.user._id || ''),
        name: req.user.fullName || req.user.name || 'Controller',
        at: now
      };
    } else if (action === 'resolve') {
      update.status = 'resolved';
      update.resolvedAt = now;
    } else if (action === 'snooze') {
      const mins = Math.min(1440, Math.max(1, Number(minutes) || 60));
      update.status = 'snoozed';
      update.snoozedUntil = new Date(now.getTime() + mins * 60000);
    }
    const result = await M.Alert.updateMany({ _id: { $in: scopedIds } }, { $set: update });
    await logAction(
      req.user.trackId || req.user._id,
      req.user.fullName || req.user.name || 'Controller',
      req.user.role || 'teacher',
      `Alerts Bulk ${action.toUpperCase()}`,
      `Bulk ${action} applied to ${result.modifiedCount || 0} alert(s)`,
      'controller',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'controller', subType: `alert-bulk-${action}`, count: result.modifiedCount || 0 }
    );
    return res.json({ ok: true, action, matched: result.matchedCount || 0, modified: result.modifiedCount || 0 });
  } catch (err) {
    console.error('[Controller Alerts Bulk Error]:', err);
    return next(err);
  }
}));

router.get('/class/:classId/live', validate(S['GET /class/:classId/live']), scopeMiddleware, controllerAuth, async (req, res) => {
  try {
    const classIdParam = req.params.classId;
    const dateStr = sanitizeToString(req.query.date) || getTodayIST();

    const cls = await M.Class.findOne({
      $or: [
        ...(mongoose.isValidObjectId(classIdParam) ? [{ _id: classIdParam }] : []),
        { trackId: classIdParam },
        { name: classIdParam }
      ]
    }).lean();

    if (!cls) {
      return res.status(404).json({ error: 'Class not found' });
    }

    // Scope verification
    if (!req.scope.deptCodes.includes('ALL') && !req.scope.deptCodes.includes(cls.deptCode)) {
      return res.status(403).json({ error: 'Access denied: Class outside your departmental scope' });
    }

    // Fetch today's ClassSessions for this class
    const todaySessions = await M.ClassSession.find({
      classId: String(cls._id),
      date: dateStr
    }).sort({ periodNumber: 1 }).lean();

    // Identify active / current session
    const nowHM = getCurrentTimeHM();
    const nowMins = timeToMinutes(nowHM);
    const nowSession = todaySessions.find(s => {
      const sMins = timeToMinutes(s.start);
      const eMins = timeToMinutes(s.end);
      return nowMins >= sMins && nowMins <= eMins;
    }) || todaySessions.filter(s => timeToMinutes(s.start) <= nowMins).pop() || todaySessions[0] || null; // in a break: the period just over

    // Fetch enrolled students
    const students = await M.Student.find({
      $or: [{ classId: cls._id }, { class: cls.name }]
    })
      .select('trackId fullName name registerNo rollNo email phone')
      .sort({ registerNo: 1 })
      .lean();

    const overall = await attendanceByTrackId(students);

    // Fetch ClassAttendance for today
    const startOfDay = new Date(dateStr + 'T00:00:00.000Z');
    const endOfDay = new Date(dateStr + 'T23:59:59.999Z');
    const todayAtt = await M.ClassAttendance.findOne({
      classId: String(cls._id),
      date: { $gte: startOfDay, $lte: endOfDay }
    }).lean();

    // Fetch approved leaves & ODs covering today for these students
    const studentTrackIds = students.map(s => s.trackId);
    const activeLeaves = await M.LeaveRequest.find({
      dates: dateStr,
      status: 'Approved',
      studentTrackId: { $in: studentTrackIds }
    }).lean();
    const leaveMap = new Map();
    for (const lv of activeLeaves) {
      leaveMap.set(lv.studentTrackId, lv);
    }

    const activeODs = await M.ODRequest.find({
      dates: dateStr,
      status: 'approved',
      studentTrackId: { $in: studentTrackIds }
    }).lean();
    const odMap = new Map();
    for (const od of activeODs) {
      odMap.set(od.studentTrackId, od);
    }

    // Build presence map across today's periods for each student
    const studentPeriodStatus = new Map();
    for (const s of students) {
      studentPeriodStatus.set(s.trackId, {});
    }

    if (todayAtt && Array.isArray(todayAtt.periods)) {
      for (const p of todayAtt.periods) {
        const pNums = Array.isArray(p.periodNumbers) && p.periodNumbers.length
          ? p.periodNumbers.map(Number).filter(n => Number.isFinite(n) && n > 0)
          : [Number(p.periodNumber) || 1];
        for (const rec of p.records || []) {
          const m = studentPeriodStatus.get(rec.studentTrackId);
          if (m) {
            for (const pNum of pNums) {
              m[pNum] = {
                status: rec.status, // 'P' or 'AB'
                reason: rec.reason,
                locked: rec.locked
              };
            }
          }
        }
      }
    }

    // Build Roster items with smart tags
    const targetPeriod = nowSession?.periodNumber || 1;
    const roster = students.map(s => {
      const pMap = studentPeriodStatus.get(s.trackId) || {};
      const currentPeriodMark = pMap[targetPeriod] || null;

      let status = 'Unmarked';
      let reason = null;
      let smartTag = 'Unmarked';
      let badgeColor = '#94a3b8';

      // Check if student was present earlier today
      const earlierPresent = Object.entries(pMap).some(([pKey, pVal]) => Number(pKey) < targetPeriod && pVal.status === 'P');
      // Check if student was marked in all marked periods today
      const markedEntries = Object.values(pMap);
      const isAbsentAllDay = markedEntries.length > 0 && markedEntries.every(pVal => pVal.status === 'AB');

      if (currentPeriodMark) {
        if (currentPeriodMark.status === 'P') {
          if (currentPeriodMark.reason === 'od') {
            status = 'OD';
            reason = 'On-Duty (Approved)';
            const odInfo = odMap.get(s.trackId);
            smartTag = odInfo ? `OD · ${odInfo.eventDetails?.name || 'Event'}` : 'OD (Approved)';
            badgeColor = '#3b82f6';
          } else {
            status = 'Present';
            smartTag = 'Present';
            badgeColor = '#10b981';
          }
        } else if (currentPeriodMark.status === 'AB') {
          if (currentPeriodMark.reason === 'leave') {
            status = 'Leave';
            const lvInfo = leaveMap.get(s.trackId);
            reason = lvInfo ? `Leave: ${lvInfo.leaveCategory || lvInfo.reason}` : 'Approved Leave';
            smartTag = 'On Leave';
            badgeColor = '#f59e0b';
          } else if (earlierPresent) {
            status = 'Absent';
            const lastP = Math.max(...Object.entries(pMap).filter(([k, v]) => Number(k) < targetPeriod && v.status === 'P').map(([k]) => Number(k)));
            smartTag = `Left after P${lastP}`;
            badgeColor = '#ea580c';
          } else if (isAbsentAllDay) {
            status = 'Absent';
            smartTag = 'Absent all day';
            badgeColor = '#ef4444';
          } else {
            status = 'Absent';
            smartTag = 'No reason';
            badgeColor = '#ef4444';
          }
        }
      } else {
        // Not marked yet for this period, check if approved leave or OD exists for today
        if (odMap.has(s.trackId)) {
          status = 'OD';
          smartTag = `OD · ${odMap.get(s.trackId).eventDetails?.name || 'Event'}`;
          badgeColor = '#3b82f6';
        } else if (leaveMap.has(s.trackId)) {
          status = 'Leave';
          smartTag = 'On Leave';
          badgeColor = '#f59e0b';
        }
      }

      return {
        studentId: s._id,
        trackId: s.trackId,
        name: s.fullName || s.name,
        registerNo: s.registerNo || '—',
        email: s.email || '',
        phone: s.phone || '',
        overallPct: overall.get(s.trackId)?.pct ?? null,
        status,
        reason,
        smartTag,
        badgeColor,
        periods: pMap
      };
    });

    // Sort roster: Absentees / Leaves / OD first, then Present
    roster.sort((a, b) => {
      const order = { 'Absent': 1, 'Leave': 2, 'OD': 3, 'Unmarked': 4, 'Present': 5 };
      return (order[a.status] || 9) - (order[b.status] || 9);
    });

    // Presence Matrix across all periods today (include P9+ when present)
    const maxPeriod = Math.max(8, ...todaySessions.map(s => Number(s.periodNumber) || 0));
    const matrix = [];
    for (let p = 1; p <= maxPeriod; p++) {
      const sess = todaySessions.find(s => Number(s.periodNumber) === p);
      let pPres = 0;
      let pAbs = 0;
      let pOD = 0;
      let pLeave = 0;

      for (const r of roster) {
        const pVal = r.periods?.[p];
        if (pVal?.status === 'P') {
          if (pVal.reason === 'od') pOD++;
          else pPres++;
        } else if (pVal?.status === 'AB') {
          if (pVal.reason === 'leave') pLeave++;
          else pAbs++;
        }
      }

      const subjName = sess?.subjectName || '';
      const slotType = String(sess?.slotType || '').toLowerCase();
      matrix.push({
        periodNumber: p,
        hasSession: !!sess,
        subjectName: subjName,
        teacherName: sess?.actualTeacher?.name || sess?.scheduledTeacher?.name || '',
        room: sess?.room || '',
        start: sess?.start || '',
        end: sess?.end || '',
        slotType,
        span: Math.max(1, Number(sess?.span || 1)),
        isLab: slotType === 'lab' || /\blab\b|-l$/i.test(subjName.trim()),
        present: pPres,
        od: pOD,
        leave: pLeave,
        absent: pAbs,
        totalMarked: pPres + pOD + pLeave + pAbs
      });
    }

    // Last 7 Days Attendance Trend Line
    const past7DateStart = new Date(new Date(dateStr).getTime() - 7 * 86400000);
    const past7AttDocs = await M.ClassAttendance.find({
      classId: String(cls._id),
      date: { $gte: past7DateStart, $lte: endOfDay }
    }).sort({ date: 1 }).lean();

    const trend = past7AttDocs.map(doc => {
      let tot = 0;
      let pres = 0;
      for (const p of doc.periods || []) {
        for (const r of p.records || []) {
          tot++;
          if (r.status === 'P') pres++;
        }
      }
      return {
        date: doc.date instanceof Date ? todayIST(doc.date) : String(doc.date),
        presentPct: calculateAttendancePct(pres, tot),
        totalMarked: tot
      };
    });

    return res.json({
      ok: true,
      classInfo: {
        classId: cls._id,
        name: cls.name,
        deptCode: cls.deptCode,
        deptName: cls.deptName,
        year: cls.year,
        section: cls.section,
        room: cls.room || cls.hallNo || '—',
        advisorName: cls.advisorTeacherName || '—',
        advisorTrackId: cls.advisorTeacherTrackId || '',
        enrolledCount: students.length
      },
      nowSession,
      todaySessions,
      roster,
      matrix,
      trend
    });
  } catch (err) {
    console.error('[Class Live View Error]:', err);
    return res.status(500).json({ error: 'Failed to retrieve Class Live View' });
  }
});

// POST /api/controller/sessions/:id/nudge — Nudge faculty for overdue or upcoming attendance
router.post('/sessions/:id/nudge', controllerNoticeLimiter, validate(S['POST /sessions/:id/nudge']), scopeMiddleware, controllerAuth, requireCan('nudgeTeacher'), asyncHandler(async (req, res, next) => {
  try {
    const session = await M.ClassSession.findById(req.params.id);
    if (!session) return res.status(404).json({ error: 'Class session not found' });

    // Scope check
    if (!req.scope.deptCodes.includes('ALL') && !req.scope.deptCodes.includes(session.deptCode)) {
      return res.status(403).json({ error: 'Access denied: Session outside your department' });
    }

    const teacherTrackId = session.actualTeacher?.trackId || session.scheduledTeacher?.trackId;
    if (!teacherTrackId) {
      return res.status(400).json({ error: 'No faculty assigned to this session' });
    }

    const { blockRows, blockPeriodLabel } = require('../utils/sessionBlocks');
    const dayRows = Number(session.span || 1) > 1
      ? await M.ClassSession.find({ classId: String(session.classId), date: String(session.date) }).sort({ periodNumber: 1 }).lean()
      : [session];
    const selfRow = dayRows.find(r => String(r._id) === String(session._id)) || session;
    const blockMembers = blockRows(dayRows, selfRow);
    const pNums = blockMembers.map(r => Number(r.periodNumber)).sort((a, b) => a - b);
    const pText = pNums.length > 1 ? `Periods ${blockPeriodLabel(blockMembers)}` : `Period ${session.periodNumber}`;
    const nudgeMessage = `[Attendance Nudge] Please record attendance for ${session.className} ${pText} (${session.subjectName || ''}).`;

    // Emit live SSE nudge
    broadcastSSE('session.nudge', {
      sessionId: session._id,
      periodNumbers: pNums,
      teacherTrackId,
      message: nudgeMessage,
      nudgedBy: req.user.trackId,
      at: new Date()
    }, session.deptCode);

    await logAction({
      req,
      action: 'NUDGE_FACULTY',
      target: session.className,
      details: {
        sessionId: session._id,
        teacherTrackId,
        periodNumber: session.periodNumber,
        periodNumbers: pNums
      }
    });

    return res.json({
      ok: true,
      message: `Nudge dispatched to faculty (${session.actualTeacher?.name || session.scheduledTeacher?.name})`
    });
  } catch (err) {
    console.error('[Nudge Error]:', err);
    return next(err);
  }
}));

/** Who is making the change, for the override, the session note and the notice. */
function changeActor(req) {
  const ctx = req.controllerContext || {};
  return {
    trackId: req.user.trackId || '',
    name: req.user.fullName || req.user.name || ctx.name || 'Controller',
    role: ctx.role === 'principal' ? 'principal' : (isSudoAdmin(req.user) ? 'admin' : 'hod')
  };
}

/** Send every changed period to the open screens. Returns the one the caller asked about. */
function sendSessionUpdates(rows, session) {
  rows.forEach(row => broadcastSSE('session.update', row, row.deptCode));
  return rows.find(row => String(row._id) === String(session._id)) || rows[0];
}

// POST /api/controller/sessions/:id/substitute — Assign substitute faculty to session
router.post('/sessions/:id/substitute', validate(S['POST /sessions/:id/substitute']), scopeMiddleware, controllerAuth, requireCan('assignSubstitute'), asyncHandler(async (req, res, next) => {
  try {
    const session = await M.ClassSession.findById(req.params.id);
    if (!session) return res.status(404).json({ error: 'Class session not found' });

    // Scope check
    if (!req.scope.deptCodes.includes('ALL') && !req.scope.deptCodes.includes(session.deptCode)) {
      return res.status(403).json({ error: 'Access denied: Session outside your department' });
    }

    const subTrackId = sanitizeToString(req.body.substituteTeacherTrackId || req.body.substituteTrackId);
    const reason = sanitizeToString(req.body.reason) || 'Administrative substitution';

    if (!subTrackId) {
      return res.status(400).json({ error: 'Substitute faculty trackId is required' });
    }

    const subTeacher = await M.Teacher.findOne({ trackId: subTrackId }).lean();
    if (!subTeacher) {
      return res.status(404).json({ error: 'Substitute faculty not found' });
    }

    const { rows, previous } = await sessionChange.assignSubstitute(session, subTeacher, { actor: changeActor(req), reason });
    const updated = sendSessionUpdates(rows, session);

    await logAction({
      req,
      action: 'ASSIGN_SUBSTITUTE',
      target: session.className,
      details: {
        sessionId: session._id,
        periodNumber: session.periodNumber,
        originalTeacher: previous,
        substituteTeacher: updated.actualTeacher,
        reason
      }
    });

    return res.json({
      ok: true,
      message: `Successfully assigned ${subTeacher.fullName || subTeacher.name} as substitute`,
      session: updated
    });
  } catch (err) {
    if (!err.expose) console.error('[Assign Substitute Error]:', err);
    return next(err);
  }
}));

// POST /api/controller/sessions/:id/cancel — Cancel period session for today
router.post('/sessions/:id/cancel', validate(S['POST /sessions/:id/cancel']), scopeMiddleware, controllerAuth, requireCan('cancelPeriod'), asyncHandler(async (req, res, next) => {
  try {
    const session = await M.ClassSession.findById(req.params.id);
    if (!session) return res.status(404).json({ error: 'Class session not found' });

    // Scope check
    if (!req.scope.deptCodes.includes('ALL') && !req.scope.deptCodes.includes(session.deptCode)) {
      return res.status(403).json({ error: 'Access denied: Session outside your department' });
    }

    const reason = sanitizeToString(req.body.reason);
    if (!reason) {
      return res.status(400).json({ error: 'Cancellation reason is required' });
    }

    const { rows } = await sessionChange.cancelSession(session, { actor: changeActor(req), reason });
    const updated = sendSessionUpdates(rows, session);

    await logAction({
      req,
      action: 'CANCEL_PERIOD_SESSION',
      target: session.className,
      details: {
        sessionId: session._id,
        periodNumber: session.periodNumber,
        reason
      }
    });

    return res.json({
      ok: true,
      message: `${sessionChange.periodText(rows).replace(/^p/, 'P')} for ${session.className} cancelled`,
      session: updated
    });
  } catch (err) {
    if (!err.expose) console.error('[Cancel Session Error]:', err);
    return next(err);
  }
}));

// POST /api/controller/sessions/:id/room — Move classroom for today's session
router.post('/sessions/:id/room', validate(S['POST /sessions/:id/room']), scopeMiddleware, controllerAuth, requireCan('moveRoom'), asyncHandler(async (req, res, next) => {
  try {
    const session = await M.ClassSession.findById(req.params.id);
    if (!session) return res.status(404).json({ error: 'Class session not found' });

    // Scope check
    if (!req.scope.deptCodes.includes('ALL') && !req.scope.deptCodes.includes(session.deptCode)) {
      return res.status(403).json({ error: 'Access denied: Session outside your department' });
    }

    const wantedRoom = sanitizeToString(req.body.room);
    const reason = sanitizeToString(req.body.reason) || 'Operational room change';

    if (!wantedRoom) {
      return res.status(400).json({ error: 'New room identifier is required' });
    }

    const { rows, previousRoom, newRoom } = await sessionChange.moveRoom(session, wantedRoom, { actor: changeActor(req), reason });
    const updated = sendSessionUpdates(rows, session);

    await logAction({
      req,
      action: 'MOVE_SESSION_ROOM',
      target: session.className,
      details: {
        sessionId: session._id,
        prevRoom: previousRoom,
        newRoom,
        reason
      }
    });

    return res.json({
      ok: true,
      message: `Classroom moved to ${newRoom}`,
      session: updated
    });
  } catch (err) {
    if (!err.expose) console.error('[Move Room Error]:', err);
    return next(err);
  }
}));

// POST /api/controller/sessions/:id/note — Append controller note to session
router.post('/sessions/:id/note', validate(S['POST /sessions/:id/note']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const session = await M.ClassSession.findById(req.params.id);
    if (!session) return res.status(404).json({ error: 'Class session not found' });

    // Scope check
    if (!req.scope.deptCodes.includes('ALL') && !req.scope.deptCodes.includes(session.deptCode)) {
      return res.status(403).json({ error: 'Access denied: Session outside your department' });
    }

    const text = sanitizeToString(req.body.text ?? req.body.note);
    if (!text) {
      return res.status(400).json({ error: 'Note text is required' });
    }

    if (!Array.isArray(session.notes)) session.notes = [];
    const noteEntry = {
      by: req.user.trackId,
      text,
      at: new Date()
    };
    session.notes.push(noteEntry);
    session.updatedAt = new Date();
    await session.save();

    await logAction(
      req.user.trackId || req.user._id,
      req.user.fullName || req.user.name || 'Controller',
      req.user.role || 'teacher',
      'Session Note Added',
      `Added executive note to session ${session._id} (${session.deptCode || ''})`,
      'controller',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'controller', subType: 'session-note', entityId: session._id, deptCode: session.deptCode || '' }
    );

    broadcastSSE('session.update', session, session.deptCode);

    return res.json({
      ok: true,
      message: 'Note added to session',
      notes: session.notes
    });
  } catch (err) {
    return next(err);
  }
}));

/**
 * Shared guard for attendance unlock approve/reject:
 * HOD-only, strictly scoped to the unlock alert's department; returns 404 when unknown.
 */
async function authorizeUnlockRequestDecision(req, res) {
  const caller = await ttAccess.resolveCallerContext(req);
  if (
    ttAccess.isRealSudoUser(req.user) ||
    ttAccess.isPrincipalUser(req.user) ||
    req.controllerContext?.role === 'principal' ||
    !ttAccess.isHodUserRole(req.user, caller)
  ) {
    res.status(403).json({ error: 'Only a department HoD may approve or reject attendance unlock requests.' });
    return null;
  }

  const reqId = req.params.id;
  if (!reqId || !mongoose.isValidObjectId(reqId)) {
    res.status(404).json({ error: 'Unlock request not found' });
    return null;
  }

  const alert = await M.Alert.findById(reqId);
  if (!alert) {
    res.status(404).json({ error: 'Unlock request not found' });
    return null;
  }

  const hodDeptIds = await commitApproval.resolveCallerHodDeptIds(req.user, caller);
  const callerDeptCodes = new Set(
    (req.scope?.deptCodes || [])
      .map(c => String(c || '').trim().toUpperCase())
      .filter(c => c && c !== 'ALL')
  );
  if (req.controllerContext?.deptCode) {
    callerDeptCodes.add(String(req.controllerContext.deptCode).trim().toUpperCase());
  }

  let alertDeptId = alert.deptId ? String(alert.deptId) : '';
  let alertDeptCode = alert.deptCode ? String(alert.deptCode).trim().toUpperCase() : '';
  if (alert.classId && (!alertDeptId || !alertDeptCode)) {
    const cls = await M.Class.findById(alert.classId).select('deptId deptCode').lean();
    if (cls) {
      if (!alertDeptId && cls.deptId) alertDeptId = String(cls.deptId);
      if (!alertDeptCode && cls.deptCode) alertDeptCode = String(cls.deptCode).trim().toUpperCase();
    }
  }

  const deptIdMatch = Boolean(alertDeptId && hodDeptIds.has(alertDeptId));
  const deptCodeMatch = Boolean(alertDeptCode && callerDeptCodes.has(alertDeptCode));
  if (!deptIdMatch && !deptCodeMatch) {
    res.status(403).json({ error: 'Access denied: Unlock request is outside your department.' });
    return null;
  }

  return alert;
}

// POST /api/controller/unlock-requests/:id/approve — Controller approves teacher's unlock request
router.post('/unlock-requests/:id/approve', validate(S['POST /unlock-requests/:id/approve']), scopeMiddleware, controllerAuth, requireCan('approveUnlockRequest'), asyncHandler(async (req, res, next) => {
  try {
    const alert = await authorizeUnlockRequestDecision(req, res);
    if (!alert) return;

    const reqId = req.params.id;
    const classId = alert.classId;
    const periodNumber = alert.context?.periodNumber;
    const targetDate = alert.context?.date || getTodayIST();
    if (classId) await assertWritable(classId, targetDate);

    alert.status = 'resolved';
    alert.resolvedAt = new Date();
    await alert.save();

    // Unlock attendance record in ClassAttendance so the teacher can make the edit
    if (classId && periodNumber) {
      const startOfDay = new Date(targetDate + 'T00:00:00.000Z');
      const endOfDay = new Date(targetDate + 'T23:59:59.999Z');

      await M.ClassAttendance.updateMany(
        {
          classId: String(classId),
          date: { $gte: startOfDay, $lte: endOfDay },
          'periods.periodNumbers': Number(periodNumber)
        },
        {
          $set: {
            'periods.$[pElem].records.$[rElem].locked': false
          }
        },
        {
          arrayFilters: [
            { 'pElem.periodNumbers': Number(periodNumber) },
            { 'rElem.locked': true }
          ]
        }
      );
    }

    await logAction({
      req,
      action: 'APPROVE_ATTENDANCE_UNLOCK',
      target: classId || 'Class',
      details: { reqId, classId, periodNumber, date: targetDate }
    });

    return res.json({
      ok: true,
      message: 'Attendance unlock request approved. The teacher has been granted editing access.'
    });
  } catch (err) {
    console.error('[Approve Unlock Error]:', err);
    return next(err);
  }
}));

// POST /api/controller/unlock-requests/:id/reject — Controller rejects teacher's unlock request
router.post('/unlock-requests/:id/reject', validate(S['POST /unlock-requests/:id/reject']), scopeMiddleware, controllerAuth, requireCan('approveUnlockRequest'), asyncHandler(async (req, res, next) => {
  try {
    const alert = await authorizeUnlockRequestDecision(req, res);
    if (!alert) return;

    const reqId = req.params.id;
    alert.status = 'resolved';
    alert.resolvedAt = new Date();
    await alert.save();

    await logAction({
      req,
      action: 'REJECT_ATTENDANCE_UNLOCK',
      target: alert.classId || 'Class',
      details: { reqId, reason: req.body?.reason }
    });

    return res.json({
      ok: true,
      message: 'Attendance unlock request rejected.'
    });
  } catch (err) {
    return next(err);
  }
}));

// ── C5. Free-Teacher Finder & Alerts Digest

// GET /api/controller/free-teachers — Ranked candidate faculty for period substitution
router.get('/free-teachers', validate(S['GET /free-teachers']), scopeMiddleware, controllerAuth, async (req, res) => {
  try {
    const dateStr = sanitizeToString(req.query.date) || getTodayIST();
    const periodNumber = Number(req.query.period) || 1;
    const deptCode = sanitizeToString(req.query.deptCode) || (req.scope.deptCodes[0] !== 'ALL' ? req.scope.deptCodes[0] : null);
    const subjectId = sanitizeToString(req.query.subjectId) || null;
    const subjectCode = sanitizeToString(req.query.subjectCode) || null;
    const classId = sanitizeToString(req.query.classId) || null;

    const candidates = await getFreeTeachers({
      dateStr,
      periodNumber,
      deptCode,
      classId,
      subjectId,
      subjectCode
    });

    return res.json({
      ok: true,
      date: dateStr,
      periodNumber,
      count: candidates.length,
      candidates
    });
  } catch (err) {
    console.error('[Free-Teachers Error]:', err);
    return res.status(500).json({ error: 'Failed to retrieve available free faculty' });
  }
});

// GET /api/controller/alerts/digest — 30-min Executive Digest for Principal / Executive oversight
router.get('/alerts/digest', validate(S['GET /alerts/digest']), scopeMiddleware, controllerAuth, async (req, res) => {
  try {
    const digest = await generatePrincipalDigest(req.scope.deptCodes);
    return res.json({ ok: true, digest });
  } catch (err) {
    console.error('[Alerts Digest Error]:', err);
    return res.status(500).json({ error: 'Failed to generate alert digest' });
  }
});

// GET /api/controller/me — Identity, acting roles, scope and capabilities
router.get('/me', validate(S['GET /me']), scopeMiddleware, controllerAuth, async (req, res) => {
  try {
    return res.json({
      ok: true,
      user: {
        trackId: req.user.trackId,
        name: req.user.fullName || req.user.name,
        username: req.user.username,
        role: req.user.role,
        email: req.user.email || '',
        isPrincipal: req.scope.isPrincipalUser,
        isHod: req.scope.isHodUser,
        isActingHod: req.scope.isActingHod
      },
      scope: req.scope
    });
  } catch (err) {
    console.error('[Controller /me Error]:', err);
    res.status(500).json({ error: 'Failed to retrieve controller identity and scope' });
  }
});

// Helper to get Department query filter based on controller scope
function getDeptFilter(req, requestedDeptId) {
  if (req.controllerContext.role === 'hod') {
    return req.controllerContext.deptId ? { $in: [req.controllerContext.deptId, String(req.controllerContext.deptId)] } : null;
  }
  if (requestedDeptId && mongoose.isValidObjectId(requestedDeptId)) {
    return requestedDeptId;
  }
  return null;
}

// GET /api/controller/init — Bootstrap context, profile and badge counts
router.get('/init', validate(S['GET /init']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const isHod = ctx.role === 'hod';

    // Build leave filter
    const studentLeaveFilter = { status: 'Pending' };
    const teacherLeaveFilter = { status: 'Pending' };

    if (isHod && ctx.deptId) {
      studentLeaveFilter.deptId = ctx.deptId;
      teacherLeaveFilter.deptId = ctx.deptId;
      studentLeaveFilter.$or = [{ hodStatus: 'Pending' }, { advisorStatus: 'Approved', hodStatus: { $in: ['Pending', 'N/A'] } }];
      teacherLeaveFilter.hodStatus = 'Pending';
    } else if (ctx.role === 'principal') {
      studentLeaveFilter.escalationLevel = 'principal';
      teacherLeaveFilter.$or = [{ escalationLevel: 'principal', principalStatus: 'Pending' }, { isEmergency: false, hodStatus: 'Approved', principalStatus: 'Pending' }];
    }

    const [pendingStudentLeaves, pendingTeacherLeaves, allDepts] = await Promise.all([
      M.LeaveRequest.countDocuments(studentLeaveFilter),
      M.TeacherLeaveRequest.countDocuments(teacherLeaveFilter),
      M.Department.find({}).select('name code trackId threeLetterCode number hodName').lean()
    ]);

    const capabilities = buildControllerCapabilities(req.scope, ctx, req.controllerRights);

    res.json({
      context: ctx,
      capabilities,
      acting: req.scope?.acting || false,
      isPrincipalUser: Boolean(req.scope?.isPrincipalUser),
      serverDateIST: getTodayIST(),
      badges: {
        pendingStudentLeaves,
        pendingTeacherLeaves,
        totalPendingLeaves: pendingStudentLeaves + pendingTeacherLeaves
      },
      departments: allDepts
    });
  } catch (err) {
    console.error('[Controller Init Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/dashboard — Aggregated dashboard statistics & trends
router.get('/dashboard', validate(S['GET /dashboard']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const isHod = ctx.role === 'hod';
    const deptId = isHod ? ctx.deptId : (sanitizeToString(req.query.deptId) || null);

    // Queries scoped
    const studentFilter = deptId ? { deptId } : {};
    const facultyFilter = deptId ? { deptId } : {};
    const classFilter = deptId ? { deptId } : {};

    const [totalStudents, totalFaculty, totalClasses, activeClasses] = await Promise.all([
      M.Student.countDocuments(studentFilter),
      M.Teacher.countDocuments(facultyFilter),
      M.Class.countDocuments(classFilter),
      M.Class.find(classFilter).select('_id trackId name deptId deptName deptCode section year batch').lean()
    ]);

    const classIds = activeClasses.map(c => c.trackId || String(c._id));

    // Today's Attendance calculation
    const [tY, tM, tD] = getTodayIST().split('-').map(Number);
    const today = new Date(Date.UTC(tY, tM - 1, tD, 0, 0, 0, 0));
    // normalized to UTC start of day
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const todayAttFilter = {
      date: { $gte: today, $lt: tomorrow }
    };
    if (classIds.length > 0) {
      todayAttFilter.classId = { $in: classIds };
    }

    const todayAttendanceDocs = await M.ClassAttendance.find(todayAttFilter).lean();

    let totalPresentRecords = 0;
    let totalAbsentRecords = 0;
    const classAttendanceMap = {};

    todayAttendanceDocs.forEach(doc => {
      (doc.periods || []).forEach(period => {
        (period.records || []).forEach(rec => {
          if (rec.status === 'P') totalPresentRecords++;
          else if (rec.status === 'AB') totalAbsentRecords++;
        });
      });
      classAttendanceMap[doc.classId] = (classAttendanceMap[doc.classId] || 0) + 1;
    });

    const totalMarked = totalPresentRecords + totalAbsentRecords;
    const todayPct = totalMarked > 0 ? Math.round((totalPresentRecords / totalMarked) * 100) : 0;

    // 7-day attendance trend
    const sevenDaysAgo = new Date(today);
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);

    const trendDocs = await M.ClassAttendance.find({
      date: { $gte: sevenDaysAgo, $lt: tomorrow },
      ...(classIds.length > 0 ? { classId: { $in: classIds } } : {})
    }).lean();

    const dayWiseTrend = {};
    for (let i = 0; i < 7; i++) {
      const d = new Date(sevenDaysAgo);
      d.setDate(d.getDate() + i);
      const iso = todayIST(d);
      dayWiseTrend[iso] = { present: 0, absent: 0, total: 0 };
    }

    trendDocs.forEach(doc => {
      const dateStr = doc.date ? (typeof doc.date === 'string' ? doc.date.split('T')[0] : todayIST(doc.date)) : '';
      if (dayWiseTrend[dateStr]) {
        (doc.periods || []).forEach(p => {
          (p.records || []).forEach(r => {
            if (r.status === 'P') dayWiseTrend[dateStr].present++;
            else if (r.status === 'AB') dayWiseTrend[dateStr].absent++;
            dayWiseTrend[dateStr].total++;
          });
        });
      }
    });

    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const trendChart = Object.keys(dayWiseTrend).map(iso => {
      const item = dayWiseTrend[iso];
      const d = new Date(iso);
      const pct = item.total > 0 ? Math.round((item.present / item.total) * 100) : 0;
      return {
        date: iso,
        day: dayNames[d.getDay()],
        present: item.present,
        absent: item.absent,
        total: item.total,
        pct: pct
      };
    });

    // Principal-specific metrics
    let deptComparison = [];
    let hodMatrix = [];
    let onlineUsersCount = 0;

    if (ctx.role === 'principal') {
      const allDepts = await M.Department.find({}).lean();
      const onlineCount = await M.User.countDocuments({ online: true });
      onlineUsersCount = onlineCount;

      deptComparison = await Promise.all(allDepts.map(async dept => {
        const dClasses = await M.Class.find({ deptId: dept._id }).select('trackId').lean();
        const dClassIds = dClasses.map(c => c.trackId || String(c._id));
        const dAttDocs = await M.ClassAttendance.find({
          date: { $gte: today, $lt: tomorrow },
          classId: { $in: dClassIds }
        }).lean();

        let dP = 0, dA = 0;
        dAttDocs.forEach(doc => {
          (doc.periods || []).forEach(p => {
            (p.records || []).forEach(r => {
              if (r.status === 'P') dP++;
              else if (r.status === 'AB') dA++;
            });
          });
        });
        const dTot = dP + dA;
        const dPct = dTot > 0 ? Math.round((dP / dTot) * 100) : 0;
        const stuCount = await M.Student.countDocuments({ deptId: dept._id });
        const facCount = await M.Teacher.countDocuments({ deptId: dept._id });

        return {
          deptId: dept._id,
          name: dept.name,
          code: dept.code || dept.threeLetterCode,
          hodName: dept.hodName || '—',
          studentCount: stuCount,
          facultyCount: facCount,
          todayPresent: dP,
          todayAbsent: dA,
          todayPct: dPct
        };
      }));

      hodMatrix = allDepts.map(dept => ({
        deptId: dept._id,
        deptName: dept.name,
        deptCode: dept.code || dept.threeLetterCode,
        hodName: dept.hodName || 'Not Assigned',
        courseType: dept.courseType || 'UG',
        branch: dept.branch || 'B.E'
      }));
    }

    res.json({
      metrics: {
        totalStudents,
        totalFaculty,
        totalClasses,
        todayAttendance: {
          present: totalPresentRecords,
          absent: totalAbsentRecords,
          total: totalMarked,
          pct: todayPct
        },
        onlineUsers: onlineUsersCount
      },
      trendChart,
      deptComparison,
      hodMatrix,
      activeClassesSummary: {
        total: activeClasses.length,
        markedToday: Object.keys(classAttendanceMap).length
      }
    });
  } catch (err) {
    console.error('[Controller Dashboard Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/attendance/daily — Detailed attendance by date & class
router.get('/attendance/daily', validate(S['GET /attendance/daily']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const isHod = ctx.role === 'hod';
    const dateStr = sanitizeToString(req.query.date) || getTodayIST();
    const deptId = isHod ? ctx.deptId : (sanitizeToString(req.query.deptId) || null);
    const classId = sanitizeToString(req.query.classId) || null;

    const startDate = new Date(dateStr + 'T00:00:00.000Z');
    const endDate = new Date(dateStr + 'T23:59:59.999Z');

    const classQuery = deptId ? { deptId } : {};
    if (classId) classQuery._id = classId;

    const classes = await M.Class.find(classQuery).sort({ name: 1 }).lean();
    const classLookup = {};
    classes.forEach(c => {
      const key = c.trackId || String(c._id);
      classLookup[key] = c;
    });

    const targetClassIds = Object.keys(classLookup);

    const attDocs = await M.ClassAttendance.find({
      date: { $gte: startDate, $lte: endDate },
      ...(targetClassIds.length ? { classId: { $in: targetClassIds } } : {})
    }).lean();

    const attendanceByClass = {};
    classes.forEach(c => {
      const idStr = c.trackId || String(c._id);
      attendanceByClass[idStr] = {
        classId: c._id,
        classTrackId: c.trackId,
        className: c.name,
        deptName: c.deptName,
        deptCode: c.deptCode,
        section: c.section,
        year: c.year,
        sem: c.sem,
        hallNo: c.hallNo || '—',
        advisorName: c.advisorTeacherName || '—',
        periods: [],
        totalPresent: 0,
        totalAbsent: 0,
        pct: 0,
        markedPeriodsCount: 0,
        isFullyMarked: false
      };
    });

    attDocs.forEach(doc => {
      const cls = attendanceByClass[doc.classId];
      if (!cls) return;

      (doc.periods || []).forEach(p => {
        let pPresent = 0;
        let pAbsent = 0;
        (p.records || []).forEach(r => {
          if (r.status === 'P') pPresent++;
          else if (r.status === 'AB') pAbsent++;
        });
        const pTotal = pPresent + pAbsent;
        const pPct = pTotal > 0 ? Math.round((pPresent / pTotal) * 100) : 0;

        cls.periods.push({
          periodNumbers: p.periodNumbers || [],
          subjectTrackId: p.subjectTrackId,
          markedBy: p.markedBy,
          markedAt: p.markedAt,
          topic: p.topic || '',
          notes: p.notes || '',
          present: pPresent,
          absent: pAbsent,
          total: pTotal,
          pct: pPct
        });

        cls.totalPresent += pPresent;
        cls.totalAbsent += pAbsent;
      });

      cls.markedPeriodsCount = cls.periods.length;
      const totalAll = cls.totalPresent + cls.totalAbsent;
      cls.pct = totalAll > 0 ? Math.round((cls.totalPresent / totalAll) * 100) : 0;
      cls.isFullyMarked = cls.markedPeriodsCount >= 7; // Typical 7-period day
    });

    res.json({
      date: dateStr,
      classes: Object.values(attendanceByClass),
      summary: {
        totalClasses: classes.length,
        markedClasses: attDocs.length,
        totalPresent: Object.values(attendanceByClass).reduce((s, c) => s + c.totalPresent, 0),
        totalAbsent: Object.values(attendanceByClass).reduce((s, c) => s + c.totalAbsent, 0)
      }
    });
  } catch (err) {
    console.error('[Controller Daily Attendance Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/leaves/student — Student leave requests
router.get('/leaves/student', validate(S['GET /leaves/student']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const isHod = ctx.role === 'hod';
    const status = sanitizeToString(req.query.status) || 'all';
    const deptId = isHod ? ctx.deptId : (sanitizeToString(req.query.deptId) || null);

    const filter = {};
    if (deptId) filter.deptId = deptId;

    if (status === 'pending') {
      filter.status = 'Pending';
      if (isHod) {
        filter.$or = [{ hodStatus: 'Pending' }, { advisorStatus: 'Approved', hodStatus: { $in: ['Pending', 'N/A'] } }];
      }
    } else if (status === 'approved') {
      filter.status = 'Approved';
    } else if (status === 'rejected') {
      filter.status = 'Rejected';
    }

    const leaves = await M.LeaveRequest.find(filter)
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();

    res.json(leaves);
  } catch (err) {
    console.error('[Controller Student Leaves Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/leaves/teacher — Faculty leave requests
router.get('/leaves/teacher', validate(S['GET /leaves/teacher']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const isHod = ctx.role === 'hod';
    const status = sanitizeToString(req.query.status) || 'all';
    const deptId = isHod ? ctx.deptId : (sanitizeToString(req.query.deptId) || null);

    const filter = {};
    if (deptId) filter.deptId = deptId;

    if (status === 'pending') {
      if (isHod) {
        filter.hodStatus = 'Pending';
      } else {
        filter.$or = [
          { escalationLevel: 'principal', principalStatus: 'Pending' },
          { isEmergency: false, hodStatus: 'Approved', principalStatus: 'Pending' }
        ];
      }
    } else if (status === 'approved') {
      filter.status = 'Approved';
    } else if (status === 'rejected') {
      filter.status = 'Rejected';
    }

    const teacherLeaves = await M.TeacherLeaveRequest.find(filter)
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();

    res.json(teacherLeaves);
  } catch (err) {
    console.error('[Controller Teacher Leaves Error]:', err);
    return next(err);
  }
}));

// POST /api/controller/leaves/approve — Single or Bulk Leave Approval
router.post('/leaves/approve', validate(S['POST /leaves/approve']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const { ids, type, remarks } = req.body;

    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'Please provide array of leave IDs to approve' });
    }
    const leaveType = type === 'teacher' ? 'teacher' : 'student';

    let updatedCount = 0;

    if (leaveType === 'student') {
      for (const id of ids) {
        const leave = await M.LeaveRequest.findById(id);
        if (!leave) {
          if (ids.length === 1) return res.status(404).json({ error: 'Leave request not found' });
          continue;
        }

        // Security check for HOD
        const allowedDeptIds = new Set([String(ctx.deptId || ''), ...((req.scope?.deptIds || []).map(String))].filter(Boolean));
        const allowedDeptCodes = new Set((req.scope?.deptCodes || []).map(c => String(c).toUpperCase()));
        const leaveDeptMatch = allowedDeptIds.has(String(leave.deptId || '')) ||
          (leave.deptCode && allowedDeptCodes.has(String(leave.deptCode).toUpperCase()));
        if (ctx.role === 'hod' && !allowedDeptCodes.has('ALL') && !leaveDeptMatch) {
          if (ids.length === 1) return res.status(403).json({ error: 'Access denied: Leave request belongs to another department' });
          continue;
        }

        if (leave.status === 'Approved') {
          if (ids.length === 1) return res.status(400).json({ error: 'Leave request is already approved' });
          continue;
        }
        if (!['Pending', 'pending', 'pending_hod'].includes(leave.status)) {
          if (ids.length === 1) return res.status(400).json({ error: `Cannot approve leave in status '${leave.status}'` });
          continue;
        }

        leave.hodStatus = 'Approved';
        leave.hodReviewedBy = ctx.name;
        leave.hodReviewedAt = new Date();
        leave.hodRemarks = remarks || 'Approved by HOD';
        leave.status = 'Approved';
        leave.reviewedBy = ctx.name;
        leave.reviewedAt = new Date();
        leave.reviewRemarks = remarks || 'Approved';

        await leave.save();
        await settle({ kind: ['leaveReview', 'studentLeave'], id: leave._id });
        updatedCount++;

        // Notify Student
        await sendNotice('leave.decided', {
          type: 'leave-approval',
          from: ctx.name,
          fromRole: ctx.role,
          message: `Your ${leave.category} request from ${leave.fromDate} to ${leave.toDate} has been APPROVED by ${ctx.name} (${ctx.role.toUpperCase()}).`,
          priority: 'Normal',
          toStudentId: leave.studentId,
          toStudentTrackId: leave.studentTrackId,
          toStudentName: leave.studentName,
          leaveRequestId: leave._id,
          time: new Date()
        }, { reason: 'own_request', params: { status: 'approved' } }).catch(err => console.warn('[notify] failed', 'leave-approval', err.name));
      }
    } else {
      // Teacher Leaves
      for (const id of ids) {
        const tLeave = await M.TeacherLeaveRequest.findById(id);
        if (!tLeave) {
          if (ids.length === 1) return res.status(404).json({ error: 'Leave request not found' });
          continue;
        }

        // A2: Block self-approval by HOD or Principal
        if (isFacultyLeaveOwner(req.user, tLeave)) {
          if (ids.length === 1) return res.status(403).json({ error: 'Access denied: You cannot approve your own leave request' });
          continue;
        }

        if (ctx.role === 'hod') {
          const hodCheck = canHodActOnFacultyLeave(req.user, tLeave);
          if (!hodCheck.allowed) {
            if (ids.length === 1) return res.status(403).json({ error: hodCheck.error });
            continue;
          }
          if (!['pending_hod', 'Pending', 'pending'].includes(tLeave.status)) {
            if (ids.length === 1) return res.status(400).json({ error: `Cannot endorse leave in status '${tLeave.status}'` });
            continue;
          }

          // Endorsed by HOD, forwarded to Principal per LD9 (including emergency)
          tLeave.hodStatus = 'Approved';
          tLeave.hodReviewedBy = ctx.name;
          tLeave.hodReviewedAt = new Date();
          tLeave.hodRemarks = remarks || (tLeave.isEmergency ? 'Emergency endorsed by HOD, urgent review needed' : 'Endorsed by HOD, forwarded to Principal');
          tLeave.escalationLevel = 'principal';
          tLeave.principalStatus = 'Pending';
          tLeave.status = 'pending_principal';
          await tLeave.save();
          await requestNotices.facultyLeaveSubmitted(tLeave); // closes the HOD's notice and asks the Principal
          updatedCount++;
        } else if (ctx.role === 'principal') {
          if (!['pending_principal', 'pending_hod', 'Pending', 'pending'].includes(tLeave.status)) {
            if (ids.length === 1) return res.status(400).json({ error: `Cannot approve leave in status '${tLeave.status}'` });
            continue;
          }
          // Principal Final Approval (LD9)
          tLeave.principalStatus = 'Approved';
          tLeave.principalReviewedBy = ctx.name;
          tLeave.principalReviewedAt = new Date();
          tLeave.principalRemarks = remarks || 'Approved by Principal';
          tLeave.status = 'Approved';
          await tLeave.save();
          await requestNotices.facultyLeaveClosed(tLeave);
          updatedCount++;

          if (Array.isArray(tLeave.substitutions) && tLeave.substitutions.length > 0) {
            let subConfirmedAny = false;
            for (const sub of tLeave.substitutions) {
              // A2: Write overrides ONLY for substitutes that actually accepted
              if (!sub.classId || !sub.date || !sub.periodNumber || !sub.substituteTeacherTrackId || sub.status !== 'accepted') continue;
              sub.status = 'confirmed';
              subConfirmedAny = true;
              try {
                const subDate = new Date(sub.date + (String(sub.date).includes('T') ? '' : 'T00:00:00.000Z'));
                const pNum = Number(sub.periodNumber);
                await M.Override.findOneAndUpdate(
                  {
                    classId: sub.classId,
                    date: subDate,
                    $or: [{ period: pNum }, { periodNumber: pNum }]
                  },
                  {
                    classId: sub.classId,
                    date: subDate,
                    period: pNum,
                    periodNumber: pNum,
                    type: 'substitute',
                    originalSlot: {
                      teacher: tLeave.teacherName,
                      teacherName: tLeave.teacherName,
                      teacherTrackId: tLeave.teacherTrackId,
                      subject: sub.subjectName,
                      subjectName: sub.subjectName,
                      room: sub.hallNo,
                      hallNo: sub.hallNo
                    },
                    newSlot: {
                      teacher: sub.substituteTeacherName,
                      teacherName: sub.substituteTeacherName,
                      teacherTrackId: sub.substituteTeacherTrackId,
                      subject: sub.subjectName,
                      subjectName: sub.subjectName,
                      room: sub.hallNo,
                      hallNo: sub.hallNo
                    },
                    reason: `Leave substitution for ${tLeave.teacherName}`,
                    approvedBy: ctx.name,
                    requestId: tLeave.requestId || String(tLeave._id),
                    source: {
                      type: tLeave.isEmergency ? 'EMERGENCY' : 'FACULTY_LEAVE',
                      requestId: tLeave.requestId || String(tLeave._id)
                    },
                    status: 'confirmed',
                    assignedBy: {
                      trackId: ctx.trackId || '',
                      role: 'principal'
                    },
                    originalTeacher: {
                      trackId: tLeave.teacherTrackId,
                      name: tLeave.teacherName
                    },
                    substituteTeacher: {
                      trackId: sub.substituteTeacherTrackId,
                      name: sub.substituteTeacherName
                    }
                  },
                  { upsert: true, returnDocument: 'after' }
                );

                await syncAcceptedSubstitutionToMatrices({
                  leaveReq: tLeave,
                  slot: sub,
                  actor: { name: ctx.name, trackId: ctx.trackId, role: 'principal' }
                }).catch(err => console.warn('[controller approve] matrix sync failed:', err.message));

              // Notify the substitute teacher
              await sendNotice('sub.assigned', {
                type: 'leave-approval',
                from: ctx.name,
                fromRole: ctx.role,
                message: `You have been assigned as SUBSTITUTE for ${tLeave.teacherName} in ${sub.className} (Period ${sub.periodNumber}) on ${sub.date}.`,
                priority: 'High',
                toTeacherTrackId: sub.substituteTeacherTrackId,
                toTeacherName: sub.substituteTeacherName,
                time: new Date()
              }, { reason: 'chosen' }).catch(err => console.warn('[notify] failed', 'leave-approval', err.name));
            } catch (ovErr) {
              console.error('[Substitution DayOverride Error]:', ovErr);
            }
          }
          if (subConfirmedAny) {
            await tLeave.save();
          }
        }
      }

        // Notify Teacher
        await sendNotice('leave.decided', {
          type: 'leave-approval',
          from: ctx.name,
          fromRole: ctx.role,
          message: `Your leave request from ${tLeave.fromDate} to ${tLeave.toDate} has been ${tLeave.status === 'Approved' ? 'APPROVED' : 'forwarded to Principal for approval'}.`,
          priority: 'Normal',
          toTeacherId: tLeave.teacherId,
          toTeacherTrackId: tLeave.teacherTrackId,
          toTeacherName: tLeave.teacherName,
          time: new Date()
        }, { reason: 'own_request', params: { status: tLeave.status === 'Approved' ? 'approved' : 'endorsed by your HOD' } }).catch(err => console.warn('[notify] failed', 'leave-approval', err.name));
      }
    }

    await logAction(
      ctx.trackId,
      ctx.name,
      ctx.role === 'principal' ? 'admin' : 'teacher',
      'Leave Bulk Approved',
      `Approved ${updatedCount} ${leaveType} leave request(s)`,
      'data',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'controller', subType: 'leave-approve', role: ctx.role }
    );

    res.json({ success: true, count: updatedCount });
  } catch (err) {
    console.error('[Controller Leave Approve Error]:', err);
    return next(err);
  }
}));

// POST /api/controller/leaves/reject — Single or Bulk Leave Rejection
router.post('/leaves/reject', validate(S['POST /leaves/reject']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const { ids, type, remarks } = req.body;

    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'Please provide array of leave IDs to reject' });
    }
    const leaveType = type === 'teacher' ? 'teacher' : 'student';
    let updatedCount = 0;

    if (leaveType === 'student') {
      for (const id of ids) {
        const leave = await M.LeaveRequest.findById(id);
        if (!leave) {
          if (ids.length === 1) return res.status(404).json({ error: 'Leave request not found' });
          continue;
        }
        const allowedDeptIds = new Set([String(ctx.deptId || ''), ...((req.scope?.deptIds || []).map(String))].filter(Boolean));
        const allowedDeptCodes = new Set((req.scope?.deptCodes || []).map(c => String(c).toUpperCase()));
        const leaveDeptMatch = allowedDeptIds.has(String(leave.deptId || '')) ||
          (leave.deptCode && allowedDeptCodes.has(String(leave.deptCode).toUpperCase()));
        if (ctx.role === 'hod' && !allowedDeptCodes.has('ALL') && !leaveDeptMatch) {
          if (ids.length === 1) return res.status(403).json({ error: 'Access denied: Leave request belongs to another department' });
          continue;
        }
        if (leave.status === 'Rejected' && ids.length === 1) return res.status(400).json({ error: 'Leave request is already rejected' });
        if (leave.status === 'Rejected') continue;
        if (['Rejected', 'rejected', 'Cancelled', 'cancelled'].includes(leave.status) ||
            (ctx.role === 'hod' && ['Approved', 'approved'].includes(leave.status))) {
          if (ids.length === 1) return res.status(400).json({ error: `Cannot reject leave in status '${leave.status}'` });
          continue;
        }

        leave.hodStatus = 'Rejected';
        leave.hodReviewedBy = ctx.name;
        leave.hodReviewedAt = new Date();
        leave.hodRemarks = remarks || 'Rejected by HOD';
        leave.status = 'Rejected';
        leave.reviewedBy = ctx.name;
        leave.reviewedAt = new Date();
        leave.reviewRemarks = remarks || 'Rejected';

        await leave.save();
        await settle({ kind: ['leaveReview', 'studentLeave'], id: leave._id });
        updatedCount++;

        // Notify Student
        await sendNotice('leave.decided', {
          type: 'leave-rejection',
          from: ctx.name,
          fromRole: ctx.role,
          message: `Your ${leave.category} request from ${leave.fromDate} to ${leave.toDate} was REJECTED by ${ctx.name}. Remarks: ${remarks || 'None'}`,
          priority: 'Urgent',
          toStudentId: leave.studentId,
          toStudentTrackId: leave.studentTrackId,
          toStudentName: leave.studentName,
          leaveRequestId: leave._id,
          time: new Date()
        }, { reason: 'own_request', params: { status: 'rejected' } }).catch(err => console.warn('[notify] failed', 'leave-rejection', err.name));
      }
    } else {
      for (const id of ids) {
        const tLeave = await M.TeacherLeaveRequest.findById(id);
        if (!tLeave) {
          if (ids.length === 1) return res.status(404).json({ error: 'Leave request not found' });
          continue;
        }
        if (isFacultyLeaveOwner(req.user, tLeave)) {
          if (ids.length === 1) return res.status(403).json({ error: 'Access denied: You cannot reject your own leave request' });
          continue;
        }
        if (ctx.role === 'hod') {
          const hodCheck = canHodActOnFacultyLeave(req.user, tLeave);
          if (!hodCheck.allowed) {
            if (ids.length === 1) return res.status(403).json({ error: hodCheck.error });
            continue;
          }
          if (!['pending_hod', 'Pending', 'pending'].includes(tLeave.status)) {
            if (ids.length === 1) return res.status(400).json({ error: `HOD cannot reject leave in status '${tLeave.status}'` });
            continue;
          }
          tLeave.hodStatus = 'Rejected';
          tLeave.hodReviewedBy = ctx.name;
          tLeave.hodReviewedAt = new Date();
          tLeave.hodRemarks = remarks || 'Rejected by HOD';
        } else {
          if (['Rejected', 'rejected', 'Cancelled', 'cancelled'].includes(tLeave.status)) {
            if (ids.length === 1) return res.status(400).json({ error: `Cannot reject leave in status '${tLeave.status}'` });
            continue;
          }
          if (['Approved', 'approved'].includes(tLeave.status)) {
            await cancelLeaveOverridesAndActing(tLeave, M);
          }
          tLeave.principalStatus = 'Rejected';
          tLeave.principalReviewedBy = ctx.name;
          tLeave.principalReviewedAt = new Date();
          tLeave.principalRemarks = remarks || 'Rejected by Principal';
        }
        tLeave.status = 'Rejected';
        await tLeave.save();
        await releaseSubstitutionsFromMatrices({ leaveReq: tLeave, actor: req.user });
        await requestNotices.facultyLeaveClosed(tLeave, { off: true });
        updatedCount++;

        // Notify Teacher
        await sendNotice('leave.decided', {
          type: 'leave-rejection',
          from: ctx.name,
          fromRole: ctx.role,
          message: `Your leave request from ${tLeave.fromDate} to ${tLeave.toDate} was REJECTED. Reason: ${remarks || 'None'}`,
          priority: 'Urgent',
          toTeacherId: tLeave.teacherId,
          toTeacherTrackId: tLeave.teacherTrackId,
          toTeacherName: tLeave.teacherName,
          time: new Date()
        }, { reason: 'own_request', params: { status: 'rejected' } }).catch(err => console.warn('[notify] failed', 'leave-rejection', err.name));
      }
    }

    await logAction(
      ctx.trackId,
      ctx.name,
      ctx.role === 'principal' ? 'admin' : 'teacher',
      'Leave Bulk Rejected',
      `Rejected ${updatedCount} ${leaveType} leave request(s)`,
      'data',
      'warning',
      req.ip,
      req.user.sessionId,
      { module: 'controller', subType: 'leave-reject', role: ctx.role, count: updatedCount }
    );

    res.json({ success: true, count: updatedCount });
  } catch (err) {
    console.error('[Controller Leave Reject Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/faculty — Faculty directory with today's marking status
router.get('/faculty', validate(S['GET /faculty']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const isHod = ctx.role === 'hod';
    const deptId = isHod ? ctx.deptId : (sanitizeToString(req.query.deptId) || null);
    const search = sanitizeToString(req.query.search) || '';

    const filter = {};
    if (deptId) filter.deptId = deptId;
    if (search) {
      filter.$or = [
        { fullName: new RegExp(escapeRegex(search), 'i') },
        { employeeNo: new RegExp(escapeRegex(search), 'i') },
        { designation: new RegExp(escapeRegex(search), 'i') },
        { username: new RegExp(escapeRegex(search), 'i') }
      ];
    }

    const teachers = await M.Teacher.find(filter)
      .select('-password -passwordHistory')
      .sort({ fullName: 1 })
      .lean();

    // Check today's attendance marking completion for each teacher
    const [tY, tM, tD] = getTodayIST().split('-').map(Number);
    const today = new Date(Date.UTC(tY, tM - 1, tD, 0, 0, 0, 0));
    // normalized to UTC start of day
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const todayAtt = await M.ClassAttendance.find({
      date: { $gte: today, $lt: tomorrow }
    }).lean();

    const teacherMarkedPeriods = {};
    todayAtt.forEach(doc => {
      (doc.periods || []).forEach(p => {
        if (p.teacherTrackId) {
          teacherMarkedPeriods[p.teacherTrackId] = (teacherMarkedPeriods[p.teacherTrackId] || 0) + 1;
        }
      });
    });

    const enriched = teachers.map(t => ({
      _id: t._id,
      trackId: t.trackId,
      fullName: t.fullName,
      employeeNo: t.employeeNo || '—',
      department: t.department || '—',
      deptCode: t.deptCode || '—',
      designation: t.designation || 'Faculty',
      email: t.email || '—',
      isHod: (t.specials || []).some(s => s.option === 'isHod') || (t.roles || []).includes('isHod'),
      isPrincipal: (t.specials || []).some(s => s.option === 'isPrincipal') || (t.roles || []).includes('isPrincipal'),
      isAdmin: (t.specials || []).some(s => s.option === 'isAdmin') || (t.roles || []).includes('isAdmin'),
      isClassAdvisor: (t.specials || []).some(s => s.option === 'isClassAdvisor'),
      isTimeTableCoordinator: (t.specials || []).some(s => s.option === 'isTimeTableCoordinator') || (t.roles || []).includes('isTimeTableCoordinator'),
      todayPeriodsMarked: teacherMarkedPeriods[t.trackId] || 0,
      todayMarkingStatus: (teacherMarkedPeriods[t.trackId] || 0) > 0 ? 'Marked' : 'Pending'
    }));

    res.json(enriched);
  } catch (err) {
    console.error('[Controller Faculty Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/students — Student directory with cumulative attendance % & server pagination
router.get('/students', validate(S['GET /students']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const isHod = ctx.role === 'hod';
    const deptId = isHod ? ctx.deptId : (sanitizeToString(req.query.deptId) || null);
    const classId = sanitizeToString(req.query.classId) || null;
    const search = sanitizeToString(req.query.search) || '';
    const gender = sanitizeToString(req.query.gender) || null;
    const residency = sanitizeToString(req.query.residency) || null;
    const entryType = sanitizeToString(req.query.entryType || req.query.admissionType) || null;

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(10, parseInt(req.query.limit, 10) || 50));
    const skip = (page - 1) * limit;

    const sortBy = sanitizeToString(req.query.sortBy) || 'registerNo';
    const sortOrder = req.query.sortOrder === 'desc' ? -1 : 1;

    const filter = {};
    if (deptId) filter.deptId = deptId;
    if (classId) filter.classId = classId;
    if (gender && ['Male', 'Female', 'Other'].includes(gender)) {
      filter.gender = gender;
    }
    if (residency && ['hostel', 'dayscholar'].includes(residency.toLowerCase())) {
      filter.residency = residency.toLowerCase();
    }
    if (entryType) {
      if (entryType.toLowerCase().includes('lateral')) {
        filter.admissionType = 'Lateral Entry';
      } else if (entryType.toLowerCase().includes('regular')) {
        filter.admissionType = 'Regular';
      }
    }
    if (search) {
      const escaped = escapeRegex(search);
      filter.$or = [
        { fullName: new RegExp(escapeRegex(search), 'i') },
        { employeeNo: new RegExp(escapeRegex(search), 'i') },
        { designation: new RegExp(escapeRegex(search), 'i') },
        { username: new RegExp(escapeRegex(search), 'i') }
      ];
    }

    const sortMap = {
      registerNo: { registerNo: sortOrder },
      rollNumber: { registerNo: sortOrder },
      fullName: { fullName: sortOrder },
      name: { fullName: sortOrder },
      createdAt: { createdAt: sortOrder }
    };
    const sortObj = sortMap[sortBy] || { registerNo: 1 };

    const total = await M.Student.countDocuments(filter);
    let onPage = null; // by attendance: the order needs every student, not only this page
    if (/^attendanceP/.test(sortBy)) {
      const all = await M.Student.find(filter).select('trackId registerNo').sort({ registerNo: 1 }).lean();
      const standings = await standingsOf(all);
      const pctOf = x => standings.get(String(x._id)).pct;
      onPage = all.sort((x, y) => (pctOf(x) === null) - (pctOf(y) === null) || (pctOf(x) - pctOf(y)) * sortOrder).slice(skip, skip + limit).map(x => x._id);
    }
    const found = onPage
      ? await M.Student.find({ _id: { $in: onPage } }).select('-password -passwordHistory').lean()
      : await M.Student.find(filter).select('-password -passwordHistory').sort(sortObj).skip(skip).limit(limit).lean();
    const students = onPage ? onPage.map(id => found.find(x => String(x._id) === String(id))).filter(Boolean) : found;
    const attMap = await attendanceByTrackId(students);

    const { condonationMin } = await getControllerAttendancePolicy();
    const enriched = students.map(s => {
      const att = attMap.get(s.trackId);
      return {
        _id: s._id,
        trackId: s.trackId,
        fullName: s.fullName,
        registerNo: s.registerNo || '—',
        rollNumber: s.registerNo || '—',
        class: s.class || '—',
        section: s.section || '—',
        department: s.department || '—',
        deptId: s.deptId,
        gender: s.gender || '—',
        residency: s.residency || 'dayscholar',
        admissionType: s.admissionType || 'Regular',
        entryType: (s.admissionType === 'Lateral Entry') ? 'lateral' : 'regular',
        admissionYear: s.admissionYear || '—',
        batchTrackId: s.batchTrackId || '—',
        classesHeld: att.totalHeld,
        classesAttended: att.totalAtt,
        attendancePct: att.pct,
        minimum: att.minimum,
        condonationMin
      };
    });

    const totalPages = Math.ceil(total / limit) || 1;

    res.json({
      ok: true,
      items: enriched,
      total,
      page,
      totalPages,
      limit,
      data: {
        items: enriched,
        total,
        page,
        totalPages,
        limit
      }
    });
  } catch (err) {
    console.error('[Controller Students Error]:', err);
    return next(err);
  }
}));

// ── C6. Student Records & Defaulter Actions

// GET /api/controller/students/:trackId/record — Comprehensive student profile with heatmap and projections
router.get('/students/:trackId/record', validate(S['GET /students/:trackId/record']), scopeMiddleware, controllerAuth, async (req, res) => {
  try {
    const trackIdParam = req.params.trackId;

    const student = await M.Student.findOne({
      $or: [
        { trackId: trackIdParam },
        ...(mongoose.isValidObjectId(trackIdParam) ? [{ _id: trackIdParam }] : []),
        { registerNo: trackIdParam }
      ]
    }).lean();

    if (!student) {
      return res.status(404).json({ error: 'Student not found' });
    }

    // Scope check: student's department must be within req.scope.deptCodes
    const dept = await M.Department.findById(student.deptId).lean();
    const deptCode = dept?.code || student.department;
    if (!req.scope.deptCodes.includes('ALL') && !req.scope.deptCodes.includes(deptCode)) {
      return res.status(403).json({ error: 'Access denied: Student outside your departmental scope' });
    }

    // Fetch Class & Advisor
    const cls = student.classId ? await M.Class.findById(student.classId).lean() : null;

    // Fetch cumulative attendance records
    const attDoc = await M.StudentAttendance.findOne({ studentTrackId: student.trackId }).lean();
    const records = attDoc?.records || [];

    const { totalHeld, totalAtt, pct: overallPct, adjustmentPct, minimum: minThreshold } = (await attendanceByTrackId([student])).get(student.trackId);

    // Subject-wise breakdown
    const subjectBreakdown = records.map(r => ({
      subjectTrackId: r.subjectTrackId,
      classesHeld: r.classesHeld || 0,
      classesAttended: r.classesAttended || 0,
      percentage: calculateAttendancePct(r.classesAttended, r.classesHeld)
    }));

    // Math projections (classes needed, condonation band)
    const { condonationMin } = await getControllerAttendancePolicy();
    const condonationBand = [condonationMin, minThreshold];

    const math = calculateClassesNeeded({
      currentPresent: totalAtt,
      currentTotal: totalHeld,
      targetPct: minThreshold,
      correction: adjustmentPct,
      remainingClasses: 30
    });
    const defaulterBand = totalHeld ? calculateDefaulterBand(overallPct, condonationBand) : null; // nothing marked is not a shortage

    // Month Heatmap: current month
    const requestedMonth = sanitizeToString(req.query.month) || getTodayIST().slice(0, 7); // YYYY-MM
    const [yearNum, monthNum] = requestedMonth.split('-').map(Number);
    const daysInMonth = new Date(yearNum, monthNum, 0).getDate();

    const monthStart = new Date(`${requestedMonth}-01T00:00:00.000Z`);
    const monthEnd = new Date(`${requestedMonth}-${String(daysInMonth).padStart(2, '0')}T23:59:59.999Z`);

    // Fetch ClassAttendance in this month for this student's class
    const classAttDocs = student.classId ? await M.ClassAttendance.find({
      classId: String(student.classId),
      date: { $gte: monthStart, $lte: monthEnd }
    }).lean() : [];

    // Fetch approved leaves and ODs in this month
    const studentLeaves = await M.LeaveRequest.find({
      studentTrackId: student.trackId,
      status: 'Approved'
    }).lean();

    const studentODs = await M.ODRequest.find({
      studentTrackId: student.trackId,
      status: 'approved'
    }).lean();

    const leaveDatesSet = new Set();
    studentLeaves.forEach(lv => (lv.dates || []).forEach(d => leaveDatesSet.add(d)));

    const odDatesSet = new Set();
    studentODs.forEach(od => (od.dates || []).forEach(d => odDatesSet.add(d)));

    // Map month attendance by date
    const dayAttendanceMap = new Map();
    for (const doc of classAttDocs) {
      const dStr = doc.date instanceof Date ? todayIST(doc.date) : String(doc.date).slice(0, 10);
      let dayP = 0;
      let dayAB = 0;
      let dayOD = 0;
      let dayLeave = 0;

      for (const p of doc.periods || []) {
        const rec = (p.records || []).find(r => r.studentTrackId === student.trackId);
        if (rec) {
          if (rec.status === 'P') {
            if (rec.reason === 'od') dayOD++;
            else dayP++;
          } else if (rec.status === 'AB') {
            if (rec.reason === 'leave') dayLeave++;
            else dayAB++;
          }
        }
      }

      if (dayP > 0 || dayAB > 0 || dayOD > 0 || dayLeave > 0) {
        let status = 'present';
        if (dayP === 0 && dayOD > 0) status = 'od';
        else if (dayP === 0 && dayLeave > 0) status = 'leave';
        else if (dayP === 0 && dayAB > 0) status = 'absent';
        else if (dayP > 0 && dayAB > 0) status = 'partial';

        dayAttendanceMap.set(dStr, {
          status,
          present: dayP,
          absent: dayAB,
          od: dayOD,
          leave: dayLeave
        });
      }
    }

    const heatmap = [];
    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = `${requestedMonth}-${String(d).padStart(2, '0')}`;
      const dayDate = new Date(dateStr + 'T00:00:00.000Z');
      const dayOfWeek = dayDate.getUTCDay();
      const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;

      let dayInfo = dayAttendanceMap.get(dateStr) || null;
      let status = isWeekend ? 'weekend' : 'no_data';

      if (dayInfo) {
        status = dayInfo.status;
      } else if (!isWeekend) {
        if (odDatesSet.has(dateStr)) status = 'od';
        else if (leaveDatesSet.has(dateStr)) status = 'leave';
      }

      heatmap.push({
        date: dateStr,
        day: d,
        dayOfWeek,
        status,
        details: dayInfo
      });
    }

    await logAction({
      req,
      action: 'VIEW_STUDENT_RECORD',
      target: student.fullName || student.name,
      details: { studentTrackId: student.trackId, overallPct }
    });

    const studentOverview = await buildStudentOverview(student).catch(() => null);

    return res.json({
      ok: true,
      student: {
        trackId: student.trackId,
        name: student.fullName || student.name,
        fullName: student.fullName || student.name,
        rollNo: student.rollNo || '—',
        registerNo: student.registerNo || '—',
        className: cls?.name || student.class || '—',
        deptCode: cls?.deptCode || deptCode || '—'
      },
      overview: studentOverview,
      profile: {
        trackId: student.trackId,
        fullName: student.fullName || student.name,
        registerNo: student.registerNo || '—',
        email: student.email || '—',
        phone: student.phone || '—',
        guardianName: student.guardianName || student.parentName || '—',
        guardianPhone: student.guardianPhone || student.parentPhone || '—',
        className: cls?.name || student.class || '—',
        section: cls?.section || student.section || '—',
        deptName: cls?.deptName || student.department || '—',
        deptCode: cls?.deptCode || deptCode || '—',
        advisorName: cls?.advisorTeacherName || '—',
        photo: student.photo || null
      },
      stats: {
        totalHeld,
        totalAtt,
        overallPct,
        adjustmentPct,
        subjectBreakdown
      },
      math: {
        ...math,
        defaulterBand,
        threshold: minThreshold
      },
      heatmap,
      leaves: studentLeaves.slice(0, 5),
      ods: studentODs.slice(0, 5)
    });
  } catch (err) {
    console.error('[Student Record Error]:', err);
    return res.status(500).json({ error: 'Failed to retrieve student record' });
  }
});

// POST /api/controller/students/warning-letter — Generate official attendance warning letter payload
router.post('/students/warning-letter', validate(S['POST /students/warning-letter']), scopeMiddleware, controllerAuth, requireCan('warnStudents'), async (req, res) => {
  try {
    const studentTrackId = sanitizeToString(req.body.studentTrackId);
    const customNote = sanitizeToString(req.body.customNote) || '';
    const dateStr = sanitizeToString(req.body.date) || getTodayIST();

    if (!studentTrackId) {
      return res.status(400).json({ error: 'Student trackId is required' });
    }

    const student = await M.Student.findOne({ trackId: studentTrackId }).lean();
    if (!student) {
      return res.status(404).json({ error: 'Student not found' });
    }

    const cls = student.classId ? await M.Class.findById(student.classId).lean() : null;
    const scopeSets = await getScopedDeptSets(req);
    if (!isEntityInDeptScope(student, cls, scopeSets)) {
      return res.status(403).json({ error: 'Access denied: Student is outside your department scope' });
    }
    const { totalHeld, totalAtt, pct: currentPct, adjustmentPct, minimum: minThreshold } = (await attendanceByTrackId([student])).get(student.trackId);
    if (!totalHeld) return res.status(400).json({ error: 'No attendance has been marked for this student yet.' });

    const { condonationMin } = await getControllerAttendancePolicy();
    const condonationBand = [condonationMin, minThreshold];
    const band = calculateDefaulterBand(currentPct, condonationBand);

    const math = calculateClassesNeeded({
      currentPresent: totalAtt,
      currentTotal: totalHeld,
      targetPct: minThreshold,
      correction: adjustmentPct,
      remainingClasses: 30
    });

    const { nextTrackId } = require('../utils/requestIds');
    const refNo = await nextTrackId('WLR');
    const condonationStatus = band === 'condonation' 
      ? `Eligible for Condonation Consideration (${condonationMin}%–${minThreshold}% Band)` 
      : `Critical Shortage: Below Condonation Limit (<${condonationMin}%)`;

    const letter = {
      refNo,
      date: dateStr,
      letterhead: {
        institution: 'MUSTER ATTENDANCE MANAGEMENT SYSTEM',
        tagline: 'Office of the Controller of Examinations & Academic Affairs',
        contact: 'academic-controller@muster.edu'
      },
      student: {
        name: student.fullName || student.name,
        registerNo: student.registerNo || '—',
        class: cls?.name || student.class || '—',
        department: cls?.deptName || student.department || '—',
        advisorName: cls?.advisorTeacherName || '—'
      },
      attendance: {
        totalHeld,
        totalAttended: totalAtt,
        percentage: currentPct,
        minRequired: minThreshold,
        shortagePct: Math.max(0, Math.round((minThreshold - currentPct) * 10) / 10),
        condonationStatus
      },
      projection: math,
      customNote,
      signOff: {
        title: req.scope.asRole === 'principal' ? 'Principal & Chief Controller' : 'Head of the Department',
        name: req.user.fullName || req.user.name,
        role: req.scope.asRole.toUpperCase()
      }
    };

    await logAction({
      req,
      action: 'GENERATE_WARNING_LETTER',
      target: student.fullName || student.name,
      details: { studentTrackId, refNo, currentPct }
    });

    return res.json({
      ok: true,
      message: 'Warning letter generated successfully',
      letter
    });
  } catch (err) {
    console.error('[Warning Letter Error]:', err);
    return res.status(500).json({ error: 'Failed to generate warning letter' });
  }
});

// GET /api/controller/export/defaulters.csv — Stream CSV export of defaulters
router.get('/export/defaulters.csv', validate(S['GET /export/defaulters.csv']), scopeMiddleware, controllerAuth, requireCan('export'), async (req, res) => {
  try {
    const { condonationMin } = await getControllerAttendancePolicy();

    // Filter by scoped departments
    const deptQuery = {};
    if (!req.scope.deptCodes.includes('ALL')) {
      const depts = await M.Department.find({ code: { $in: req.scope.deptCodes } }).select('_id').lean();
      deptQuery.deptId = { $in: depts.map(d => d._id) };
    }

    const students = await M.Student.find(deptQuery)
      .select('trackId fullName registerNo class section department')
      .lean();

    const attMap = await attendanceByTrackId(students);

    const rows = [
      ['Register No', 'Student Name', 'Department', 'Class', 'Section', 'Classes Held', 'Classes Attended', 'Attendance %', 'Defaulter Status', 'Classes Needed']
    ];

    for (const s of students) {
      const att = attMap.get(s.trackId);
      if (att.below) {
        const band = calculateDefaulterBand(att.pct, [condonationMin, att.minimum]);
        const math = calculateClassesNeeded({
          currentPresent: att.totalAtt,
          currentTotal: att.totalHeld,
          targetPct: att.minimum,
          correction: att.adjustmentPct
        });

        rows.push([
          s.registerNo || '—',
          s.fullName || s.name || '',
          s.department || '',
          s.class || '—',
          s.section || '—',
          att.totalHeld,
          att.totalAtt,
          `${att.pct}%`,
          band === 'condonation' ? `Condonation (${condonationMin}-${att.minimum}%)` : `Critical (<${condonationMin}%)`,
          math.classesNeeded
        ]);
      }
    }

    const csvContent = rows.map(r => r.map(csvCell).join(',')).join('\n');
    await logAction(
      req.user.trackId || req.user._id,
      req.user.fullName || req.user.name || 'Controller',
      req.user.role || 'teacher',
      'Export Defaulters CSV',
      `Exported defaulters CSV (scope: ${(req.scope?.deptCodes || []).join(',') || 'ALL'}, rows: ${rows.length - 1})`,
      'controller',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'controller', subType: 'export-defaulters', deptCodes: req.scope?.deptCodes || [], rowCount: rows.length - 1 }
    );
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="defaulters-${getTodayIST()}.csv"`);
    return res.send(csvContent);
  } catch (err) {
    console.error('[Defaulters CSV Error]:', err);
    return res.status(500).send('Failed to export defaulters CSV');
  }
});

// GET /api/controller/records — Period-wise teaching notes and topics covered
router.get('/records', validate(S['GET /records']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const isHod = ctx.role === 'hod';
    const dateStr = sanitizeToString(req.query.date) || getTodayIST();
    const deptId = isHod ? ctx.deptId : (sanitizeToString(req.query.deptId) || null);
    const classId = sanitizeToString(req.query.classId) || null;

    const startDate = new Date(dateStr + 'T00:00:00.000Z');
    const endDate = new Date(dateStr + 'T23:59:59.999Z');

    const classQuery = deptId ? { deptId } : {};
    if (classId) classQuery._id = classId;

    const classDocs = await M.Class.find(classQuery).lean();
    const classMap = {};
    classDocs.forEach(c => {
      classMap[c.trackId || String(c._id)] = c;
    });

    const targetClassIds = Object.keys(classMap);
    if (!targetClassIds.length) {
      return res.json([]);
    }

    const attDocs = await M.ClassAttendance.find({
      date: { $gte: startDate, $lte: endDate },
      classId: { $in: targetClassIds }
    }).sort({ 'periods.markedAt': -1 }).lean();

    const periodRecords = [];
    const allPeriods = attDocs.flatMap(doc => doc.periods || []);
    const [subjectDocs, teacherDocs] = await Promise.all([
      M.Subject.find({ trackId: { $in: [...new Set(allPeriods.map(p => p.subjectTrackId).filter(Boolean))] } }).select('trackId name').lean(),
      M.Teacher.find({ trackId: { $in: [...new Set(allPeriods.map(p => p.markedBy).filter(Boolean))] } }).select('trackId fullName').lean()
    ]);
    const subjectNames = Object.fromEntries(subjectDocs.map(d => [d.trackId, d.name]));
    const teacherNames = Object.fromEntries(teacherDocs.map(d => [d.trackId, d.fullName]));

    attDocs.forEach(doc => {
      const cls = classMap[doc.classId];
      const className = cls ? cls.name : doc.classId;
      const deptName = cls ? cls.deptName : doc.departmentCode;

      (doc.periods || []).forEach(p => {
        let pPresent = 0;
        let pAbsent = 0;
        (p.records || []).forEach(r => {
          if (r.status === 'P') pPresent++;
          else if (r.status === 'AB') pAbsent++;
        });

        periodRecords.push({
          date: dateStr,
          className: className,
          deptName: deptName,
          section: cls?.section || '—',
          periodNumbers: p.periodNumbers || [],
          subjectTrackId: p.subjectTrackId || '—',
          subjectName: subjectNames[p.subjectTrackId] || '',
          markedBy: p.markedBy || '—',
          markedByName: teacherNames[p.markedBy] || '',
          markedAt: p.markedAt,
          topic: p.topic || '—',
          notes: p.notes || '—',
          presentCount: pPresent,
          absentCount: pAbsent,
          totalCount: pPresent + pAbsent
        });
      });
    });

    res.json(periodRecords);
  } catch (err) {
    console.error('[Controller Records Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/defaulters — Defaulters list below policy threshold with condonation bands
router.get('/defaulters', validate(S['GET /defaulters']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const classId = sanitizeToString(req.query.classId) || null;
    const bandFilter = sanitizeToString(req.query.band) || 'all'; // 'all' | 'condonation' | 'critical'

    // Get policy threshold dynamically
    const policySnap = await getControllerAttendancePolicy();
    const asked = Number(req.query.threshold) || null;
    const minThreshold = asked || policySnap.minThreshold;
    const condonationMin = policySnap.condonationMin;
    const atRiskUpper = minThreshold + 5;
    const condonationBand = [condonationMin, minThreshold];
    const atRiskBand = [minThreshold, atRiskUpper];

    const studentQuery = {};
    if (classId) studentQuery.classId = classId;

    // Filter by scoped departments
    if (!req.scope.deptCodes.includes('ALL')) {
      const depts = await M.Department.find({ code: { $in: req.scope.deptCodes } }).select('_id').lean();
      studentQuery.deptId = { $in: depts.map(d => d._id) };
    }

    const students = await M.Student.find(studentQuery)
      .select('trackId fullName registerNo classId deptId department deptName class section')
      .lean();

    const attMap = await attendanceByTrackId(students);

    const allDefaulters = [];
    let criticalCount = 0;
    let condonationCount = 0;

    students.forEach(s => {
      const att = attMap.get(s.trackId);
      if (att.totalHeld === 0) return;
      const minimum = asked || att.minimum; // the regulation may have its own

      if (att.pct < minimum) {
        const band = calculateDefaulterBand(att.pct, [condonationMin, minimum]);
        if (band === 'critical') criticalCount++;
        else if (band === 'condonation') condonationCount++;

        const math = calculateClassesNeeded({
          currentPresent: att.totalAtt,
          currentTotal: att.totalHeld,
          targetPct: minimum,
          correction: att.adjustmentPct
        });

        allDefaulters.push({
          studentTrackId: s.trackId,
          name: s.fullName,
          regNo: s.registerNo,
          className: s.class || '—',
          classId: s.classId,
          section: s.section || '—',
          deptName: s.department || s.deptName || '—',
          classesHeld: att.totalHeld,
          classesAttended: att.totalAtt,
          rawPct: att.rawPct,
          adjustmentPct: att.adjustmentPct,
          manualAdjustmentPct: att.manualAdjustmentPct,
          manualAdjustmentCount: att.manualAdjustmentCount,
          pct: att.pct,
          threshold: minimum,
          band,
          classesNeeded: math.classesNeeded,
          canReach: math.canReach,
          projectionMessage: math.message
        });
      }
    });

    // Filter by band if specified
    const filtered = bandFilter === 'all' 
      ? allDefaulters 
      : allDefaulters.filter(d => d.band === bandFilter);

    filtered.sort((a, b) => a.pct - b.pct);

    res.json({
      ok: true,
      threshold: minThreshold,
      condonationBand,
      count: filtered.length,
      totalDefaulters: allDefaulters.length,
      criticalCount,
      condonationCount,
      defaulters: filtered
    });
  } catch (err) {
    console.error('[Controller Defaulters Error]:', err);
    return next(err);
  }
}));

// POST /api/controller/defaulters/meet — Bulk "Meet Me" Notice Action
router.post('/defaulters/meet', controllerNoticeLimiter, validate(S['POST /defaulters/meet']), scopeMiddleware, controllerAuth, requireCan('warnStudents'), asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const { studentTrackIds, message, customNote } = req.body;

    if (!Array.isArray(studentTrackIds) || studentTrackIds.length === 0) {
      return res.status(400).json({ error: 'No defaulter students selected' });
    }

    const students = await M.Student.find({ trackId: { $in: studentTrackIds } }).lean();
    const scopeSets = await getScopedDeptSets(req);
    if (scopeSets && students.length) {
      const classIds = students.map(s => s.classId).filter(Boolean);
      const clsList = classIds.length ? await M.Class.find({ _id: { $in: classIds } }).lean() : [];
      const clsMap = new Map(clsList.map(c => [String(c._id), c]));
      const outOfScope = students.find(st => !isEntityInDeptScope(st, st.classId ? clsMap.get(String(st.classId)) : null, scopeSets));
      if (outOfScope) {
        return res.status(403).json({ error: 'Access denied: One or more selected students belong to another department' });
      }
    }
    const noticeText = message || `URGENT NOTICE: You are required to meet the ${ctx.role === 'principal' ? 'Principal' : 'HOD'} immediately regarding your low attendance. ${customNote ? 'Note: ' + customNote : ''}`;

    let sentCount = 0;
    const advisorTrackIds = new Set();

    for (const student of students) {
      // Notify Student
      await sendNotice('att.alert', {
        type: 'attendance-alert',
        from: `${ctx.name} (${ctx.role.toUpperCase()})`,
        fromRole: ctx.role === 'principal' ? 'admin' : 'teacher',
        message: noticeText,
        priority: 'Urgent',
        toStudentId: student._id,
        toStudentTrackId: student.trackId,
        toStudentName: student.fullName,
        time: new Date()
      }, { reason: 'own_request' }).catch(err => console.warn('[notify] failed', 'attendance-alert', err.name));

      sentCount++;

      // Find class advisor
      if (student.classId) {
        const cls = await M.Class.findById(student.classId).lean();
        if (cls?.advisorTeacherTrackId) {
          advisorTrackIds.add(cls.advisorTeacherTrackId);
        }
      }
    }

    // Notify Class Advisors copy
    for (const advTrackId of advisorTrackIds) {
      const advTeacher = await M.Teacher.findOne({ trackId: advTrackId }).lean();
      if (!advTeacher) continue;

      await sendNotice('att.alert', {
        type: 'attendance-alert',
        from: `${ctx.name} (${ctx.role.toUpperCase()})`,
        fromRole: ctx.role === 'principal' ? 'admin' : 'teacher',
        message: `Copy: Attendance Meet Notice has been issued by ${ctx.role.toUpperCase()} to defaulters in your advised class.`,
        priority: 'Normal',
        toTeacherId: advTeacher._id,
        toTeacherTrackId: advTeacher.trackId,
        toTeacherName: advTeacher.fullName,
        time: new Date()
      }, { reason: 'class_advisor' }).catch(err => console.warn('[notify] failed', 'attendance-alert', err.name));
    }

    // Record in BroadcastHistory
    await M.BroadcastHistory.create({
      message: noticeText,
      category: 'alert',
      emergency: false,
      statusTier: 'imp',
      pushPriority: 'P2',
      level: 'urgent',
      tag: ctx.role,
      source: 'controller',
      targetRoles: ['student'],
      targetDeptId: ctx.role === 'hod' ? ctx.deptId : null,
      targetDeptCode: ctx.role === 'hod' ? ctx.deptCode : '',
      broadcastType: 'meet_defaulters',
      active: true,
      expiresAt: new Date(Date.now() + 24 * 3600 * 1000),
      sentCount: sentCount,
      sentUserIds: studentTrackIds,
      dispatchedBy: {
        role: ctx.role === 'principal' ? 'admin' : 'teacher',
        username: req.user.username,
        name: ctx.name,
        trackId: ctx.trackId,
        ip: req.ip
      }
    });

    await logAction(
      ctx.trackId,
      ctx.name,
      ctx.role === 'principal' ? 'admin' : 'teacher',
      'Defaulters Meet Notice Sent',
      `Dispatched meet notice to ${sentCount} defaulter students`,
      'data',
      'warning',
      req.ip,
      req.user.sessionId,
      { module: 'controller', subType: 'meet_defaulters' }
    );

    res.json({ success: true, sentCount, advisorsNotified: advisorTrackIds.size });
  } catch (err) {
    console.error('[Controller Meet Notice Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/reports/monthly — Aggregated monthly class attendance
router.get('/reports/monthly', validate(S['GET /reports/monthly']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const isHod = ctx.role === 'hod';
    const monthStr = sanitizeToString(req.query.month) || getTodayIST().slice(0, 7); // YYYY-MM
    const deptId = isHod ? ctx.deptId : (sanitizeToString(req.query.deptId) || null);

    const [year, month] = monthStr.split('-').map(Number);
    const startDate = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0));
    const endDate = new Date(Date.UTC(year, month, 0, 23, 59, 59));

    const classQuery = deptId ? { deptId } : {};
    const classes = await M.Class.find(classQuery).sort({ name: 1 }).lean();
    const classIds = classes.map(c => c.trackId || String(c._id));

    const attDocs = await M.ClassAttendance.find({
      date: { $gte: startDate, $lte: endDate },
      classId: { $in: classIds }
    }).lean();

    const monthlySummary = {};
    classes.forEach(c => {
      const key = c.trackId || String(c._id);
      monthlySummary[key] = {
        classId: c._id,
        className: c.name,
        deptName: c.deptName,
        section: c.section,
        year: c.year,
        sem: c.sem,
        daysConducted: 0,
        totalPresent: 0,
        totalAbsent: 0,
        pct: 0
      };
    });

    attDocs.forEach(doc => {
      const row = monthlySummary[doc.classId];
      if (!row) return;

      row.daysConducted++;
      (doc.periods || []).forEach(p => {
        (p.records || []).forEach(r => {
          if (r.status === 'P') row.totalPresent++;
          else if (r.status === 'AB') row.totalAbsent++;
        });
      });
    });

    Object.values(monthlySummary).forEach(row => {
      const tot = row.totalPresent + row.totalAbsent;
      row.pct = tot > 0 ? Math.round((row.totalPresent / tot) * 100) : 0;
    });

    res.json({
      month: monthStr,
      report: Object.values(monthlySummary)
    });
  } catch (err) {
    console.error('[Controller Monthly Report Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/reports/semester — Subject-wise semester summary
router.get('/reports/semester', validate(S['GET /reports/semester']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const isHod = ctx.role === 'hod';
    const deptId = isHod ? ctx.deptId : (sanitizeToString(req.query.deptId) || null);
    const sem = Number(req.query.sem) || null;

    const query = {};
    if (deptId) query.deptId = deptId;
    if (sem) query.sem = sem;

    const subjects = await M.Subject.find(query).lean();
    const students = await M.Student.find(deptId ? { deptId } : {}).lean();
    const studentTrackIds = students.map(s => s.trackId).filter(Boolean);

    const attDocs = await M.StudentAttendance.find({
      studentTrackId: { $in: studentTrackIds }
    }).lean();

    const subjectStats = {};
    subjects.forEach(sub => {
      const key = sub.trackId || sub.code;
      subjectStats[key] = {
        code: sub.code,
        name: sub.name,
        sem: sub.sem,
        deptCode: sub.deptCode || '—',
        classesHeld: 0,
        classesAttended: 0,
        pct: 0
      };
    });

    attDocs.forEach(sDoc => {
      (sDoc.records || []).forEach(r => {
        if (subjectStats[r.subjectTrackId]) {
          subjectStats[r.subjectTrackId].classesHeld += r.classesHeld || 0;
          subjectStats[r.subjectTrackId].classesAttended += r.classesAttended || 0;
        }
      });
    });

    Object.values(subjectStats).forEach(row => {
      row.pct = row.classesHeld > 0 ? Math.round((row.classesAttended / row.classesHeld) * 100) : 0;
    });

    res.json(Object.values(subjectStats));
  } catch (err) {
    console.error('[Controller Semester Report Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/reports/weekly — Monday-to-Saturday calendar week report
router.get('/reports/weekly', validate(S['GET /reports/weekly']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const isPrincipal = ctx.role === 'principal';
    const targetDate = sanitizeToString(req.query.date) || getTodayIST();
    const deptCodes = req.scope.deptCodes || [];

    // Calculate Monday-to-Saturday dates for the target week
    const base = new Date(targetDate + 'T12:00:00+05:30');
    const day = base.getDay(); // 0: Sun, 1: Mon, ..., 6: Sat
    const diffToMon = (day === 0 ? -6 : 1) - day;
    const monday = new Date(base);
    monday.setDate(base.getDate() + diffToMon);

    const weekDates = [];
    const dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    for (let i = 0; i < 6; i++) {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      weekDates.push(d.toISOString().slice(0, 10));
    }

    const query = { date: { $in: weekDates } };
    if ((!isPrincipal || req.scope.deptFiltered) && deptCodes.length) {
      query.deptCode = { $in: deptCodes };
    } else if (req.query.deptCode) {
      query.deptCode = String(req.query.deptCode).toUpperCase();
    } else if (req.query.deptId && mongoose.isValidObjectId(req.query.deptId)) {
      const dDoc = await M.Department.findById(req.query.deptId).select('code').lean();
      if (dDoc && dDoc.code) query.deptCode = String(dDoc.code).toUpperCase();
    }

    const sessions = await M.ClassSession.find(query).lean();

    // Group by date
    const daysMap = {};
    weekDates.forEach((dt, idx) => {
      daysMap[dt] = {
        date: dt,
        dayName: dayNames[idx],
        scheduled: 0,
        held: 0,
        cancelled: 0,
        presentSum: 0,
        rosterSum: 0,
        pct: 0
      };
    });

    sessions.forEach(s => {
      const dayObj = daysMap[s.date];
      if (!dayObj) return;
      dayObj.scheduled++;
      if (s.status === 'cancelled') {
        dayObj.cancelled++;
        return;
      }
      if (s.attendance && s.attendance.savedAt) {
        dayObj.held++;
        dayObj.presentSum += (s.attendance.present || 0);
        dayObj.rosterSum += (s.attendance.total || 0);
      }
    });

    let totalHeld = 0;
    let totalPresent = 0;
    let totalRoster = 0;

    const daysReport = weekDates.map(dt => {
      const d = daysMap[dt];
      totalHeld += d.held;
      totalPresent += d.presentSum;
      totalRoster += d.rosterSum;
      d.pct = d.rosterSum > 0 ? Math.round((d.presentSum / d.rosterSum) * 100) : 0;
      return d;
    });

    const overallPct = totalRoster > 0 ? Math.round((totalPresent / totalRoster) * 100) : 0;

    res.json({
      ok: true,
      startDate: weekDates[0],
      endDate: weekDates[5],
      weekDates,
      overallPct,
      totalHeld,
      totalPresent,
      totalRoster,
      days: daysReport
    });
  } catch (err) {
    console.error('[Controller Weekly Report Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/attendance/board — Attendance summary: one row per class, one square per period, day or week
router.get('/attendance/board', validate(S['GET /attendance/board']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res) => {
  const wholeCollege = req.controllerContext.role === 'principal' && !req.scope.deptFiltered;
  const [{ minThreshold, condonationMin }, scope] = await Promise.all([
    getControllerAttendancePolicy(),
    wholeCollege ? null : getScopedDeptSets(req)
  ]);
  const today = getTodayIST();
  const board = await buildAttendanceBoard({
    range: sanitizeToString(req.query.range) || 'weekly',
    date: sanitizeToString(req.query.date) || today,
    classId: sanitizeToString(req.query.classId),
    scope, today, nowHM: getCurrentTimeHM()
  });
  if (!board) return res.status(404).json({ error: 'Class not found.' });
  res.json({ ok: true, data: { ...board, minimum: minThreshold, condonationMin } });
}));

// GET /api/controller/attendance/overview — Headline KPI, Delta, SVG Trend Series & Class Rankings
router.get('/attendance/overview', validate(S['GET /attendance/overview']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const isPrincipal = ctx.role === 'principal';
    const range = sanitizeToString(req.query.range) || 'weekly'; // daily, weekly, monthly, semester
    const targetDate = sanitizeToString(req.query.date) || getTodayIST();
    const deptCodes = req.scope.deptCodes || [];

    // Get dynamic settings threshold
    const { minThreshold, condonationMin } = await getControllerAttendancePolicy();
    const atRiskUpper = minThreshold + 5;

    // Build date windows based on range
    const base = new Date(targetDate + 'T12:00:00+05:30');
    let currentDates = [];
    let prevDates = [];

    if (range === 'daily') {
      currentDates = [targetDate];
      const prevD = new Date(base);
      prevD.setDate(base.getDate() - 1);
      prevDates = [prevD.toISOString().slice(0, 10)];
    } else if (range === 'monthly') {
      for (let i = 29; i >= 0; i--) {
        const d = new Date(base);
        d.setDate(base.getDate() - i);
        currentDates.push(d.toISOString().slice(0, 10));
      }
      for (let i = 59; i >= 30; i--) {
        const d = new Date(base);
        d.setDate(base.getDate() - i);
        prevDates.push(d.toISOString().slice(0, 10));
      }
    } else if (range === 'semester') {
      for (let i = 89; i >= 0; i--) {
        const d = new Date(base);
        d.setDate(base.getDate() - i);
        currentDates.push(d.toISOString().slice(0, 10));
      }
      for (let i = 179; i >= 90; i--) {
        const d = new Date(base);
        d.setDate(base.getDate() - i);
        prevDates.push(d.toISOString().slice(0, 10));
      }
    } else {
      // 'weekly': Monday-to-Saturday current week vs Monday-to-Saturday previous week
      const day = base.getDay();
      const diffToMon = (day === 0 ? -6 : 1) - day;
      const monday = new Date(base);
      monday.setDate(base.getDate() + diffToMon);

      for (let i = 0; i < 6; i++) {
        const d = new Date(monday);
        d.setDate(monday.getDate() + i);
        currentDates.push(d.toISOString().slice(0, 10));
      }

      const prevMon = new Date(monday);
      prevMon.setDate(monday.getDate() - 7);
      for (let i = 0; i < 6; i++) {
        const d = new Date(prevMon);
        d.setDate(prevMon.getDate() + i);
        prevDates.push(d.toISOString().slice(0, 10));
      }
    }

    const queryScope = {};
    if ((!isPrincipal || req.scope.deptFiltered) && deptCodes.length) {
      queryScope.deptCode = { $in: deptCodes };
    } else if (req.query.deptCode) {
      queryScope.deptCode = String(req.query.deptCode).toUpperCase();
    }

    const allDates = [...new Set([...currentDates, ...prevDates])];
    const sessions = await M.ClassSession.find({
      date: { $in: allDates },
      ...queryScope
    }).lean();

    let currPresent = 0;
    let currRoster = 0;
    let currHeld = 0;
    let prevPresent = 0;
    let prevRoster = 0;

    const classStats = {};
    const dateStats = {};
    currentDates.forEach(d => {
      dateStats[d] = { date: d, present: 0, roster: 0, held: 0 };
    });

    sessions.forEach(s => {
      if (s.status === 'cancelled') return;
      const isCurrent = currentDates.includes(s.date);
      const isPrev = prevDates.includes(s.date);

      if (s.attendance && s.attendance.savedAt) {
        const p = s.attendance.present || 0;
        const tot = s.attendance.total || 0;

        if (isCurrent) {
          currHeld++;
          currPresent += p;
          currRoster += tot;

          if (dateStats[s.date]) {
            dateStats[s.date].held++;
            dateStats[s.date].present += p;
            dateStats[s.date].roster += tot;
          }

          const cKey = s.className || s.classId || 'Class';
          if (!classStats[cKey]) {
            classStats[cKey] = { classId: s.classId || null, name: cKey, dept: s.deptCode || '', present: 0, roster: 0, held: 0 };
          }
          classStats[cKey].held++;
          classStats[cKey].present += p;
          classStats[cKey].roster += tot;
        }

        if (isPrev) {
          prevPresent += p;
          prevRoster += tot;
        }
      }
    });

    const headlinePct = currRoster > 0 ? Math.round((currPresent / currRoster) * 100) : 0;
    const prevHeadlinePct = prevRoster > 0 ? Math.round((prevPresent / prevRoster) * 100) : headlinePct;
    const delta = headlinePct - prevHeadlinePct;

    // Trend Series
    const trend = currentDates.map(d => {
      const stat = dateStats[d] || { held: 0, present: 0, roster: 0 };
      const pct = stat.roster > 0 ? Math.round((stat.present / stat.roster) * 100) : 0;
      return {
        date: d,
        label: d.slice(5),
        pct,
        held: stat.held,
        attended: stat.present
      };
    });

    // Class rankings
    const rankedClasses = Object.values(classStats).map(c => {
      c.pct = c.roster > 0 ? Math.round((c.present / c.roster) * 100) : 0;
      return c;
    }).sort((a, b) => b.pct - a.pct);

    res.json({
      ok: true,
      range,
      headlinePct,
      prevHeadlinePct,
      delta,
      totalHeld: currHeld,
      totalAttended: currPresent,
      totalRoster: currRoster,
      threshold: minThreshold,
      atRiskBand: [minThreshold, atRiskUpper],
      condonationBand: [condonationMin, minThreshold],
      trend,
      rankings: rankedClasses.slice(0, 10),
      lowestRankings: rankedClasses.slice(-5).reverse()
    });
  } catch (err) {
    console.error('[Controller Attendance Overview Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/staff/compliance — 30-day punctuality & role coverage gap analysis
router.get('/staff/compliance', validate(S['GET /staff/compliance']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const isPrincipal = ctx.role === 'principal';
    const deptCodes = req.scope.deptCodes || [];
    const targetDeptId = !isPrincipal ? ctx.deptId : (req.query.deptId || null);

    // Calculate 30-day window
    const todayStr = getTodayIST();
    const base = new Date(todayStr + 'T12:00:00+05:30');
    const startD = new Date(base);
    startD.setDate(base.getDate() - 30);
    const startDateStr = startD.toISOString().slice(0, 10);

    // Query 30-day class sessions
    const sessionQuery = {
      date: { $gte: startDateStr, $lte: todayStr }
    };
    if ((!isPrincipal || req.scope.deptFiltered) && deptCodes.length) {
      sessionQuery.deptCode = { $in: deptCodes };
    } else if (req.query.deptCode) {
      sessionQuery.deptCode = String(req.query.deptCode).toUpperCase();
    }

    const sessions = await M.ClassSession.find(sessionQuery).lean();

    // Aggregate by teacher
    const teacherMap = {};
    sessions.forEach(s => {
      if (s.status === 'cancelled') return;
      const who = s.actualTeacher?.trackId ? s.actualTeacher : (s.scheduledTeacher || {});
      const tKey = who.trackId || who.name || 'No teacher';
      if (!teacherMap[tKey]) {
        teacherMap[tKey] = {
          teacherTrackId: who.trackId || '',
          teacherName: who.name || tKey,
          deptCode: s.deptCode || '',
          totalSessions: 0,
          onTimeSessions: 0,
          lateSessions: 0
        };
      }
      teacherMap[tKey].totalSessions++;
      if (s.attendance && s.attendance.savedAt) {
        if (s.attendance.onTime === true) {
          teacherMap[tKey].onTimeSessions++;
        } else {
          teacherMap[tKey].lateSessions++;
        }
      }
    });

    const complianceList = Object.values(teacherMap).map(t => {
      const marked = t.onTimeSessions + t.lateSessions;
      t.punctualityRate = marked > 0 ? Math.round((t.onTimeSessions / marked) * 100) : null; // null: nothing marked yet
      return t;
    }).sort((a, b) => b.totalSessions - a.totalSessions);

    // Operational role coverage gap analysis
    const classQuery = targetDeptId ? { deptId: targetDeptId } : {};
    const classes = await M.Class.find(classQuery).lean();

    const missingAdvisorClasses = [];
    classes.forEach(c => {
      if (!c.classAdvisor && !c.advisorId && !c.advisorTrackId) {
        missingAdvisorClasses.push({
          classId: c._id,
          className: c.name || c.className,
          section: c.section || '',
          deptName: c.deptName || c.department || ''
        });
      }
    });

    res.json({
      ok: true,
      startDate: startDateStr,
      endDate: todayStr,
      compliance: complianceList,
      coverageGaps: {
        missingAdvisorClasses,
        totalClasses: classes.length,
        assignedAdvisorsCount: classes.length - missingAdvisorClasses.length,
        gapCount: missingAdvisorClasses.length
      }
    });
  } catch (err) {
    console.error('[Controller Staff Compliance Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/search — Global Search (Students, Faculty, Classes)
router.get('/search', validate(S['GET /search']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const isPrincipal = ctx.role === 'principal';
    const deptCodes = req.scope.deptCodes || [];
    const q = sanitizeToString(req.query.q || req.query.query || '').trim();

    if (!q || q.length < 2) {
      return res.json({ ok: true, results: [] });
    }

    const escaped = escapeRegex(q);
    const regex = new RegExp(escaped, 'i');

    const studentQuery = {
      $or: [
        { fullName: regex },
        { registerNo: regex },
        { username: regex }
      ]
    };
    const teacherQuery = {
      $or: [
        { fullName: regex },
        { username: regex },
        { employeeNo: regex }
      ]
    };
    const classQuery = {
      $or: [
        { name: regex },
        { code: regex }
      ]
    };

    if ((!isPrincipal || req.scope.deptFiltered) && deptCodes.length) {
      // Records carry the department as an id, a code or its full name
      const depts = await M.Department.find({ code: { $in: deptCodes } }).select('_id name').lean();
      const inDept = [
        { deptId: { $in: depts.map(d => d._id) } },
        { department: { $in: [...deptCodes, ...depts.map(d => d.name).filter(Boolean)] } }
      ];
      studentQuery.$and = [{ $or: inDept }];
      teacherQuery.$and = [{ $or: [{ deptCode: { $in: deptCodes } }, ...inDept] }];
      classQuery.deptCode = { $in: deptCodes };
    }

    const [students, teachers, classes] = await Promise.all([
      M.Student.find(studentQuery).select('trackId fullName registerNo class department').limit(8).lean(),
      M.Teacher.find(teacherQuery).select('trackId fullName employeeNo designation deptCode department').limit(8).lean(),
      M.Class.find(classQuery).select('name code department deptCode').limit(8).lean()
    ]);

    const results = [];

    students.forEach(s => {
      results.push({
        type: 'student',
        id: s.trackId || s._id,
        title: s.fullName,
        sub: (s.registerNo || 'No Reg') + ' · ' + (s.class || s.department || 'Student'),
        icon: 'graduation-cap',
        targetPage: 'students',
        targetTab: 'directory',
        trackId: s.trackId
      });
    });

    teachers.forEach(t => {
      results.push({
        type: 'faculty',
        id: t.trackId || t._id,
        title: t.fullName,
        sub: (t.designation || 'Faculty') + ' · ' + (t.deptCode || t.department || 'Department'),
        icon: 'teacher',
        targetPage: 'staff',
        targetTab: 'directory',
        trackId: t.trackId
      });
    });

    classes.forEach(c => {
      results.push({
        type: 'class',
        id: c._id,
        title: c.name,
        sub: [c.code, c.deptCode || c.department].filter(Boolean).join(' · ') || 'Class',
        icon: 'chalkboard',
        targetPage: 'timetable',
        targetTab: 'view'
      });
    });

    res.json({ ok: true, results });
  } catch (err) {
    console.error('[Controller Global Search Error]:', err);
    return next(err);
  }
}));

// POST /api/controller/broadcast — Dispatch tagged announcement (HOD dept-scoped / Principal college-wide)
router.post('/broadcast', controllerNoticeLimiter, validate(S['POST /broadcast']), scopeMiddleware, controllerAuth, requireCan('broadcast'), asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const { message, category, level, emergency = false, statusTier, endsAt = null, targetRoles, popupDurationSec } = req.body;

    if (!message || !message.trim()) {
      return res.status(400).json({ error: 'Broadcast message content cannot be empty' });
    }

    const urgency = ['info', 'warning', 'urgent', 'success', 'message'].includes(level) ? level : 'info';
    const meta = resolveBroadcastMeta({ category, level: urgency, emergency: !!emergency, statusTier, endsAt });
    if (meta.emergency && ctx.role !== 'principal') {
      return res.status(403).json({
        error: 'Emergency campus alerts may only be dispatched by Principal or Sudo Admin.',
        code: 'FORBIDDEN'
      });
    }

    const roles = meta.emergency
      ? ['all']
      : (Array.isArray(targetRoles) && targetRoles.length ? targetRoles : ['all']);
    const validCategory = meta.category;
    const categoryLabel = meta.label;
    const effectiveLevel = meta.emergency ? 'urgent' : urgency;

    // HOD strictly scoped to own department (staff, students, dept Smart Boards); Principal can target dept or all
    const targetDeptId = ctx.role === 'hod' ? ctx.deptId : (req.body.targetDeptId || null);
    const targetDeptCode = ctx.role === 'hod' ? (ctx.deptCode || '') : (req.body.targetDeptCode || '');

    const deptFilter = targetDeptId ? { deptId: targetDeptId } : (targetDeptCode ? { deptCode: targetDeptCode } : {});
    const includeStudents = roles.includes('all') || roles.includes('student');
    const includeTeachers = roles.includes('all') || roles.includes('teacher') || roles.includes('hod') || roles.includes('principal') || roles.includes('admin');
    const sentUserIds = [];
    const notifDocs = [];
    const senderLabel = `${ctx.name} (${ctx.role.toUpperCase()})`;
    const fromRoleVal = ctx.role === 'principal' ? 'admin' : 'teacher';
    const notifPriority = meta.notifPriority;

    if (includeStudents && M.Student && typeof M.Student.find === 'function') {
      try {
        const stuDocs = await M.Student.find({ active: { $ne: false }, ...deptFilter }, '_id registerNo fullName trackId').lean();
        for (const s of (stuDocs || [])) {
          sentUserIds.push(s.registerNo || s.trackId || String(s._id));
          notifDocs.push({
            type: 'info',
            from: senderLabel,
            fromRole: fromRoleVal,
            toStudentId: s._id,
            toStudentName: s.fullName || '',
            toStudentTrackId: s.trackId || '',
            message: message.trim(),
            priority: notifPriority,
            broadcastCategory: meta.category,
            broadcastStatus: meta.statusTier,
            broadcastEmergency: meta.emergency,
            status: 'Delivered',
            time: new Date()
          });
        }
      } catch (_) {}
    }

    if (includeTeachers && M.Teacher && typeof M.Teacher.find === 'function') {
      try {
        const tchDocs = await M.Teacher.find({ active: { $ne: false }, ...deptFilter }, '_id username fullName trackId').lean();
        for (const t of (tchDocs || [])) {
          sentUserIds.push(t.username || t.trackId || String(t._id));
          notifDocs.push({
            type: 'info',
            from: senderLabel,
            fromRole: fromRoleVal,
            toTeacherId: t._id,
            toTeacherName: t.fullName || '',
            toTeacherTrackId: t.trackId || '',
            message: message.trim(),
            priority: notifPriority,
            broadcastCategory: meta.category,
            broadcastStatus: meta.statusTier,
            broadcastEmergency: meta.emergency,
            status: 'Delivered',
            time: new Date()
          });
        }
      } catch (_) {}
    }

    if (notifDocs.length > 0) {
      await sendNotices(meta.inboxType, notifDocs, {
        params: { title: `${categoryLabel} · ${ctx.role.toUpperCase()}`, message: message.trim() },
        reason: meta.emergency ? 'emergency' : 'broadcast'
      }).catch(err => console.warn('[Controller Broadcast Notify Error]:', err?.message || err));
    }

    // Principal college-wide banner also activates global Settings.broadcast banner when applicable
    const isCollegeWidePrincipal = ctx.role === 'principal' && !targetDeptId && !targetDeptCode;
    if (isCollegeWidePrincipal && (meta.surfaces.portalBanner || meta.surfaces.loginBanner) && M.Settings && typeof M.Settings.findOneAndUpdate === 'function') {
      try {
        await M.Settings.findOneAndUpdate(
          { key: 'broadcast' },
          {
            $set: {
              card: 'System Broadcasts',
              'value.systemBannerActive': true,
              'value.systemBannerMessage': message.trim(),
              'value.systemBannerCategory': meta.category,
              'value.systemBannerEmergency': meta.emergency,
              'value.systemBannerStatus': meta.statusTier,
              'value.systemBannerEndsAt': meta.endsAt,
              'value.systemBannerExpiresAt': meta.expiresAt,
              'value.systemBannerLevel': effectiveLevel,
              'value.defaultPopupDurationSec': Number(popupDurationSec) || 10,
              'value.targetRoles': roles,
              'value.isForcedAll': meta.emergency,
              'value.updatedAt': new Date(),
              updatedBy: senderLabel
            }
          },
          { upsert: true }
        );
        invalidateSettingsCache('broadcast');
      } catch (_) {}
    }

    // Push to Smart Boards (all boards for Principal college-wide, dept boards for HOD or targeted dept)
    if (meta.surfaces.smartBoard) {
      try {
        broadcastBoardBroadcast({
          category: meta.category,
          emergency: meta.emergency,
          statusTier: meta.statusTier,
          label: categoryLabel,
          message: message.trim(),
          endsAt: meta.endsAt,
          expiresAt: meta.expiresAt,
          senderName: senderLabel,
          senderRole: ctx.role
        }, {
          deptId: targetDeptId,
          deptCode: targetDeptCode
        });
      } catch (_) {}
    }

    const broadcast = await M.BroadcastHistory.create({
      message: message.trim(),
      category: validCategory,
      emergency: meta.emergency,
      statusTier: meta.statusTier,
      pushPriority: meta.pushPriority,
      level: effectiveLevel,
      tag: ctx.role,
      source: 'controller',
      targetRoles: roles,
      targetDeptId: targetDeptId,
      targetDeptCode: targetDeptCode,
      broadcastType: 'general',
      active: true,
      endsAt: meta.endsAt,
      expiresAt: meta.expiresAt,
      isForcedAll: meta.emergency,
      popupDurationSec: Number(popupDurationSec) || 10,
      sentCount: sentUserIds.length,
      sentUserIds,
      dispatchedBy: {
        role: fromRoleVal,
        username: req.user.username,
        name: ctx.name,
        trackId: ctx.trackId,
        ip: req.ip
      }
    });

    await logAction(
      ctx.trackId,
      ctx.name,
      fromRoleVal,
      meta.emergency ? 'Emergency Broadcast Dispatched' : 'Broadcast Dispatched',
      `${categoryLabel} (${meta.pushPriority}/${meta.statusTier}) sent to ${sentUserIds.length} user(s): ${message.slice(0, 80)}`,
      'data',
      effectiveLevel === 'urgent' ? 'warning' : 'info',
      req.ip,
      req.user.sessionId,
      { module: 'controller', subType: 'broadcast', tag: ctx.role, category: validCategory, emergency: meta.emergency, sentCount: sentUserIds.length }
    );

    res.status(201).json(broadcast);
  } catch (err) {
    console.error('[Controller Broadcast Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/broadcast/history — Broadcast dispatch logs
router.get('/broadcast/history', validate(S['GET /broadcast/history']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const filter = {};

    if (ctx.role === 'hod') {
      filter.$or = [
        { 'dispatchedBy.trackId': ctx.trackId },
        { targetDeptId: ctx.deptId },
        { tag: 'principal' }
      ];
    }

    const history = await M.BroadcastHistory.find(filter)
      .sort({ dispatchedAt: -1 })
      .limit(50)
      .lean();

    res.json(history);
  } catch (err) {
    console.error('[Controller Broadcast History Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/calendar — Academic calendar viewer (read-only)
router.get('/calendar', validate(S['GET /calendar']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const CalendarModel = M.CalendarDay || M.AcademicCalendar;
    const calendarDays = await CalendarModel.find({})
      .sort({ date: 1 })
      .lean();

    const calendarEvents = calendarDays.map(d => {
      const details = Array.isArray(d.details) ? d.details : [];
      const hasLeave = details.length > 0 && details.every(item => item.dayType === 'leave');
      const hasExam = details.some(item => item.dayType === 'exam');
      const isWorkingDay = details.length > 0 ? !hasLeave : (d.day !== 'Sunday');

      let type = 'Academic';
      if (hasExam) type = 'Exam';
      else if (hasLeave) type = 'Holiday';
      else if (details.some(item => item.dayType === 'half-day')) type = 'Half Day';
      else if (isWorkingDay) type = 'Working Day';

      const comments = details.map(item => item.comments).filter(Boolean).join('; ');
      const description = comments || (isWorkingDay ? 'Regular Schedule' : 'Institutional Holiday / Off');

      return {
        ...d,
        isWorkingDay,
        type,
        description,
        dayOrder: d.dayOrder || '—'
      };
    });

    res.json(calendarEvents);
  } catch (err) {
    console.error('[Controller Calendar Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/workload - Faculty Workload & Schedule slot source & metrics
router.get('/workload', validate(S['GET /workload']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const isPrincipal = ctx.role === 'principal';
    const reqDeptId = sanitizeToString(req.query.deptId);
    const deptId = !isPrincipal ? ctx.deptId : (reqDeptId && mongoose.isValidObjectId(reqDeptId) ? reqDeptId : null);

    const candidateClasses = deptId
      ? await M.Class.find({ deptId }).select('_id name deptId deptName timingSetCode year').lean()
      : await M.Class.find({}).select('_id name deptId deptName timingSetCode year').lean();

    const resolvedDocs = await Promise.all(
      candidateClasses.map(async c => {
        const tt = await getTimetable(c._id, req.query.date || null);
        if (!tt || !tt.slots || Object.keys(tt.slots).length === 0) return null;
        return {
          classId: c._id,
          className: tt.className || c.name,
          deptId: tt.deptId || c.deptId,
          deptName: tt.deptName || c.deptName,
          timingSetCode: tt.timingSetCode || c.timingSetCode || '',
          year: tt.year || c.year || '',
          slots: tt.slots
        };
      })
    );
    let slotSources = resolvedDocs.filter(Boolean);

    // If no timetable found, fallback to M.Timetable grouped by class
    if (!slotSources || slotSources.length === 0) {
      let tQuery = {};
      if (deptId) {
        const clsList = await M.Class.find({ deptId }).select('_id name').lean();
        tQuery.classId = { $in: clsList.map(c => c._id) };
      }
      const rawSlots = await M.Timetable.find(tQuery).lean();
      const grouped = {};
      rawSlots.forEach(s => {
        const cId = s.classId ? s.classId.toString() : 'unknown';
        if (!grouped[cId]) {
          grouped[cId] = {
            classId: s.classId,
            className: s.className || 'Class',
            deptId: deptId,
            slots: {}
          };
        }
        const dayMap = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday' };
        const dFull = dayMap[(s.day || '').toLowerCase().slice(0, 3)] || s.day || 'Monday';
        const pKey = `${dFull}_P1`;
        grouped[cId].slots[pKey] = {
          day: dFull,
          period: 'P1',
          subject: s.subjectName,
          teacher: s.teacherName,
          room: '',
          span: 1
        };
      });
      slotSources = Object.values(grouped);
    }

    // Departments list for Principal dropdown
    let departments = [];
    if (isPrincipal) {
      departments = await M.Department.find({}).select('_id name code').sort({ name: 1 }).lean();
    }

    // Active teachers list in this scope (BUG-031: Teacher schema uses deptId, not departmentId)
    let tchQuery = {};
    if (deptId) tchQuery.deptId = deptId;
    const teachersList = await M.Teacher.find(tchQuery).select('fullName email deptId trackId designation workloadOverride').lean();

    // Canonical Rule-Book workload across ALL departments (same source as /staff/management)
    let workloadByTeacher = {};
    let saturdayCounts = false;
    try {
      // Also those of other departments who teach these classes: their hours are the hours of their whole week
      const teaching = slotSources.flatMap(s => Object.values(s.slots || {}).map(x => x && x.teacherTrackId));
      const trackIds = [...new Set([...teachersList.map(t => t.trackId), ...teaching])].filter(Boolean);
      const load = await findFreeTeachersByClock(
        {
          env: 'production',
          date: getTodayIST(),
          teacherFilter: trackIds.length ? { trackId: { $in: trackIds } } : {}
        },
        { loadSlotSource: () => getEffective({ env: 'production' }) }
      );
      saturdayCounts = load?.saturdayMode === 'Mode 2';
      for (const item of (load && Array.isArray(load.teachers) ? load.teachers : [])) {
        const entry = {
          trackId: item.trackId || '',
          fullName: item.fullName || '',
          workload: Number(item.workload || 0),
          theoryHours: Number(item.theoryHours || 0),
          labHours: Number(item.labHours || 0),
          prepLoad: Number(item.prepLoad || 0),
          totalLoad: Number(item.totalLoad || 0),
          allowedMax: item.allowedMax != null ? Number(item.allowedMax) : null,
          minPerWeek: item.minPerWeek != null ? Number(item.minPerWeek) : null
        };
        if (entry.trackId) workloadByTeacher[String(entry.trackId)] = entry;
        if (entry.fullName) workloadByTeacher[String(entry.fullName).trim().toLowerCase()] = entry;
      }
    } catch (wlErr) {
      console.error('[Controller Workload Canonical Error]:', wlErr.message);
    }

    return res.json({
      ok: true,
      role: ctx.role,
      isPrincipal,
      deptId: ctx.deptId,
      deptName: ctx.deptName || '',
      selectedDeptId: deptId,
      departments,
      teachers: teachersList.map(t => t.fullName || t.name).filter(Boolean).sort(),
      workloadByTeacher,
      saturdayCounts,
      data: slotSources
    });
  } catch (err) {
    console.error('[Controller Workload Error]:', err);
    return next(err);
  }
}));

const INBOX_PAGE_SIZE = 30;
const INBOX_ESCALATION_MS = 48 * 60 * 60 * 1000;

/**
 * Department filters for the inbox and its history. A HOD is always held to their own department; a
 * Principal may narrow to one with ?deptId=. An unknown department matches nothing rather than everything.
 */
async function resolveInboxScope(req) {
  const ctx = req.controllerContext;
  const isPrincipal = ctx.role === 'principal';
  if (!isPrincipal) {
    return {
      isPrincipal,
      byCode: { deptCode: { $in: (req.scope.deptCodes || []).filter(Boolean) } },
      byId: { deptId: ctx.deptId }
    };
  }
  const wanted = sanitizeToString(req.query.deptId);
  if (!wanted || wanted === 'all') return { isPrincipal, byCode: {}, byId: {} };
  const dept = mongoose.isValidObjectId(wanted)
    ? await M.Department.findById(wanted).select('_id code').lean()
    : null;
  return {
    isPrincipal,
    byCode: { deptCode: { $in: dept ? [String(dept.code || '').toUpperCase()] : [] } },
    byId: { deptId: { $in: dept ? [dept._id] : [] } }
  };
}

// GET /api/controller/inbox — Approvals Inbox
router.get('/inbox', validate(S['GET /inbox']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const { isPrincipal, byCode: deptFilter, byId: deptIdFilter } = await resolveInboxScope(req);

    const items = [];
    const now = Date.now();
    const FORTY_EIGHT_HOURS = INBOX_ESCALATION_MS;
    const escalationCutoff = new Date(now - FORTY_EIGHT_HOURS);

    // The list shows the oldest INBOX_PAGE_SIZE of each type; the counts cover every waiting item.
    const counts = { urgent: 0, escalations: 0 };
    const countType = async (type, Model, query, { escalates = false, urgentWhen = null } = {}) => {
      const [total, escalated, urgent] = await Promise.all([
        Model.countDocuments(query),
        escalates && isPrincipal ? Model.countDocuments({ $and: [query, { createdAt: { $lt: escalationCutoff } }] }) : 0,
        urgentWhen ? Model.countDocuments({ $and: [query, urgentWhen] }) : 0
      ]);
      counts[type] = total;
      counts.escalations += escalated;
      counts.urgent += urgent;
    };

    // Faculty Leaves awaiting approval
    const flQuery = isPrincipal
      ? { status: { $in: ['pending_principal', 'Pending'] }, principalStatus: { $ne: 'Approved' }, ...deptIdFilter }
      : { status: { $in: ['pending_hod', 'Pending'] }, hodStatus: { $ne: 'Permitted' }, ...deptIdFilter };

    const facultyLeaves = await M.TeacherLeaveRequest.find(flQuery)
      .sort({ createdAt: 1 })
      .limit(INBOX_PAGE_SIZE)
      .lean();
    await countType('faculty_leave', M.TeacherLeaveRequest, flQuery, { escalates: true, urgentWhen: { isEmergency: true } });

    const forenoon = await forenoonPeriods();
    await Promise.all(facultyLeaves.map(async (fl) => {
      const age = now - new Date(fl.createdAt).getTime();
      const subs = Array.isArray(fl.substitutions) ? fl.substitutions : [];
      // BUG-052: Build per-period coverage list from the teacher's actual schedule, not just saved substitutions
      let affectedRows = [];
      try {
        const idn = fl.teacherTrackId ? await getTeacherIdentity({ _id: fl.teacherId, trackId: fl.teacherTrackId }, fl.teacherTrackId) : null;
        if (idn && fl.fromDate) {
          const days = await resolveTeacherRange(idn, fl.fromDate, fl.toDate || fl.fromDate);
          for (const d of days) {
            if (d.isHoliday) continue;
            for (const sl of (d.slots || [])) {
              if (sl.role !== 'owner' || sl.status !== 'scheduled') continue;
              const pList = expandPeriodNumbers(sl.periodNumber, sl.span, sl.periods);
              for (const p of pList) {
                if (!leaveCovers(fl, p, forenoon)) continue; // half a day or single periods: only those need cover
                const matchSub = subs.find(s => s.date === sl.date && Number(s.periodNumber) === p && (!s.classId || String(s.classId) === String(sl.classId || '')));
                affectedRows.push({
                  date: sl.date,
                  day: d.dayFull || sl.day,
                  periodNumber: p,
                  classId: sl.classId || '',
                  className: sl.className || '',
                  subjectName: sl.subjectName || sl.subject || '',
                  hallNo: sl.room || '',
                  substituteTeacherName: matchSub ? matchSub.substituteTeacherName : '',
                  substituteTeacherTrackId: matchSub ? matchSub.substituteTeacherTrackId : '',
                  status: matchSub ? (matchSub.status || 'pending') : 'none',
                  rejectionReason: matchSub ? (matchSub.rejectionReason || '') : '',
                  isUnresolved: !matchSub || matchSub.isUnresolved || matchSub.status === 'rejected'
                });
              }
            }
          }
        }
      } catch (_) {}
      // Merge any saved sub rows that weren't matched by schedule resolution
      for (const s of subs) {
        const exists = affectedRows.some(r => r.date === s.date && Number(r.periodNumber) === Number(s.periodNumber));
        if (!exists) {
          affectedRows.push({
            date: s.date,
            day: s.day || '',
            periodNumber: Number(s.periodNumber),
            classId: s.classId || '',
            className: s.className || '',
            subjectName: s.subjectName || '',
            hallNo: s.hallNo || '',
            substituteTeacherName: s.substituteTeacherName || '',
            substituteTeacherTrackId: s.substituteTeacherTrackId || '',
            status: s.status || 'pending',
            rejectionReason: s.rejectionReason || '',
            isUnresolved: Boolean(s.isUnresolved || s.status === 'rejected')
          });
        }
      }
      affectedRows.sort((a, b) => String(a.date).localeCompare(String(b.date)) || Number(a.periodNumber) - Number(b.periodNumber));
      const uncoveredCount = affectedRows.filter(r => r.status === 'none' || r.status === 'rejected' || r.status === 'declined' || r.status === 'expired' || r.isUnresolved).length;
      const unresolvedCount = Math.max(
        uncoveredCount,
        subs.filter(s => s.isUnresolved || s.status === 'rejected').length
      );
      items.push({
        id: fl._id,
        type: 'faculty_leave',
        title: `Faculty Leave: ${fl.teacherName || 'Faculty'}`,
        subtitle: `${fl.leaveType || 'Leave'} · ${fl.daysCount ?? (fl.dates?.length || 1)} day(s) · ${fl.fromDate} to ${fl.toDate}`,
        badge: fl.isEmergency ? 'Urgent' : 'Leave',
        badgeClass: fl.isEmergency ? 'danger' : 'warning',
        createdAt: fl.createdAt,
        requester: fl.teacherName,
        department: fl.deptCode || fl.deptName || '',
        isUrgent: !!fl.isEmergency,
        isOverdue: false,
        isEscalated: isPrincipal && (age > FORTY_EIGHT_HOURS),
        context: {
          leaveType: fl.leaveType,
          fromDate: fl.fromDate,
          toDate: fl.toDate,
          daysCount: fl.daysCount,
          reason: fl.reason,
          substitutionsCount: subs.length,
          affectedCount: affectedRows.length,
          uncoveredCount,
          unresolvedCount,
          substitutions: affectedRows.length ? affectedRows : subs
        },
        actions: ['approve', 'return', 'reject']
      });
    }));

    // Student Leaves awaiting approval
    const slFilter = { status: 'Pending', ...deptIdFilter };
    if (!isPrincipal) {
      slFilter.$or = [{ hodStatus: 'Pending' }, { advisorStatus: 'Approved', hodStatus: { $in: ['Pending', 'N/A'] } }];
    } else {
      slFilter.escalationLevel = 'principal';
    }

    const studentLeaves = await M.LeaveRequest.find(slFilter)
      .sort({ createdAt: 1 })
      .limit(INBOX_PAGE_SIZE)
      .lean();
    await countType('student_leave', M.LeaveRequest, slFilter, { escalates: true, urgentWhen: { isEmergency: true } });

    // Student OD Requests awaiting HOD / Principal stage
    const odStage = isPrincipal ? 'principal' : 'hod';
    const odQuery = {
      status: 'pending',
      currentStage: odStage,
      ...deptFilter
    };

    const odRequests = await M.ODRequest.find(odQuery)
      .sort({ createdAt: 1 })
      .limit(INBOX_PAGE_SIZE)
      .lean();
    await countType('student_od', M.ODRequest, odQuery, { escalates: true });

    // Batch-fetch student summaries (attendance % + recent Leave & OD history) for pending student leaves & ODs
    const uniqueStudentTrackIds = Array.from(new Set(
      [...studentLeaves, ...odRequests].map(x => x.studentTrackId).filter(Boolean)
    ));
    const studentSummaryMap = {};
    if (uniqueStudentTrackIds.length) {
      await Promise.all(uniqueStudentTrackIds.map(async (tid) => {
        try {
          studentSummaryMap[tid] = await getStudentRequestSummary(tid);
        } catch (sumErr) {
          console.warn('[Controller Inbox StudentSummary warn]:', sumErr.message);
        }
      }));
    }

    studentLeaves.forEach(sl => {
      const age = now - new Date(sl.createdAt).getTime();
      const sSummary = sl.studentTrackId ? (studentSummaryMap[sl.studentTrackId] || null) : null;
      items.push({
        id: sl._id,
        type: 'student_leave',
        title: `Student Leave: ${sl.studentName || 'Student'} (${sl.studentRegNo || sl.registerNo || sl.className || ''})`,
        subtitle: `${sl.leaveType || sl.category || 'Leave'} · ${sl.daysCount || sl.dates?.length || 1} day(s) · ${sl.fromDate} to ${sl.toDate}`,
        badge: sl.isEmergency ? 'Urgent' : 'Student Leave',
        badgeClass: sl.isEmergency ? 'danger' : 'warning',
        createdAt: sl.createdAt,
        requester: sl.studentName,
        department: sl.department || sl.deptCode || '',
        isUrgent: !!sl.isEmergency,
        isOverdue: false,
        isEscalated: isPrincipal && (age > FORTY_EIGHT_HOURS),
        context: {
          requestId: sl.requestId || '',
          studentName: sl.studentName || 'Student',
          rollNumber: sl.studentRegNo || sl.registerNo || '',
          className: sl.className || '',
          category: sl.category,
          leaveType: sl.leaveType || sl.category || 'Leave',
          coverage: sl.coverage || sl.slot || 'Full Day',
          periods: sl.periods || [],
          reason: sl.reason,
          dates: sl.dates,
          fromDate: sl.fromDate,
          toDate: sl.toDate,
          daysCount: sl.daysCount || sl.dates?.length || 1,
          advisorStatus: sl.advisorStatus || '',
          hodStatus: sl.hodStatus || '',
          parentConsent: !!sl.parentConsent,
          studentTrackId: sl.studentTrackId,
          studentSummary: sSummary
        },
        actions: ['approve', 'reject']
      });
    });

    odRequests.forEach(od => {
      const age = now - new Date(od.createdAt).getTime();
      const sSummary = od.studentTrackId ? (studentSummaryMap[od.studentTrackId] || null) : null;
      const fullOd = buildOdFullDetails(od, sSummary);
      items.push({
        id: od._id,
        type: 'student_od',
        title: `Student OD: ${od.studentName} (${od.studentRegNo || od.className || ''})`,
        subtitle: `${fullOd.eventTitle} · ${fullOd.category} / ${fullOd.subType} · ${fullOd.fromDate}${fullOd.toDate && fullOd.toDate !== fullOd.fromDate ? ' → ' + fullOd.toDate : ''}`,
        badge: 'OD Approval',
        badgeClass: 'primary',
        createdAt: od.createdAt,
        requester: od.studentName,
        department: od.deptCode || '',
        isUrgent: false,
        isOverdue: false,
        isEscalated: isPrincipal && (age > FORTY_EIGHT_HOURS),
        context: fullOd,
        actions: ['approve', 'reject']
      });
    });

    // Attendance Unlock Requests (Alerts)
    const alertQuery = {
      status: 'open',
      type: { $in: ['unlock_request', 'attendance_unlock', 'attendance_correction'] },
      ...deptFilter
    };

    const unlockAlerts = await M.Alert.find(alertQuery)
      .sort({ createdAt: 1 })
      .limit(INBOX_PAGE_SIZE)
      .lean();
    await countType('attendance_unlock', M.Alert, alertQuery);

    unlockAlerts.forEach(a => {
      items.push({
        id: a._id,
        type: 'attendance_unlock',
        title: `Unlock Request: ${a.message || 'Attendance Modification'}`,
        subtitle: `Class: ${a.className || 'Class'} · Period ${a.context?.periodNumber || '—'} · Date ${a.context?.date || 'Today'}`,
        badge: 'Unlock',
        badgeClass: 'warning',
        createdAt: a.createdAt,
        requester: a.teacherName || a.context?.teacherName || 'Faculty',
        department: a.deptCode || '',
        readOnly: isPrincipal,
        isUrgent: false,
        isOverdue: false,
        isEscalated: false,
        context: a.context || {},
        actions: isPrincipal ? [] : ['approve', 'reject']
      });
    });

    // Retroactive OD / medical credit claims. One decision each, by the HOD or the Principal.
    const retroQuery = { status: 'pending', ...deptFilter };
    const retroClaims = await M.OdRetroClaim.find(retroQuery).sort({ createdAt: 1 }).limit(INBOX_PAGE_SIZE).lean();
    await countType('retro_claim', M.OdRetroClaim, retroQuery, { escalates: true });

    retroClaims.forEach(rc => {
      const people = rc.students?.length || 0;
      const own = Boolean(ctx.isActing) && rc.submittedBy?.trackId === req.user.trackId;
      items.push({
        id: rc.claimId,
        type: 'retro_claim',
        title: `${rc.claimType === 'MEDICAL' ? 'Medical' : 'OD'} credit: ${rc.title}`,
        subtitle: `${people} student${people === 1 ? '' : 's'} · ${rc.startDate}${rc.endDate !== rc.startDate ? ' to ' + rc.endDate : ''}`,
        badge: rc.claimType === 'MEDICAL' ? 'Medical credit' : 'OD credit',
        badgeClass: 'primary',
        createdAt: rc.createdAt,
        requester: rc.submittedBy?.name || 'Advisor',
        department: rc.deptCode || '',
        readOnly: own,
        isUrgent: false,
        isOverdue: false,
        isEscalated: isPrincipal && (now - new Date(rc.createdAt).getTime() > FORTY_EIGHT_HOURS),
        context: {
          className: rc.className || '',
          organizer: rc.organizerOrDoctor || '',
          remarks: rc.remarks || '',
          startDate: rc.startDate,
          endDate: rc.endDate,
          periodNumbers: rc.periodNumbers || [],
          students: (rc.students || []).slice(0, 60).map(s => ({ name: s.studentName || '', registerNo: s.registerNo || '' })),
          studentCount: people
        },
        actions: own ? [] : ['approve', 'reject']
      });
    });

    // Semester subject sets: the HOD approves, then the set can be locked. The Principal has no stage.
    if (!isPrincipal) {
      const setQuery = { status: 'Submitted', ...deptIdFilter };
      const subjectSets = await M.SemesterSubjectSet.find(setQuery).sort({ updatedAt: 1 }).limit(INBOX_PAGE_SIZE).lean();
      await countType('subject_set', M.SemesterSubjectSet, setQuery);
      subjectSets.forEach(set => {
        const sent = [...(set.approvalLog || [])].reverse().find(l => l && l.action === 'Submitted');
        const count = set.subjects?.length || 0;
        items.push({
          id: set._id,
          type: 'subject_set',
          title: `Subject set: Year ${set.year}, Semester ${set.semester}`,
          subtitle: `Batch ${set.batch} · ${count} subject${count === 1 ? '' : 's'}`,
          badge: 'Subject set',
          badgeClass: 'primary',
          createdAt: sent?.at || set.updatedAt || set.createdAt,
          requester: sent?.by || set.createdBy || 'Coordinator',
          department: set.deptName || '',
          isUrgent: false,
          isOverdue: false,
          isEscalated: false,
          context: { batch: set.batch, year: set.year, semester: set.semester, regulation: set.regulation || '', subjectCount: count, classCount: set.classIds?.length || 0 },
          actions: ['approve']
        });
      });
    }

    // Unresolved Substitutions
    const unresolvedQuery = { date: getTodayIST(), flags: 'unresolved_sub', status: 'scheduled', ...deptFilter };
    const unresolvedSessions = await M.ClassSession.find(unresolvedQuery)
      .sort({ periodNumber: 1 })
      .limit(INBOX_PAGE_SIZE)
      .lean();
    await countType('unresolved_substitution', M.ClassSession, unresolvedQuery);
    counts.urgent += counts.unresolved_substitution;

    unresolvedSessions.forEach(s => {
      items.push({
        id: s._id,
        type: 'unresolved_substitution',
        title: `Unresolved Sub: ${s.className} (${s.subjectName || 'Subject'})`,
        subtitle: `Period ${s.periodNumber} (${s.start}–${s.end}) · Room: ${s.room || 'TBD'}`,
        badge: 'Unresolved',
        badgeClass: 'danger',
        createdAt: s.createdAt || new Date(),
        requester: s.scheduledTeacher?.name || 'Scheduled Teacher',
        department: s.deptCode || '',
        isUrgent: true,
        isOverdue: true,
        isEscalated: false,
        context: {
          periodNumber: s.periodNumber,
          room: s.room,
          classId: s.classId
        },
        actions: ['assign_sub']
      });
    });

    // Sub-Admin Role Access Requests: the HOD endorses, then a Sudo admin confirms. The Principal has no stage.
    let accessReqs = [];
    if (!isPrincipal) {
      const arFilter = { status: 'pending_hod', ...deptIdFilter };
      accessReqs = await M.AccessRequest.find(arFilter).sort({ createdAt: 1 }).limit(INBOX_PAGE_SIZE).lean();
      await countType('role_access', M.AccessRequest, arFilter);
    }
    accessReqs.forEach(ar => {
      items.push({
        id: ar.requestId || ar._id,
        type: 'role_access',
        title: `Role Delegation: ${ar.forTeacherName || 'Faculty Member'}`,
        subtitle: `Requested by ${ar.requestedBy?.name || 'Administrator'} · Dept: ${ar.deptName || ''}`,
        badge: 'Role Access',
        badgeClass: 'warning',
        createdAt: ar.createdAt,
        requester: ar.forTeacherName,
        department: ar.deptName || '',
        isUrgent: false,
        isOverdue: false,
        isEscalated: false,
        context: {
          modules: (ar.grants || []).map(g => `${g.page} (${(g.actions || []).join(', ')})`).join(', '),
          reason: ar.reason || ''
        },
        actions: ['approve', 'reject']
      });
    });

    // Unavailable scheduling slots (STF-18): one item per teacher
    const slotFilter = await unavailable.approverFilter({ isPrincipal, deptId: ctx.deptId, userTrackId: req.user.trackId });
    const slotTeachers = await M.Teacher.find(slotFilter)
      .select('trackId fullName deptCode department unavailableSlots updatedAt').limit(INBOX_PAGE_SIZE).lean();
    await countType('unavailable_slots', M.Teacher, slotFilter);
    slotTeachers.forEach(t => items.push(unavailable.inboxItem(t)));

    // Campus Events waiting for this HOD / Principal (plan Phase 1)
    if (M.CampusEvent) {
      let evDeptCode = '';
      const evDeptId = req.controllerContext?.deptId || null;
      if (!isPrincipal && evDeptId) {
        const dDoc = await M.Department.findById(evDeptId).select('code shortCode').lean().catch(() => null);
        evDeptCode = String(dDoc?.code || dDoc?.shortCode || '').toUpperCase();
      }
      const evFilter = isPrincipal
        ? { status: 'pending', approvals: { $elemMatch: { stage: 'principal', status: 'pending' } } }
        : (evDeptCode ? { status: 'pending', approvals: { $elemMatch: { deptCode: evDeptCode, status: 'pending' } } } : null);
      if (evFilter) {
        const evRows = await M.CampusEvent.find(evFilter)
          .select('trackId name owner firstDate lastDate venue collegeWide hostDepts revision updatedAt createdAt')
          .limit(INBOX_PAGE_SIZE).lean();
        await countType('event', M.CampusEvent, evFilter);
        evRows.forEach(ev => items.push({
          id: ev.trackId,
          type: 'event',
          badge: 'Event',
          title: `Event: ${ev.name}`,
          subtitle: `${ev.firstDate || ''}${ev.lastDate && ev.lastDate !== ev.firstDate ? ` to ${ev.lastDate}` : ''}${ev.venue ? ` · ${ev.venue}` : ''}`,
          requester: ev.owner?.name || '',
          department: (ev.hostDepts || []).join(', '),
          createdAt: ev.updatedAt || ev.createdAt,
          context: { trackId: ev.trackId, revision: ev.revision, collegeWide: Boolean(ev.collegeWide), hostDepts: ev.hostDepts || [] },
          actions: ['preview']
        }));
      }
    }

    // Timetable commits waiting for this signed-in HOD's approval (legacy TimetableVersion queue retired)
    const caller = ttAccess.isModelQueryable(M.Teacher, 'findById') || ttAccess.isModelQueryable(M.RoleAssignment, 'find')
      ? await ttAccess.resolveCallerContext(req)
      : { role: String(req.user?.role || ''), deptId: ctx.deptId || req.user?.deptId || null, teacherId: req.user?.teacherId || req.user?._id || null, isHod: !!req.user?.isHod };
    const callerIsPrincipal = isPrincipal || ttAccess.isPrincipalUser(req.user);
    if (!callerIsPrincipal && ttAccess.isHodUserRole(req.user, caller) && ttAccess.isModelQueryable(M.TimetableCommit, 'find')) {
      const hodDeptIds = await commitApproval.resolveCallerHodDeptIds(req.user, caller);
      const hodMatchIds = [caller?.teacherId, req.user?.teacherId, req.user?._id]
        .filter(Boolean)
        .map(v => (mongoose.isValidObjectId(String(v)) ? new mongoose.Types.ObjectId(String(v)) : v));
      const deptMatchIds = Array.from(hodDeptIds)
        .filter(Boolean)
        .map(v => (mongoose.isValidObjectId(String(v)) ? new mongoose.Types.ObjectId(String(v)) : v));

      const approvalOr = [];
      if (deptMatchIds.length) approvalOr.push({ deptId: { $in: deptMatchIds } });
      if (hodMatchIds.length) approvalOr.push({ hodId: { $in: hodMatchIds } });

      if (approvalOr.length > 0) {
        const commitQuery = {
          status: 'pending_approval',
          approvals: {
            $elemMatch: {
              status: 'pending',
              $or: approvalOr
            }
          }
        };
        if (req.user?._id) {
          commitQuery['author.id'] = { $ne: req.user._id };
        }

        const pendingCommits = await M.TimetableCommit.find(commitQuery)
          .sort({ createdAt: 1 })
          .limit(30)
          .lean();

        (pendingCommits || []).forEach(c => {
          if (commitApproval.isCommitAuthor(c, req.user, caller)) return;
          const approvals = Array.isArray(c.approvals) ? c.approvals : [];
          const myPendingRow = approvals.find(r =>
            r && r.status === 'pending' && commitApproval.rowMatchesCaller(r, hodDeptIds, req.user, caller)
          );
          if (!myPendingRow) return;

          const classNames = Array.isArray(c.classNames) ? c.classNames.filter(Boolean) : [];
          const deptLabel = myPendingRow.deptName || classNames.join(', ') || 'Timetable';
          const commitMessage = c.message || '';
          const commitNotes = c.notes || '';
          const summaryText = commitMessage || commitNotes || 'Awaiting HoD approval';

          items.push({
            id: c.trackId || String(c._id),
            type: 'timetable_verification',
            title: `Timetable Commit: ${deptLabel} (${c.trackId || 'Pending'})`,
            subtitle: `Submitted by ${c.author?.name || 'Coordinator'} · ${summaryText}`,
            badge: 'Timetable',
            badgeClass: 'warning',
            createdAt: c.createdAt,
            requester: c.author?.name || 'Coordinator',
            department: myPendingRow.deptName || '',
            isUrgent: false,
            isOverdue: false,
            isEscalated: false,
            context: {
              trackId: c.trackId || '',
              classNames,
              submitter: c.author?.name || 'Coordinator',
              message: commitMessage,
              notes: commitNotes,
              effectiveDate: c.effectiveDate || null,
              effectiveDateKey: c.effectiveDateKey || ''
            },
            actions: []
          });
        });
      }
    }

    counts.timetable_verification = items.filter(i => i.type === 'timetable_verification').length;

    // Priority Sorting (Urgent & Overdue first, then by createdAt)
    const sortOrder = req.query.sort === 'newest' ? 'newest' : 'oldest';
    items.sort((a, b) => {
      const aPri = (a.isUrgent || a.isOverdue) ? 1 : 0;
      const bPri = (b.isUrgent || b.isOverdue) ? 1 : 0;
      if (aPri !== bPri) {
        return bPri - aPri; // Urgent and overdue jump to top
      }
      const tA = new Date(a.createdAt || 0).getTime();
      const tB = new Date(b.createdAt || 0).getTime();
      return sortOrder === 'newest' ? tB - tA : tA - tB;
    });

    const totalCount = Object.keys(counts)
      .filter(k => k !== 'urgent' && k !== 'escalations')
      .reduce((sum, k) => sum + counts[k], 0);
    counts.all = totalCount;

    res.json({
      ok: true,
      totalCount,
      counts,
      shownCount: items.length,
      items
    });
  } catch (err) {
    console.error('[Controller Inbox Error]:', err);
    return next(err);
  }
}));

// POST /api/controller/unavailable-slots/:trackId/decide — STF-18: approve or decline a teacher's slots
router.post('/unavailable-slots/:trackId/decide', validate(S['POST /unavailable-slots/:trackId/decide']), scopeMiddleware, controllerAuth, requireCan('decideUnavailableSlots'), asyncHandler(async (req, res) => {
  const ctx = req.controllerContext;
  const filter = await unavailable.approverFilter({ isPrincipal: ctx.role === 'principal', deptId: ctx.deptId, userTrackId: req.user.trackId });
  const teacher = await M.Teacher.findOne({ $and: [filter, { trackId: req.params.trackId }] })
    .select('trackId fullName deptId unavailableSlots').lean();
  if (!teacher) return res.status(404).json({ error: 'No waiting request from this teacher in your department' });
  const approve = req.body.decision === 'approve';
  const note = req.body.note || '';
  const { decided } = await unavailable.decide(teacher, { approve, slotIds: req.body.slotIds, note, by: req.user.fullName || req.user.name || 'HOD' });
  if (!decided.length) return res.status(409).json({ error: 'These slots were already decided' });
  await logAction({
    req, action: approve ? 'Approved Unavailable Slots' : 'Declined Unavailable Slots', category: 'timetable', severity: 'info',
    details: `${teacher.fullName} (${teacher.trackId}): ${unavailable.describe(decided)}${note ? ` | ${note}` : ''}`,
    module: 'Timetable', subType: 'unavailable_slots'
  });
  res.json({ ok: true, message: approve ? 'Slots approved' : 'Slots declined', data: { count: decided.length } });
}));

// GET /api/controller/inbox/history — History of all inbox approvals/decisions for HoD / Principal
router.get('/inbox/history', validate(S['GET /inbox/history']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const { isPrincipal, byCode: deptFilter, byId: deptIdFilter } = await resolveInboxScope(req);
    const typeFilter = sanitizeToString(req.query.type) || 'all';
    const decisionFilter = sanitizeToString(req.query.decision) || 'all';
    const limit = Math.min(Number(req.query.limit) || 120, 300);

    const historyItems = [];
    const perQueryLimit = 50;

    // 1. Student OD Approvals / Decisions
    if (typeFilter === 'all' || typeFilter === 'student_od') {
      const odHistQuery = {
        ...deptFilter,
        $or: [
          { status: { $in: ['approved', 'completed', 'awaiting_outcome', 'evidence_overdue', 'rejected', 'returned'] } },
          { 'approvalChain.stage': isPrincipal ? 'principal' : 'hod' }
        ]
      };
      const decidedODs = await M.ODRequest.find(odHistQuery).sort({ updatedAt: -1 }).limit(perQueryLimit).lean();
      decidedODs.forEach(od => {
        const chain = Array.isArray(od.approvalChain) ? od.approvalChain : [];
        const stageEntry = [...chain].reverse().find(c => c && c.stage === (isPrincipal ? 'principal' : 'hod')) || chain[chain.length - 1] || null;
        const st = String(od.status || '').toLowerCase();
        const decision = ['approved', 'completed', 'awaiting_outcome', 'evidence_overdue'].includes(st) || (stageEntry && stageEntry.status === 'approved')
          ? 'approved'
          : (st === 'returned' || (stageEntry && stageEntry.status === 'returned') ? 'returned' : 'rejected');
        const fullOd = buildOdFullDetails(od, null);
        historyItems.push({
          id: od._id,
          type: 'student_od',
          badge: 'Student OD',
          title: `Student OD: ${od.studentName || 'Student'} (${od.studentRegNo || od.className || ''})`,
          subtitle: `${fullOd.eventTitle} · ${fullOd.category} / ${fullOd.subType} · ${fullOd.fromDate}${fullOd.toDate && fullOd.toDate !== fullOd.fromDate ? ' → ' + fullOd.toDate : ''}`,
          requester: od.studentName || 'Student',
          department: od.deptCode || '',
          decision,
          statusLabel: st === 'completed' ? 'Completed' : (decision === 'approved' ? 'Approved' : (decision === 'returned' ? 'Returned' : 'Rejected')),
          decidedBy: (stageEntry && stageEntry.approverName) || (isPrincipal ? 'Principal' : 'HoD'),
          decidedAt: (stageEntry && stageEntry.decidedAt) || od.updatedAt || od.createdAt,
          createdAt: od.createdAt,
          remarks: (stageEntry && stageEntry.remarks) || '',
          context: fullOd
        });
      });
    }

    // 2. Student Leave Approvals / Decisions
    if (typeFilter === 'all' || typeFilter === 'student_leave') {
      const slHistQuery = {
        ...deptIdFilter,
        $or: [
          { status: { $in: ['Approved', 'Rejected', 'Returned'] } },
          { hodStatus: { $in: ['Approved', 'Permitted', 'Rejected', 'Returned'] } }
        ]
      };
      const decidedSLs = await M.LeaveRequest.find(slHistQuery).sort({ updatedAt: -1 }).limit(perQueryLimit).lean();
      decidedSLs.forEach(sl => {
        const st = String(sl.status || '').toLowerCase();
        const hs = String(sl.hodStatus || '').toLowerCase();
        const decision = (st === 'approved' || hs === 'approved' || hs === 'permitted') ? 'approved'
          : (st === 'returned' || hs === 'returned' ? 'returned' : 'rejected');
        historyItems.push({
          id: sl._id,
          type: 'student_leave',
          badge: 'Student Leave',
          title: `Student Leave: ${sl.studentName || 'Student'} (${sl.studentRegNo || sl.registerNo || sl.className || ''})`,
          subtitle: `${sl.leaveType || sl.category || 'Leave'} · ${sl.daysCount || sl.dates?.length || 1} day(s) · ${sl.fromDate || ''} to ${sl.toDate || ''}`,
          requester: sl.studentName || 'Student',
          department: sl.department || sl.deptCode || '',
          decision,
          statusLabel: decision === 'approved' ? 'Approved' : (decision === 'returned' ? 'Returned' : 'Rejected'),
          decidedBy: sl.hodReviewedBy || sl.reviewedBy || (isPrincipal ? 'Principal' : 'HoD'),
          decidedAt: sl.hodReviewedAt || sl.reviewedAt || sl.updatedAt || sl.createdAt,
          createdAt: sl.createdAt,
          remarks: sl.hodRemarks || sl.reviewRemarks || '',
          context: {
            requestId: sl.requestId || '',
            studentName: sl.studentName || 'Student',
            rollNumber: sl.studentRegNo || sl.registerNo || '',
            className: sl.className || '',
            leaveType: sl.leaveType || sl.category || 'Leave',
            category: sl.category || 'Leave',
            coverage: sl.coverage || sl.slot || 'Full Day',
            fromDate: sl.fromDate || '',
            toDate: sl.toDate || '',
            daysCount: sl.daysCount || sl.dates?.length || 1,
            reason: sl.reason || '',
            advisorStatus: sl.advisorStatus || '',
            hodStatus: sl.hodStatus || ''
          }
        });
      });
    }

    // 3. Faculty Leave Approvals / Decisions
    if (typeFilter === 'all' || typeFilter === 'faculty_leave') {
      const flHistQuery = isPrincipal
        ? { ...deptIdFilter, $or: [{ status: { $in: ['Approved', 'Rejected', 'Returned'] } }, { principalStatus: { $in: ['Approved', 'Rejected', 'Returned'] } }] }
        : { ...deptIdFilter, $or: [{ status: { $in: ['Approved', 'Rejected', 'Returned', 'pending_principal'] } }, { hodStatus: { $in: ['Permitted', 'Approved', 'Rejected', 'Returned'] } }] };
      const decidedFLs = await M.TeacherLeaveRequest.find(flHistQuery).sort({ updatedAt: -1 }).limit(perQueryLimit).lean();
      decidedFLs.forEach(fl => {
        const st = String(fl.status || '').toLowerCase();
        const hs = String(isPrincipal ? fl.principalStatus : fl.hodStatus || '').toLowerCase();
        const decision = (st === 'approved' || st === 'pending_principal' || hs === 'permitted' || hs === 'approved') ? 'approved'
          : (st === 'returned' || hs === 'returned' ? 'returned' : 'rejected');
        historyItems.push({
          id: fl._id,
          type: 'faculty_leave',
          badge: 'Faculty Leave',
          title: `Faculty Leave: ${fl.teacherName || 'Faculty'}`,
          subtitle: `${fl.leaveType || 'Leave'} · ${fl.daysCount || fl.dates?.length || 1} day(s) · ${fl.fromDate || ''} to ${fl.toDate || ''}`,
          requester: fl.teacherName || 'Faculty',
          department: fl.deptCode || fl.deptName || '',
          decision,
          statusLabel: st === 'pending_principal' ? 'Permitted (HoD)' : (decision === 'approved' ? 'Approved' : (decision === 'returned' ? 'Returned' : 'Rejected')),
          decidedBy: (isPrincipal ? fl.principalReviewedBy : fl.hodReviewedBy) || fl.reviewedBy || (isPrincipal ? 'Principal' : 'HoD'),
          decidedAt: (isPrincipal ? fl.principalReviewedAt : fl.hodReviewedAt) || fl.updatedAt || fl.createdAt,
          createdAt: fl.createdAt,
          remarks: (isPrincipal ? fl.principalRemarks : fl.hodRemarks) || fl.reviewRemarks || '',
          context: {
            leaveType: fl.leaveType || 'Leave',
            fromDate: fl.fromDate || '',
            toDate: fl.toDate || '',
            daysCount: fl.daysCount || fl.dates?.length || 1,
            reason: fl.reason || '',
            substitutions: fl.substitutions || []
          }
        });
      });
    }

    // 4. Attendance Unlock Decisions
    if (typeFilter === 'all' || typeFilter === 'attendance_unlock') {
      const unlockHistQuery = {
        type: { $in: ['unlock_request', 'attendance_unlock', 'attendance_correction'] },
        status: { $in: ['resolved', 'closed', 'approved', 'rejected', 'dismissed'] },
        ...deptFilter
      };
      const decidedUnlocks = await M.Alert.find(unlockHistQuery).sort({ updatedAt: -1 }).limit(perQueryLimit).lean();
      decidedUnlocks.forEach(a => {
        const st = String(a.status || '').toLowerCase();
        const decision = ['rejected', 'dismissed'].includes(st) ? 'rejected' : 'approved';
        historyItems.push({
          id: a._id,
          type: 'attendance_unlock',
          badge: 'Unlock',
          title: `Unlock Request: ${a.message || 'Attendance Modification'}`,
          subtitle: `Class: ${a.className || a.context?.className || 'Class'} · Period ${a.context?.periodNumber || '—'} · Date ${a.context?.date || ''}`,
          requester: a.teacherName || a.context?.teacherName || 'Faculty',
          department: a.deptCode || '',
          decision,
          statusLabel: decision === 'approved' ? 'Unlocked' : 'Rejected',
          decidedBy: a.resolvedBy || a.context?.resolvedBy || (isPrincipal ? 'Principal' : 'HoD'),
          decidedAt: a.resolvedAt || a.updatedAt || a.createdAt,
          createdAt: a.createdAt,
          remarks: a.resolutionNote || a.context?.resolutionNote || '',
          context: a.context || {}
        });
      });
    }

    // Retroactive credit claims
    if (typeFilter === 'all' || typeFilter === 'retro_claim') {
      const decidedClaims = await M.OdRetroClaim.find({ status: { $in: ['approved', 'rejected'] }, ...deptFilter })
        .sort({ updatedAt: -1 }).limit(perQueryLimit).lean();
      decidedClaims.forEach(rc => {
        historyItems.push({
          id: rc.claimId,
          type: 'retro_claim',
          badge: rc.claimType === 'MEDICAL' ? 'Medical credit' : 'OD credit',
          title: `${rc.claimType === 'MEDICAL' ? 'Medical' : 'OD'} credit: ${rc.title}`,
          subtitle: `${rc.students?.length || 0} student(s) · ${rc.startDate} to ${rc.endDate}`,
          requester: rc.submittedBy?.name || 'Advisor',
          department: rc.deptCode || '',
          decision: rc.status,
          statusLabel: rc.status === 'approved' ? 'Approved' : 'Rejected',
          decidedBy: rc.reviewedBy?.name || 'HoD',
          decidedAt: rc.reviewedBy?.at || rc.updatedAt,
          createdAt: rc.createdAt,
          remarks: rc.reviewedBy?.remarks || '',
          context: { className: rc.className || '', periodsConverted: rc.creditSummary?.periodsConverted || 0 }
        });
      });
    }

    // Semester subject sets
    if (typeFilter === 'all' || typeFilter === 'subject_set') {
      const approvedSets = await M.SemesterSubjectSet.find({ status: { $in: ['HOD_Approved', 'Locked'] }, ...deptIdFilter })
        .sort({ updatedAt: -1 }).limit(perQueryLimit).lean();
      approvedSets.forEach(set => {
        const entry = [...(set.approvalLog || [])].reverse().find(l => l && l.action === 'HOD_Approved');
        if (!entry) return;
        historyItems.push({
          id: set._id,
          type: 'subject_set',
          badge: 'Subject set',
          title: `Subject set: Year ${set.year}, Semester ${set.semester}`,
          subtitle: `Batch ${set.batch} · ${set.subjects?.length || 0} subject(s)`,
          requester: set.createdBy || 'Coordinator',
          department: set.deptName || '',
          decision: 'approved',
          statusLabel: set.status === 'Locked' ? 'Approved, locked' : 'Approved',
          decidedBy: entry.by || 'HoD',
          decidedAt: entry.at || set.updatedAt,
          createdAt: set.createdAt,
          remarks: entry.comment || '',
          context: {}
        });
      });
    }

    // 5. Sub-Admin Role Access Decisions
    if (typeFilter === 'all' || typeFilter === 'role_access') {
      const arHistQuery = {
        ...deptIdFilter,
        'hodApproval.status': { $in: ['approved', 'denied'] }
      };
      const decidedARs = await M.AccessRequest.find(arHistQuery).sort({ updatedAt: -1 }).limit(perQueryLimit).lean();
      decidedARs.forEach(ar => {
        const hodStep = ar.hodApproval || {};
        const decision = hodStep.status === 'approved' ? 'approved' : 'rejected';
        historyItems.push({
          id: ar.requestId || ar._id,
          type: 'role_access',
          badge: 'Sub-Admin',
          title: `Role Delegation: ${ar.forTeacherName || 'Faculty Member'}`,
          subtitle: `Requested by ${ar.requestedBy?.name || 'Administrator'} · Dept: ${ar.deptName || ''}`,
          requester: ar.forTeacherName || 'Faculty',
          department: ar.deptName || '',
          decision,
          statusLabel: decision === 'approved' ? 'Endorsed (HoD)' : 'Denied',
          decidedBy: hodStep.decidedBy?.name || 'HoD',
          decidedAt: hodStep.decidedAt || ar.updatedAt || ar.createdAt,
          createdAt: ar.createdAt,
          remarks: hodStep.decisionNote || '',
          context: {
            modules: (ar.grants || []).map(g => `${g.page} (${(g.actions || []).join(', ')})`).join(', '),
            reason: ar.reason || ''
          }
        });
      });
    }

    // 6. Unavailable slots already decided
    if (typeFilter === 'all' || typeFilter === 'unavailable_slots') {
      const decidedTeachers = await M.Teacher.find({ ...deptIdFilter, 'unavailableSlots.decidedAt': { $ne: null } })
        .select('trackId fullName deptCode department unavailableSlots').limit(perQueryLimit).lean();
      decidedTeachers.forEach(t => {
        ['approved', 'declined'].forEach(status => {
          const slots = t.unavailableSlots.filter(s => s.status === status && s.decidedAt);
          if (!slots.length) return;
          const last = slots.reduce((a, b) => (new Date(a.decidedAt) > new Date(b.decidedAt) ? a : b));
          historyItems.push({
            id: `${t.trackId}:${status}`,
            type: 'unavailable_slots',
            badge: 'Unavailable slots',
            title: `Unavailable slots: ${t.fullName}`,
            subtitle: unavailable.describe(slots),
            requester: t.fullName,
            department: t.deptCode || t.department || '',
            decision: status === 'approved' ? 'approved' : 'rejected',
            statusLabel: status === 'approved' ? 'Approved' : 'Declined',
            decidedBy: last.approvedBy || 'HOD',
            decidedAt: last.decidedAt,
            createdAt: last.requestedAt || last.decidedAt,
            remarks: last.note || '',
            context: {}
          });
        });
      });
    }

    // 7. Campus events already decided
    if ((typeFilter === 'all' || typeFilter === 'event') && M.CampusEvent) {
      let evDeptCode = '';
      const evDeptId = req.controllerContext?.deptId || null;
      if (!isPrincipal && evDeptId) {
        const dDoc = await M.Department.findById(evDeptId).select('code shortCode').lean().catch(() => null);
        evDeptCode = String(dDoc?.code || dDoc?.shortCode || '').toUpperCase();
      }
      const evHistFilter = isPrincipal
        ? { approvals: { $elemMatch: { stage: 'principal', status: { $in: ['approved', 'returned', 'rejected'] } } } }
        : (evDeptCode ? { approvals: { $elemMatch: { deptCode: evDeptCode, status: { $in: ['approved', 'returned', 'rejected'] } } } } : null);
      if (evHistFilter) {
        const evRows = await M.CampusEvent.find(evHistFilter)
          .select('trackId name owner firstDate lastDate approvals hostDepts updatedAt createdAt')
          .limit(perQueryLimit).lean();
        evRows.forEach(ev => {
          const mine = (ev.approvals || []).find(a => (isPrincipal ? a.stage === 'principal' : String(a.deptCode || '').toUpperCase() === evDeptCode) && a.status !== 'pending');
          if (!mine) return;
          historyItems.push({
            id: ev.trackId,
            type: 'event',
            badge: 'Event',
            title: `Event: ${ev.name}`,
            subtitle: `${ev.firstDate || ''}${ev.lastDate && ev.lastDate !== ev.firstDate ? ` to ${ev.lastDate}` : ''}`,
            requester: ev.owner?.name || '',
            department: (ev.hostDepts || []).join(', '),
            decision: mine.status,
            statusLabel: mine.status.charAt(0).toUpperCase() + mine.status.slice(1),
            decidedBy: mine.by?.name || 'HOD',
            decidedAt: mine.at || ev.updatedAt,
            createdAt: ev.createdAt,
            remarks: mine.note || '',
            context: { trackId: ev.trackId }
          });
        });
      }
    }

    // Filter by decision if requested
    const finalItems = historyItems.filter(it => decisionFilter === 'all' || !decisionFilter || it.decision === decisionFilter);
    finalItems.sort((a, b) => new Date(b.decidedAt || b.createdAt || 0).getTime() - new Date(a.decidedAt || a.createdAt || 0).getTime());

    const counts = {
      all: finalItems.length,
      approved: finalItems.filter(i => i.decision === 'approved').length,
      rejected: finalItems.filter(i => i.decision === 'rejected').length,
      returned: finalItems.filter(i => i.decision === 'returned').length,
      student_od: finalItems.filter(i => i.type === 'student_od').length,
      student_leave: finalItems.filter(i => i.type === 'student_leave').length,
      faculty_leave: finalItems.filter(i => i.type === 'faculty_leave').length,
      attendance_unlock: finalItems.filter(i => i.type === 'attendance_unlock').length,
      role_access: finalItems.filter(i => i.type === 'role_access').length,
      unavailable_slots: finalItems.filter(i => i.type === 'unavailable_slots').length,
      event: finalItems.filter(i => i.type === 'event').length
    };

    return res.json({
      ok: true,
      totalCount: finalItems.length,
      counts,
      items: finalItems.slice(0, limit)
    });
  } catch (err) {
    console.error('[Controller Inbox History Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/reports/daily
router.get('/reports/daily', validate(S['GET /reports/daily']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const isPrincipal = ctx.role === 'principal';
    const targetDate = sanitizeToString(req.query.date) || getTodayIST();
    const deptCodes = req.scope.deptCodes || [];
    
    // Scoping
    const query = { date: targetDate };
    if ((!isPrincipal || req.scope.deptFiltered) && deptCodes.length) {
      query.deptCode = { $in: deptCodes };
    } else if (req.query.deptCode) {
      query.deptCode = String(req.query.deptCode).toUpperCase();
    }

    const sessions = await M.ClassSession.find(query).lean();

    let totalScheduled = sessions.length;
    let held = 0;
    let cancelled = 0;
    let markedOnTime = 0;
    let markedLate = 0;
    let overdue = 0;
    let substitutionsCount = 0;
    let totalPresentSum = 0;
    let totalRosterSum = 0;

    const currentTime = getCurrentTimeHM();
    const currentMins = timeToMinutes(currentTime);

    sessions.forEach(s => {
      if (s.status === 'cancelled') {
        cancelled++;
        return;
      }
      if (s.source === 'substitution') {
        substitutionsCount++;
      }

      if (s.attendance && s.attendance.savedAt) {
        held++;
        if (s.attendance.onTime === true) {
          markedOnTime++;
        } else {
          markedLate++;
        }
        totalPresentSum += (s.attendance.present || 0);
        totalRosterSum += (s.attendance.total || 0);
      } else {
        const startMins = timeToMinutes(s.start || '08:30');
        if (currentMins > startMins + 10) {
          overdue++;
        }
      }
    });

    const onTimeRate = held > 0 ? Math.round((markedOnTime / held) * 100) : 0;
    const avgPresence = totalRosterSum > 0 ? Math.round((totalPresentSum / totalRosterSum) * 100) : 0;

    // Roll-up by Department (for Principal)
    const deptsRollup = {};
    if (isPrincipal) {
      sessions.forEach(s => {
        const d = s.deptCode || 'GENERAL';
        if (!deptsRollup[d]) {
          deptsRollup[d] = {
            deptCode: d,
            totalScheduled: 0,
            held: 0,
            markedOnTime: 0,
            markedLate: 0,
            overdue: 0,
            presentSum: 0,
            rosterSum: 0
          };
        }
        deptsRollup[d].totalScheduled++;
        if (s.attendance && s.attendance.savedAt) {
          deptsRollup[d].held++;
          if (s.attendance.onTime) deptsRollup[d].markedOnTime++;
          else deptsRollup[d].markedLate++;
          deptsRollup[d].presentSum += (s.attendance.present || 0);
          deptsRollup[d].rosterSum += (s.attendance.total || 0);
        } else if (currentMins > timeToMinutes(s.start || '08:30') + 10) {
          deptsRollup[d].overdue++;
        }
      });
      Object.values(deptsRollup).forEach(d => {
        d.onTimePct = d.held > 0 ? Math.round((d.markedOnTime / d.held) * 100) : 0;
        d.avgPresencePct = d.rosterSum > 0 ? Math.round((d.presentSum / d.rosterSum) * 100) : 0;
      });
    }

    // Breakdown by Section
    const sectionsBreakdown = {};
    sessions.forEach(s => {
      const secKey = s.className || s.classId || 'Class';
      if (!sectionsBreakdown[secKey]) {
        sectionsBreakdown[secKey] = {
          className: secKey,
          deptCode: s.deptCode,
          scheduled: 0,
          held: 0,
          onTime: 0,
          late: 0,
          present: 0,
          roster: 0
        };
      }
      sectionsBreakdown[secKey].scheduled++;
      if (s.attendance && s.attendance.savedAt) {
        sectionsBreakdown[secKey].held++;
        if (s.attendance.onTime) sectionsBreakdown[secKey].onTime++;
        else sectionsBreakdown[secKey].late++;
        sectionsBreakdown[secKey].present += (s.attendance.present || 0);
        sectionsBreakdown[secKey].roster += (s.attendance.total || 0);
      }
    });

    Object.values(sectionsBreakdown).forEach(sec => {
      sec.presencePct = sec.roster > 0 ? Math.round((sec.present / sec.roster) * 100) : 0;
      sec.onTimePct = sec.held > 0 ? Math.round((sec.onTime / sec.held) * 100) : 0;
    });

    // Insights
    const insights = [];
    if (onTimeRate >= 90) {
      insights.push(`High punctuality compliance: ${onTimeRate}% of classes marked within the 10-minute gold standard.`);
    } else if (onTimeRate < 70 && held > 0) {
      insights.push(`Punctuality alert: On-time marking is currently ${onTimeRate}%. Consider sending reminders.`);
    }
    if (overdue > 0) {
      insights.push(`${overdue} session(s) overdue and currently unmarked.`);
    }
    if (substitutionsCount > 0) {
      insights.push(`${substitutionsCount} substitution session(s) active today.`);
    }

    res.json({
      ok: true,
      date: targetDate,
      summary: {
        totalScheduled,
        held,
        cancelled,
        markedOnTime,
        markedLate,
        overdue,
        onTimeRate,
        averagePresence: avgPresence,
        substitutionsCount
      },
      departmentsRollup: Object.values(deptsRollup),
      sectionsBreakdown: Object.values(sectionsBreakdown),
      insights
    });
  } catch (err) {
    console.error('[Controller Daily Report Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/reports/punctuality — Faculty Punctuality & Coverage Report
router.get('/reports/punctuality', validate(S['GET /reports/punctuality']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const isPrincipal = ctx.role === 'principal';
    const deptCodes = req.scope.deptCodes || [];

    const query = {};
    if ((!isPrincipal || req.scope.deptFiltered) && deptCodes.length) {
      query.deptCode = { $in: deptCodes };
    } else if (req.query.deptCode) {
      query.deptCode = String(req.query.deptCode).toUpperCase();
    }

    if (req.query.startDate && req.query.endDate) {
      query.date = { $gte: req.query.startDate, $lte: req.query.endDate };
    }

    const sessions = await M.ClassSession.find(query).lean();

    // Group by teacher
    const teacherStats = {};

    sessions.forEach(s => {
      const tTrackId = s.actualTeacher?.trackId || s.scheduledTeacher?.trackId;
      const tName = s.actualTeacher?.name || s.scheduledTeacher?.name;
      if (!tTrackId) return;

      if (!teacherStats[tTrackId]) {
        teacherStats[tTrackId] = {
          trackId: tTrackId,
          name: tName || 'Faculty',
          deptCode: s.deptCode || '',
          totalAssigned: 0,
          totalConducted: 0,
          startClassTaps: 0,
          onTimeCount: 0,
          lateCount: 0,
          minutesList: [],
          substitutionsConducted: 0
        };
      }

      teacherStats[tTrackId].totalAssigned++;

      if (s.startClass && s.startClass.at) {
        teacherStats[tTrackId].startClassTaps++;
      }

      if (s.source === 'substitution') {
        teacherStats[tTrackId].substitutionsConducted++;
      }

      if (s.attendance && s.attendance.savedAt) {
        teacherStats[tTrackId].totalConducted++;
        if (s.attendance.onTime === true) {
          teacherStats[tTrackId].onTimeCount++;
        } else {
          teacherStats[tTrackId].lateCount++;
        }
        if (typeof s.attendance.minutesAfterStart === 'number') {
          teacherStats[tTrackId].minutesList.push(s.attendance.minutesAfterStart);
        }
      }
    });

    const results = Object.values(teacherStats).map(t => {
      const tapRate = t.totalAssigned > 0 ? Math.round((t.startClassTaps / t.totalAssigned) * 100) : 0;
      const onTimeRate = t.totalConducted > 0 ? Math.round((t.onTimeCount / t.totalConducted) * 100) : 0;
      
      let medianMinutes = 0;
      if (t.minutesList.length) {
        t.minutesList.sort((a, b) => a - b);
        const mid = Math.floor(t.minutesList.length / 2);
        medianMinutes = t.minutesList.length % 2 !== 0 ? t.minutesList[mid] : Math.round((t.minutesList[mid - 1] + t.minutesList[mid]) / 2);
      }

      return {
        trackId: t.trackId,
        name: t.name,
        deptCode: t.deptCode,
        totalAssigned: t.totalAssigned,
        totalConducted: t.totalConducted,
        tapRate,
        onTimeRate,
        medianMinutes,
        substitutionsConducted: t.substitutionsConducted
      };
    });

    results.sort((a, b) => b.totalConducted - a.totalConducted);

    res.json({
      ok: true,
      count: results.length,
      teachers: results
    });
  } catch (err) {
    console.error('[Controller Punctuality Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/reports/heatmap — Weekday × Period & Section × Date Presence Heatmaps
router.get('/reports/heatmap', validate(S['GET /reports/heatmap']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const isPrincipal = ctx.role === 'principal';
    const deptCodes = req.scope.deptCodes || [];

    const query = {};
    if ((!isPrincipal || req.scope.deptFiltered) && deptCodes.length) {
      query.deptCode = { $in: deptCodes };
    } else if (req.query.deptCode) {
      query.deptCode = String(req.query.deptCode).toUpperCase();
    }

    const sessions = await M.ClassSession.find(query).limit(1000).lean();

    const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const weekdayPeriodMatrix = {};
    weekdays.forEach(d => {
      weekdayPeriodMatrix[d] = {};
      for (let p = 1; p <= 8; p++) {
        weekdayPeriodMatrix[d][`P${p}`] = { present: 0, total: 0, count: 0 };
      }
    });

    sessions.forEach(s => {
      if (!s.attendance || !s.attendance.savedAt) return;
      const dName = s.day || 'Monday';
      const pKey = `P${s.periodNumber || 1}`;
      if (weekdayPeriodMatrix[dName] && weekdayPeriodMatrix[dName][pKey]) {
        weekdayPeriodMatrix[dName][pKey].present += (s.attendance.present || 0);
        weekdayPeriodMatrix[dName][pKey].total += (s.attendance.total || 0);
        weekdayPeriodMatrix[dName][pKey].count++;
      }
    });

    const heatmapData = {};
    weekdays.forEach(d => {
      heatmapData[d] = {};
      for (let p = 1; p <= 8; p++) {
        const cell = weekdayPeriodMatrix[d][`P${p}`];
        heatmapData[d][`P${p}`] = cell.total > 0 ? Math.round((cell.present / cell.total) * 100) : null;
      }
    });

    res.json({
      ok: true,
      heatmap: heatmapData
    });
  } catch (err) {
    console.error('[Controller Heatmap Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/reports/subjects — Subject-level Performance and Defaulter Risk
router.get('/reports/subjects', validate(S['GET /reports/subjects']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const isPrincipal = ctx.role === 'principal';
    const deptCodes = req.scope.deptCodes || [];

    const query = {};
    if ((!isPrincipal || req.scope.deptFiltered) && deptCodes.length) {
      query.deptCode = { $in: deptCodes };
    } else if (req.query.deptCode) {
      query.deptCode = String(req.query.deptCode).toUpperCase();
    }

    const sessions = await M.ClassSession.find(query).limit(1000).lean();

    const subjMap = {};
    sessions.forEach(s => {
      const code = s.subjectId || s.subjectName || 'GEN';
      const name = s.subjectName || code;
      if (!subjMap[code]) {
        subjMap[code] = {
          code,
          name,
          deptCode: s.deptCode,
          classesConducted: 0,
          onTimeCount: 0,
          presentSum: 0,
          rosterSum: 0,
          teacherName: s.actualTeacher?.name || s.scheduledTeacher?.name || '—'
        };
      }
      if (s.attendance && s.attendance.savedAt) {
        subjMap[code].classesConducted++;
        if (s.attendance.onTime === true) subjMap[code].onTimeCount++;
        subjMap[code].presentSum += (s.attendance.present || 0);
        subjMap[code].rosterSum += (s.attendance.total || 0);
      }
    });

    const subjects = Object.values(subjMap).map(s => {
      const avgAttendance = s.rosterSum > 0 ? Math.round((s.presentSum / s.rosterSum) * 100) : 0;
      const onTimeRate = s.classesConducted > 0 ? Math.round((s.onTimeCount / s.classesConducted) * 100) : null;
      return {
        code: s.code,
        name: s.name,
        deptCode: s.deptCode,
        classesConducted: s.classesConducted,
        onTimeRate,
        teacherName: s.teacherName,
        avgAttendance
      };
    });

    subjects.sort((a, b) => b.classesConducted - a.classesConducted);

    res.json({ ok: true, count: subjects.length, subjects });
  } catch (err) {
    console.error('[Controller Subjects Report Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/reports/export/:kind — Export Reports to CSV
router.get('/reports/export/:kind', validate(S['GET /reports/export/:kind']), scopeMiddleware, controllerAuth, requireCan('export'), async (req, res) => {
  try {
    const kind = req.params.kind;
    const today = getTodayIST();
    const deptScopeFilter = (!req.scope.deptCodes.includes('ALL'))
      ? { deptCode: { $in: req.scope.deptCodes } }
      : {};

    if (kind === 'daily') {
      const sessions = await M.ClassSession.find({ date: today, ...deptScopeFilter }).limit(1000).lean();
      const headers = ['Period', 'Class', 'Subject', 'Teacher', 'Status', 'Start Class Tapped', 'Attendance Marked', 'On Time', 'Present', 'Total Roster'];
      const rows = [headers];
      sessions.forEach(s => {
        rows.push([
          `P${s.periodNumber || 1}`,
          s.className || '',
          s.subjectName || '',
          s.actualTeacher?.name || s.scheduledTeacher?.name || '',
          s.status || 'scheduled',
          s.startClass?.at ? 'Yes' : 'No',
          s.attendance?.savedAt ? 'Yes' : 'No',
          s.attendance?.onTime ? 'On Time' : (s.attendance?.savedAt ? 'Late' : 'Unmarked'),
          s.attendance?.present || 0,
          s.attendance?.total || 0
        ]);
      });
      await logAction(
        req.user.trackId || req.user._id,
        req.user.fullName || req.user.name || 'Controller',
        req.user.role || 'teacher',
        'Export Daily Report CSV',
        `Exported daily report CSV (scope: ${(req.scope?.deptCodes || []).join(',') || 'ALL'}, rows: ${sessions.length})`,
        'controller',
        'info',
        req.ip,
        req.user.sessionId,
        { module: 'controller', subType: 'export-daily', deptCodes: req.scope?.deptCodes || [], rowCount: sessions.length }
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="daily-attendance-report-${today}.csv"`);
      return res.send(rows.map(r => r.map(csvCell).join(',')).join('\n'));
    }

    if (kind === 'punctuality') {
      const sessions = await M.ClassSession.find(deptScopeFilter).limit(500).lean();
      const teacherStats = {};
      sessions.forEach(s => {
        const tTrackId = s.actualTeacher?.trackId || s.scheduledTeacher?.trackId;
        const tName = s.actualTeacher?.name || s.scheduledTeacher?.name;
        if (!tTrackId) return;
        if (!teacherStats[tTrackId]) {
          teacherStats[tTrackId] = { name: tName || 'Faculty', dept: s.deptCode || '', assigned: 0, conducted: 0, taps: 0, onTime: 0 };
        }
        teacherStats[tTrackId].assigned++;
        if (s.startClass?.at) teacherStats[tTrackId].taps++;
        if (s.attendance?.savedAt) {
          teacherStats[tTrackId].conducted++;
          if (s.attendance.onTime) teacherStats[tTrackId].onTime++;
        }
      });

      const headers = ['Faculty Name', 'Dept', 'Assigned Periods', 'Conducted', 'Start Tap Rate %', 'On Time Rate %'];
      const rows = [headers];
      Object.values(teacherStats).forEach(t => {
        const tapRate = t.assigned > 0 ? Math.round((t.taps / t.assigned) * 100) : 0;
        const onTimeRate = t.conducted > 0 ? Math.round((t.onTime / t.conducted) * 100) : 0;
        rows.push([t.name, t.dept, t.assigned, t.conducted, `${tapRate}%`, `${onTimeRate}%`]);
      });

      await logAction(
        req.user.trackId || req.user._id,
        req.user.fullName || req.user.name || 'Controller',
        req.user.role || 'teacher',
        'Export Punctuality Report CSV',
        `Exported punctuality report CSV (scope: ${(req.scope?.deptCodes || []).join(',') || 'ALL'}, rows: ${Object.keys(teacherStats).length})`,
        'controller',
        'info',
        req.ip,
        req.user.sessionId,
        { module: 'controller', subType: 'export-punctuality', deptCodes: req.scope?.deptCodes || [], rowCount: Object.keys(teacherStats).length }
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="faculty-punctuality-${today}.csv"`);
      return res.send(rows.map(r => r.map(csvCell).join(',')).join('\n'));
    }

    return res.status(400).json({ error: 'Unsupported export kind' });
  } catch (err) {
    console.error('[Controller Export Error]:', err);
    res.status(500).send('Failed to generate export');
  }
});

// GET /api/controller/calendar/dept-holidays — Coming department holidays the caller can see
router.get('/calendar/dept-holidays', validate(S['GET /calendar/dept-holidays']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res) => {
  const codes = req.scope.deptCodes.map(c => String(c).toUpperCase());
  const data = await M.DeptHoliday.find({
    date: { $gte: getTodayIST() },
    ...(codes.includes('ALL') ? {} : { deptCode: { $in: codes } })
  }).sort({ date: 1, deptCode: 1 }).limit(200).lean();
  res.json({ ok: true, message: 'Department holidays', data });
}));

// DELETE /api/controller/calendar/dept-holidays/:id — Remove a department holiday; its classes run again
router.delete('/calendar/dept-holidays/:id', validate(S['DELETE /calendar/dept-holidays/:id']), scopeMiddleware, controllerAuth, requireCan('declareHoliday'), asyncHandler(async (req, res) => {
  const codes = req.scope.deptCodes.map(c => String(c).toUpperCase());
  const row = await M.DeptHoliday.findById(req.params.id).lean();
  if (!row) return res.status(404).json({ error: 'Department holiday not found' });
  if (!codes.includes('ALL') && !codes.includes(row.deptCode)) {
    return res.status(403).json({ error: 'Access denied: Cannot change the holiday of another department' });
  }
  if (row.date < getTodayIST()) return res.status(400).json({ error: 'A past holiday cannot be removed' });

  await deptHolidays.remove(row._id);
  const collegeDay = await M.CalendarDay.findOne({ date: new Date(`${row.date}T00:00:00.000Z`) }).lean();
  const isCollegeOff = ((collegeDay && collegeDay.details) || []).some(d => ['holiday', 'leave', 'vacation'].includes(d.dayType));
  if (!isCollegeOff) {
    const classes = { date: row.date, deptCode: row.deptCode };
    await deptHolidays.clearFromSessions(classes);
    // A single class may still have its own day off for that date, so the sessions are worked out again
    if (await M.ClassSession.exists(classes)) await generateDailyClassSessions(row.date, { deptCodes: [row.deptCode] });
  }
  await logAction({
    req,
    action: 'REMOVE_DEPT_HOLIDAY',
    target: row.deptCode,
    details: `Removed ${row.dayType} of ${row.deptCode} on ${row.date}: ${row.comments}`,
    category: 'academic',
    severity: 'warning',
    module: 'controller'
  });
  broadcastSSE('calendar:holiday', { date: row.date, removed: true, scoped: 'department', deptCodes: [row.deptCode] });
  res.json({ ok: true, message: `Removed the ${row.deptCode} holiday on ${row.date}` });
}));

// POST /api/controller/calendar/holiday — Declare Holiday / Half-Day
router.post('/calendar/holiday', validate(S['POST /calendar/holiday']), scopeMiddleware, controllerAuth, requireCan('declareHoliday'), asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const { date, type, comments, deptCode } = req.body;

    if (!date) {
      return res.status(400).json({ error: 'Date is required to declare holiday' });
    }
    const todayIst = getTodayIST();
    if (String(date).trim() < todayIst) {
      return res.status(400).json({ error: 'Cannot declare a holiday or modify calendar for a past date' });
    }

    const dayType = ['holiday', 'half-day', 'leave'].includes(type) ? type : 'holiday';
    const isInstitutionAdmin = Boolean(req.scope?.asRole === 'principal' || req.scope?.deptCodes?.includes('ALL'));
    const requestedDept = deptCode ? String(deptCode).trim().toUpperCase() : '';

    if (!isInstitutionAdmin && requestedDept && !req.scope.deptCodes.map(c => String(c).toUpperCase()).includes(requestedDept)) {
      return res.status(403).json({ error: 'Access denied: Cannot declare holiday for another department' });
    }

    const targetDate = new Date(date + 'T00:00:00.000Z');
    const dayNames = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
    const dayStr = dayNames[targetDate.getUTCDay()];

    const CalendarModel = M.CalendarDay || M.AcademicCalendar;
    let calDay = null;
    let prevCalSnapshot = null;

    // One department (chosen by the Principal, or the HOD's own) is kept apart from the college calendar
    const isCollegeWide = isInstitutionAdmin && !requestedDept;
    const targetDepts = isCollegeWide ? ['ALL'] : (requestedDept ? [requestedDept] : req.scope.deptCodes);
    if (requestedDept && !(await M.Department.exists({ code: new RegExp(`^${requestedDept.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }))) {
      return res.status(404).json({ error: `Department ${requestedDept} was not found` });
    }

    if (isCollegeWide) {
      calDay = await CalendarModel.findOne({ date: targetDate });
      if (calDay) {
        prevCalSnapshot = typeof calDay.toObject === 'function' ? calDay.toObject() : { ...calDay };
        if (M.UndoLog && typeof M.UndoLog.create === 'function') {
          await M.UndoLog.create({
            collectionName: 'calendar',
            label: `Calendar Pre-Holiday Snapshot: ${date}`,
            snapshot: prevCalSnapshot,
            deletedBy: ctx.name || req.user?.username || 'admin',
            expiresAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000)
          }).catch(() => {});
        }
      }

      if (!calDay) {
        calDay = new CalendarModel({
          CalendarTrackId: `CAL-${date}`,
          date: targetDate,
          day: dayStr,
          details: [
            { year: 'I', dayType, comments: comments || `${dayType} declared by ${ctx.name}` },
            { year: 'II', dayType, comments: comments || `${dayType} declared by ${ctx.name}` },
            { year: 'III', dayType, comments: comments || `${dayType} declared by ${ctx.name}` },
            { year: 'IV', dayType, comments: comments || `${dayType} declared by ${ctx.name}` }
          ],
          createdBy: ctx.name
        });
      } else {
        calDay.details = ['I', 'II', 'III', 'IV'].map(yr => ({
          year: yr,
          dayType,
          comments: comments || `${dayType} declared by ${ctx.name}`
        }));
      }
      await calDay.save();
    }

    if (!isCollegeWide) {
      await deptHolidays.declare({
        date,
        deptCodes: targetDepts,
        dayType,
        comments: comments || `${dayType} declared by ${ctx.name}`,
        by: { trackId: ctx.trackId, name: ctx.name }
      });
    }

    // Classes already created for this date (strictly scoped for HODs; B6)
    await deptHolidays.applyToSessions({ date, ...(isCollegeWide ? {} : { deptCode: { $in: targetDepts } }) }, dayType);

    await logAction(
      ctx.trackId,
      ctx.name,
      ctx.role === 'principal' ? 'admin' : 'teacher',
      'Declared Academic Event',
      `${dayType.toUpperCase()} on ${date}${isCollegeWide ? '' : ` (Dept: ${targetDepts.join(',')})`}: ${comments || 'No comments'}`,
      'academic',
      'warning',
      req.ip,
      req.user.sessionId,
      {
        module: 'controller',
        subType: 'calendar-holiday',
        date,
        dayType,
        deptCode: targetDepts[0] || ctx.deptCode || '',
        before: prevCalSnapshot ? { details: prevCalSnapshot.details } : null
      }
    );

    broadcastSSE('calendar:holiday', {
      date,
      dayType,
      comments,
      by: ctx.name,
      scoped: isCollegeWide ? 'institution' : 'department',
      deptCodes: targetDepts
    });

    res.json({
      ok: true,
      message: `Successfully declared ${dayType} for ${date}${isCollegeWide ? '' : ` (${targetDepts.join(', ')})`}`,
      scoped: isCollegeWide ? 'institution' : 'department',
      calendarDay: calDay
    });
  } catch (err) {
    console.error('[Controller Holiday Declaration Error]:', err);
    return next(err);
  }
}));

// POST /api/controller/attendance/extend-lock — Extend Attendance Marking Lock Window
router.post('/attendance/extend-lock', validate(S['POST /attendance/extend-lock']), scopeMiddleware, controllerAuth, requireCan('extendLock'), asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const { date, minutes, reason } = req.body;
    const targetDate = date || getTodayIST();
    const extendMins = Number(minutes) || 60;

    const sessionFilter = { date: targetDate };
    if (ctx.role === 'hod') {
      sessionFilter.deptCode = ctx.deptCode;
    }

    await M.ClassSession.updateMany(
      sessionFilter,
      {
        $addToSet: { flags: 'lock_extended' },
        $push: {
          notes: {
            by: ctx.name,
            text: `Attendance lock extended by ${extendMins} mins: ${reason || 'Administrative Extension'}`,
            at: new Date()
          }
        }
      }
    );

    await logAction(
      ctx.trackId,
      ctx.name,
      ctx.role === 'principal' ? 'admin' : 'teacher',
      'Extended Attendance Lock',
      `Extended lock by ${extendMins}m on ${targetDate}. Reason: ${reason || 'Administrative'}`,
      'attendance',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'controller', subType: 'extend-lock', date: targetDate, extendMins }
    );

    broadcastSSE('attendance:lock-extended', { date: targetDate, extendMins, reason, by: ctx.name });

    res.json({
      ok: true,
      message: `Attendance lock extended by ${extendMins} minutes for ${targetDate}`
    });
  } catch (err) {
    console.error('[Controller Extend Lock Error]:', err);
    return next(err);
  }
}));

// GET /api/controller/audit — Executive Audit Log
router.get('/audit', validate(S['GET /audit']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const ctx = req.controllerContext;
    const isPrincipal = ctx.role === 'principal';
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 25));
    const skip = (page - 1) * limit;

    const filter = {};
    const scopedDeptCodes = Array.isArray(req.scope?.deptCodes) ? req.scope.deptCodes : [];
    const scopeClauses = ((!isPrincipal || req.scope?.deptFiltered) && !scopedDeptCodes.includes('ALL'))
      ? [
          { 'details.deptCode': { $in: scopedDeptCodes } },
          { 'opts.deptCode': { $in: scopedDeptCodes } },
          ...(ctx.trackId ? [{ trackId: ctx.trackId }] : [])
        ]
      : null;

    if (req.query.severity) {
      filter.severity = req.query.severity;
    }
    if (req.query.module) {
      filter.module = req.query.module;
    }
    if (req.query.actor) {
      const aStr = sanitizeToString(req.query.actor);
      if (aStr) {
        filter.userName = { $regex: aStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
      }
    }
    if (req.query.from || req.query.to) {
      filter.createdAt = {};
      if (req.query.from) filter.createdAt.$gte = new Date(`${req.query.from}T00:00:00+05:30`);
      if (req.query.to) filter.createdAt.$lte = new Date(`${req.query.to}T23:59:59.999+05:30`);
    }
    let searchClauses = null;
    if (req.query.search) {
      const s = sanitizeToString(req.query.search);
      if (s === undefined) {
        return res.status(400).json({ error: 'Search term must be a string' });
      }
      try {
        searchClauses = buildSearch(['action', 'userName', 'trackId'], s);
      } catch (searchErr) {
        return next(searchErr);
      }
    }

    if (scopeClauses && searchClauses) {
      filter.$and = [{ $or: scopeClauses }, { $or: searchClauses }];
    } else if (scopeClauses) {
      filter.$or = scopeClauses;
    } else if (searchClauses) {
      filter.$or = searchClauses;
    }

    const [total, rawLogs] = await Promise.all([
      M.Log.countDocuments(filter),
      M.Log.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
    ]);

    const logs = rawLogs.map(l => {
      let decrypted = {};
      if (l.encryptedPayload) {
        try {
          const dec = decryptLog(l.encryptedPayload);
          decrypted = typeof dec === 'object' ? dec : { text: dec };
        } catch (e) {
          decrypted = { raw: l.encryptedPayload };
        }
      }
      return {
        trackId: l.trackId,
        actor: l.userName || 'System',
        role: l.role || 'system',
        action: l.action,
        category: l.category || 'general',
        severity: l.severity || 'info',
        module: l.module || 'controller',
        ip: l.ip || '127.0.0.1',
        createdAt: l.createdAt,
        details: decrypted
      };
    });

    res.json({
      ok: true,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      logs
    });
  } catch (err) {
    console.error('[Controller Audit Error]:', err);
    return next(err);
  }
}));

// ─── LIVE CAMPUS PULSE WIDGET (FREE ROOMS, FREE FACULTY, UNMARKED CLASSES NOW) ──
router.get('/campus-pulse', validate(S['GET /campus-pulse']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res, next) => {
  try {
    const { nowParts } = require('../utils/institutionTime');
    const parts = await nowParts();
    const dateStr = parts.dateStr;
    const weekday = parts.day;
    const hhmm = parts.hhmm;

    // Determine active period from TimingSet or default 8-period college schedule
    const timingSet = await M.TimingSet.findOne({ isDefault: true }).lean().catch(() => null);
    let currentPeriod = Number(req.query.period) || 0;
    if (!currentPeriod && timingSet && Array.isArray(timingSet.periods)) {
      const hit = timingSet.periods.find(p => p.startTime && p.endTime && hhmm >= p.startTime && hhmm <= p.endTime);
      if (hit) currentPeriod = Number(hit.periodNumber || hit.period || hit.index) || 0;
    }
    if (!currentPeriod) {
      const defaultSlots = [
        [1, '08:30', '09:30'], [2, '09:30', '10:30'], [3, '10:45', '11:45'], [4, '11:45', '12:45'],
        [5, '13:30', '14:25'], [6, '14:25', '15:20'], [7, '15:20', '16:15'], [8, '16:15', '17:10']
      ];
      const found = defaultSlots.find(s => hhmm >= s[1] && hhmm <= s[2]);
      currentPeriod = found ? found[0] : 0;
    }
    const periodStatus = currentPeriod > 0 ? 'in_session' : 'off_hours';

    const deptFilter = {};
    const ctx = req.controllerContext;
    const isPrincipal = ctx && ctx.role === 'principal';
    const effDept = req.query.deptId || (!isPrincipal && ctx && ctx.deptId ? String(ctx.deptId) : (!hasInstitutionReach(req.user) && req.user.deptId ? String(req.user.deptId) : ''));
    if (effDept && mongoose.isValidObjectId(effDept)) deptFilter.deptId = effDept;

    const [rooms, teachers, classes, timetables, sessionsToday] = await Promise.all([
      M.Room.find({ status: { $ne: 'Inactive' } }).select('_id hallNo name type capacity deptId').lean(),
      M.Teacher.find({ status: { $ne: 'archived' }, ...deptFilter }).select('_id trackId name fullName deptCode designation isHod').lean(),
      M.Class.find({ status: { $ne: 'archived' }, ...deptFilter }).select('_id name section deptId deptCode').lean(),
      M.SectionTimetable.find({}).lean(),
      M.ClassSession.find({ date: dateStr, periodNumber: currentPeriod }).select('classId status isMarked').lean().catch(() => [])
    ]);

    const classIdsSet = new Set(classes.map(c => String(c._id)));
    const busyRooms = new Set();
    const busyTeachers = new Set();
    const scheduledNow = [];

    for (const tt of (timetables || [])) {
      const slotsObj = tt.slots instanceof Map ? Object.fromEntries(tt.slots) : (tt.slots || {});
      const dayVal = slotsObj[weekday] || slotsObj[weekday.toLowerCase()] || slotsObj[weekday.slice(0, 3)];
      let entry = null;
      if (Array.isArray(dayVal)) {
        entry = dayVal.find(e => e && Number(e.period || e.periodNumber) === currentPeriod) || dayVal[currentPeriod - 1];
      } else if (dayVal && typeof dayVal === 'object') {
        entry = dayVal[String(currentPeriod)] || dayVal['P' + currentPeriod] || null;
      } else {
        entry = slotsObj[`${weekday}-${currentPeriod}`] || slotsObj[`${weekday}_P${currentPeriod}`] || null;
      }
      if (!entry || (!entry.subject && !entry.subjectName && !entry.teacher && !entry.teacherName)) continue;

      const hallKey = String(entry.hall || entry.hallNo || entry.room || '').trim().toLowerCase();
      if (hallKey) busyRooms.add(hallKey);
      if (entry.teacherId) busyTeachers.add(String(entry.teacherId));
      if (entry.teacherTrackId) busyTeachers.add(String(entry.teacherTrackId).trim().toLowerCase());
      const tn = String(entry.teacher || entry.teacherName || '').trim().toLowerCase();
      if (tn) busyTeachers.add('nm:' + tn);

      if (!effDept || classIdsSet.has(String(tt.classId))) {
        scheduledNow.push({
          classId: String(tt.classId || ''),
          className: tt.className || 'Class',
          subject: entry.subject || entry.subjectName || 'Class',
          teacher: entry.teacher || entry.teacherName || 'TBA',
          hallNo: entry.hall || entry.hallNo || entry.room || ''
        });
      }
    }

    const markedClasses = new Set();
    (sessionsToday || []).forEach(s => {
      if (s.classId && (s.isMarked || ['completed', 'closed', 'marked'].includes(String(s.status || '').toLowerCase()))) {
        markedClasses.add(String(s.classId));
      }
    });

    const freeRooms = (rooms || [])
      .filter(r => !busyRooms.has(String(r.hallNo || '').trim().toLowerCase()))
      .map(r => ({ hallNo: r.hallNo, name: r.name || r.hallNo, type: r.type || 'Classroom', capacity: r.capacity || 0 }))
      .slice(0, 30);

    const freeTeachers = (teachers || [])
      .filter(t => {
        if (t.isHod) return false;
        const idS = String(t._id);
        const trS = String(t.trackId || '').trim().toLowerCase();
        const nmS = 'nm:' + String(t.fullName || t.name || '').trim().toLowerCase();
        return !busyTeachers.has(idS) && (!trS || !busyTeachers.has(trS)) && !busyTeachers.has(nmS);
      })
      .map(t => ({ trackId: t.trackId, name: t.fullName || t.name, deptCode: t.deptCode || '', designation: t.designation || '' }))
      .slice(0, 30);

    const unmarkedClasses = scheduledNow
      .filter(sc => !markedClasses.has(sc.classId))
      .slice(0, 30);

    return res.json({
      ok: true,
      date: dateStr,
      weekday,
      hhmm,
      currentPeriod: currentPeriod || null,
      periodStatus,
      freeRoomsCount: freeRooms.length,
      freeRooms,
      freeTeachersCount: freeTeachers.length,
      freeTeachers,
      unmarkedCount: unmarkedClasses.length,
      unmarkedClasses
    });
  } catch (err) {
    console.error('[Campus Pulse Error]:', err);
    return next(err);
  }
}));

// ─── SHARED HELPERS FOR ATTENDANCE ADJUSTMENTS (NON-DESTRUCTIVE) ───
function assertCanAdjustAttendance(req, res) {
  if (req.scope?.isActingHod) {
    res.status(403).json({ error: 'Only the department’s own HOD or the Principal can adjust attendance percentages.' });
    return false;
  }
  const role = req.controllerContext?.role;
  const allowed = role === 'hod' || (role === 'principal' && !isSudoAdmin(req.user) && req.user.role !== 'sudo');
  if (!allowed) {
    res.status(403).json({ error: 'Only an HOD or the Principal can adjust attendance percentages.' });
    return false;
  }
  return true;
}

async function resolveScopedStudentsOrDeny(req, res, studentTrackIds, selectFields) {
  const students = await M.Student.find({ trackId: { $in: studentTrackIds } })
    .select(selectFields || '_id trackId registerNo fullName classId deptId deptCode department deptName class section sem semester academicYear')
    .lean();
  if (!students.length) {
    res.status(404).json({ error: 'No matching students found.' });
    return null;
  }
  const scopeSets = await getScopedDeptSets(req);
  const classIds = Array.from(new Set(students.map(s => s.classId).filter(Boolean).map(String)));
  const clsList = classIds.length ? await M.Class.find({ _id: { $in: classIds } }).lean() : [];
  const clsMap = new Map(clsList.map(c => [String(c._id), c]));
  if (scopeSets) {
    const outOfScope = students.find(st => !isEntityInDeptScope(st, st.classId ? clsMap.get(String(st.classId)) : null, scopeSets));
    if (outOfScope) {
      res.status(403).json({ error: 'Access denied: One or more selected students belong to another department.' });
      return null;
    }
  }
  return { students, clsMap };
}

// POST /api/controller/defaulters/adjust — Non-destructive AttendanceAdjustment (reset to target % or +/- delta %)
router.post('/defaulters/adjust', controllerNoticeLimiter, validate(S['POST /defaulters/adjust']), scopeMiddleware, controllerAuth, requireCan('adjustAttendance'), asyncHandler(async (req, res) => {
  if (!assertCanAdjustAttendance(req, res)) return;
  const { studentTrackIds, mode, targetPct, deltaPct, reason, termId } = req.body;
  const scoped = await resolveScopedStudentsOrDeny(req, res, studentTrackIds);
  if (!scoped) return;
  const { students, clsMap } = scoped;

  // The running semester, or the one asked for while it can still be corrected
  const termOfClass = new Map();
  for (const st of students) {
    const key = String(st.classId || '');
    if (!termOfClass.has(key)) termOfClass.set(key, await correctionTerm(st, { termId }));
  }
  const asked = termId ? await M.Term.findOne({ trackId: termId }).lean() : null;
  const attMap = await attendanceByTrackId(students, asked && asked.status !== 'active' ? await standingsInTerm(students, asked) : null);

  const actorName = req.user.fullName || req.user.name || 'HOD';
  const toCreate = [];
  const results = [];
  let skippedCount = 0;

  for (const st of students) {
    const { totalHeld, rawPct, pct: currentPct } = attMap.get(st.trackId);
    if (!totalHeld) {
      skippedCount++;
      results.push({ studentTrackId: st.trackId, skipped: true, why: 'No classes held' });
      continue;
    }

    const desiredPct = mode === 'target'
      ? Math.min(100, Math.max(0, Number(targetPct)))
      : Math.min(100, Math.max(0, currentPct + Number(deltaPct)));
    const neededDelta = Math.round((desiredPct - currentPct) * 10) / 10;

    if (Math.abs(neededDelta) < 0.05) {
      skippedCount++;
      results.push({ studentTrackId: st.trackId, skipped: true, why: 'Already at target', currentPct });
      continue;
    }

    const cls = st.classId ? clsMap.get(String(st.classId)) : null;
    const { semester, termId: savedTerm } = termOfClass.get(String(st.classId || ''));
    const academicYear = String(cls?.batch || st.academicYear || '').trim();

    toCreate.push({
      studentId: st._id,
      studentTrackId: st.trackId,
      semester,
      termId: savedTerm,
      academicYear,
      deltaPct: neededDelta,
      kind: 'ADMIN_MANUAL',
      reason,
      appliedBy: actorName,
      appliedAt: new Date()
    });
    results.push({
      studentTrackId: st.trackId,
      rawPct,
      previousPct: currentPct,
      deltaPct: neededDelta,
      newPct: Math.round(Math.min(100, Math.max(0, currentPct + neededDelta)) * 10) / 10
    });
  }

  if (toCreate.length) {
    await M.AttendanceAdjustment.insertMany(toCreate, { ordered: true });
  }

  const label = mode === 'target' ? `reset to ${targetPct}%` : `adjusted by ${deltaPct > 0 ? '+' : ''}${deltaPct}%`;
  await logAction(
    req.user.trackId || req.user._id,
    actorName,
    req.controllerContext?.role || req.user.role || 'hod',
    'Attendance Shortage Adjusted',
    `Bulk attendance ${label} for ${toCreate.length} student(s)${skippedCount ? ` (${skippedCount} skipped)` : ''}. Reason: ${reason}`,
    'attendance',
    'warning',
    req.ip,
    req.user.sessionId,
    { module: 'controller', mode, targetPct: mode === 'target' ? Number(targetPct) : null, deltaPct: mode === 'delta' ? Number(deltaPct) : null, updatedCount: toCreate.length, skippedCount, studentTrackIds: toCreate.map(d => d.studentTrackId) }
  );

  return res.json({
    ok: true,
    message: toCreate.length
      ? `Attendance ${label} for ${toCreate.length} student(s)${skippedCount ? ` (${skippedCount} already met or skipped)` : ''}.`
      : 'No adjustments needed — selected students already match that percentage or have no classes held.',
    data: { updatedCount: toCreate.length, skippedCount, results }
  });
}));

// POST /api/controller/defaulters/revert-adjustments — Remove manual ADMIN_MANUAL adjustments for selected students
router.post('/defaulters/revert-adjustments', controllerNoticeLimiter, validate(S['POST /defaulters/revert-adjustments']), scopeMiddleware, controllerAuth, requireCan('adjustAttendance'), asyncHandler(async (req, res) => {
  if (!assertCanAdjustAttendance(req, res)) return;
  const { studentTrackIds, reason } = req.body;
  const scoped = await resolveScopedStudentsOrDeny(req, res, studentTrackIds, '_id trackId classId deptId deptCode department deptName');
  if (!scoped) return;
  const allowedTrackIds = scoped.students.map(s => s.trackId).filter(Boolean);

  const actorName = req.user.fullName || req.user.name || 'HOD';
  const { year } = await countedDays() || {};
  const terms = await runningTerms(scoped.students);
  const found = await M.AttendanceAdjustment.find({ studentTrackId: { $in: allowedTrackIds }, kind: 'ADMIN_MANUAL' }).select('_id studentId studentTrackId deltaPct termId appliedAt').lean();
  // The list shows the corrections of the running semester, or of this year without terms; the earlier ones stay
  const since = year ? new Date(`${year.start}T00:00:00+05:30`) : null;
  const existing = found.filter(a => (terms.has(String(a.studentId)) ? a.termId === terms.get(String(a.studentId)).trackId : !since || a.appliedAt >= since));

  if (!existing.length) {
    return res.json({
      ok: true,
      message: 'No manual attendance adjustments found for the selected student(s).',
      data: { revertedCount: 0, studentsAffected: 0 }
    });
  }

  const affectedSet = new Set(existing.map(e => e.studentTrackId));
  await M.AttendanceAdjustment.deleteMany({ _id: { $in: existing.map(e => e._id) }, kind: 'ADMIN_MANUAL' });

  await logAction(
    req.user.trackId || req.user._id,
    actorName,
    req.controllerContext?.role || req.user.role || 'hod',
    'Manual Attendance Adjustments Reverted',
    `Reverted ${existing.length} manual attendance adjustment(s) across ${affectedSet.size} student(s). Reason: ${reason}`,
    'attendance',
    'warning',
    req.ip,
    req.user.sessionId,
    { module: 'controller', revertedCount: existing.length, studentsAffected: affectedSet.size, studentTrackIds: Array.from(affectedSet) }
  );

  return res.json({
    ok: true,
    message: `Reverted ${existing.length} manual adjustment(s) for ${affectedSet.size} student(s).`,
    data: { revertedCount: existing.length, studentsAffected: affectedSet.size }
  });
}));

// POST /api/controller/defaulters/notify-advisors — Notify each class advisor about their selected shortage students
router.post('/defaulters/notify-advisors', controllerNoticeLimiter, validate(S['POST /defaulters/notify-advisors']), scopeMiddleware, controllerAuth, requireCan('warnStudents'), asyncHandler(async (req, res) => {
  const { studentTrackIds, customNote = '' } = req.body;
  const scoped = await resolveScopedStudentsOrDeny(req, res, studentTrackIds);
  if (!scoped) return;
  const { students, clsMap } = scoped;

  const attMap = await attendanceByTrackId(students);

  const byAdvisor = new Map();
  let missingAdvisorCount = 0;
  for (const st of students) {
    const cls = st.classId ? clsMap.get(String(st.classId)) : null;
    const advTrackId = cls?.advisorTeacherTrackId || '';
    if (!advTrackId) {
      missingAdvisorCount++;
      continue;
    }
    if (!byAdvisor.has(advTrackId)) byAdvisor.set(advTrackId, []);
    byAdvisor.get(advTrackId).push({
      name: st.fullName || 'Student',
      regNo: st.registerNo || '—',
      className: st.class || cls?.name || '—',
      pct: attMap.get(st.trackId).pct ?? 0
    });
  }

  const actorName = req.user.fullName || req.user.name || 'HOD';
  const roleLabel = req.controllerContext?.role === 'principal' ? 'Principal' : 'HOD';
  let advisorsNotified = 0;
  let studentsCovered = 0;

  for (const [advTrackId, list] of byAdvisor.entries()) {
    const advTeacher = await M.Teacher.findOne({ trackId: advTrackId }).select('_id trackId fullName').lean();
    if (!advTeacher) {
      missingAdvisorCount += list.length;
      continue;
    }
    const summaryLines = list.slice(0, 12).map(x => `${x.name} (${x.regNo}) – ${x.pct}%`).join(', ');
    const moreText = list.length > 12 ? ` and ${list.length - 12} more` : '';
    const msg = `${roleLabel} Action Required: ${list.length} student(s) in your advised class need attendance follow-up: ${summaryLines}${moreText}.` +
      (customNote ? ` Note: ${customNote}` : '');

    await sendNotice('att.alert', {
      type: 'attendance-alert',
      from: `${actorName} (${roleLabel})`,
      fromRole: req.controllerContext?.role === 'principal' ? 'admin' : 'teacher',
      message: msg,
      priority: 'High',
      toTeacherId: advTeacher._id,
      toTeacherTrackId: advTeacher.trackId,
      toTeacherName: advTeacher.fullName,
      time: new Date()
    }, { reason: 'class_advisor' }).catch(err => console.warn('[notify] failed', 'attendance-alert', err.name));

    advisorsNotified++;
    studentsCovered += list.length;
  }

  await logAction(
    req.user.trackId || req.user._id,
    actorName,
    req.controllerContext?.role || req.user.role || 'hod',
    'Class Advisors Notified (Shortage)',
    `Notified ${advisorsNotified} class advisor(s) regarding ${studentsCovered} selected shortage student(s)`,
    'attendance',
    'info',
    req.ip,
    req.user.sessionId,
    { module: 'controller', advisorsNotified, studentsCovered, missingAdvisorCount }
  );

  return res.json({
    ok: true,
    message: advisorsNotified
      ? `Notified ${advisorsNotified} class advisor(s) covering ${studentsCovered} student(s).`
      : 'No assigned class advisors found for the selected students.',
    data: { advisorsNotified, studentsCovered, missingAdvisorCount }
  });
}));

// ─── ONE-CLICK DEFAULTER WARNING BATCH (HOD / CLASS ADVISOR IN CONTROLLER) ───
router.post('/defaulters/warn-batch', controllerNoticeLimiter, validate(S['POST /defaulters/warn-batch']), scopeMiddleware, controllerAuth, requireCan('warnStudents'), asyncHandler(async (req, res, next) => {
  try {
    const { studentTrackIds, threshold, customNote = '', sendEmail = true } = req.body;
    const actorName = req.user.fullName || req.user.name || 'HOD / Advisor';

    const query = { trackId: { $in: studentTrackIds } };
    const ctx = req.controllerContext;
    const isPrincipal = ctx && ctx.role === 'principal';
    if (!isPrincipal) {
      const scopedDeptIds = Array.from(new Set([ctx && ctx.deptId, ...((req.scope?.deptIds || []))].filter(Boolean)));
      if (scopedDeptIds.length > 1) {
        query.deptId = { $in: scopedDeptIds };
      } else if (scopedDeptIds.length === 1) {
        query.deptId = scopedDeptIds[0];
      } else if (!hasInstitutionReach(req.user) && req.user.deptId) {
        query.deptId = req.user.deptId;
      }
    }

    const students = await M.Student.find(query).select('_id trackId registerNo fullName email deptId deptName className section').lean();
    if (!students.length) {
      return res.status(404).json({ error: 'No eligible defaulter students found within your scope.' });
    }

    const attMap = await attendanceByTrackId(students);

    const mailer = require('../utils/mailer');
    let sentCount = 0;
    let emailCount = 0;

    for (const s of students) {
      const { totalHeld: held, totalAtt: attended, pct, minimum, adjustmentPct: correction } = attMap.get(s.trackId);
      if (!held) continue; // nothing was marked, so there is nothing to warn about
      const minReq = Number(threshold) || minimum;
      const { need } = marginOf({ held, present: attended, correction, minimum: minReq, below: pct < minReq });

      const msg = `Attendance Warning: Your current attendance is ${pct}% (${attended}/${held}${correction ? `, with a correction of ${correction > 0 ? '+' : ''}${correction}%` : ''}), below the ${minReq}% requirement.` +
        (need > 0 ? ` You must attend the next ${need} consecutive class${need === 1 ? '' : 'es'} to recover eligibility.` : '') +
        (customNote ? ` Note from ${actorName}: ${customNote}` : '');

      const told = await sendNotice('att.low', {
        type: 'attendance-warning',
        from: actorName,
        fromRole: req.user.role || 'hod',
        toStudentTrackId: s.trackId,
        message: msg,
        priority: 'High',
        time: new Date()
      }, { reason: 'low_attendance', email: false }); // the warning email below is this module's own
      if (told.recipients) sentCount++;

      if (sendEmail && s.email && typeof mailer.sendGenericMail === 'function') {
        try {
          const mailRes = await mailer.sendGenericMail({
            to: s.email,
            ...require('../services/mail/formats').attendanceWarning({ name: s.fullName, percent: pct, attended, held, needed: minReq, classes: need, note: customNote, from: actorName }),
            eventKey: 'notifyOnAbsence'
          });
          if (mailRes && mailRes.sent && !mailRes.disabled && !mailRes.simulated) {
            emailCount++;
          }
        } catch (_) {}
      }
    }

    await logAction(
      req.user.trackId || req.user._id,
      actorName,
      req.user.role || 'hod',
      'Defaulter Warning Batch Sent',
      `Dispatched attendance shortage warnings to ${sentCount} student(s) (${emailCount} emailed)${threshold ? ` at <${threshold}% threshold` : ''}`,
      'attendance',
      'warning',
      req.ip,
      req.user.sessionId,
      { module: 'controller', sentCount, emailCount, threshold: threshold || null }
    );

    return res.json({
      ok: true,
      message: `Sent attendance warnings to ${sentCount} student(s)${emailCount ? ` (${emailCount} emailed)` : ''}.`,
      sentCount,
      emailCount
    });
  } catch (err) {
    console.error('[Defaulter Warn Batch Error]:', err);
    return next(err);
  }
}));


// GET /api/controller/free-rooms — Ranked available classrooms/halls for instant room recovery
router.get('/free-rooms', validate(S['GET /free-rooms']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res) => {
  const dateStr = sanitizeToString(req.query.date) || getTodayIST();
  const periodNumber = Number(req.query.period) || 1;
  const span = Math.max(1, Math.min(4, Number(req.query.span) || 1));
  const minCapacity = Number(req.query.minCapacity) || 0;
  const roomType = String(sanitizeToString(req.query.roomType) || '').toLowerCase();
  const excludeRoom = String(sanitizeToString(req.query.excludeRoom) || '').toLowerCase();

  const [allRooms, daySessions] = await Promise.all([
    M.Room ? M.Room.find({}).select('hallNo name capacity type buildingName floor status').lean() : [],
    M.ClassSession.find({ date: dateStr, status: { $ne: 'cancelled' } }).select('room periodNumber span').lean()
  ]);

  const busyRooms = new Set();
  for (const sess of daySessions) {
    if (!sess.room) continue;
    const sP = Number(sess.periodNumber);
    const sSpan = Math.max(1, Number(sess.span || 1));
    const overlaps = (sP < periodNumber + span) && (periodNumber < sP + sSpan);
    if (overlaps) busyRooms.add(String(sess.room).trim().toLowerCase());
  }

  const blockedStatuses = new Set([
    'maintenance', 'closed', 'unavailable', 'blocked',
    'under maintenance', 'temporarily unavailable', 'inactive', 'reserved'
  ]);
  const candidates = [];

  for (const r of allRooms || []) {
    const label = String(r.hallNo || r.name || '').trim();
    if (!label) continue;
    const key = label.toLowerCase();
    if (excludeRoom && key === excludeRoom) continue;
    if (busyRooms.has(key)) continue;
    const st = String(r.status || 'Available').trim().toLowerCase();
    if (blockedStatuses.has(st)) continue;

    const cap = Number(r.capacity) || 0;
    const typeStr = String(r.type || 'Classroom').trim();
    const typeMatch = roomType ? typeStr.toLowerCase().includes(roomType) : false;
    const capOk = !minCapacity || cap >= minCapacity;

    let score = 100;
    if (typeMatch) score += 30;
    if (capOk) score += 20;
    else score -= 25;
    if (cap > 0 && minCapacity > 0 && cap >= minCapacity) {
      score -= Math.min(15, Math.floor((cap - minCapacity) / 20)); // Prefer closest fit
    }

    candidates.push({
      room: label,
      type: typeStr,
      capacity: cap,
      building: r.buildingName || '',
      floor: r.floor != null ? String(r.floor) : '',
      status: r.status || 'Available',
      capOk,
      typeMatch,
      score
    });
  }

  candidates.sort((a, b) => (b.score - a.score) || a.room.localeCompare(b.room));

  return res.json({
    ok: true,
    date: dateStr,
    periodNumber,
    count: candidates.length,
    rooms: candidates.slice(0, 40)
  });
}));

// GET /api/controller/exam-eligibility — Exam cutoff bands + pending OD/Medical retro claim rescue simulation
router.get('/exam-eligibility', validate(S['GET /exam-eligibility']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res) => {
  const classId = sanitizeToString(req.query.classId) || null;
  const bandFilter = sanitizeToString(req.query.band) || 'all';
  const search = String(sanitizeToString(req.query.search) || '').toLowerCase();

  const policySnap = await getControllerAttendancePolicy();
  const asked = Number(req.query.cutoff) || null;
  const generalCutoff = asked || policySnap.minThreshold;
  const condonationMin = req.query.condonationMin != null && req.query.condonationMin !== ''
    ? Number(req.query.condonationMin)
    : (policySnap.condonationMin || 65);

  const studentQuery = {};
  if (classId) studentQuery.classId = classId;
  const isAll = !req.scope?.deptFiltered && Boolean(req.scope?.isPrincipalUser || req.scope?.asRole === 'principal' || (Array.isArray(req.scope?.deptCodes) && req.scope.deptCodes.includes('ALL')));
  if (!isAll) {
    const depts = await M.Department.find({ code: { $in: req.scope.deptCodes } }).select('_id').lean();
    studentQuery.deptId = { $in: depts.map(d => d._id) };
  }

  const students = await M.Student.find(studentQuery)
    .select('trackId fullName registerNo classId deptId department deptName class section')
    .lean();

  const trackIds = students.map(s => s.trackId).filter(Boolean);
  const [attMap, pendingClaims] = await Promise.all([
    attendanceByTrackId(students),
    M.OdRetroClaim
      ? M.OdRetroClaim.find({
          status: 'pending',
          'students.studentTrackId': { $in: trackIds }
        }).select('claimId claimType title dates periodNumbers students').lean()
      : []
  ]);

  const retroMap = {};
  for (const cl of pendingClaims || []) {
    const numDays = Math.max(1, Array.isArray(cl.dates) && cl.dates.length ? cl.dates.length : 1);
    const periodsPerDay = Array.isArray(cl.periodNumbers) && cl.periodNumbers.length ? cl.periodNumbers.length : 6;
    const estPeriods = numDays * periodsPerDay;
    for (const st of cl.students || []) {
      const tid = st.studentTrackId;
      if (!tid) continue;
      if (!retroMap[tid]) retroMap[tid] = { count: 0, estPeriods: 0, claimIds: [] };
      retroMap[tid].count += 1;
      retroMap[tid].estPeriods += estPeriods;
      if (cl.claimId) retroMap[tid].claimIds.push(cl.claimId);
    }
  }

  let eligibleCount = 0;
  let condonationCount = 0;
  let detainedCount = 0;
  let retroRescueCount = 0;
  const rows = [];

  for (const s of students) {
    const att = attMap.get(s.trackId);
    if (!att || att.totalHeld === 0) continue;
    const cutoff = asked || att.minimum; // the regulation may have its own

    let band = 'eligible';
    if (att.pct < condonationMin) {
      band = 'detained';
      detainedCount++;
    } else if (att.pct < cutoff) {
      band = 'condonation';
      condonationCount++;
    } else {
      eligibleCount++;
    }

    const math = att.pct < cutoff
      ? calculateClassesNeeded({ currentPresent: att.totalAtt, currentTotal: att.totalHeld, targetPct: cutoff, correction: att.adjustmentPct })
      : { classesNeeded: 0, canReach: true, message: 'Eligible' };

    const retro = retroMap[s.trackId] || { count: 0, estPeriods: 0, claimIds: [] };
    const projectedAtt = Math.min(att.totalHeld, att.totalAtt + retro.estPeriods);
    const projectedPct = judge({ held: att.totalHeld, present: projectedAtt, correction: att.adjustmentPct, minimum: cutoff }).pct;
    const retroClearsThreshold = att.pct < cutoff && retro.count > 0 && projectedPct >= cutoff;
    if (retroClearsThreshold) retroRescueCount++;

    rows.push({
      studentTrackId: s.trackId,
      name: s.fullName || '—',
      regNo: s.registerNo || '—',
      className: s.class || '—',
      classId: s.classId || '',
      section: s.section || '',
      deptName: s.department || s.deptName || '—',
      classesHeld: att.totalHeld,
      classesAttended: att.totalAtt,
      rawPct: att.rawPct,
      adjustmentPct: att.adjustmentPct,
      manualAdjustmentCount: att.manualAdjustmentCount,
      pct: att.pct,
      band,
      classesNeeded: math.classesNeeded || 0,
      canReach: math.canReach !== false,
      pendingRetroCount: retro.count,
      pendingRetroPeriods: retro.estPeriods,
      pendingClaimIds: retro.claimIds.slice(0, 3),
      projectedPct,
      retroClearsThreshold
    });
  }

  let filtered = rows;
  if (bandFilter === 'rescue') {
    filtered = filtered.filter(r => r.retroClearsThreshold);
  } else if (bandFilter && bandFilter !== 'all') {
    filtered = filtered.filter(r => r.band === bandFilter);
  }
  if (search) {
    filtered = filtered.filter(r =>
      r.name.toLowerCase().includes(search) ||
      r.regNo.toLowerCase().includes(search) ||
      r.className.toLowerCase().includes(search)
    );
  }

  filtered.sort((a, b) => a.pct - b.pct);

  return res.json({
    ok: true,
    cutoff: generalCutoff,
    condonationMin,
    summary: {
      totalStudents: rows.length,
      eligibleCount,
      condonationCount,
      detainedCount,
      retroRescueCount
    },
    count: filtered.length,
    students: filtered.slice(0, 500)
  });
}));

// GET /api/controller/timetable-overview — Read-only Timetable Commit Gate & MxM Conflict Radar overview
router.get('/timetable-overview', validate(S['GET /timetable-overview']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res) => {
  const now = new Date();
  const safeQuery = async (fn, fallback) => {
    try { return await fn(); } catch (_) { return fallback; }
  };

  // A commit belongs to every department listed in its approvals.
  const ttDeptId = req.controllerContext.role === 'principal'
    ? (sanitizeToString(req.query.deptId) || null)
    : req.controllerContext.deptId;
  const commitDept = ttDeptId && ttDeptId !== 'all' ? { 'approvals.deptId': ttDeptId } : {};

  const pendingCommitQuery = controllerDesk.pendingCommits({ deptIds: ttDeptId && ttDeptId !== 'all' ? [ttDeptId] : null, me: req.user?._id });

  const [pendingCommits, upcomingCommits, activeWorkspaces, hallClashCount] = await Promise.all([
    M.TimetableCommit
      ? safeQuery(() => M.TimetableCommit.find(pendingCommitQuery).sort({ createdAt: -1 }).limit(10).select('trackId type workspaceName classNames message author goLiveAt effectiveDateKey createdAt').lean(), [])
      : [],
    M.TimetableCommit
      ? safeQuery(() => M.TimetableCommit.find({
          ...commitDept,
          status: { $nin: ['withdrawn', 'rejected'] },
          $or: [
            { goLiveAt: { $gt: now } },
            { 'viewRun.status': 'scheduled' }
          ]
        }).sort({ goLiveAt: 1 }).limit(5).select('trackId workspaceName classNames message goLiveAt effectiveDateKey viewRun.status').lean(), [])
      : [],
    M.TimetableWorkspace
      ? safeQuery(() => M.TimetableWorkspace.countDocuments({
          status: 'open'
        }), 0)
      : 0,
    M.HallShift
      ? safeQuery(() => M.HallShift.countDocuments({
          status: 'pending'
        }), 0)
      : 0
  ]);

  const nextGoLive = upcomingCommits.find(c => c.goLiveAt) || null;
  let nextGoLiveHours = null;
  if (nextGoLive && nextGoLive.goLiveAt) {
    nextGoLiveHours = Math.max(0, Math.round(((new Date(nextGoLive.goLiveAt).getTime() - now.getTime()) / 3600000) * 10) / 10);
  }

  const combined = [];
  const seen = new Set();
  for (const c of [...pendingCommits, ...upcomingCommits]) {
    if (!c.trackId || seen.has(c.trackId)) continue;
    seen.add(c.trackId);
    combined.push({
      trackId: c.trackId,
      workspaceName: c.workspaceName || '',
      message: c.message || 'Timetable update',
      classCount: Array.isArray(c.classNames) ? c.classNames.length : 0,
      classPreview: Array.isArray(c.classNames) ? c.classNames.slice(0, 3).join(', ') : '',
      authorName: c.author?.name || '',
      goLiveAt: c.goLiveAt || null,
      effectiveDateKey: c.effectiveDateKey || '',
      isPendingApproval: !c.committedAt && !(c.approver && c.approver.at)
    });
  }

  return res.json({
    ok: true,
    pendingCommitCount: pendingCommits.length,
    upcomingGoLiveCount: upcomingCommits.length,
    activeWorkspaceCount: activeWorkspaces,
    hallClashCount,
    nextGoLiveAt: nextGoLive ? nextGoLive.goLiveAt : null,
    nextGoLiveHours,
    commits: combined.slice(0, 5)
  });
}));


// GET /api/controller/delegation-overview — Active ActingRoles, Responsibilities & pending AccessRequests
router.get('/delegation-overview', validate(S['GET /delegation-overview']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res) => {
  const isAll = !req.scope?.deptFiltered && Boolean(req.scope?.isPrincipalUser || req.scope?.asRole === 'principal' || (Array.isArray(req.scope?.deptCodes) && req.scope.deptCodes.includes('ALL')));
  const todayStr = getTodayIST();
  const in48hDate = new Date(Date.now() + 48 * 3600 * 1000);
  const in48hStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(in48hDate);

  const safeQ = async (fn, fb) => { try { return await fn(); } catch (_) { return fb; } };

  let scopedDeptIds = [];
  if (!isAll) {
    const depts = await safeQ(() => M.Department.find({ code: { $in: req.scope.deptCodes } }).select('_id').lean(), []);
    scopedDeptIds = depts.map(d => d._id);
  }

  const actingFilter = { status: { $in: ['active', 'pending'] } };
  if (!isAll) {
    actingFilter.$or = [
      { role: 'hod', key: { $in: req.scope.deptCodes } },
      { role: 'advisor' }
    ];
  }

  const respFilter = isAll ? {} : { $or: [{ scope: 'institute' }, { deptId: { $in: scopedDeptIds } }] };
  const accessFilter = isAll
    ? { status: { $in: ['pending', 'pending_hod', 'pending_sudo'] } }
    : { status: { $in: ['pending', 'pending_hod', 'pending_sudo'] }, deptId: { $in: scopedDeptIds } };

  const [actingRoles, responsibilities, pendingAccess] = await Promise.all([
    M.ActingRole ? safeQ(() => M.ActingRole.find(actingFilter).sort({ to: 1 }).limit(30).lean(), []) : [],
    M.Responsibility ? safeQ(() => M.Responsibility.find(respFilter).select('name scope deptName workloadPeriodsPerWeek assignedTeachers').lean(), []) : [],
    M.AccessRequest ? safeQ(() => M.AccessRequest.find(accessFilter).sort({ createdAt: -1 }).limit(20).select('requestId forTeacherName forTeacherTrackId status grants createdAt').lean(), []) : []
  ]);

  const holderIds = [...new Set(actingRoles.map(a => a.holderTrackId).filter(Boolean))];
  const holderTeachers = holderIds.length
    ? await safeQ(() => M.Teacher.find({ trackId: { $in: holderIds } }).select('trackId fullName deptCode department').lean(), [])
    : [];
  const holderMap = {};
  for (const t of holderTeachers) holderMap[t.trackId] = t;

  const delegations = actingRoles
    .filter(a => {
      if (isAll) return true;
      if (a.role === 'hod') return req.scope.deptCodes.includes(String(a.key || '').toUpperCase());
      const ht = holderMap[a.holderTrackId];
      return Boolean(ht && req.scope.deptCodes.includes(String(ht.deptCode || '').toUpperCase()));
    })
    .map(a => {
      const ht = holderMap[a.holderTrackId];
      const expiringSoon = Boolean(a.to && a.to >= todayStr && a.to <= in48hStr);
      return {
        id: String(a._id),
        role: a.role,
        key: a.key,
        holderTrackId: a.holderTrackId,
        holderName: (ht && ht.fullName) || a.holderTrackId,
        holderDept: (ht && (ht.deptCode || ht.department)) || '',
        from: a.from,
        to: a.to,
        status: a.status,
        expiringSoon
      };
    });

  const expiringSoonCount = delegations.filter(d => d.expiringSoon).length;
  const respHoldersCount = responsibilities.reduce((sum, r) => sum + (Array.isArray(r.assignedTeachers) ? r.assignedTeachers.length : 0), 0);

  return res.json({
    ok: true,
    activeDelegationsCount: delegations.length,
    expiringSoonCount,
    responsibilityCount: responsibilities.length,
    responsibilityHoldersCount: respHoldersCount,
    pendingAccessCount: pendingAccess.length,
    delegations: delegations.slice(0, 12),
    pendingAccess: pendingAccess.slice(0, 6).map(p => ({
      requestId: p.requestId,
      teacherName: p.forTeacherName,
      teacherTrackId: p.forTeacherTrackId,
      grantCount: Array.isArray(p.grants) ? p.grants.length : 0,
      pages: Array.isArray(p.grants) ? p.grants.map(g => g.page).slice(0, 3) : []
    }))
  });
}));

// GET /api/controller/department-scorecard — Side-by-side Department Health Scorecard
router.get('/department-scorecard', validate(S['GET /department-scorecard']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res) => {
  const isAll = !req.scope?.deptFiltered && Boolean(req.scope?.isPrincipalUser || req.scope?.asRole === 'principal' || (Array.isArray(req.scope?.deptCodes) && req.scope.deptCodes.includes('ALL')));
  const todayStr = getTodayIST();
  const policySnap = await getControllerAttendancePolicy();
  const minThreshold = policySnap.minThreshold;

  const deptQuery = isAll ? {} : { code: { $in: req.scope.deptCodes } };
  const depts = await M.Department.find(deptQuery).select('_id code name').sort({ code: 1 }).lean();
  if (!depts.length) {
    return res.json({ ok: true, date: todayStr, threshold: minThreshold, departments: [] });
  }

  const deptCodes = depts.map(d => String(d.code || '').toUpperCase());
  const deptIds = depts.map(d => d._id);

  const [todaySessions, students, pendingStuLeaves, pendingTeaLeaves, pendingRetro] = await Promise.all([
    M.ClassSession.find({ date: todayStr, deptCode: { $in: deptCodes }, status: { $ne: 'cancelled' } })
      .select('deptCode status attendance flags')
      .lean(),
    M.Student.find({ deptId: { $in: deptIds } }).select('trackId deptId').lean(),
    M.StudentLeaveRequest
      ? M.StudentLeaveRequest.find({ status: 'Pending' }).select('deptId').lean().catch(() => [])
      : [],
    M.TeacherLeaveRequest
      ? M.TeacherLeaveRequest.find({ status: { $in: ['Pending', 'pending_hod', 'pending_principal'] } }).select('deptCode deptId').lean().catch(() => [])
      : [],
    M.OdRetroClaim
      ? M.OdRetroClaim.find({ status: 'pending', deptCode: { $in: deptCodes } }).select('deptCode').lean().catch(() => [])
      : []
  ]);

  const attMap = await attendanceByTrackId(students);

  const stuDeptByTrack = {};
  const deptIdToCode = {};
  for (const d of depts) deptIdToCode[String(d._id)] = String(d.code || '').toUpperCase();
  for (const s of students) {
    if (s.trackId && s.deptId) stuDeptByTrack[s.trackId] = deptIdToCode[String(s.deptId)] || '';
  }

  const cardMap = {};
  for (const d of depts) {
    const code = String(d.code || '').toUpperCase();
    cardMap[code] = {
      deptId: String(d._id),
      deptCode: code,
      deptName: d.name || code,
      sessionsToday: 0,
      markedToday: 0,
      onTimeCount: 0,
      presentSum: 0,
      totalSum: 0,
      uncoveredSubs: 0,
      pendingApprovals: 0,
      defaulterCount: 0,
      studentCount: 0
    };
  }

  for (const s of students) {
    const code = deptIdToCode[String(s.deptId)];
    if (code && cardMap[code]) cardMap[code].studentCount++;
  }

  for (const sess of todaySessions) {
    const code = String(sess.deptCode || '').toUpperCase();
    const row = cardMap[code];
    if (!row) continue;
    row.sessionsToday++;
    if (Array.isArray(sess.flags) && sess.flags.includes('unresolved_sub')) row.uncoveredSubs++;
    const att = sess.attendance || {};
    if (att.savedAt) {
      row.markedToday++;
      const total = Number(att.total || 0);
      if (total > 0) {
        row.presentSum += Number(att.present || 0);
        row.totalSum += total;
      }
      if (att.onTime === true) row.onTimeCount++;
    }
  }

  for (const lv of pendingStuLeaves || []) {
    const code = String(deptIdToCode[String(lv.deptId)] || '').toUpperCase();
    if (code && cardMap[code]) cardMap[code].pendingApprovals++;
  }
  for (const lv of pendingTeaLeaves || []) {
    const code = String(lv.deptCode || deptIdToCode[String(lv.deptId)] || '').toUpperCase();
    if (code && cardMap[code]) cardMap[code].pendingApprovals++;
  }
  for (const rc of pendingRetro || []) {
    const code = String(rc.deptCode || '').toUpperCase();
    if (code && cardMap[code]) cardMap[code].pendingApprovals++;
  }

  for (const [trackId, att] of attMap) {
    const code = stuDeptByTrack[trackId];
    if (att.below && code && cardMap[code]) cardMap[code].defaulterCount++;
  }

  const departments = Object.values(cardMap).map(c => ({
    deptId: c.deptId,
    deptCode: c.deptCode,
    deptName: c.deptName,
    studentCount: c.studentCount,
    sessionsToday: c.sessionsToday,
    todayAttendancePct: c.totalSum > 0 ? Math.round((c.presentSum / c.totalSum) * 1000) / 10 : null,
    onTimeMarkingPct: c.markedToday > 0 ? Math.round((c.onTimeCount / c.markedToday) * 100) : null,
    pendingApprovals: c.pendingApprovals,
    uncoveredSubs: c.uncoveredSubs,
    defaulterCount: c.defaulterCount
  }));

  return res.json({
    ok: true,
    date: todayStr,
    threshold: minThreshold,
    departments
  });
}));

// GET /api/controller/staff/management — Scoped department teachers with workload overrides & remaining leaves
router.get('/staff/management', validate(S['GET /staff/management']), scopeMiddleware, controllerAuth, asyncHandler(async (req, res) => {
  const { calculateFacultyLeaveBalance } = require('../utils/leaveBalance');
  const isAll = !req.scope?.deptFiltered && Boolean(req.scope?.isPrincipalUser || req.scope?.asRole === 'principal' || (Array.isArray(req.scope?.deptCodes) && req.scope.deptCodes.includes('ALL')));
  const reqDept = String(sanitizeToString(req.query.deptCode) || '').toUpperCase();
  const search = String(sanitizeToString(req.query.search) || '').toLowerCase();

  let allowedCodes = isAll ? null : req.scope.deptCodes.map(c => String(c).toUpperCase());
  if (reqDept) {
    if (!isAll && !allowedCodes.includes(reqDept)) {
      return res.status(403).json({ error: 'Access denied: Department outside your scope' });
    }
    allowedCodes = [reqDept];
  }

  let deptCodeById = {};
  const teacherQuery = {};
  if (allowedCodes) {
    const depts = await M.Department.find({ code: { $in: allowedCodes } }).select('_id code name').lean();
    for (const d of depts) {
      if (d._id && d.code) deptCodeById[String(d._id)] = String(d.code).toUpperCase();
    }
    const deptIds = depts.map(d => d._id);
    const deptNames = depts.map(d => d.name).filter(Boolean);
    teacherQuery.$or = [
      { deptCode: { $in: allowedCodes } },
      { deptId: { $in: deptIds } },
      ...(deptNames.length ? [{ department: { $in: deptNames } }] : [])
    ];
  }

  const [teachers, policies, allDepts] = await Promise.all([
    M.Teacher.find(teacherQuery)
      .select('trackId fullName employeeNo designation department deptCode deptId email workloadOverride leaveBalanceOverride')
      .sort({ deptCode: 1, fullName: 1 })
      .lean(),
    M.WorkloadPolicy ? M.WorkloadPolicy.find({}).lean().catch(() => []) : [],
    allowedCodes ? Promise.resolve(null) : M.Department.find({}).select('_id code').lean().catch(() => [])
  ]);
  if (Array.isArray(allDepts)) {
    for (const d of allDepts) {
      if (d._id && d.code) deptCodeById[String(d._id)] = String(d.code).toUpperCase();
    }
  }

  const policyByDeptId = {};
  for (const p of policies || []) {
    if (p.deptId) policyByDeptId[String(p.deptId)] = p.designationRules || [];
  }

  let list = teachers;
  if (search) {
    list = list.filter(t =>
      String(t.fullName || '').toLowerCase().includes(search) ||
      String(t.trackId || '').toLowerCase().includes(search) ||
      String(t.employeeNo || '').toLowerCase().includes(search) ||
      String(t.designation || '').toLowerCase().includes(search) ||
      String(t.deptCode || t.department || '').toLowerCase().includes(search)
    );
  }

  // Hours in the live timetable, across every department, counted by the rulebook (services/workload.js).
  // A failure here leaves the hours blank instead of hiding the whole staff list.
  // The limits are the rulebook's too, so that this list and the workload page give one status.
  let loadByTrackId = new Map();
  try {
    const load = await findFreeTeachersByClock({
      env: 'production', date: getTodayIST(), teacherFilter: { trackId: { $in: list.slice(0, 200).map(t => t.trackId) } }
    }, { loadSlotSource: () => getEffective({ env: 'production' }) }); // the standing week, not one date with its substitutes
    loadByTrackId = new Map(load.teachers.map(t => [t.trackId, t]));
  } catch (err) {
    console.error('[Staff Management Workload Error]:', err.message);
  }

  const staff = await Promise.all(list.slice(0, 200).map(async t => {
    const dCode = String(t.deptCode || (t.deptId && deptCodeById[String(t.deptId)]) || t.department || '').toUpperCase();
    let bal = null;
    try {
      bal = await calculateFacultyLeaveBalance({ teacherTrackId: t.trackId, deptCode: dCode });
    } catch (_) {
      bal = null;
    }

    const rules = t.deptId ? (policyByDeptId[String(t.deptId)] || []) : [];
    const desigKey = String(t.designation || '').trim().toLowerCase();
    const rule = rules.find(x => String(x.designation || '').trim().toLowerCase() === desigKey) || null;

    const wlOv = t.workloadOverride || {};
    const lbOv = t.leaveBalanceOverride || {};
    const hasLeaveOverride = lbOv.casualLeave != null || lbOv.medicalLeave != null || lbOv.earnedLeave != null || lbOv.remainingLeaves != null;
    const hasWorkloadOverride = wlOv.minPerWeek != null || wlOv.maxPerWeek != null || wlOv.maxPerDay != null || wlOv.maxInRow != null || wlOv.floorLoad != null;

    return {
      trackId: t.trackId,
      fullName: t.fullName || 'Faculty',
      employeeNo: t.employeeNo || '',
      designation: t.designation || 'Faculty',
      deptCode: dCode,
      department: t.department || dCode,
      workloadOverride: {
        minPerWeek: wlOv.minPerWeek ?? null,
        maxPerWeek: wlOv.maxPerWeek ?? null,
        maxPerDay: wlOv.maxPerDay ?? null,
        maxInRow: wlOv.maxInRow ?? null,
        floorLoad: wlOv.floorLoad ?? null
      },
      policyWorkload: {
        minPerWeek: rule ? rule.minPerWeek : 18,
        maxPerWeek: rule ? rule.maxPerWeek : 24,
        maxPerDay: rule ? rule.maxPerDay : 5,
        maxInRow: rule ? rule.maxInRow : 3,
        floorLoad: rule ? rule.floorLoad : 10
      },
      hasWorkloadOverride,
      weeklyHours: loadByTrackId.get(t.trackId)?.workload ?? null,
      weekLimits: { min: loadByTrackId.get(t.trackId)?.minPerWeek ?? null, max: loadByTrackId.get(t.trackId)?.allowedMax ?? null },
      leaveBalance: {
        takenDays: bal ? ['casualLeave', 'medicalLeave', 'earnedLeave'].reduce((n, k) => n + (bal.balances[k]?.used || 0), 0) : null,
        waitingDays: bal ? ['casualLeave', 'medicalLeave', 'earnedLeave'].reduce((n, k) => n + (bal.balances[k]?.pending || 0), 0) : null,
        remainingLeaves: bal ? bal.remainingLeaves : (lbOv.remainingLeaves ?? 15),
        annualLeaveQuota: bal ? bal.annualLeaveQuota : 15,
        casualLeave: bal && bal.balances && bal.balances.casualLeave ? bal.balances.casualLeave.available : (lbOv.casualLeave ?? 12),
        medicalLeave: bal && bal.balances && bal.balances.medicalLeave ? bal.balances.medicalLeave.available : (lbOv.medicalLeave ?? 10),
        earnedLeave: bal && bal.balances && bal.balances.earnedLeave ? bal.balances.earnedLeave.available : (lbOv.earnedLeave ?? 15)
      },
      leaveBalanceOverride: {
        casualLeave: lbOv.casualLeave ?? null,
        medicalLeave: lbOv.medicalLeave ?? null,
        earnedLeave: lbOv.earnedLeave ?? null,
        remainingLeaves: lbOv.remainingLeaves ?? null
      },
      hasLeaveOverride
    };
  }));

  return res.json({ ok: true, count: staff.length, staff });
}));

// PATCH /api/controller/staff/:trackId/management — Edit scoped teacher workload & remaining leaves
router.patch('/staff/:trackId/management', validate(S['PATCH /staff/:trackId/management']), scopeMiddleware, controllerAuth, requireCan('editStaffLimits'), asyncHandler(async (req, res) => {
  const trackId = sanitizeToString(req.params.trackId);
  const teacher = await M.Teacher.findOne({ trackId });
  if (!teacher) return res.status(404).json({ error: 'Faculty member not found' });

  // Fail-closed department scope verification
  const isAll = !req.scope?.deptFiltered && Boolean(req.scope?.isPrincipalUser || req.scope?.asRole === 'principal' || (Array.isArray(req.scope?.deptCodes) && req.scope.deptCodes.includes('ALL')));
  if (!isAll) {
    const allowed = req.scope.deptCodes.map(c => String(c).toUpperCase());
    let teacherDeptCode = String(teacher.deptCode || '').toUpperCase();
    if (!teacherDeptCode && teacher.deptId) {
      const deptDoc = await M.Department.findById(teacher.deptId).select('code').lean();
      if (deptDoc && deptDoc.code) teacherDeptCode = String(deptDoc.code).toUpperCase();
    }
    if (!teacherDeptCode || !allowed.includes(teacherDeptCode)) {
      return res.status(403).json({ error: 'Access denied: Faculty member is outside your assigned department scope' });
    }
  }

  const body = req.body || {};
  const changes = {};

  if (body.workloadOverride && typeof body.workloadOverride === 'object') {
    const wl = body.workloadOverride;
    const minW = wl.minPerWeek !== undefined ? wl.minPerWeek : (teacher.workloadOverride?.minPerWeek ?? null);
    const maxW = wl.maxPerWeek !== undefined ? wl.maxPerWeek : (teacher.workloadOverride?.maxPerWeek ?? null);
    if (minW != null && maxW != null && Number(minW) > Number(maxW)) {
      return res.status(400).json({ error: 'Minimum weekly workload cannot exceed maximum weekly workload' });
    }
    if (!teacher.workloadOverride) teacher.workloadOverride = {};
    ['minPerWeek', 'maxPerWeek', 'maxPerDay', 'maxInRow', 'floorLoad'].forEach(k => {
      if (wl[k] !== undefined) teacher.workloadOverride[k] = wl[k];
    });
    changes.workloadOverride = teacher.workloadOverride;
  }

  if (body.leaveBalanceOverride && typeof body.leaveBalanceOverride === 'object') {
    const lb = body.leaveBalanceOverride;
    if (!teacher.leaveBalanceOverride) teacher.leaveBalanceOverride = {};
    let touched = false;
    ['casualLeave', 'medicalLeave', 'earnedLeave', 'remainingLeaves'].forEach(k => {
      if (lb[k] !== undefined) {
        teacher.leaveBalanceOverride[k] = lb[k];
        touched = true;
      }
    });
    if (touched) {
      const hasAny = ['casualLeave', 'medicalLeave', 'earnedLeave', 'remainingLeaves']
        .some(k => teacher.leaveBalanceOverride[k] != null);
      teacher.leaveBalanceOverride.updatedBy = hasAny ? (req.user.trackId || req.user.username || 'controller') : '';
      teacher.leaveBalanceOverride.updatedAt = hasAny ? new Date() : null;
      changes.leaveBalanceOverride = teacher.leaveBalanceOverride;
    }
  }

  await teacher.save();

  await logAction(
    req.user.trackId || req.user._id,
    req.user.fullName || req.user.name || req.user.username || 'Controller',
    req.user.role || 'teacher',
    'UPDATE_TEACHER_MANAGEMENT',
    `Updated workload/leave settings for ${teacher.fullName} (${teacher.trackId})`,
    'controller',
    'info',
    req.ip,
    req.user.sessionId,
    { req, module: 'controller', subType: 'teacher-management', changes: { trackId: teacher.trackId, deptCode: teacher.deptCode || '', after: changes } }
  );

  return res.json({
    ok: true,
    message: `Updated workload and leave settings for ${teacher.fullName}`,
    trackId: teacher.trackId,
    workloadOverride: teacher.workloadOverride,
    leaveBalanceOverride: teacher.leaveBalanceOverride
  });
}));

module.exports = router;
