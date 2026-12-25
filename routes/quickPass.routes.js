const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const crypto = require('crypto');
const mongoose = require('mongoose');
const M = require('../models');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/quickPass.schema');
const { liveSessionMarkLimiter, liveSessionMarkIpLimiter, attendanceUpdateLimiter } = require('../utils/rateLimiters');
const { checkExtraPass } = require('../utils/extraPass');
const { checkQuickPassGuard } = require('../middleware/portalGuard');
const { getSetting } = require('../utils/settingsCache');
const { verifyTeacherAssignment, verifySessionOwner } = require('../utils/assignmentAuth');
const { isCampusIpAllowed } = require('../utils/ipCheck');
const { logAction } = require('../utils/logAction');
const { evaluateDeviceTrust } = require('../utils/deviceTrust');
const { verifyAttendanceGeofence } = require('../utils/geofence');
const { resolveSessionRoom, maskRegNo } = require('../utils/sessionRoomResolver');
const { pushContextToRoomBoards, pushAttendanceMarkToRoomBoards } = require('../services/board.socket');
const { releaseForAttendance } = require('../services/boardMaterials.service');
const {
  resolveCombinedClassDocs,
  resolveSubjectDoc,
  buildSessionClassFilter,
  countSessionStudents
} = require('../utils/combinedClasses');

function generate12CharCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 12; i++) {
    code += chars.charAt(crypto.randomInt(0, chars.length));
  }
  return code;
}

const isValidObjId = (id) => typeof id === 'string' && mongoose.Types.ObjectId.isValid(id) && id.length === 24;

