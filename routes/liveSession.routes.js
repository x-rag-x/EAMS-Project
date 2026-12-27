const express = require('express');
const { getSetting } = require('../utils/settingsCache');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const crypto = require('crypto');
const mongoose = require('mongoose');
const M = require('../models');
const { authMiddleware, requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/liveSession.schema');
const { liveSessionMarkLimiter, liveSessionMarkIpLimiter, attendanceUpdateLimiter } = require('../utils/rateLimiters');
const { checkExtraPass } = require('../utils/extraPass');
const { checkLiveSessionGuard } = require('../middleware/portalGuard');
const { verifyTeacherAssignment } = require('../utils/assignmentAuth');
const { isSudoAdmin } = require('../utils/access');
const { isCampusIpAllowed } = require('../utils/ipCheck');
const { logAction } = require('../utils/logAction');
const { evaluateDeviceTrust } = require('../utils/deviceTrust');
const { markLiveAttendanceByPasscode } = require('../services/liveAttendanceMark');
const { resolveSessionRoom } = require('../utils/sessionRoomResolver');
const { pushContextToRoomBoards } = require('../services/board.socket');
const { releaseForAttendance } = require('../services/boardMaterials.service');
const {
  resolveCombinedClassDocs,
  resolveSubjectDoc,
  buildSessionClassFilter
} = require('../utils/combinedClasses');

function generate12CharCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 12; i++) {
    code += chars.charAt(crypto.randomInt(0, chars.length));
  }
  return code;
}

