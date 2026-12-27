const express = require('express');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const QRCode = require('qrcode');
const M = require('../models');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/qrAttendance.schema');
const { isSudoAdmin } = require('../utils/access');
const { qrAttendanceLimiter, qrAttendanceIpLimiter } = require('../utils/rateLimiters');
const { checkLiveSessionGuard } = require('../middleware/portalGuard');
const { getSetting } = require('../utils/settingsCache');
const { isCampusIpAllowed } = require('../utils/ipCheck');
const { logAction } = require('../utils/logAction');
const { evaluateDeviceTrust } = require('../utils/deviceTrust');
const { verifyAttendanceGeofence } = require('../utils/geofence');
const { verifySessionOwner } = require('../utils/assignmentAuth');
const { maskRegNo } = require('../utils/sessionRoomResolver');
const { sessionCoversStudentClass, isValidObjId } = require('../utils/combinedClasses');
const { pushContextToRoomBoards, pushAttendanceMarkToRoomBoards } = require('../services/board.socket');
const {
  encryptQrPayload,
  decryptQrPayload,
  getQrWindowInfo,
  verifyQrToken,
  DEFAULT_QR_INTERVAL_SEC,
  DEFAULT_GRACE_PERIOD_SEC,
  encryptSid,
  decryptSid,
  encryptQid,
  decryptQid,
  encryptTime,
  decryptTime
} = require('../utils/qrCrypto');