// Start Quick Pass session
router.post('/start', authMiddleware, checkQuickPassGuard, validate(S['POST /start']), asyncHandler(async (req, res, next) => {
  if (req.user.role !== 'teacher' && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only teachers can start Quick Pass sessions' });
  }

  try {
    const { classId, subjectId, date, periodNumber = 1, latitude, longitude, maxRadiusMeters } = req.body;
    const targetPeriodNumbers = Array.isArray(req.body.periodNumbers) && req.body.periodNumbers.length
      ? req.body.periodNumbers.map(Number).filter(n => !isNaN(n) && n > 0)
      : [Number(periodNumber) || 1];
    const targetPeriodNumber = targetPeriodNumbers[0] || (Number(periodNumber) || 1);
    if (!classId || !subjectId || !date) {
      return res.status(400).json({ error: 'Class, Subject, and Date are required' });
    }

    const teacherTrackId = req.user.trackId || String(req.user._id);

    // Resolve primary Class (+ optional combined classes) safely
    const extraClassRefs = [];
    if (Array.isArray(req.body.classIds)) extraClassRefs.push(...req.body.classIds);
    if (Array.isArray(req.body.classSubjects)) extraClassRefs.push(...req.body.classSubjects.map(x => x && x.classId).filter(Boolean));
    const classDocs = await resolveCombinedClassDocs(M, classId, extraClassRefs);
    const cls = classDocs[0] || null;
    const targetClassId = cls ? cls._id : classId;
    const allClassIds = classDocs.length ? classDocs.map(c => c._id) : [targetClassId];

    // Resolve Subject ObjectId safely
    const sub = await resolveSubjectDoc(M, subjectId);
    const targetSubjectId = sub ? sub._id : subjectId;

    // Map per-class subjects if provided (when combined classes have distinct Subject documents)
    const subjectByClassId = new Map();
    if (Array.isArray(req.body.classSubjects)) {
      for (const entry of req.body.classSubjects) {
        if (!entry || !entry.classId || !entry.subjectId) continue;
        const matchedCls = classDocs.find(c =>
          String(c._id) === String(entry.classId) ||
          (c.trackId && c.trackId === String(entry.classId)) ||
          (c.classTrackId && c.classTrackId === String(entry.classId)) ||
          (c.name && c.name === String(entry.classId))
        );
        const resolvedSub = await resolveSubjectDoc(M, entry.subjectId);
        if (matchedCls && resolvedSub) {
          subjectByClassId.set(String(matchedCls._id), resolvedSub._id);
        }
      }
    }

    // Verify teacher assignment for EVERY class in the session (A3, permit valid substitute)
    let assignCheck = { allowed: true };
    for (const cId of allClassIds) {
      const subForClass = subjectByClassId.get(String(cId)) || targetSubjectId;
      const check = await verifyTeacherAssignment(req.user, cId, subForClass, {
        date,
        periodNumber: targetPeriodNumber,
        periodNumbers: targetPeriodNumbers
      });
      if (!check.allowed) {
        return res.status(403).json({ error: check.reason });
      }
      if (check.via === 'substitution') assignCheck = check;
    }


    // Close any prior active QuickPassSession for this teacher or any covered class
    await M.QuickPassSession.updateMany({
      $or: [
        { teacherId: req.user._id },
        { teacherTrackId },
        { classId: { $in: allClassIds } },
        { combinedClassIds: { $in: allClassIds } }
      ],
      active: true
    }, { active: false, endedAt: new Date() });

    // Read attendance settings
    const attConfig = (await getSetting('attendance')) || {};
    const rotationCount = Math.max(1, Number(attConfig.rotationCount) || 2);
    const rotationTimeSec = Math.max(10, Number(attConfig.rotationTimeSec) || 60);

    const initialCode = generate12CharCode();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + rotationTimeSec * 1000);
    const { generateSessionTrackId } = require('../utils/codeGenerator');
    const sessionTrackId = generateSessionTrackId('QP');
    const resolvedRoom = await resolveSessionRoom({
      classId: targetClassId,
      date,
      periodNumber: targetPeriodNumber,
      periodNumbers: targetPeriodNumbers,
      overrideRoomId: req.body.roomId || null
    });

    const session = await M.QuickPassSession.create({
      sessionTrackId,
      teacherId: req.user._id,
      teacherTrackId,
      classId: targetClassId,
      combinedClassIds: allClassIds.length > 1 ? allClassIds : [],
      savedClassIds: [],
      subjectId: targetSubjectId,
      roomId: resolvedRoom.roomId || null,
      date,
      periodNumber: targetPeriodNumber,
      periodNumbers: targetPeriodNumbers,
      ...(latitude !== undefined && latitude !== null && longitude !== undefined && longitude !== null && Number.isFinite(Number(latitude)) && Number.isFinite(Number(longitude)) ? {
        latitude: Number(latitude),
        longitude: Number(longitude),
        ...(maxRadiusMeters !== undefined && Number.isFinite(Number(maxRadiusMeters)) ? { maxRadiusMeters: Number(maxRadiusMeters) } : {})
      } : {}),
      rotationCount,
      rotationTimeSec,
      currentRotation: 1,
      codes: [{
        code: initialCode,
        rotation: 1,
        generatedAt: now,
        expiresAt
      }],
      active: true,
      startedAt: now,
      records: []
    });

    if (assignCheck && assignCheck.via === 'substitution') {
      try {
        await logAction(
          teacherTrackId,
          req.user.fullName || req.user.username,
          req.user.role || 'teacher',
          'Substitute Quick Pass Started',
          `Quick Pass session started via substitution for Class ${targetClassId}, Period ${periodNumber}`,
          'attendance',
          'info',
          req.ip,
          req.user.sessionId,
          {
            module: 'attendance',
            subType: 'substitute-mark',
            classId: String(targetClassId),
            date,
            periodNumber: Number(periodNumber) || 1,
            overrideId: assignCheck.overrideId,
            sessionId: session._id,
            sessionTrackId: session.sessionTrackId,
            req
          }
        );
      } catch (logErr) {
        console.error('[QuickPass Substitute Log Error]:', logErr.message);
      }
    }

    await releaseForAttendance({ user: req.user, classId: targetClassId, classIds: allClassIds, date, periodNumbers: targetPeriodNumbers });

    res.json({
      ok: true,
      sessionId: session._id,
      sessionTrackId: session.sessionTrackId,
      combinedClassIds: allClassIds.length > 1 ? allClassIds.map(String) : [],
      combinedClasses: classDocs.map(c => ({ classId: String(c._id), name: c.name || '' })),
      roomId: resolvedRoom.roomId || null,
      roomHallNo: resolvedRoom.room?.hallNo || '',
      roomName: resolvedRoom.room?.name || '',
      currentCode: initialCode,
      currentRotation: 1,
      rotationCount,
      rotationTimeSec,
      expiresAt
    });
  } catch (err) {
    console.error('Quick Pass start error:', err);
    return next(err);
  }
}));

