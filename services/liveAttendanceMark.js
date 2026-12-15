'use strict';

const mongoose = require('mongoose');
const M = require('../models');
const { isCampusIpAllowed } = require('../utils/ipCheck');
const { evaluateDeviceTrust } = require('../utils/deviceTrust');
const { maskRegNo } = require('../utils/sessionRoomResolver');
const { pushAttendanceMarkToRoomBoards } = require('./board.socket');

/**
 * Shared live-session passcode attendance submission handler.
 * Enforces identical device-ID, shared-device anti-proxy, campus-IP, enrollment,
 * idempotency, geofence, and atomic marking checks across both
 * /api/live-session/mark and /api/attendance/passcode (M4).
 */
async function markLiveAttendanceByPasscode(req, res, next) {
  if (!req.user || req.user.role !== 'student') {
    return res.status(403).json({ error: 'Students only' });
  }

  const { sessionId, passcode, deviceId, deviceProof, latitude, longitude, accuracy } = req.body;
  const cleanSessionId = String(sessionId || '').trim();
  const cleanPasscode = String(passcode || '').trim();
  const effectiveDeviceId = String(deviceId || deviceProof?.installId || '').trim();

  if (!cleanSessionId || cleanSessionId.length > 50) {
    return res.status(400).json({ error: 'Valid session ID required' });
  }
  if (!cleanPasscode || cleanPasscode.length > 50) {
    return res.status(400).json({ error: 'Valid passcode required' });
  }
  if (!effectiveDeviceId || effectiveDeviceId.length > 150) {
    return res.status(400).json({ error: 'Device identification (max 150 chars) is required to mark attendance.' });
  }

  try {
    let student = null;
    if (req.user.trackId) student = await M.Student.findOne({ trackId: req.user.trackId });
    if (!student && req.user.username) student = await M.Student.findOne({ username: req.user.username });
    if (!student && req.user._id) student = await M.Student.findById(req.user._id);
    if (!student) return res.status(404).json({ error: 'Student profile not found' });

    const session = await M.LiveSession.findById(cleanSessionId);
    if (!session || !session.active || session.expiresAt < new Date()) {
      return res.status(400).json({ error: 'Session is no longer active' });
    }

    if (session.attendanceMode !== 'code') {
      return res.status(400).json({ error: 'This session does not accept passcode submissions. Please scan the live QR code.' });
    }

    // Verify student enrollment against session classId
    const studentClassId = student.classId || student.class;
    const sessionClassId = String(session.classId);
    let isEnrolled = studentClassId && (
      String(studentClassId) === sessionClassId ||
      (student.class && String(student.class) === sessionClassId)
    );
    if (!isEnrolled && studentClassId) {
      const cls = await M.Class.findOne({
        $or: [
          ...(mongoose.isValidObjectId(studentClassId) ? [{ _id: studentClassId }] : []),
          { classTrackId: studentClassId },
          { name: studentClassId }
        ]
      }).lean();
      if (cls && (String(cls._id) === sessionClassId || cls.classTrackId === sessionClassId)) {
        isEnrolled = true;
      }
    }
    if (!isEnrolled) {
      return res.status(403).json({ error: 'You are not enrolled in the class for this attendance session.' });
    }

    // Idempotency key retry handling
    const idempotencyKey = String(req.body.idempotencyKey || req.headers['idempotency-key'] || '').trim();
    if (idempotencyKey) {
      const existingByKey = session.markedStudents.find(st => st.idempotencyKey === idempotencyKey);
      if (existingByKey) {
        return res.json({
          success: true,
          message: 'Attendance already marked (idempotent retry).',
          alreadyMarked: true,
          status: existingByKey.status,
          security: existingByKey.security
        });
      }
    }

    // Anti-proxy: reject shared physical device already completed by another student in this session
    const deviceAlreadyUsed = session.markedStudents.some(
      st => (st.deviceId === effectiveDeviceId || (deviceProof?.installId && st.security?.deviceTrackId === deviceProof.installId)) &&
      String(st.studentId) !== String(student._id) &&
      st.status === 'completed'
    );
    if (deviceAlreadyUsed) {
      return res.status(403).json({ error: 'This physical device was already used by another student for this session.' });
    }

    // Campus Wi-Fi / IP check
    const settings = await M.Settings.findOne({ key: 'college_ips' }).lean();
    const allowedIps = settings ? settings.value : [];
    if (!isCampusIpAllowed(req.ip, allowedIps)) {
      return res.status(403).json({ error: 'Must connect via College Wi-Fi network' });
    }

    // Passcode check
    if (!session.passcode || session.passcode !== cleanPasscode) {
      return res.status(400).json({ error: 'Incorrect Passcode' });
    }

    const alreadyMarked = session.markedStudents.some(st => String(st.studentId) === String(student._id));
    if (alreadyMarked) return res.json({ success: true, message: 'Already marked', alreadyMarked: true });

    // Server-side geofence validation
    const attSettingsDoc = await M.Settings.findOne({ key: 'attendance' }).lean();
    const attSettings = attSettingsDoc?.value || {};
    const enforceGeofence = attSettings.enforceAttendanceGeofence !== false;
    const maxRadiusM = Number(session.maxRadiusMeters) || Number(attSettings.classroomRadiusM) || 200;
    const maxAccuracyM = Number(attSettings.attendanceMaxAccuracyM) || 150;

    let isClassroomRadiusOk = true;
    let isLocationOk = true;
    const latNum = latitude !== undefined && latitude !== null ? Number(latitude) : null;
    const lonNum = longitude !== undefined && longitude !== null ? Number(longitude) : null;
    const accNum = accuracy !== undefined && accuracy !== null ? Number(accuracy) : null;

    if (enforceGeofence) {
      if (latNum === null || lonNum === null || isNaN(latNum) || isNaN(lonNum)) {
        isLocationOk = false;
        isClassroomRadiusOk = false;
      } else if (accNum !== null && !isNaN(accNum) && accNum > maxAccuracyM) {
        isLocationOk = false;
        isClassroomRadiusOk = false;
      } else if (session.latitude !== null && session.latitude !== undefined && session.longitude !== null && session.longitude !== undefined) {
        const R = 6371000;
        const dLat = (Number(session.latitude) - latNum) * Math.PI / 180;
        const dLon = (Number(session.longitude) - lonNum) * Math.PI / 180;
        const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
          Math.cos(latNum * Math.PI / 180) * Math.cos(Number(session.latitude) * Math.PI / 180) *
          Math.sin(dLon / 2) * Math.sin(dLon / 2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        if (R * c > maxRadiusM) {
          isClassroomRadiusOk = false;
          isLocationOk = false;
        }
      }
    }

    const trustEval = await evaluateDeviceTrust({
      student,
      deviceProof,
      payload: { sessionId: session.trackId || String(session._id), passcode: cleanPasscode },
      location: {
        latitude: latNum !== null ? latNum : undefined,
        longitude: lonNum !== null ? lonNum : undefined,
        accuracy: accNum !== null ? accNum : undefined,
        isClassroomRadiusOk,
        locationOk: isLocationOk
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

    const markStatus = trustEval.requiresTeacherVerification ? 'pending' : 'completed';
    const markRecord = {
      studentId: student._id,
      regNo: student.registerNo || student.regNo || '',
      time: new Date(),
      ip: req.ip,
      deviceId: effectiveDeviceId,
      source: 'passcode',
      status: markStatus,
      idempotencyKey: idempotencyKey || undefined,
      security: trustEval.security
    };

    const updateFilter = {
      _id: session._id,
      active: true,
      'markedStudents.studentId': { $ne: student._id }
    };
    if (idempotencyKey) {
      updateFilter['markedStudents.idempotencyKey'] = { $ne: idempotencyKey };
    }

    const updateResult = await M.LiveSession.updateOne(
      updateFilter,
      { $push: { markedStudents: markRecord } }
    );

    if (updateResult.matchedCount === 0 || updateResult.modifiedCount === 0) {
      const freshSession = await M.LiveSession.findById(session._id).lean();
      if (freshSession) {
        const alreadyMarkedNow = freshSession.markedStudents.some(
          st => String(st.studentId) === String(student._id) || (idempotencyKey && st.idempotencyKey === idempotencyKey)
        );
        if (alreadyMarkedNow) {
          return res.json({ success: true, message: 'Already marked', alreadyMarked: true });
        }
      }
      return res.status(409).json({ error: 'Failed to record attendance. Session may be inactive or already marked.' });
    }

    if (markStatus === 'completed' && session.showOnBoard && session.roomId) {
      const completedCount = (session.markedStudents || []).filter(m => m.status !== 'pending').length + 1;
      pushAttendanceMarkToRoomBoards(session.roomId, {
        sessionTrackId: session.trackId || String(session._id),
        mode: 'code',
        studentName: student.fullName || student.name || 'Student',
        maskedRegNo: maskRegNo(student.registerNo || student.regNo || ''),
        markedAt: markRecord.time.toISOString(),
        totalMarked: completedCount
      });
    }

    return res.json({
      success: true,
      status: markStatus,
      pendingVerification: trustEval.requiresTeacherVerification,
      requiresTeacherVerification: trustEval.requiresTeacherVerification,
      riskLevel: trustEval.security.riskLevelAtMark,
      message: trustEval.requiresTeacherVerification
        ? 'Attendance recorded and pending teacher verification.'
        : 'Attendance successfully marked!',
      security: trustEval.security
    });
  } catch (e) {
    return next(e);
  }
}

module.exports = {
  markLiveAttendanceByPasscode
};