router.post('/start', authMiddleware, checkLiveSessionGuard, validate(S['POST /start']), asyncHandler(async (req, res, next) => {
  if (req.user.role !== 'teacher' && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only teachers can start live sessions' });
  }
  try {
    const { classId, subjectId, date, attendanceMode = 'code', periodNumber = 1 } = req.body;
    const targetPeriodNumbers = Array.isArray(req.body.periodNumbers) && req.body.periodNumbers.length
      ? req.body.periodNumbers.map(Number).filter(n => !isNaN(n) && n > 0)
      : [Number(periodNumber) || 1];
    const targetPeriodNumber = targetPeriodNumbers[0] || (Number(periodNumber) || 1);
    if (!classId || !subjectId || !date) return res.status(400).json({ error: 'classId, subjectId, date required' });

    const teacherTrackId = req.user.trackId || String(req.user._id);
    const trackId = 'TR_LS_' + crypto.randomBytes(6).toString('hex').toUpperCase();

    const isValidObjId = (id) => typeof id === 'string' && mongoose.Types.ObjectId.isValid(id) && id.length === 24;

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

    // Close any existing active sessions for this teacher or any covered class
    const closeFilter = {
      $or: [
        { teacherId: req.user._id },
        { teacherTrackId },
        { classId: { $in: allClassIds } },
        { combinedClassIds: { $in: allClassIds } }
      ],
      active: true
    };
    await M.LiveSession.updateMany(closeFilter, { active: false });
    await M.ScanLiveSession.updateMany(closeFilter, { active: false });

    // 12-character alphanumeric passcode only generated for code mode
    const isCodeMode = attendanceMode !== 'qr';
    const passcode = isCodeMode ? generate12CharCode() : null;
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // minutes from now
    const qrSecret = crypto.randomBytes(24).toString('hex');

    // Fetch dynamic rotation settings from system settings
    const attConfig = (await getSetting('attendance')) || {};
    const rotCount = Math.max(1, Number(attConfig.rotationCount) || 2);
    const rotTimeSec = Math.max(10, Number(attConfig.rotationTimeSec || attConfig.qrIntervalSec) || 60);
    const resolvedRoom = await resolveSessionRoom({
      classId: targetClassId,
      date,
      periodNumber: targetPeriodNumber,
      periodNumbers: targetPeriodNumbers,
      overrideRoomId: req.body.roomId || null
    });

    const session = await M.LiveSession.create({
      trackId,
      teacherId: req.user._id,
      teacherTrackId,
      classId: targetClassId,
      combinedClassIds: allClassIds.length > 1 ? allClassIds : [],
      subjectId: targetSubjectId,
      roomId: resolvedRoom.roomId || null,
      showOnBoard: Boolean(req.body && req.body.showOnBoard && resolvedRoom.roomId),
      boardPushedAt: (req.body && req.body.showOnBoard && resolvedRoom.roomId) ? new Date() : null,
      date,
      passcode,
      attendanceMode: attendanceMode === 'qr' ? 'qr' : 'code',
      qrSecret,
      qrIntervalSec: rotTimeSec,
      expiresAt,
      active: true,
      markedStudents: []
    });

    // Mirror to ScanLiveSession for draft review and reporting
    let scanStartedAt = null;
    try {
      const scanDoc = await M.ScanLiveSession.create({
        sessionTrackId: trackId,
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
        rotationCount: rotCount,
        rotationTimeSec: rotTimeSec,
        currentRotation: 1,
        qrSecret,
        active: true,
        records: [],
        qrCodes: []
      });
      scanStartedAt = scanDoc && scanDoc.startedAt ? scanDoc.startedAt : null;
    } catch (scanErr) {
      console.warn('ScanLiveSession creation notice:', scanErr.message);
    }

    if (assignCheck && assignCheck.via === 'substitution') {
      try {
        await logAction(
          teacherTrackId,
          req.user.fullName || req.user.username,
          req.user.role || 'teacher',
          'Substitute Live Session Started',
          `Live session started via substitution for Class ${targetClassId}, Period ${periodNumber}`,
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
            sessionTrackId: session.trackId || trackId,
            req
          }
        );
      } catch (logErr) {
        console.error('[LiveSession Substitute Log Error]:', logErr.message);
      }
    }

    await releaseForAttendance({ user: req.user, classId: targetClassId, classIds: allClassIds, date, periodNumbers: targetPeriodNumbers });

    const wantShowOnBoard = Boolean(req.body && req.body.showOnBoard);
    if (wantShowOnBoard && resolvedRoom.roomId) {
      pushContextToRoomBoards(resolvedRoom.roomId).catch(() => {});
    }

    const sessionPayload = session.toObject ? session.toObject() : { ...session };
    sessionPayload.startedAt = scanStartedAt || session.createdAt || null;
    sessionPayload.combinedClassIds = allClassIds.length > 1 ? allClassIds.map(String) : [];
    sessionPayload.combinedClasses = classDocs.map(c => ({ classId: String(c._id), name: c.name || '' }));
    sessionPayload.roomHallNo = resolvedRoom.room?.hallNo || '';
    sessionPayload.roomName = resolvedRoom.room?.name || '';
    res.status(201).json(sessionPayload);
  } catch (err) {
    console.error('[LiveSession /start Error]:', err);
    return next(err);
  }
}));

router.get('/active', authMiddleware, checkLiveSessionGuard, validate(S['GET /active']), asyncHandler(async (req, res, next) => {
  if (req.user.role !== 'student') return res.status(403).json({ error: 'Students only' });
  try {
    // Find student's classId
    let student = null;
    if (req.user.trackId) student = await M.Student.findOne({ trackId: req.user.trackId });
    if (!student && req.user.username) student = await M.Student.findOne({ username: req.user.username });
    if (!student && req.user._id) student = await M.Student.findById(req.user._id);
    if (!student || !student.classId) return res.json({ active: false });

    // Find active session for this student's class (primary or combined)
    const session = await M.LiveSession.findOne({
      ...buildSessionClassFilter(student.classId),
      active: true,
      expiresAt: mongoose.trusted({ $gt: new Date() })
    }, null, { sanitizeFilter: true }).populate('subjectId', 'name').lean();
    if (!session) return res.json({ active: false });

    // Check if already marked
    const alreadyMarked = session.markedStudents.some(s => String(s.studentId) === String(student._id));

    res.json({ active: true, sessionId: session._id, subjectName: session.subjectId?.name || 'Subject', alreadyMarked });
  } catch (e) { return next(e); }
}));