// Poll Quick Pass status
router.get('/status/:sessionId', authMiddleware, validate(S['GET /status/:sessionId']), asyncHandler(async (req, res, next) => {
  if (req.user.role !== 'teacher' && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only teachers and admins can view Quick Pass session status' });
  }
  try {
    const { sessionId } = req.params;
    const query = isValidObjId(sessionId)
      ? { $or: [{ _id: sessionId }, { sessionTrackId: sessionId }] }
      : { sessionTrackId: sessionId };

    const session = await M.QuickPassSession.findOne(query);
    if (!session) return res.status(404).json({ error: 'Quick Pass session not found' });

    if (!verifySessionOwner(session, req.user)) {
      return res.status(403).json({ error: 'You can only view your own Quick Pass sessions' });
    }

    const now = new Date();
    let currentCodeObj = session.codes[session.codes.length - 1];

    // Check if current rotation has expired
    if (session.active && currentCodeObj && now > currentCodeObj.expiresAt) {
      if (session.currentRotation < session.rotationCount) {
        // Auto-rotate to next rotation
        session.currentRotation += 1;
        const newCode = generate12CharCode();
        const newExpiresAt = new Date(now.getTime() + session.rotationTimeSec * 1000);
        session.codes.push({
          code: newCode,
          rotation: session.currentRotation,
          generatedAt: now,
          expiresAt: newExpiresAt
        });
        await session.save();
        currentCodeObj = session.codes[session.codes.length - 1];
        if (session.showOnBoard && session.roomId) {
          pushContextToRoomBoards(session.roomId).catch(() => {});
        }
      } else {
        // All rotations exhausted -> Session completed
        session.active = false;
        session.endedAt = now;
        await session.save();
        if (session.showOnBoard && session.roomId) {
          pushContextToRoomBoards(session.roomId).catch(() => {});
        }
      }
    }

    // Get total student count across all covered classes (primary + combined)
    const totalStudents = await countSessionStudents(M, session);

    const remainingSec = session.active && currentCodeObj
      ? Math.max(0, Math.round((new Date(currentCodeObj.expiresAt).getTime() - now.getTime()) / 1000))
      : 0;

    res.json({
      ok: true,
      sessionId: session._id,
      sessionTrackId: session.sessionTrackId,
      active: session.active,
      currentCode: currentCodeObj ? currentCodeObj.code : '',
      currentRotation: session.currentRotation,
      rotationCount: session.rotationCount,
      rotationTimeSec: session.rotationTimeSec,
      expiresAt: currentCodeObj ? currentCodeObj.expiresAt : null,
      remainingSec,
      totalStudents,
      completedCount: session.records.length,
      remainingCount: Math.max(0, totalStudents - session.records.length),
      records: session.records,
      combinedClassIds: (session.combinedClassIds || []).map(String),
      savedClassIds: (session.savedClassIds || []).map(String),
      isFinalSaved: session.isFinalSaved,
      extraPass: { used: !!session.extraPassUsed, seconds: session.extraPassSeconds || 0 },
      canOfferExtra: checkExtraPass({
        seconds: 20, extraPassUsed: session.extraPassUsed, isFinalSaved: session.isFinalSaved,
        currentRotation: session.currentRotation, rotationCount: session.rotationCount,
        rotationsFinishedAt: currentCodeObj ? currentCodeObj.expiresAt : null
      }).ok,
      serverNow: now
    });
  } catch (err) {
    console.error('Quick Pass status error:', err);
    return next(err);
  }
}));

