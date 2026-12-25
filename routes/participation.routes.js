const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const mongoose = require('mongoose');
const M = require('../models');
const { classOf } = require('../utils/studentAdvisor');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/participation.schema');
const { isSudo, isSudoAdmin, hasInstitutionReach } = require('../utils/access');
const { getSetting } = require('../utils/settingsCache');
const controllerRights = require('../services/controllerRights');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const { buildSearch } = require('../utils/search');
const { getNextRequestId } = require('../utils/requestIds');
const { recordApprovalHistory } = require('../utils/approvalWorkflow');
const { calculateParticipationRecord, calculateODVerificationScore } = require('../utils/participationScore');
const { getTodayIST } = require('../middleware/scope');
const { participationLimiter } = require('../utils/rateLimiters');
const { matchesUserDept } = require('../utils/leaveAuth');
const { logAction } = require('../utils/logAction');
const { escapeCsv } = require('../utils/textEscape');

router.use(authMiddleware);
router.use(participationLimiter);

// ── POST /api/participation/log — Log Participation (No-OD Events, ) ──
router.post('/log', validate(S['POST /log']), asyncHandler(async (req, res, next) => {
  try {

    const isStudent = req.user.role === 'student';
    let student = null;

    if (isStudent) {
      student = await M.Student.findOne({
        $or: [
          { _id: mongoose.isValidObjectId(req.user._id) ? req.user._id : undefined },
          { trackId: req.user.trackId }
        ].filter(Boolean)
      }).lean();
    } else {
      // Faculty logging participation on behalf of student
      const wanted = [];
      if (req.body.studentTrackId) wanted.push({ trackId: sanitizeToString(req.body.studentTrackId) });
      if (req.body.studentRegNo) wanted.push({ registerNo: sanitizeToString(req.body.studentRegNo) });
      if (!wanted.length) {
        return res.status(400).json({ error: 'Student track ID or register number is required' });
      }
      student = await M.Student.findOne({ $and: wanted }).lean();
    }

    if (!student) {
      return res.status(404).json({ error: 'Student record not found' });
    }

    const {
      eventId, eventName, organizer, type, subType, level, mode, hostCollege, city, venue, websiteUrl,
      startDate, endDate, description, mentorTrackId, outcome, evidence
    } = req.body;

    if (!eventName || !organizer || !startDate || !endDate) {
      return res.status(400).json({ error: 'Event name, organizer, start date, and end date are required' });
    }

    // Resolve Class and Advisor
    const cls = await classOf(student);

    if (!isStudent) {
      const myTrackId = String(req.user.trackId || '');
      const isAdvisorOrMentor = Boolean(myTrackId) && [
        student.advisorTrackId, student.mentorTrackId, cls?.advisorTeacherTrackId, cls?.secondaryAdvisorTeacherTrackId
      ].includes(myTrackId);
      const hasInstReach = isSudo(req) || isSudoAdmin(req.user) || req.user.isPrincipal ||
                           req.user.role === 'principal' || hasInstitutionReach(req.user);
      const inDept = matchesUserDept(req.user, {
        deptId: student.deptId || cls?.deptId,
        deptCode: student.deptCode || cls?.deptCode,
        deptName: student.department || cls?.deptName
      });
      if (!hasInstReach && !isAdvisorOrMentor && !inDept) {
        return res.status(403).json({ error: 'Access denied: Student belongs to another department' });
      }
    }

    const requestId = await getNextRequestId('LOG');

    // No attendance coverage needed for logged events (weekend / holiday / off-hours)
    const newRecord = await M.ODRequest.create({
      requestId,
      eventId: mongoose.isValidObjectId(eventId) ? eventId : null,
      eventDetails: {
        name: sanitizeToString(eventName),
        organizer: sanitizeToString(organizer),
        type: sanitizeToString(type) || 'Technical',
        subType: sanitizeToString(subType) || 'Workshop',
        level: sanitizeToString(level) || 'College',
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
      mentorTrackId: mentorTrackId || '',
      mentorName: '',
      coverage: 'none',
      periods: [],
      dates: [sanitizeToString(startDate)],
      daysCount: 0,
      isGroupOD: false,
      status: 'awaiting_outcome', // Ready for verification / outcome
      currentStage: 'advisor',
      outcome: outcome ? {
        primaryOutcome: outcome.primaryOutcome || 'Participated',
        submittedAt: new Date(),
        evidence: evidence || null
      } : {
        primaryOutcome: 'Participated',
        submittedAt: new Date(),
        evidence: evidence || null
      },
      verification: {
        status: 'pending',
        verifiedByTrackId: null,
        verifiedByName: null,
        verifiedByRole: null,
        verifiedAt: null,
        comment: ''
      }
    });

    await recordApprovalHistory({
      requestId,
      requestType: 'od',
      actorId: req.user.trackId,
      actorName: req.user.fullName || req.user.name || '',
      actorRole: req.user.role,
      action: 'participation_logged',
      comment: `Academic Participation logged: ${eventName} (No-OD)`
    });

    await logAction({
      req,
      action: 'PARTICIPATION_LOGGED',
      target: student.trackId,
      details: `Logged participation "${sanitizeToString(eventName)}" for ${newRecord.studentName} (${requestId})`,
      category: 'data',
      module: 'participation'
    });

    return res.json({
      ok: true,
      message: 'Academic participation logged successfully. Pending verification.',
      record: newRecord
    });
  } catch (err) {
    console.error('[Log Participation Error]:', err);
    return next(err);
  }
}));

// ── GET /api/participation/me — Student's Full Participation Profile ──
router.get('/me', validate(S['GET /me']), async (req, res) => {
  try {

    const studentTrackId = req.user.trackId;
    const activities = await M.ODRequest.find({ studentTrackId }).sort({ createdAt: -1 }).lean();

    const recordScore = await calculateParticipationRecord(studentTrackId);

    // Calculate aggregated metrics
    const totalCount = activities.length;
    const verifiedCount = activities.filter(a => a.verification && a.verification.status === 'verified').length;
    const certificatesCount = activities.filter(a => 
      a.outcome && a.outcome.evidence && (a.outcome.evidence.driveFileId || a.outcome.evidence.webViewLink)
    ).length;
    const winnersCount = activities.filter(a => 
      a.outcome && ['Winner', 'Runner-Up', 'Finalist'].includes(a.outcome.primaryOutcome)
    ).length;

    // Breakdown by Type
    const byType = {};
    const byLevel = {};
    for (const a of activities) {
      const t = a.eventDetails?.type || 'Other';
      const l = a.eventDetails?.level || 'College';
      byType[t] = (byType[t] || 0) + 1;
      byLevel[l] = (byLevel[l] || 0) + 1;
    }

    return res.json({
      ok: true,
      summary: {
        total: totalCount,
        verified: verifiedCount,
        certificates: certificatesCount,
        winners: winnersCount,
        participationRecord: recordScore
      },
      byType,
      byLevel,
      activities
    });
  } catch (err) {
    console.error('[Participation Me Error]:', err);
    return res.status(500).json({ error: 'Failed to retrieve participation profile' });
  }
});

// ── GET /api/participation/student/:trackId — View Any Student's Profile ──
router.get('/student/:trackId', validate(S['GET /student/:trackId']), async (req, res) => {
  try {

    const trackId = sanitizeToString(req.params.trackId);
    const student = await M.Student.findOne({ trackId }).lean();
    if (!student) return res.status(404).json({ error: 'Student not found' });

    // Authorization: Owner or staff in scope only
    const isOwner = (req.user.trackId && req.user.trackId === trackId) ||
                    (req.user._id && student._id && String(req.user._id) === String(student._id));

    const isStaff = ['teacher', 'admin', 'principal', 'hod', 'sudo'].includes(req.user.role) ||
                    req.user.isPrincipal || req.user.isHod || req.user.isAdmin || req.user.isSuperAdmin ||
                    req.user.isSudoAdmin || ['superAdmin', 'sudoAdmin'].includes(req.user.accessRole) ||
                    isSudo(req) || isSudoAdmin(req.user);

    if (!isOwner && !isStaff) {
      return res.status(403).json({ error: 'Access denied: You do not have permission to view this student\'s participation profile' });
    }

    const hasInstReach = isSudo(req) || isSudoAdmin(req.user) || req.user.isPrincipal ||
                         req.user.role === 'principal' || hasInstitutionReach(req.user);

    if (!isOwner && !hasInstReach) {
      const callerDeptId = req.user.deptId ? String(req.user.deptId) : null;
      const studentDeptId = student.deptId ? String(student.deptId._id || student.deptId) : null;
      const callerDeptCode = req.user.deptCode ? String(req.user.deptCode).toUpperCase() : null;
      const studentDeptCode = (student.department || student.deptCode) ? String(student.department || student.deptCode).toUpperCase() : null;

      const isDeptMatch = (callerDeptId && studentDeptId && callerDeptId === studentDeptId) ||
                          (callerDeptCode && studentDeptCode && callerDeptCode === studentDeptCode);

      const isAdvisorOrMentor = Boolean(
        req.user.trackId &&
        (student.advisorTrackId === req.user.trackId || student.mentorTrackId === req.user.trackId)
      );

      if ((callerDeptId || callerDeptCode) && !isDeptMatch && !isAdvisorOrMentor) {
        return res.status(403).json({ error: 'Access denied: Student belongs to another department' });
      }
    }

    const activities = await M.ODRequest.find({ studentTrackId: trackId }).sort({ createdAt: -1 }).lean();
    const recordScore = await calculateParticipationRecord(trackId);

    const totalCount = activities.length;
    const verifiedCount = activities.filter(a => a.verification && a.verification.status === 'verified').length;
    const certificatesCount = activities.filter(a => 
      a.outcome && a.outcome.evidence && (a.outcome.evidence.driveFileId || a.outcome.evidence.webViewLink)
    ).length;
    const winnersCount = activities.filter(a => 
      a.outcome && ['Winner', 'Runner-Up', 'Finalist'].includes(a.outcome.primaryOutcome)
    ).length;

    const byType = {};
    const byLevel = {};
    for (const a of activities) {
      const t = a.eventDetails?.type || 'Other';
      const l = a.eventDetails?.level || 'College';
      byType[t] = (byType[t] || 0) + 1;
      byLevel[l] = (byLevel[l] || 0) + 1;
    }

    // Projection: Trimmed activity projection instead of leaking whole raw OD documents
    const trimmedActivities = activities.map(a => ({
      _id: a._id,
      requestId: a.requestId || a.trackId,
      trackId: a.trackId || a.requestId,
      eventName: a.eventDetails?.name || '',
      organizer: a.eventDetails?.organizer || '',
      type: a.eventDetails?.type || 'Technical',
      subType: a.eventDetails?.subType || 'Hackathon',
      level: a.eventDetails?.level || 'College',
      mode: a.eventDetails?.mode || 'Offline',
      hostCollege: a.eventDetails?.hostCollege || '',
      city: a.eventDetails?.city || '',
      venue: a.eventDetails?.venue || '',
      startDate: a.eventDetails?.startDate || '',
      endDate: a.eventDetails?.endDate || '',
      daysCount: a.daysCount || 0,
      dates: a.dates || [],
      coverage: a.coverage || 'full_day',
      status: a.status,
      outcome: a.outcome ? {
        primaryOutcome: a.outcome.primaryOutcome || null,
        submittedAt: a.outcome.submittedAt || null,
        evidence: a.outcome.evidence ? {
          fileName: a.outcome.evidence.fileName || null,
          webViewLink: a.outcome.evidence.webViewLink || null
        } : null
      } : null,
      verification: a.verification ? {
        status: a.verification.status || 'pending',
        verifiedAt: a.verification.verifiedAt || null
      } : null,
      createdAt: a.createdAt
    }));

    return res.json({
      ok: true,
      student: {
        trackId: student.trackId,
        name: student.fullName || student.name,
        registerNo: student.registerNo,
        class: student.class,
        department: student.department || student.deptCode,
        year: student.year
      },
      summary: {
        total: totalCount,
        verified: verifiedCount,
        certificates: certificatesCount,
        winners: winnersCount,
        participationRecord: recordScore
      },
      byType,
      byLevel,
      activities: trimmedActivities
    });
  } catch (err) {
    console.error('[Participation Student Error]:', err);
    return res.status(500).json({ error: 'Failed to retrieve student profile' });
  }
});

// ── GET /api/participation/events — Academic Event Registry with Stats ──
router.get('/events', validate(S['GET /events']), asyncHandler(async (req, res, next) => {
  try {

    const filter = {};
    if (req.query.q !== undefined && req.query.q !== '') {
      const q = sanitizeToString(req.query.q);
      if (q === undefined) {
        return res.status(400).json({ error: 'Search term must be a string' });
      }
      let clauses;
      try {
        clauses = buildSearch(['name', 'organizer', 'hostCollege'], q);
      } catch (searchErr) {
        return next(searchErr);
      }
      if (clauses) {
        filter.$or = clauses;
      }
    }
    const events = await M.AcademicEvent.find(filter).sort({ startDate: -1 }).limit(100).lean();

    // Attach participant counts
    for (const ev of events) {
      const count = await M.ODRequest.countDocuments({
        $or: [{ eventId: ev._id }, { 'eventDetails.name': ev.name }]
      });
      ev.participantsCount = count;
    }

    return res.json({ ok: true, events });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to retrieve event registry' });
  }
}));

// ── GET /api/participation/events/:id — Single Event Details with Participants ──
router.get('/events/:id', validate(S['GET /events/:id']), async (req, res) => {
  try {
    if (!req.user || req.user.role === 'student') {
      return res.status(403).json({ error: 'Access denied: Students cannot view event participant records' });
    }

    const id = req.params.id;
    const query = mongoose.isValidObjectId(id) ? { $or: [{ _id: id }, { eventId: id }] } : { eventId: id };
    const event = await M.AcademicEvent.findOne(query).lean();
    if (!event) return res.status(404).json({ error: 'Event not found' });

    const odFilter = {
      $or: [{ eventId: event._id }, { 'eventDetails.name': event.name }]
    };
    const isInstStaff = isSudo(req) || isSudoAdmin(req.user) || req.user.isPrincipal || req.user.role === 'principal' || hasInstitutionReach(req.user);
    if (!isInstStaff) {
      // Scope participants list to caller's own department when non-institution staff
      if (req.user.deptId || req.user.deptCode) {
        const deptFilterOr = [];
        if (req.user.deptId) deptFilterOr.push({ deptId: req.user.deptId });
        if (req.user.deptCode) deptFilterOr.push({ department: new RegExp('^' + String(req.user.deptCode).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i') });
        if (deptFilterOr.length) {
          const deptStudents = await M.Student.find({ $or: deptFilterOr }).select('trackId _id').lean();
          const stIds = deptStudents.map(s => s._id);
          const stTrackIds = deptStudents.map(s => s.trackId).filter(Boolean);
          odFilter.$and = [{
            $or: [
              ...(stIds.length ? [{ studentId: { $in: stIds } }] : []),
              ...(stTrackIds.length ? [{ studentTrackId: { $in: stTrackIds } }] : [])
            ].concat(stIds.length || stTrackIds.length ? [] : [{ _id: null }])
          }];
        }
      }
    }

    const participants = await M.ODRequest.find(odFilter).sort({ createdAt: -1 }).lean();

    return res.json({ ok: true, event, participants });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to retrieve event detail' });
  }
});

// ── GET /api/participation/tracker — Command Centre Data (C8 Tab for HOD/Principal) ──
router.get('/tracker', validate(S['GET /tracker']), asyncHandler(async (req, res, next) => {
  try {

    if (req.user.role === 'student') {
      return res.status(403).json({ error: 'Access denied: Students are not authorized to view the participation tracker' });
    }

    const userRole = req.user.role;
    const isPrincipal = Boolean(req.user?.isPrincipal || userRole === 'principal' || req.access?.flags?.isPrincipal || isSudo(req));
    const isHod = Boolean(req.user?.isHod || userRole === 'hod' || req.access?.flags?.isHod || (Array.isArray(req.user?.specials) && req.user.specials.some(s => s?.option === 'isHod')));

    // Department scope
    const filter = {};
    if (!isPrincipal) {
      if (isHod && req.user.deptCode) {
        filter.deptCode = req.user.deptCode;
      } else if (req.user.deptId) {
        filter.deptId = req.user.deptId;
      }
    } else if (req.query.deptCode && req.query.deptCode !== 'ALL') {
      filter.deptCode = sanitizeToString(req.query.deptCode);
    }

    // Additional query filters
    if (req.query.year) filter.year = Number(req.query.year);
    if (req.query.section) filter.section = sanitizeToString(req.query.section);
    if (req.query.type) filter['eventDetails.type'] = sanitizeToString(req.query.type);
    if (req.query.level) filter['eventDetails.level'] = sanitizeToString(req.query.level);
    if (req.query.status) filter.status = sanitizeToString(req.query.status);
    if (req.query.verification) filter['verification.status'] = sanitizeToString(req.query.verification);
    if (req.query.outcome) filter['outcome.primaryOutcome'] = sanitizeToString(req.query.outcome);

    if (req.query.search !== undefined && req.query.search !== '') {
      const s = sanitizeToString(req.query.search);
      if (s === undefined) {
        return res.status(400).json({ error: 'Search term must be a string' });
      }
      let clauses;
      try {
        clauses = buildSearch(['studentName', 'studentRegNo', 'eventDetails.name', 'eventDetails.organizer'], s);
      } catch (searchErr) {
        return next(searchErr);
      }
      if (clauses) {
        filter.$or = clauses;
      }
    }

    const records = await M.ODRequest.find(filter).sort({ createdAt: -1 }).limit(500).lean();

    // Summary KPIs
    const totalCount = records.length;
    const pendingCount = records.filter(r => r.status === 'pending').length;
    const approvedCount = records.filter(r => r.status === 'approved').length;
    const awaitingPrincipalCount = records.filter(r => r.currentStage === 'principal' && r.status === 'pending').length;
    const completedCount = records.filter(r => r.status === 'completed').length;
    const verifiedCount = records.filter(r => r.verification && r.verification.status === 'verified').length;
    const certificatesCount = records.filter(r => 
      r.outcome && r.outcome.evidence && (r.outcome.evidence.driveFileId || r.outcome.evidence.webViewLink)
    ).length;
    const winnersCount = records.filter(r => 
      r.outcome && ['Winner', 'Runner-Up', 'Finalist'].includes(r.outcome.primaryOutcome)
    ).length;
    const overdueEvidenceCount = records.filter(r => r.status === 'evidence_overdue').length;

    // Institutional Distribution Stats for SVG charts
    const typeCounts = {};
    const levelCounts = {};
    const outcomeCounts = {};
    const monthlyCounts = {};

    for (const r of records) {
      const t = r.eventDetails?.type || 'Other';
      const l = r.eventDetails?.level || 'College';
      const o = r.outcome?.primaryOutcome || (r.status === 'approved' ? 'Upcoming' : 'Pending');
      const m = r.eventDetails?.startDate ? r.eventDetails.startDate.slice(0, 7) : 'Unknown';

      typeCounts[t] = (typeCounts[t] || 0) + 1;
      levelCounts[l] = (levelCounts[l] || 0) + 1;
      outcomeCounts[o] = (outcomeCounts[o] || 0) + 1;
      monthlyCounts[m] = (monthlyCounts[m] || 0) + 1;
    }

    // Group by Event
    const eventGroupsMap = new Map();
    for (const r of records) {
      const eName = r.eventDetails?.name || 'Unnamed Event';
      if (!eventGroupsMap.has(eName)) {
        eventGroupsMap.set(eName, {
          name: eName,
          organizer: r.eventDetails?.organizer || '',
          type: r.eventDetails?.type || '',
          level: r.eventDetails?.level || '',
          startDate: r.eventDetails?.startDate || '',
          endDate: r.eventDetails?.endDate || '',
          participants: []
        });
      }
      eventGroupsMap.get(eName).participants.push(r);
    }

    const eventList = Array.from(eventGroupsMap.values()).map(eg => ({
      name: eg.name,
      organizer: eg.organizer,
      type: eg.type,
      level: eg.level,
      startDate: eg.startDate,
      endDate: eg.endDate,
      totalParticipants: eg.participants.length,
      approvedCount: eg.participants.filter(p => p.status === 'approved' || p.status === 'completed').length,
      verifiedCount: eg.participants.filter(p => p.verification?.status === 'verified').length,
      certificatesCount: eg.participants.filter(p => p.outcome?.evidence?.driveFileId || p.outcome?.evidence?.webViewLink).length,
      participants: eg.participants
    }));

    // Group by Student Leaderboard
    const studentMap = new Map();
    for (const r of records) {
      const key = r.studentTrackId || r.studentRegNo;
      if (!studentMap.has(key)) {
        studentMap.set(key, {
          studentTrackId: r.studentTrackId,
          studentName: r.studentName,
          studentRegNo: r.studentRegNo,
          deptCode: r.deptCode,
          year: r.year,
          section: r.section,
          total: 0,
          verified: 0,
          certificates: 0,
          wins: 0
        });
      }
      const st = studentMap.get(key);
      st.total++;
      if (r.verification?.status === 'verified') st.verified++;
      if (r.outcome?.evidence?.driveFileId || r.outcome?.evidence?.webViewLink) st.certificates++;
      if (['Winner', 'Runner-Up', 'Finalist'].includes(r.outcome?.primaryOutcome)) st.wins++;
    }

    const studentList = Array.from(studentMap.values()).sort((a, b) => b.verified - a.verified || b.total - a.total);

    return res.json({
      ok: true,
      kpis: {
        total: totalCount,
        pending: pendingCount,
        approved: approvedCount,
        awaitingPrincipal: awaitingPrincipalCount,
        completed: completedCount,
        verified: verifiedCount,
        certificates: certificatesCount,
        winners: winnersCount,
        overdue: overdueEvidenceCount
      },
      charts: {
        byType: typeCounts,
        byLevel: levelCounts,
        byOutcome: outcomeCounts,
        byMonth: monthlyCounts
      },
      records,
      events: eventList,
      students: studentList
    });
  } catch (err) {
    console.error('[Participation Tracker Error]:', err);
    return res.status(500).json({ error: 'Failed to load tracker data' });
  }
}));

// ── GET /api/participation/tracker/export.csv — Accreditation Export ──
router.get('/tracker/export.csv', validate(S['GET /tracker/export.csv']), async (req, res) => {
  try {
    if (req.user.role === 'student') {
      return res.status(403).json({ error: 'Access denied: Students are not authorized to export participation tracker' });
    }

    const isPrincipal = req.user.isPrincipal || req.user.role === 'principal' || isSudoAdmin(req.user);
    const isHod = req.user.isHod || req.user.role === 'hod';
    // The download right of the Controller page (Management, Rights)
    if ((isPrincipal || isHod) && !isSudoAdmin(req.user) && !controllerRights.resolve(isPrincipal ? 'principal' : 'hod', await getSetting('controllerRights')).export) {
      return res.status(403).json({ error: 'The Sudo Admin has turned off downloads for your role' });
    }

    const filter = {};
    if (!isPrincipal) {
      if (isHod && req.user.deptCode) filter.deptCode = req.user.deptCode;
      else if (req.user.deptId) filter.deptId = req.user.deptId;
    } else if (req.query.deptCode && req.query.deptCode !== 'ALL') {
      filter.deptCode = sanitizeToString(req.query.deptCode);
    }

    if (req.query.year) filter.year = Number(req.query.year);
    if (req.query.section) filter.section = sanitizeToString(req.query.section);
    if (req.query.type) filter['eventDetails.type'] = sanitizeToString(req.query.type);
    if (req.query.level) filter['eventDetails.level'] = sanitizeToString(req.query.level);

    const records = await M.ODRequest.find(filter).sort({ createdAt: -1 }).limit(2000).lean();

    const headers = [
      'RequestId',
      'StudentName',
      'RegisterNo',
      'Department',
      'Year',
      'Section',
      'EventName',
      'Organizer',
      'Type',
      'SubType',
      'Level',
      'Mode',
      'StartDate',
      'EndDate',
      'Coverage',
      'Status',
      'PrimaryOutcome',
      'VerificationStatus',
      'VerifiedBy',
      'EvidenceFileLink'
    ];

    const rows = [headers.join(',')];

    for (const r of records) {
      const row = [
        escapeCsv(r.requestId),
        escapeCsv(r.studentName),
        escapeCsv(r.studentRegNo),
        escapeCsv(r.deptCode),
        escapeCsv(r.year),
        escapeCsv(r.section),
        escapeCsv(r.eventDetails?.name || ''),
        escapeCsv(r.eventDetails?.organizer || ''),
        escapeCsv(r.eventDetails?.type || ''),
        escapeCsv(r.eventDetails?.subType || ''),
        escapeCsv(r.eventDetails?.level || ''),
        escapeCsv(r.eventDetails?.mode || ''),
        escapeCsv(r.eventDetails?.startDate || ''),
        escapeCsv(r.eventDetails?.endDate || ''),
        escapeCsv(r.coverage || ''),
        escapeCsv(r.status || ''),
        escapeCsv(r.outcome?.primaryOutcome || ''),
        escapeCsv(r.verification?.status || ''),
        escapeCsv(r.verification?.verifiedByName || ''),
        escapeCsv(r.outcome?.evidence?.webViewLink || '')
      ];
      rows.push(row.join(','));
    }

    const csvContent = rows.join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="Muster_Academic_Participation_${getTodayIST()}.csv"`);
    return res.status(200).send(csvContent);
  } catch (err) {
    console.error('[Participation CSV Export Error]:', err);
    return res.status(500).json({ error: 'Failed to export CSV' });
  }
});

// ── GET /api/participation/score — Live Score Computation ──
router.get('/score', validate(S['GET /score']), async (req, res) => {
  try {

    let studentTrackId = sanitizeToString(req.query.studentTrackId) || req.user.trackId;
    if (req.user.role === 'student') {
      studentTrackId = req.user.trackId;
    }
    let draft = {};
    if (req.query.draft) {
    
      try {
        draft = JSON.parse(req.query.draft);
      } catch (e) {
        draft = {};
      }
    }

    const scoreData = await calculateODVerificationScore(studentTrackId, draft);
    return res.json({ ok: true, ...scoreData });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to compute score' });
  }
});

router.escapeCsv = escapeCsv;
module.exports = router;