function haversineDistance(lat1, lon1, lat2, lon2) {
  const R = 6371000; // Earth radius in meters
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * GET /api/qr-attendance/generate-qr
 * Generate QR code image from text data
 */
router.get('/generate-qr', authMiddleware, validate(S['GET /generate-qr']), qrAttendanceLimiter, async (req, res) => {
  try {
    if (!req.user || req.user.role === 'student') {
      return res.status(403).json({ error: 'Authorized staff only' });
    }
    const { data, size } = req.query;

    if (!data || typeof data !== 'string' || !data.trim()) {
      return res.status(400).json({ error: 'Missing data parameter' });
    }

    if (data.length > 2048) {
      return res.status(400).json({ error: 'Data parameter exceeds maximum allowed length of 2048 characters' });
    }

    const parsedSize = parseInt(size, 10);
    const qrSize = Math.min(Math.max(!isNaN(parsedSize) ? parsedSize : 300, 100), 1000);

    // Generate QR code as PNG buffer
    const qrImage = await QRCode.toBuffer(data, {
      errorCorrectionLevel: 'H',
      type: 'png',
      width: qrSize,
      margin: 2,
      color: {
        dark: '#000000',
        light: '#FFFFFF'
      }
    });

    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.send(qrImage);
  } catch (err) {
    console.error('[Generate QR Error]:', err);
    res.status(500).json({ error: 'Failed to generate QR code image' });
  }
});

/**
 * GET /api/qr-attendance/qr-data/:sessionId
 * Teacher endpoint: Generates active encrypted QR code URL and rotation details
 */
router.get('/qr-data/:sessionId', authMiddleware, validate(S['GET /qr-data/:sessionId']), async (req, res) => {
  try {
    if (req.user.role !== 'teacher' && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Teachers only' });
    }

    const teacherTrackId = req.user.trackId || String(req.user._id);
    const idParam = req.params.sessionId;
    const idQueries = [{ trackId: idParam }];
    const mongoose = require('mongoose');
    if (typeof idParam === 'string' && mongoose.Types.ObjectId.isValid(idParam) && idParam.length === 24) {
      idQueries.unshift({ _id: idParam });
    }
    const session = await M.LiveSession.findOne({
      $and: mongoose.trusted([
        { $or: idQueries },
        isSudoAdmin(req.user) ? {} : { $or: [{ teacherId: req.user._id }, { teacherTrackId }] }
      ])
    }, null, { sanitizeFilter: true });

    if (!session) {
      return res.status(404).json({ error: 'Live session not found' });
    }

    if (!session.active || session.expiresAt < new Date()) {
      return res.json({ active: false, error: 'Session is no longer active' });
    }

    const scanSession = await M.ScanLiveSession.findOne({ sessionTrackId: session.trackId }, null, { sanitizeFilter: true }).lean();
    const rotCount = scanSession?.rotationCount || 2;
    const rotTimeSec = session.qrIntervalSec || scanSession?.rotationTimeSec || DEFAULT_QR_INTERVAL_SEC;

    const startTime = scanSession?.startedAt ? new Date(scanSession.startedAt).getTime() : new Date(session.createdAt || Date.now()).getTime();
    const elapsedTotalSec = Math.max(0, Math.floor((Date.now() - startTime) / 1000));
    const currentRotation = (scanSession && scanSession.extraPassUsed) ? rotCount + 1 : Math.min(rotCount, Math.floor(elapsedTotalSec / rotTimeSec) + 1);
    const extraEndsAt = scanSession && scanSession.extraPassUsed && scanSession.extraPassEndsAt ? new Date(scanSession.extraPassEndsAt) : null;
    const isExpired = extraEndsAt ? Date.now() >= extraEndsAt.getTime() : elapsedTotalSec >= (rotCount * rotTimeSec);

    if (isExpired) {
      await Promise.all([
        M.LiveSession.updateOne({ _id: session._id }, { active: false }),
        M.ScanLiveSession.updateOne({ sessionTrackId: session.trackId }, { active: false, endedAt: new Date() })
      ]);
      if (session.showOnBoard && session.roomId) {
        pushContextToRoomBoards(session.roomId).catch(() => {});
      }
      return res.json({ active: false, error: 'Session rotation time completed', expired: true });
    }

    const intervalSec = rotTimeSec;
    // BUG-098: Anchor QR windows to session startTime so each rotation lasts the full intervalSec
    const windowInfo = getQrWindowInfo(session.qrSecret, intervalSec, DEFAULT_GRACE_PERIOD_SEC, Date.now(), startTime);

    const encSid = encryptSid(session.trackId);
    const encQid = encryptQid(windowInfo.currentQrTrackId);
    const qrPath = `/attendance?sid=${encodeURIComponent(encSid)}&qid=${encodeURIComponent(encQid)}`;

    // Build full QR URL with production domain or incoming request host
    const cfg = require('../config');
    const reqHost = req.get('host');
    let baseUrl = cfg.PRODUCTION_DOMAIN || (reqHost ? `${req.protocol}://${reqHost}` : `http://localhost:${cfg.PORT || 3000}`);
    if (baseUrl && !baseUrl.startsWith('http://') && !baseUrl.startsWith('https://')) {
      baseUrl = 'http://' + baseUrl;
    }
    const fullQrUrl = baseUrl + qrPath;

    // The windows still to come in this session, so the teacher's screen keeps rotating if its network drops.
    // Each one is only valid inside its own window (verifyQrToken), and only the session's teacher gets here.
    const stepMs = intervalSec * 1000;
    const lastMs = extraEndsAt ? extraEndsAt.getTime() : startTime + rotCount * stepMs;
    const ahead = [];
    for (let at = startTime + (windowInfo.currentWindowIndex + 1) * stepMs; at < lastMs && ahead.length < 10; at += stepMs) {
      const id = getQrWindowInfo(session.qrSecret, intervalSec, DEFAULT_GRACE_PERIOD_SEC, at + 1, startTime).currentQrTrackId;
      ahead.push({ qrTrackId: id, qrUrl: `/attendance?sid=${encodeURIComponent(encSid)}&qid=${encodeURIComponent(encryptQid(id))}`, startsInMs: at - Date.now() });
    }

    // Get current counts
    const [completedCount, pendingCount] = await Promise.all([
      M.LiveSessionsAtt.countDocuments({ sessionTrackId: session.trackId, status: 'completed' }),
      M.LiveSessionsAtt.countDocuments({ sessionTrackId: session.trackId, status: 'pending' })
    ]);

    res.json({
      active: true,
      sessionTrackId: session.trackId,
      qrUrl: qrPath,
      fullQrUrl: fullQrUrl,
      qrTrackId: windowInfo.currentQrTrackId,
      previousQrTrackId: windowInfo.previousQrTrackId,
      expiresInMs: windowInfo.expiresInMs,
      windowElapsedSec: windowInfo.windowElapsedSec,
      intervalSec: windowInfo.intervalSec,
      currentRotation: currentRotation,
      totalRotations: (scanSession && scanSession.extraPassUsed) ? rotCount + 1 : rotCount,
      rotationCount: rotCount,
      extraPass: extraEndsAt ? { used: true, seconds: scanSession.extraPassSeconds || 0, endsAt: extraEndsAt, remainingSec: Math.max(0, Math.round((extraEndsAt.getTime() - Date.now()) / 1000)) } : { used: false, seconds: 0, endsAt: null, remainingSec: 0 },
      rotationsEndAt: new Date(startTime + rotCount * rotTimeSec * 1000),
      endsInMs: Math.max(0, lastMs - Date.now()),
      ahead,
      serverNow: new Date(),
      completedCount,
      pendingCount,
      totalParticipants: completedCount + pendingCount
    });
  } catch (err) {
    console.error('[QR Data Error]:', err);
    res.status(500).json({ error: 'Failed to generate QR data' });
  }
});

/**
 * POST /api/qr-attendance/save-draft/:sessionId
 * Teacher endpoint: Persists current scan live participation state as a draft in database
 */
router.post('/save-draft/:sessionId', authMiddleware, validate(S['POST /save-draft/:sessionId']), async (req, res) => {
  try {
    if (req.user.role !== 'teacher' && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Teachers only' });
    }
    const idParam = req.params.sessionId;
    const query = { $or: [{ sessionTrackId: idParam }, { trackId: idParam }] };
    const mongoose = require('mongoose');
    if (typeof idParam === 'string' && mongoose.Types.ObjectId.isValid(idParam) && idParam.length === 24) {
      query.$or.unshift({ _id: idParam });
    }
    const scanSession = await M.ScanLiveSession.findOne(query);
    if (!scanSession) {
      return res.status(404).json({ error: 'Live scan session not found' });
    }
    if (!verifySessionOwner(scanSession, req.user)) {
      return res.status(403).json({ error: 'You can only save drafts for your own live scan sessions' });
    }
    scanSession.isDraftSaved = true;
    await scanSession.save();
    res.json({ ok: true, success: true, message: 'Draft saved' });
  } catch (err) {
    console.error('[QR Save Draft Error]:', err);
    res.status(500).json({ error: 'Failed to save draft' });
  }
});

/**
 * POST /api/qr-attendance/log-loaded
 * Teacher endpoint: Creates an audit log entry when QR code is successfully rendered and ready for scanning
 */
router.post('/log-loaded', authMiddleware, validate(S['POST /log-loaded']), async (req, res) => {
  try {
    if (req.user.role !== 'teacher' && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Teachers only' });
    }

    const { sessionTrackId, qrTrackId, loadedAt, intervalSec } = req.body;
    const cleanLoadedAt = loadedAt ? new Date(loadedAt) : new Date();
    const timeStr = cleanLoadedAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Kolkata' });

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name || req.user.username,
      req.user.role,
      'QR Code Displayed & Ready',
      `Live QR code displayed and ready for student scanning (Session: ${sessionTrackId || '—'}, Token: ${qrTrackId || '—'}, Duration: ${intervalSec || 20}s) at ${timeStr}`,
      'attendance',
      'info',
      req.ip,
      req.user.sessionId,
      {
        module: 'teacher',
        subType: 'qr-attendance',
        trackId: qrTrackId,
        sessionTrackId: sessionTrackId
      }
    );

    res.json({ ok: true, loadedAt: cleanLoadedAt });
  } catch (err) {
    console.error('[QR Log Loaded Error]:', err);
    res.status(500).json({ error: 'Failed to log QR load' });
  }
});