// Rotate code manually / triggered
router.post('/rotate/:sessionId', authMiddleware, checkQuickPassGuard, validate(S['POST /rotate/:sessionId']), asyncHandler(async (req, res, next) => {
  if (req.user.role !== 'teacher' && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only teachers and admins can rotate Quick Pass codes' });
  }
  try {
    const { sessionId } = req.params;
    const query = isValidObjId(sessionId)
      ? { $or: [{ _id: sessionId }, { sessionTrackId: sessionId }] }
      : { sessionTrackId: sessionId };

    const session = await M.QuickPassSession.findOne(query);
    if (!session) return res.status(404).json({ error: 'Quick Pass session not found' });

    if (!verifySessionOwner(session, req.user)) {
      return res.status(403).json({ error: 'You can only rotate codes for your own Quick Pass sessions' });
    }

    if (!session.active) return res.status(400).json({ error: 'Session is no longer active' });

    if (session.currentRotation >= session.rotationCount) {
      session.active = false;
      session.endedAt = new Date();
      await session.save();
      if (session.showOnBoard && session.roomId) {
        pushContextToRoomBoards(session.roomId).catch(() => {});
      }
      return res.json({ ok: true, active: false, message: 'All rotations exhausted' });
    }

    session.currentRotation += 1;
    const newCode = generate12CharCode();
    const now = new Date();
    const newExpiresAt = new Date(now.getTime() + session.rotationTimeSec * 1000);
    session.codes.push({
      code: newCode,
      rotation: session.currentRotation,
      generatedAt: now,
      expiresAt: newExpiresAt
    });
    await session.save();
    if (session.showOnBoard && session.roomId) {
      pushContextToRoomBoards(session.roomId).catch(() => {});
    }

    res.json({
      ok: true,
      active: true,
      currentCode: newCode,
      currentRotation: session.currentRotation,
      rotationCount: session.rotationCount,
      expiresAt: newExpiresAt
    });
  } catch (err) {
    console.error('Quick Pass rotate error:', err);
    return next(err);
  }
}));