router.post('/mark', authMiddleware, checkLiveSessionGuard, validate(S['POST /mark']), liveSessionMarkIpLimiter, liveSessionMarkLimiter, asyncHandler(markLiveAttendanceByPasscode));

/** When the scheduled rotations end for a QR live session, and what the extra pass looks like. */
function describeExtra(session, scanDoc) {
  const rotationCount = (scanDoc && scanDoc.rotationCount) || 2;
  const intervalSec = session.qrIntervalSec || (scanDoc && scanDoc.rotationTimeSec) || 60;
  const startMs = scanDoc && scanDoc.startedAt ? new Date(scanDoc.startedAt).getTime() : new Date(session.createdAt || Date.now()).getTime();
  const rotationsFinishedAt = new Date(startMs + rotationCount * intervalSec * 1000);
  const used = !!(scanDoc && scanDoc.extraPassUsed);
  const endsAt = scanDoc && scanDoc.extraPassEndsAt ? new Date(scanDoc.extraPassEndsAt) : null;
  const canOfferExtra = session.attendanceMode === 'qr' && checkExtraPass({
    seconds: 20,
    extraPassUsed: used,
    isFinalSaved: !!(scanDoc && scanDoc.isFinalSaved),
    currentRotation: rotationCount,
    rotationCount,
    rotationsFinishedAt
  }).ok;
  return {
    rotationCount,
    rotationsFinishedAt,
    canOfferExtra,
    extraPass: {
      used,
      seconds: (scanDoc && scanDoc.extraPassSeconds) || 0,
      endsAt,
      remainingSec: endsAt ? Math.max(0, Math.round((endsAt.getTime() - Date.now()) / 1000)) : 0
    }
  };
}

// Add the one extra QR window for latecomers (after the last rotation, once per session, 20/30/45 s)
router.post('/extra/:id', authMiddleware, checkLiveSessionGuard, validate(S['POST /extra/:id']), attendanceUpdateLimiter, asyncHandler(async (req, res, next) => {
  if (req.user.role !== 'teacher' && req.user.role !== 'admin') return res.status(403).json({ error: 'Teachers only' });
  try {
    const teacherTrackId = req.user.trackId || String(req.user._id);
    const idParam = req.params.id;
    const idQueries = [{ trackId: idParam }];
    if (typeof idParam === 'string' && mongoose.Types.ObjectId.isValid(idParam) && idParam.length === 24) {
      idQueries.unshift({ _id: idParam });
    }
    const query = { $or: mongoose.trusted(idQueries) };
    if (!isSudoAdmin(req.user)) query.$and = mongoose.trusted([{ $or: [{ teacherId: req.user._id }, { teacherTrackId }] }]);
    const session = await M.LiveSession.findOne(query, null, { sanitizeFilter: true });
    if (!session) return res.status(404).json({ error: 'Session not found' });
    if (session.attendanceMode !== 'qr') return res.status(400).json({ error: 'An extra pass is available for Scan Live sessions only.' });

    const scanDoc = await M.ScanLiveSession.findOne({ sessionTrackId: session.trackId }, null, { sanitizeFilter: true });
    if (!scanDoc) return res.status(404).json({ error: 'Scan Live session record not found' });

    const info = describeExtra(session, scanDoc.toObject());
    const verdict = checkExtraPass({
      seconds: req.body && req.body.seconds,
      extraPassUsed: scanDoc.extraPassUsed,
      isFinalSaved: scanDoc.isFinalSaved,
      currentRotation: info.rotationCount,
      rotationCount: info.rotationCount,
      rotationsFinishedAt: info.rotationsFinishedAt
    });
    if (!verdict.ok) return res.status(verdict.status).json({ error: verdict.error, code: verdict.code });

    // Claim the single extra pass atomically, then open a genuinely new QR (new secret) for that long.
    const now = new Date();
    const endsAt = new Date(now.getTime() + verdict.seconds * 1000);
    const newSecret = crypto.randomBytes(24).toString('hex');
    const claimed = await M.ScanLiveSession.findOneAndUpdate(
      { _id: scanDoc._id, extraPassUsed: { $ne: true }, isFinalSaved: { $ne: true } },
      { $set: { extraPassUsed: true, extraPassSeconds: verdict.seconds, extraPassAt: now, extraPassEndsAt: endsAt, active: true, endedAt: null, qrSecret: newSecret, currentRotation: info.rotationCount + 1 } },
      { returnDocument: 'after' }
    );
    if (!claimed) return res.status(409).json({ error: 'The extra pass for this session has already been used.', code: 'already_used' });
    await M.LiveSession.updateOne({ _id: session._id }, { $set: { active: true, qrSecret: newSecret, expiresAt: endsAt } });
    if (session.showOnBoard && session.roomId) {
      pushContextToRoomBoards(session.roomId).catch(() => {});
    }

    try {
      await logAction(
        teacherTrackId, req.user.fullName || req.user.username, req.user.role || 'teacher',
        'Scan Live Extra Pass', 'Extra pass of ' + verdict.seconds + 's added to Scan Live session ' + session.trackId,
        'attendance', 'info', req.ip, req.user.sessionId,
        { module: 'attendance', subType: 'extra-pass', sessionTrackId: session.trackId, seconds: verdict.seconds, req }
      );
    } catch (logErr) { console.error('[LiveSession Extra Log Error]:', logErr.message); }

    res.json({ ok: true, active: true, extraPass: { used: true, seconds: verdict.seconds, endsAt, remainingSec: verdict.seconds } });
  } catch (err) {
    console.error('[LiveSession /extra Error]:', err);
    return next(err);
  }
}));