/**
 * POST /api/qr-attendance/decrypt-params
 * Authenticated student endpoint: Decrypts URL params (sid, qid, t) and verifies active session
 */
router.post('/decrypt-params', authMiddleware, validate(S['POST /decrypt-params']), async (req, res) => {
  try {
    if (req.user.role !== 'student') {
      return res.status(403).json({ error: 'Students only' });
    }

    const { sid, qid, t } = req.body;
    if (!sid || !qid) {
      return res.status(400).json({ error: 'Session and QR tracking parameters are required' });
    }

    const sessionTrackId = decryptSid(sid);
    const qrTrackId = decryptQid(qid);
    let loginTime = null;
    if (t) {
      const decT = decryptTime(t);
      if (decT) {
        const numT = Number(decT);
        loginTime = !isNaN(numT) ? new Date(numT).toISOString() : new Date(decT).toISOString();
      }
    }

    if (!sessionTrackId || !qrTrackId) {
      return res.status(400).json({ error: 'Invalid or corrupted QR parameters' });
    }

    const session = await M.LiveSession.findOne({ trackId: sessionTrackId }, null, { sanitizeFilter: true });
    if (!session) {
      return res.status(404).json({ error: 'Live session not found' });
    }

    if (!session.active) {
      return res.status(400).json({ error: 'This attendance session has already ended' });
    }

    if (session.expiresAt && session.expiresAt < new Date()) {
      return res.status(400).json({ error: 'This attendance session has expired' });
    }

    res.json({
      success: true,
      sessionTrackId,
      qrTrackId,
      loginTime,
      active: session.active
    });
  } catch (err) {
    console.error('[QR Decrypt Params Error]:', err);
    res.status(500).json({ error: 'Failed to decrypt QR parameters' });
  }
});