// Mark attendance with Quick Pass code (Student)
router.post('/mark', authMiddleware, checkQuickPassGuard, validate(S['POST /mark']), liveSessionMarkIpLimiter, liveSessionMarkLimiter, asyncHandler(async (req, res, next) => {
  if (req.user.role !== 'student') return res.status(403).json({ error: 'Students only' });

  try {
    const { code, latitude, longitude, locationAccuracy, deviceId, deviceProof } = req.body;
    if (!code) return res.status(400).json({ error: 'Please enter the Quick Pass code' });

    const cleanCode = String(code).trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleanCode.length !== 12) {
      return res.status(400).json({ error: 'Quick Pass code must be exactly 12 characters' });
    }

    if (latitude !== undefined && latitude !== null && (isNaN(Number(latitude)) || Math.abs(Number(latitude)) > 90)) {
      return res.status(400).json({ error: 'Invalid latitude coordinate' });
    }
    if (longitude !== undefined && longitude !== null && (isNaN(Number(longitude)) || Math.abs(Number(longitude)) > 180)) {
      return res.status(400).json({ error: 'Invalid longitude coordinate' });
    }

    // Resolve student record
    let student = null;
    if (req.user.trackId) student = await M.Student.findOne({ trackId: req.user.trackId });
    if (!student && req.user.username) student = await M.Student.findOne({ username: req.user.username });
    if (!student && req.user._id) student = await M.Student.findById(req.user._id);
    if (!student) return res.status(404).json({ error: 'Student profile not found' });

    // College Wi-Fi / IP check
    const allowedIps = (await getSetting('college_ips')) || [];
    if (!isCampusIpAllowed(req.ip, allowedIps)) {
      return res.status(403).json({ error: 'Must connect via College Wi-Fi network' });
    }

    // Find active QuickPassSession for this student's class (fail closed if student has no assigned class)
    const studentClassId = student.classId || student.class;
    if (!studentClassId) {
      return res.status(403).json({ error: 'No class assigned to your student profile' });
    }
    const sessionQueries = [
      { active: true },
      buildSessionClassFilter(studentClassId)
    ];

    const session = await M.QuickPassSession.findOne({ $and: mongoose.trusted(sessionQueries) }, null, { sanitizeFilter: true });
    if (!session) {
      return res.status(404).json({ error: 'No active Quick Pass session found for your class' });
    }

    // Check code validity
    const activeCodeObj = session.codes[session.codes.length - 1];
    if (!activeCodeObj || activeCodeObj.code !== cleanCode) {
      // Check if it was an older rotation code
      const olderCode = session.codes.find(c => c.code === cleanCode);
      if (olderCode) {
        return res.status(400).json({ error: 'This code has expired. Please check the screen for the current rotation code.' });
      }
      return res.status(400).json({ error: 'Invalid Quick Pass code. Please recheck.' });
    }

    // Check if rotation timer has passed
    if (new Date() > new Date(activeCodeObj.expiresAt)) {
      return res.status(400).json({ error: 'The code window has expired. Waiting for rotation.' });
    }

    // Check duplicate
    const alreadyMarked = session.records.some(r =>
      String(r.studentId) === String(student._id) ||
      (student.trackId && r.studentTrackId === student.trackId)
    );
    if (alreadyMarked) {
      return res.json({ ok: true, alreadyMarked: true, message: 'You have already marked attendance for this session.' });
    }

    // Require device identification (M12)
    const effectiveDeviceId = (deviceId || req.headers['x-device-id'] || deviceProof?.installId || '').trim();
    if (!effectiveDeviceId || effectiveDeviceId.length > 150) {
      return res.status(400).json({ error: 'Device identification is required for Quick Pass attendance verification' });
    }

    // Verify GPS coordinates, accuracy, campus geofence & classroom distance (M12)
    const attSettings = await getSetting('attendance').catch(() => ({}));
    const geoCheck = await verifyAttendanceGeofence({
      latitude,
      longitude,
      accuracy: locationAccuracy,
      session,
      attSettings
    });
    if (!geoCheck.ok) {
      return res.status(geoCheck.status || 403).json({ error: geoCheck.reason });
    }

    // Evaluate Device Trust & Risk Gate before shared-device check so we get DB-backed deviceTrackId
    const trustEval = await evaluateDeviceTrust({
      student,
      deviceProof,
      payload: { sessionTrackId: '', code: cleanCode }, // the phone knows the code, not the session, when it signs
      location: {
        latitude: latitude !== undefined ? Number(latitude) : undefined,
        longitude: longitude !== undefined ? Number(longitude) : undefined,
        accuracy: locationAccuracy !== undefined ? Number(locationAccuracy) : undefined,
        isClassroomRadiusOk: geoCheck.isClassroomRadiusOk,
        isCampusGeofenceOk: geoCheck.isCampusGeofenceOk,
        locationOk: geoCheck.locationOk
      },
      ip: req.ip,
      deviceId: effectiveDeviceId
    });

    if (!trustEval.allowed) {
      return res.status(403).json({
        error: trustEval.error,
        code: trustEval.code,
        trustScore: trustEval.trustScore,
        isLocked: trustEval.isLocked
      });
    }

    // Anti-proxy cross-device check keyed on trustedDevice.deviceTrackId & installId/deviceId (M12)
    const trustedDeviceTrackId = trustEval.security?.deviceTrackId || '';
    const proxyCheck = session.records.some(r =>
      String(r.studentId) !== String(student._id) &&
      r.status === 'completed' &&
      (
        (trustedDeviceTrackId && r.security?.deviceTrackId && r.security.deviceTrackId === trustedDeviceTrackId) ||
        (effectiveDeviceId && (r.deviceId === effectiveDeviceId || r.security?.deviceTrackId === effectiveDeviceId)) ||
        (deviceProof?.installId && (r.deviceId === deviceProof.installId || r.security?.deviceTrackId === deviceProof.installId))
      )
    );
    if (proxyCheck) {
      return res.status(403).json({ error: 'This physical device was already used by another student for this session.' });
    }

    const recordStatus = trustEval.requiresTeacherVerification ? 'pending' : 'completed';

    let studentClassName = student.className || '';
    if (!studentClassName && student.classId && isValidObjId(String(student.classId))) {
      const sCls = await M.Class.findById(student.classId).select('name').lean().catch(() => null);
      if (sCls?.name) studentClassName = sCls.name;
    }

    // Record attendance
    session.records.push({
      studentId: student._id,
      studentTrackId: student.trackId || String(student._id),
      classId: isValidObjId(String(student.classId || '')) ? student.classId : null,
      className: studentClassName,
      regNo: student.registerNo || student.regNo || '',
      studentName: student.fullName || student.name || '',
      codeUsed: cleanCode,
      rotation: session.currentRotation,
      markedAt: new Date(),
      latitude: latitude !== undefined && latitude !== null ? Number(latitude) : undefined,
      longitude: longitude !== undefined && longitude !== null ? Number(longitude) : undefined,
      locationAccuracy: locationAccuracy !== undefined && locationAccuracy !== null ? Number(locationAccuracy) : undefined,
      ipAddress: req.ip || '',
      deviceId: effectiveDeviceId,
      deviceSessionId: req.user?.sessionId || '',
      userAgent: req.headers['user-agent'] || '',
      status: recordStatus,
      security: trustEval.security
    });

    await session.save();

    if (recordStatus === 'completed' && session.showOnBoard && session.roomId) {
      const completedCount = session.records.filter(r => r.status === 'completed').length;
      pushAttendanceMarkToRoomBoards(session.roomId, {
        sessionTrackId: session.sessionTrackId,
        mode: 'quickpass',
        studentName: student.fullName || student.name || 'Student',
        maskedRegNo: maskRegNo(student.registerNo || student.regNo || ''),
        markedAt: new Date().toISOString(),
        totalMarked: completedCount
      });
    }

    res.json({
      ok: true,
      status: recordStatus,
      pendingVerification: trustEval.requiresTeacherVerification,
      requiresTeacherVerification: trustEval.requiresTeacherVerification,
      riskLevel: trustEval.security.riskLevelAtMark,
      message: trustEval.requiresTeacherVerification
        ? 'Quick Pass recorded and pending teacher verification.'
        : 'Attendance successfully marked!',
      markedAt: new Date(),
      security: trustEval.security
    });
  } catch (err) {
    console.error('Quick Pass mark error:', err);
    return next(err);
  }
}));