router.get('/status/:id', authMiddleware, checkLiveSessionGuard, validate(S['GET /status/:id']), asyncHandler(async (req, res, next) => {
  if (req.user.role !== 'teacher' && req.user.role !== 'admin') return res.status(403).json({ error: 'Teachers only' });
  try {
    const teacherTrackId = req.user.trackId || String(req.user._id);
    const idParam = req.params.id;
    const idQueries = [{ trackId: idParam }];
    if (typeof idParam === 'string' && mongoose.Types.ObjectId.isValid(idParam) && idParam.length === 24) {
      idQueries.unshift({ _id: idParam });
    }
    const query = { $or: idQueries };
    if (!isSudoAdmin(req.user)) {
      query.$and = [
        { $or: [{ teacherId: req.user._id }, { teacherTrackId }] }
      ];
    }
    const session = await M.LiveSession.findOne(query);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    
    const qrParticipation = await M.LiveSessionsAtt.find({
      sessionTrackId: session.trackId
    }).select('studentId studentTrackId classId className studentName regNo status qrWindowType markedAt verificationCompletedAt verificationDetails latitude longitude locationAccuracy deviceId').lean();

    const scanDoc = await M.ScanLiveSession.findOne({ sessionTrackId: session.trackId })
      .select('startedAt rotationCount rotationTimeSec extraPassUsed extraPassSeconds extraPassEndsAt isFinalSaved combinedClassIds savedClassIds').lean();
    const extraInfo = describeExtra(session, scanDoc);

    res.json({
      extraPass: extraInfo.extraPass,
      canOfferExtra: extraInfo.canOfferExtra,
      rotationCount: extraInfo.rotationCount,
      rotationsFinishedAt: extraInfo.rotationsFinishedAt,
      combinedClassIds: ((scanDoc && scanDoc.combinedClassIds) || session.combinedClassIds || []).map(String),
      savedClassIds: ((scanDoc && scanDoc.savedClassIds) || []).map(String),
      isFinalSaved: !!(scanDoc && scanDoc.isFinalSaved),
      serverNow: new Date(),
      active: session.active,
      passcode: session.attendanceMode === 'code' ? session.passcode : null, // Omit passcode for QR mode
      attendanceMode: session.attendanceMode || 'code',
      qrIntervalSec: session.qrIntervalSec || 15,
      trackId: session.trackId,
      expiresAt: session.expiresAt,
      markedStudents: session.markedStudents,
      qrParticipation: qrParticipation || []
    });
  } catch (err) {
    console.error('[LiveSession /status Error]:', err);
    return next(err);
  }
}));