/**
 * POST /api/qr-attendance/submit
 * Student single attendance submission endpoint:
 * Creates draft (pending) record, executes server validations, updates to completed if valid.
 */
router.post('/submit', authMiddleware, checkLiveSessionGuard, validate(S['POST /submit']), qrAttendanceIpLimiter, qrAttendanceLimiter, async (req, res) => {
  try {
    if (req.user.role !== 'student') {
      return res.status(403).json({ error: 'Students only' });
    }

    const {
      sessionTrackId: rawSessionTrackId,
      qrTrackId: rawQrTrackId,
      latitude,
      longitude,
      accuracy,
      deviceId,
      loginTime: rawLoginTime,
      t: rawT,
      deviceProof
    } = req.body;

    if (!rawSessionTrackId || !rawQrTrackId) {
      return res.status(400).json({ error: 'Session and QR tracking tokens are required' });
    }

    if (typeof rawSessionTrackId !== 'string' || rawSessionTrackId.length > 300 ||
        typeof rawQrTrackId !== 'string' || rawQrTrackId.length > 300) {
      return res.status(400).json({ error: 'Invalid token payload format' });
    }

    if (deviceId && (typeof deviceId !== 'string' || deviceId.length > 150)) {
      return res.status(400).json({ error: 'Invalid device identifier (max 150 characters)' });
    }

    if (latitude !== undefined && latitude !== null && (isNaN(Number(latitude)) || Math.abs(Number(latitude)) > 90)) {
      return res.status(400).json({ error: 'Latitude must be a valid coordinate between -90 and 90' });
    }

    if (longitude !== undefined && longitude !== null && (isNaN(Number(longitude)) || Math.abs(Number(longitude)) > 180)) {
      return res.status(400).json({ error: 'Longitude must be a valid coordinate between -180 and 180' });
    }

    // Resolve student document
    let student = null;
    if (req.user.trackId) student = await M.Student.findOne({ trackId: req.user.trackId });
    if (!student && req.user.username) student = await M.Student.findOne({ username: req.user.username });
    if (!student && req.user._id) student = await M.Student.findById(req.user._id);
    if (!student) {
      return res.status(404).json({ error: 'Student profile not found' });
    }

    // Decrypt parameters if encrypted
    let sessionTrackId = rawSessionTrackId;
    if (rawSessionTrackId.includes('.')) {
      const dec = decryptSid(rawSessionTrackId) || decryptQrPayload(rawSessionTrackId);
      if (dec) sessionTrackId = dec;
    }

    let qrTrackId = rawQrTrackId;
    if (rawQrTrackId.includes('.')) {
      const dec = decryptQid(rawQrTrackId) || decryptQrPayload(rawQrTrackId);
      if (dec) qrTrackId = dec;
    }

    let parsedLoginTime = null;
    if (rawLoginTime) {
      const d = new Date(rawLoginTime);
      if (!isNaN(d.getTime())) parsedLoginTime = d;
    } else if (rawT) {
      const decT = decryptTime(rawT);
      if (decT) {
        const numT = Number(decT);
        const d = new Date(!isNaN(numT) ? numT : decT);
        if (!isNaN(d.getTime())) parsedLoginTime = d;
      }
    }

    const studentTrackId = student.trackId || String(student._id);
    const regNo = student.registerNo || student.regNo || '';
    const studentName = student.fullName || student.name || student.username || '';

    // Check for existing completed participation attempt before any mutation (L8: check first, write later)
    const existingCompleted = await M.LiveSessionsAtt.findOne({
      sessionTrackId,
      studentId: student._id,
      status: 'completed'
    }).lean();

    if (existingCompleted) {
      return res.json({
        success: true,
        status: 'completed',
        alreadyMarked: true,
        message: 'Attendance participation has already been verified and saved.'
      });
    }

    // College network, as for Quick Pass. Checked only when addresses are set in Settings, so scanning works in a college that has none.
    const collegeIps = (await getSetting('college_ips')) || [];
    if (Array.isArray(collegeIps) && collegeIps.length && !isCampusIpAllowed(req.ip, collegeIps)) {
      return res.status(403).json({ error: 'Must connect via College Wi-Fi network', code: 'NOT_CAMPUS' });
    }

    const effectiveDeviceId = (deviceId || req.headers['x-device-id'] || deviceProof?.installId || '').trim();
    const verification = {
      authOk: true,
      sessionOk: false,
      qrOk: false,
      expiryOk: false,
      deviceOk: false,
      duplicateOk: true,
      locationOk: false,
      failReason: ''
    };

    // Session & enrollment check
    const liveSession = await M.LiveSession.findOne({ trackId: sessionTrackId }, null, { sanitizeFilter: true });
    if (!liveSession) {
      verification.failReason = 'Live session not found';
    } else if (!liveSession.active) {
      verification.failReason = 'Live session has ended';
    } else if (liveSession.expiresAt < new Date()) {
      verification.failReason = 'Live session expired';
    } else if (liveSession.classId) {
      const enrolled = await sessionCoversStudentClass(M, liveSession, student);
      if (enrolled) {
        verification.sessionOk = true;
      } else {
        verification.failReason = 'Live session does not belong to your enrolled class';
      }
    } else {
      verification.sessionOk = true;
    }

    // Geolocation, accuracy, campus geofence & classroom distance check (M12)
    let geoCheck = { ok: false, status: 403, isClassroomRadiusOk: false, isCampusGeofenceOk: false, locationOk: false, reason: verification.failReason };
    if (verification.sessionOk && liveSession) {
      geoCheck = await verifyAttendanceGeofence({
        latitude,
        longitude,
        accuracy,
        session: liveSession
      });
      verification.locationOk = geoCheck.ok;
      if (!geoCheck.ok && !verification.failReason) {
        verification.failReason = geoCheck.reason;
      }
    }

    // QR Token and Expiry with Grace Period check
    let qrVerification = { valid: false, type: 'invalid' };
    if (verification.sessionOk && liveSession) {
      const scanMeta = await M.ScanLiveSession.findOne({ sessionTrackId: liveSession.trackId }).select('startedAt').lean().catch(() => null);
      const qrStartMs = scanMeta?.startedAt ? new Date(scanMeta.startedAt).getTime() : new Date(liveSession.createdAt || Date.now()).getTime();
      qrVerification = verifyQrToken(
        qrTrackId,
        liveSession.qrSecret,
        liveSession.qrIntervalSec || DEFAULT_QR_INTERVAL_SEC,
        DEFAULT_GRACE_PERIOD_SEC,
        Date.now(),
        qrStartMs
      );
      verification.qrOk = qrVerification.valid;
      verification.expiryOk = qrVerification.valid;
      if (!qrVerification.valid && !verification.failReason) {
        verification.failReason = qrVerification.reason || 'Invalid or expired QR code';
      }
    }

    // Check required device identifier before evaluation
    if (!effectiveDeviceId || effectiveDeviceId.length > 150) {
      verification.deviceOk = false;
      if (!verification.failReason) {
        verification.failReason = 'Device identification is required for QR attendance verification';
      }
    }

    // Evaluate Device Trust & Risk Gate before writing any attendance record (M12/L8)
    const trustEval = await evaluateDeviceTrust({
      student,
      deviceProof,
      payload: { sessionTrackId: rawSessionTrackId, qrTrackId: rawQrTrackId }, // signed as sent (a scanned QR carries them encrypted)
      location: {
        latitude: latitude !== undefined && latitude !== null ? Number(latitude) : undefined,
        longitude: longitude !== undefined && longitude !== null ? Number(longitude) : undefined,
        accuracy: accuracy !== undefined && accuracy !== null ? Number(accuracy) : undefined,
        isClassroomRadiusOk: geoCheck.isClassroomRadiusOk,
        isCampusGeofenceOk: geoCheck.isCampusGeofenceOk,
        locationOk: verification.locationOk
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

    // Cross-device and One-device Restriction keyed on trustedDevice.deviceTrackId & installId (M12)
    const trustedDeviceTrackId = trustEval.security?.deviceTrackId || '';
    if (verification.sessionOk && verification.qrOk && effectiveDeviceId && effectiveDeviceId.length <= 150) {
      const proxyOr = [
        { deviceId: effectiveDeviceId },
        { 'security.deviceTrackId': effectiveDeviceId }
      ];
      if (trustedDeviceTrackId) {
        proxyOr.push({ 'security.deviceTrackId': trustedDeviceTrackId });
        proxyOr.push({ deviceId: trustedDeviceTrackId });
      }
      if (deviceProof?.installId) {
        proxyOr.push({ 'security.deviceTrackId': deviceProof.installId });
        proxyOr.push({ deviceId: deviceProof.installId });
      }
      const proxyCheck = await M.LiveSessionsAtt.findOne({
        sessionTrackId,
        studentId: { $ne: student._id },
        status: 'completed',
        $or: proxyOr
      });

      if (proxyCheck) {
        verification.deviceOk = false;
        verification.failReason = 'This physical device was already used by another student for this session';
        try {
          const studentA = student;
          const studentB = await M.Student.findOne({ trackId: proxyCheck.studentTrackId }).lean();
          if (studentA && studentB) {
            const existingCase = await M.DeviceShareCase.findOne({
              'students.studentId': { $all: [studentA._id, studentB._id] },
              status: 'OPEN'
            });
            if (!existingCase) {
              await M.DeviceShareCase.create({
                students: [
                  { studentId: studentA._id, studentTrackId: studentA.trackId, studentName: studentA.fullName || studentA.name, regNo: studentA.registerNo, deptId: studentA.deptId, classId: studentA.classId },
                  { studentId: studentB._id, studentTrackId: studentB.trackId, studentName: studentB.fullName || studentB.name, regNo: studentB.registerNo, deptId: studentB.deptId, classId: studentB.classId }
                ],
                deptId: studentA.deptId || studentB.deptId,
                detectionSource: 'ATTENDANCE',
                signals: {
                  installId: effectiveDeviceId,
                  deviceTrackId: trustedDeviceTrackId || undefined,
                  sessionTrackId: sessionTrackId,
                  ip: req.ip,
                  details: 'Multiple students marked attendance in same live session from same device'
                },
                status: 'OPEN'
              });
            }
          }
        } catch (caseErr) {
          console.warn('[DeviceShareCase Attendance Warning]:', caseErr.message);
        }
      } else {
        verification.deviceOk = true;
      }
    }

    verification.deviceRegisteredOk = trustEval.deviceRegisteredOk;
    verification.trustOk = trustEval.trustOk;
    verification.riskOk = trustEval.riskOk;

    const allQrPassed =
      verification.authOk &&
      verification.sessionOk &&
      verification.qrOk &&
      verification.expiryOk &&
      verification.deviceOk &&
      verification.duplicateOk &&
      verification.locationOk;

    // L8: Refuse failed/invalid attempts before persisting any LiveSessionsAtt document
    if (!allQrPassed) {
      const failStatus = !liveSession
        ? 404
        : ((!effectiveDeviceId || effectiveDeviceId.length > 150 || geoCheck.status === 400) ? 400 : 403);
      return res.status(failStatus).json({
        error: verification.failReason || 'QR verification failed',
        verification
      });
    }

    const finalStatus = trustEval.requiresTeacherVerification ? 'pending' : 'completed';
    const failReason = trustEval.requiresTeacherVerification
      ? (trustEval.security.riskReasons.join('; ') || 'Requires teacher verification')
      : '';
    if (failReason) verification.failReason = failReason;

    let studentClassName = student.className || '';
    if (!studentClassName && student.classId && isValidObjId(String(student.classId))) {
      try {
        const sCls = await M.Class.findById(student.classId).select('name').lean();
        if (sCls?.name) studentClassName = sCls.name;
      } catch (_) {}
    }
    const studentClassObjId = student.classId && isValidObjId(String(student.classId)) ? student.classId : null;

    const recordPayload = {
      sessionTrackId,
      studentId: student._id,
      studentTrackId,
      classId: studentClassObjId,
      className: studentClassName,
      studentName,
      regNo,
      qrTrackId,
      markedAt: new Date(),
      loginTime: parsedLoginTime,
      latitude: latitude !== undefined && latitude !== null ? Number(latitude) : undefined,
      longitude: longitude !== undefined && longitude !== null ? Number(longitude) : undefined,
      locationAccuracy: accuracy !== undefined && accuracy !== null ? Number(accuracy) : undefined,
      ipAddress: req.ip,
      deviceId: effectiveDeviceId,
      deviceSessionId: req.user.sessionId || '',
      userAgent: req.headers['user-agent'] || '',
      status: finalStatus,
      qrWindowIndex: qrVerification.matchedWindowIndex,
      qrWindowType: qrVerification.type || 'invalid',
      qrDetails: {
        scannedQrId: qrTrackId,
        currentQrId: qrVerification.currentQrTrackId || '',
        previousQrId: qrVerification.previousQrTrackId || '',
        windowAgeSec: qrVerification.windowElapsedSec || 0,
        inGracePeriod: !!qrVerification.inGracePeriod
      },
      verificationDetails: verification,
      security: trustEval.security,
      ...(finalStatus === 'completed' ? { verificationCompletedAt: new Date() } : {})
    };

    try {
      await M.LiveSessionsAtt.findOneAndUpdate(
        { sessionTrackId, studentId: student._id },
        { $set: recordPayload },
        { upsert: true, returnDocument: 'after' }
      );
    } catch (dupErr) {
      const completedDoc = await M.LiveSessionsAtt.findOne({ sessionTrackId, studentId: student._id, status: 'completed' }).lean();
      if (completedDoc) {
        return res.json({
          success: true,
          status: 'completed',
          alreadyMarked: true,
          message: 'Attendance participation has already been recorded.'
        });
      }
      throw dupErr;
    }

    if (finalStatus === 'completed') {
      // Mirror to LiveSession.markedStudents for backwards compatibility with teacher summary
      await M.LiveSession.updateOne(
        { trackId: sessionTrackId, "markedStudents.studentId": { $ne: student._id } },
        {
          $push: {
            markedStudents: {
              studentId: student._id,
              classId: studentClassObjId,
              regNo: regNo,
              time: new Date(),
              ip: req.ip,
              deviceId: effectiveDeviceId,
              source: 'qr',
              status: 'completed',
              security: trustEval.security
            }
          }
        }
      );

      // Mirror to ScanLiveSession for audit trail and draft saving
      try {
        await M.ScanLiveSession.updateOne(
          { sessionTrackId: sessionTrackId, "records.studentId": { $ne: student._id } },
          {
            $push: {
              records: {
                studentId: student._id,
                studentTrackId: studentTrackId,
                classId: studentClassObjId,
                className: studentClassName,
                studentName: studentName,
                regNo: regNo,
                qrTrackId: qrTrackId,
                status: 'completed',
                markedAt: new Date(),
                ipAddress: req.ip,
                deviceId: effectiveDeviceId,
                verificationCompletedAt: new Date(),
                security: trustEval.security
              }
            }
          }
        );
      } catch (scanUpdErr) {
        console.warn('ScanLiveSession update warning:', scanUpdErr.message);
      }

      if (liveSession.showOnBoard && liveSession.roomId) {
        pushAttendanceMarkToRoomBoards(liveSession.roomId, {
          sessionTrackId: liveSession.trackId,
          mode: 'scanlive',
          studentName: studentName || 'Student',
          maskedRegNo: maskRegNo(regNo),
          markedAt: recordPayload.markedAt.toISOString()
        });
      }

      return res.json({
        success: true,
        status: 'completed',
        message: 'Attendance participation recorded successfully.',
        security: trustEval.security,
        verification: {
          status: 'completed',
          windowType: qrVerification.type,
          inGracePeriod: qrVerification.inGracePeriod
        }
      });
    }

    // All QR checks passed but device/trust requires teacher verification -> mirror pending
    await M.LiveSession.updateOne(
      { trackId: sessionTrackId, "markedStudents.studentId": { $ne: student._id } },
      {
        $push: {
          markedStudents: {
            studentId: student._id,
            classId: studentClassObjId,
            regNo: regNo,
            time: new Date(),
            ip: req.ip,
            deviceId: effectiveDeviceId,
            source: 'qr',
            status: 'pending',
            security: trustEval.security
          }
        }
      }
    ).catch(() => {});

    try {
      await M.ScanLiveSession.updateOne(
        { sessionTrackId: sessionTrackId, "records.studentId": { $ne: student._id } },
        {
          $push: {
            records: {
              studentId: student._id,
              studentTrackId: studentTrackId,
              classId: studentClassObjId,
              className: studentClassName,
              studentName: studentName,
              regNo: regNo,
              qrTrackId: qrTrackId,
              status: 'pending',
              markedAt: new Date(),
              ipAddress: req.ip,
              deviceId: effectiveDeviceId,
              security: trustEval.security
            }
          }
        }
      );
    } catch (scanUpdErr) {
      console.warn('ScanLiveSession pending update warning:', scanUpdErr.message);
    }

    return res.json({
      success: true,
      status: 'pending',
      pendingVerification: true,
      requiresTeacherVerification: trustEval.requiresTeacherVerification,
      riskLevel: trustEval.security.riskLevelAtMark,
      message: 'Attendance participation recorded and pending teacher verification.',
      failReason: failReason,
      security: trustEval.security,
      verification: {
        status: 'pending',
        failReason: failReason,
        windowType: qrVerification.type,
        inGracePeriod: qrVerification.inGracePeriod
      }
    });
  } catch (err) {
    console.error('[QR Submit Error]:', err);
    res.status(500).json({ error: 'Internal server error processing attendance submission' });
  }
});

/**
 * GET /api/qr-attendance/participation/:sessionTrackId
 * Teacher endpoint: Loads completed and pending attendance participation records
 */
router.get('/participation/:sessionTrackId', authMiddleware, validate(S['GET /participation/:sessionTrackId']), async (req, res) => {
  try {
    if (req.user.role !== 'teacher' && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Teachers only' });
    }

    const sessionTrackId = req.params.sessionTrackId;

    // Verify session ownership
    if (!isSudoAdmin(req.user)) {
      const session = await M.LiveSession.findOne({ trackId: sessionTrackId }).lean() ||
                      await M.ScanLiveSession.findOne({ sessionTrackId }).lean();
      if (session) {
        const teacherTrackId = req.user.trackId || String(req.user._id);
        const isOwner = (session.teacherTrackId && session.teacherTrackId === teacherTrackId) ||
                        (session.teacherId && (String(session.teacherId) === String(req.user._id) || String(session.teacherId) === String(req.user.roleId)));
        if (!isOwner) {
          return res.status(403).json({ error: 'You can only view participation records for your own sessions' });
        }
      }
    }

    const records = await M.LiveSessionsAtt.find({ sessionTrackId })
      .sort({ markedAt: 1 })
      .lean();

    const completed = records.filter(r => r.status === 'completed');
    const pending = records.filter(r => r.status === 'pending');

    res.json({
      sessionTrackId,
      totalCount: records.length,
      completedCount: completed.length,
      pendingCount: pending.length,
      completed,
      pending,
      records
    });
  } catch (err) {
    console.error('[QR Participation Error]:', err);
    res.status(500).json({ error: 'Failed to retrieve participation records' });
  }
});


module.exports = router;