// Check active session for student (Student portal check)
router.get('/active', authMiddleware, validate(S['GET /active']), asyncHandler(async (req, res, next) => {
  try {
    let student = null;
    if (req.user.trackId) student = await M.Student.findOne({ trackId: req.user.trackId });
    if (!student && req.user.username) student = await M.Student.findOne({ username: req.user.username });
    if (!student && req.user._id) student = await M.Student.findById(req.user._id);
    if (!student) return res.json({ active: false });

    const studentClassId = student.classId || student.class;
    if (!studentClassId) return res.json({ active: false });

    const session = await M.QuickPassSession.findOne({
      active: true,
      ...buildSessionClassFilter(studentClassId)
    }, null, { sanitizeFilter: true }).populate('subjectId', 'name subjectCode').lean();

    if (!session) return res.json({ active: false });

    const alreadyMarked = session.records.some(r =>
      String(r.studentId) === String(student._id) ||
      (student.trackId && r.studentTrackId === student.trackId)
    );

    res.json({
      active: true,
      sessionId: session._id,
      sessionTrackId: session.sessionTrackId,
      subjectName: session.subjectId?.name || 'Subject',
      periodNumber: session.periodNumber,
      date: session.date,
      alreadyMarked
    });
  } catch (err) {
    return next(err);
  }
}));