router.post('/push-board/:id', authMiddleware, checkLiveSessionGuard, requireRole('teacher', 'admin', 'sudo', 'hod', 'principal'), validate(S['POST /push-board/:id']), asyncHandler(async (req, res, next) => {
  try {
    const id = req.params.id;
    const isValidObjId = mongoose.Types.ObjectId.isValid(id);
    const session = await M.LiveSession.findOne(isValidObjId ? { _id: id } : { trackId: id });
    if (!session) return res.status(404).json({ error: 'Live session not found.' });

    const callerId = String(req.user.trackId || req.user._id || '');
    const isOwner = (session.teacherTrackId && String(session.teacherTrackId) === callerId) ||
                    (session.teacherId && String(session.teacherId) === String(req.user._id || ''));
    const isPrivileged = Boolean(req.user.isSudoAdmin || req.user.isPrincipal || req.user.role === 'sudo' || req.user.role === 'principal');
    if (!isOwner && !isPrivileged) {
      return res.status(403).json({ error: 'Forbidden: Only the session owner or an institution administrator can push this session to a Smart Board.' });
    }

    const targetShow = req.body && typeof req.body.showOnBoard === 'boolean' ? req.body.showOnBoard : true;
    let targetRoomId = (req.body && req.body.roomId) || session.roomId || null;
    if (!targetRoomId && targetShow) {
      const resolved = await resolveSessionRoom({
        classId: session.classId,
        date: session.date,
        periodNumber: session.periodNumber,
        periodNumbers: session.periodNumbers
      });
      targetRoomId = resolved.roomId || null;
    }
    if (targetShow && !targetRoomId) {
      return res.status(400).json({ error: 'No classroom is mapped to this period/session to push to a Smart Board.' });
    }

    session.roomId = targetRoomId || session.roomId;
    session.showOnBoard = targetShow;
    session.boardPushedAt = targetShow ? new Date() : null;
    await session.save();

    if (session.roomId) {
      pushContextToRoomBoards(session.roomId).catch(() => {});
    }

    res.json({ ok: true, showOnBoard: session.showOnBoard, roomId: session.roomId || null });
  } catch (err) {
    return next(err);
  }
}));

router.post('/end/:id', authMiddleware, checkLiveSessionGuard, validate(S['POST /end/:id']), asyncHandler(async (req, res, next) => {
  if (req.user.role !== 'teacher' && req.user.role !== 'admin') return res.status(403).json({ error: 'Teachers only' });
  try {
    const teacherTrackId = req.user.trackId || String(req.user._id);
    const idParam = req.params.id;
    const idQueries = [{ trackId: idParam }];
    if (typeof idParam === 'string' && mongoose.Types.ObjectId.isValid(idParam) && idParam.length === 24) {
      idQueries.unshift({ _id: idParam });
    }
    const teacherFilter = isSudoAdmin(req.user) ? {} : { $or: [{ teacherId: req.user._id }, { teacherTrackId }] };

    const [endedLive] = await Promise.all([
      M.LiveSession.findOneAndUpdate({
        $and: [
          { $or: idQueries },
          teacherFilter
        ].filter(q => Object.keys(q).length > 0)
      }, { active: false }, { returnDocument: 'after' }),
      M.ScanLiveSession.findOneAndUpdate({
        $and: [
          { $or: [{ sessionTrackId: idParam }, { _id: idParam }] },
          teacherFilter
        ].filter(q => Object.keys(q).length > 0)
      }, { active: false, endedAt: new Date() })
    ]);
    if (endedLive && endedLive.showOnBoard && endedLive.roomId) {
      pushContextToRoomBoards(endedLive.roomId).catch(() => {});
    }
    res.json({ success: true });
  } catch (err) {
    console.error('[LiveSession /end Error]:', err);
    return next(err);
  }
}));

module.exports = router;