// Add the one extra pass for latecomers (after the last rotation, once per session, 20/30/45 s)
router.post('/extra/:sessionId', authMiddleware, checkQuickPassGuard, validate(S['POST /extra/:sessionId']), attendanceUpdateLimiter, asyncHandler(async (req, res, next) => {
  if (req.user.role !== 'teacher' && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only teachers and admins can add an extra pass' });
  }
  try {
    const { sessionId } = req.params;
    const query = isValidObjId(sessionId)
      ? { $or: [{ _id: sessionId }, { sessionTrackId: sessionId }] }
      : { sessionTrackId: sessionId };
    const session = await M.QuickPassSession.findOne(query);
    if (!session) return res.status(404).json({ error: 'Quick Pass session not found' });
    if (!verifySessionOwner(session, req.user)) {
      return res.status(403).json({ error: 'You can only add an extra pass to your own Quick Pass sessions' });
    }
    const last = session.codes[session.codes.length - 1];
    const verdict = checkExtraPass({
      seconds: req.body && req.body.seconds,
      extraPassUsed: session.extraPassUsed,
      isFinalSaved: session.isFinalSaved,
      currentRotation: session.currentRotation,
      rotationCount: session.rotationCount,
      rotationsFinishedAt: last ? last.expiresAt : null
    });
    if (!verdict.ok) return res.status(verdict.status).json({ error: verdict.error, code: verdict.code });

    // Claim the single extra pass atomically so two clicks cannot open two.
    const now = new Date();
    const expiresAt = new Date(now.getTime() + verdict.seconds * 1000);
    const code = generate12CharCode();
    const claimed = await M.QuickPassSession.findOneAndUpdate(
      { _id: session._id, extraPassUsed: { $ne: true }, isFinalSaved: { $ne: true } },
      {
        $set: { extraPassUsed: true, extraPassSeconds: verdict.seconds, extraPassAt: now, active: true, endedAt: null, currentRotation: session.rotationCount + 1 },
        $push: { codes: { code, rotation: session.rotationCount + 1, generatedAt: now, expiresAt } }
      },
      { returnDocument: 'after' }
    );
    if (!claimed) return res.status(409).json({ error: 'The extra pass for this session has already been used.', code: 'already_used' });
    if (claimed.showOnBoard && claimed.roomId) {
      pushContextToRoomBoards(claimed.roomId).catch(() => {});
    }

    try {
      await logAction(
        req.user.trackId || String(req.user._id), req.user.fullName || req.user.username, req.user.role || 'teacher',
        'Quick Pass Extra Pass', `Extra pass of ${verdict.seconds}s added to Quick Pass session ${claimed.sessionTrackId}`,
        'attendance', 'info', req.ip, req.user.sessionId,
        { module: 'attendance', subType: 'extra-pass', sessionTrackId: claimed.sessionTrackId, seconds: verdict.seconds, req }
      );
    } catch (logErr) { console.error('[QuickPass Extra Log Error]:', logErr.message); }

    res.json({
      ok: true,
      active: true,
      currentCode: code,
      currentRotation: claimed.currentRotation,
      rotationCount: claimed.rotationCount,
      extraPass: { used: true, seconds: verdict.seconds },
      expiresAt,
      remainingSec: verdict.seconds
    });
  } catch (err) {
    console.error('Quick Pass extra error:', err);
    return next(err);
  }
}));

// End Quick Pass session manually
router.post('/end/:sessionId', authMiddleware, validate(S['POST /end/:sessionId']), asyncHandler(async (req, res, next) => {
  if (req.user.role !== 'teacher' && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only teachers and admins can end Quick Pass sessions' });
  }
  try {
    const { sessionId } = req.params;
    const query = isValidObjId(sessionId)
      ? { $or: [{ _id: sessionId }, { sessionTrackId: sessionId }] }
      : { sessionTrackId: sessionId };

    const session = await M.QuickPassSession.findOne(query);
    if (!session) return res.status(404).json({ error: 'Quick Pass session not found' });

    if (!verifySessionOwner(session, req.user)) {
      return res.status(403).json({ error: 'You can only end your own Quick Pass sessions' });
    }

    session.active = false;
    session.endedAt = new Date();
    await session.save();
    if (session.showOnBoard && session.roomId) {
      pushContextToRoomBoards(session.roomId).catch(() => {});
    }

    res.json({ ok: true, message: 'Quick Pass session ended' });
  } catch (err) {
    return next(err);
  }
}));

// Save Draft / Finalize
router.post('/save-draft/:sessionId', authMiddleware, validate(S['POST /save-draft/:sessionId']), asyncHandler(async (req, res, next) => {
  if (req.user.role !== 'teacher' && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only teachers and admins can save drafts' });
  }
  try {
    const { sessionId } = req.params;
    const query = isValidObjId(sessionId)
      ? { $or: [{ _id: sessionId }, { sessionTrackId: sessionId }] }
      : { sessionTrackId: sessionId };

    const session = await M.QuickPassSession.findOne(query);
    if (!session) return res.status(404).json({ error: 'Session not found' });

    if (!verifySessionOwner(session, req.user)) {
      return res.status(403).json({ error: 'You can only save drafts for your own Quick Pass sessions' });
    }
    if (session.isFinalSaved === true) {
      return res.status(409).json({ error: 'Cannot save draft on an already finalized Quick Pass session' });
    }

    session.isFinalSaved = false;
    await session.save();

    res.json({ ok: true, message: 'Draft saved', records: session.records });
  } catch (err) {
    return next(err);
  }
}));

module.exports = router;
