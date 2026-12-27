'use strict';

/**
 * services/lateMark.js
 * Attendance marks that reach the server after their code ran out, because the phone had no network (v3.11 plan 7).
 *
 * The phone signs a packet at the moment the student enters the code: mode, student, code, place, and the time.
 * It is sent later by the same phone, or by another phone that scans it from the screen ("relay").
 *
 * What keeps it honest:
 *  - switched off unless Settings > Attendance > Late marks is on;
 *  - the signature must come from the student's registered phone key, and it covers every field in the packet;
 *  - the code must have been the right one at the signed time;
 *  - class, one mark per student, one phone per student, college network and place are checked as for a normal mark;
 *  - it is always stored as "pending": the teacher decides. A late mark never counts as present by itself.
 */

const M = require('../models');
const { getSetting } = require('../utils/settingsCache');
const { isCampusIpAllowed } = require('../utils/ipCheck');
const { evaluateDeviceTrust } = require('../utils/deviceTrust');
const { buildSessionClassFilter, sessionCoversClass, sessionClassIdStrings } = require('../utils/combinedClasses');
const { verifyAttendanceGeofence } = require('../utils/geofence');
const { decryptSid, decryptQid, verifyQrToken, DEFAULT_QR_INTERVAL_SEC, DEFAULT_GRACE_PERIOD_SEC } = require('../utils/qrCrypto');
const { logAction } = require('../utils/logAction');

const CLOCK_SLACK_MS = 60 * 1000;      // a phone clock may run this much ahead
const CODE_SLACK_MS = 5 * 1000;        // typing or scanning right at the edge of a window
const DEFAULT_MINUTES = 15;
const MAX_MINUTES = 60;

class LateMarkError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}
const refuse = (status, message, code) => { throw new LateMarkError(status, message, code); };

/** What the phone signs. Must match lateMessage() in public/js/pages/attendance-live.js. */
function message(p) {
  return JSON.stringify(['muster-late-1', p.mode, p.student, p.code || '', p.sid || '', p.qid || '',
    String(p.latitude ?? ''), String(p.longitude ?? ''), String(p.accuracy ?? '')]);
}

async function policy() {
  const att = (await getSetting('attendance')) || {};
  const minutes = Number(att.lateMarkMinutes);
  return {
    att,
    on: att.lateMarks === true && att.markAttendance !== false && att.liveSessions !== false,
    quickPass: att.quickPass !== false,
    minutes: Number.isFinite(minutes) ? Math.min(MAX_MINUTES, Math.max(1, minutes)) : DEFAULT_MINUTES
  };
}

/** Who may hand a packet over: the student, a signed-in classmate, or the teacher of the session. */
async function checkSender(sender, student, session) {
  if (sender.role === 'student') {
    if (sender.trackId && sender.trackId === student.trackId) return null;
    const mate = await M.Student.findOne({ trackId: String(sender.trackId || '') }).select('fullName name trackId classId').lean();
    const sessionClasses = sessionClassIdStrings(session);
    const sameClass = mate && mate.classId && String(mate.classId) === String(student.classId);
    const sameCombined = mate && mate.classId && sessionClasses.includes(String(mate.classId)) && sessionClasses.includes(String(student.classId));
    if (!mate || !mate.classId || (!sameClass && !sameCombined)) {
      refuse(403, 'Only a classmate or the teacher of this class can send this mark.', 'NOT_CLASSMATE');
    }
    return { name: mate.fullName || mate.name || 'Classmate', trackId: mate.trackId };
  }
  const own = session.teacherTrackId && sender.trackId === session.teacherTrackId;
  if (!own) refuse(403, 'Only a classmate or the teacher of this class can send this mark.', 'NOT_CLASSMATE');
  return { name: sender.name || sender.username || 'Teacher', trackId: sender.trackId };
}

async function findQuickPass(p, student) {
  const code = String(p.code || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{12}$/.test(code)) refuse(400, 'The Quick Pass code is not complete.', 'BAD_CODE');
  const session = await M.QuickPassSession.findOne({ ...buildSessionClassFilter(student.classId), 'codes.code': code }).lean();
  if (!session) refuse(400, 'This code does not belong to a session of your class.', 'BAD_CODE');
  const entry = session.codes.find(c => c.code === code);
  const from = new Date(entry.generatedAt).getTime() - CODE_SLACK_MS;
  const to = new Date(entry.expiresAt).getTime() + CODE_SLACK_MS;
  if (p.ts < from || p.ts > to) refuse(400, 'The code was not on the screen at the time it was entered.', 'WRONG_TIME');
  const taken = (session.records || []);
  return {
    session, code, rotation: entry.rotation,
    finalSaved: !!session.isFinalSaved,
    already: taken.some(r => String(r.studentId) === String(student._id) || r.studentTrackId === student.trackId),
    usedBy: ids => taken.some(r => String(r.studentId) !== String(student._id) && (ids.includes(r.deviceId) || ids.includes(r.security?.deviceTrackId)))
  };
}

async function findScan(p, student) {
  const sessionTrackId = decryptSid(String(p.sid || ''));
  const qrTrackId = decryptQid(String(p.qid || ''));
  if (!sessionTrackId || !qrTrackId) refuse(400, 'The QR code could not be read.', 'BAD_CODE');
  const [live, scan] = await Promise.all([
    M.LiveSession.findOne({ trackId: sessionTrackId }).lean(),
    M.ScanLiveSession.findOne({ sessionTrackId }).lean()
  ]);
  if (!live || !live.classId || !sessionCoversClass(live, student.classId)) {
    refuse(400, 'This code does not belong to a session of your class.', 'BAD_CODE');
  }
  const started = new Date(scan?.startedAt || live.createdAt).getTime();
  const ended = [scan?.endedAt, live.expiresAt].filter(Boolean).map(d => new Date(d).getTime());
  if (p.ts < started - CODE_SLACK_MS || (ended.length && p.ts > Math.min(...ended) + CODE_SLACK_MS)) {
    refuse(400, 'The session was not running at the time the code was scanned.', 'WRONG_TIME');
  }
  const qr = verifyQrToken(qrTrackId, live.qrSecret, live.qrIntervalSec || DEFAULT_QR_INTERVAL_SEC, DEFAULT_GRACE_PERIOD_SEC, p.ts, started);
  if (!qr.valid) refuse(400, 'The code was not on the screen at the time it was scanned.', 'WRONG_TIME');
  const taken = await M.LiveSessionsAtt.find({ sessionTrackId }).select('studentId studentTrackId deviceId security.deviceTrackId').lean();
  return {
    session: live, scan, sessionTrackId, qrTrackId, qr,
    finalSaved: !!scan?.isFinalSaved,
    already: taken.some(r => String(r.studentId) === String(student._id)),
    usedBy: ids => taken.some(r => String(r.studentId) !== String(student._id) && (ids.includes(r.deviceId) || ids.includes(r.security?.deviceTrackId)))
  };
}

/**
 * @param {object} packet  { mode:'qp'|'qr', student, code|sid+qid, latitude, longitude, accuracy, ts, installId, fingerprintHash, signature }
 * @param {object} req     the request of the person handing it over
 */
async function accept(packet, req) {
  const p = packet;
  const rules = await policy();
  if (!rules.on || (p.mode === 'qp' && !rules.quickPass)) refuse(403, 'Late marks are switched off. Ask your teacher to mark you.', 'LATE_OFF');

  const now = Date.now();
  if (p.ts > now + CLOCK_SLACK_MS) refuse(400, 'The clock on the phone is ahead. Ask your teacher to mark you.', 'WRONG_TIME');
  if (now - p.ts > rules.minutes * 60000) refuse(403, `This mark is more than ${rules.minutes} minutes old. Ask your teacher to mark you.`, 'TOO_LATE');

  const student = await M.Student.findOne({ trackId: p.student }).lean();
  if (!student || !student.classId) refuse(404, 'Student not found.', 'NO_STUDENT');
  const account = await M.User.findOne({ trackId: p.student }).select('status').lean();
  if (account && account.status && account.status !== 'active') refuse(403, 'This account can\'t be used now.', 'ACCOUNT');

  const found = p.mode === 'qp' ? await findQuickPass(p, student) : await findScan(p, student);
  const relay = await checkSender(req.user, student, found.session);
  if (found.already) return { ok: true, alreadyMarked: true, status: 'completed', message: 'You are already marked for this session.' };
  if (found.finalSaved) refuse(409, 'The teacher has already saved this period. Ask them to change your mark.', 'SAVED');

  const allowedIps = (await getSetting('college_ips')) || [];
  if (!isCampusIpAllowed(req.ip, allowedIps)) refuse(403, 'Must connect via College Wi-Fi network', 'NOT_CAMPUS');

  const geo = await verifyAttendanceGeofence({ latitude: p.latitude, longitude: p.longitude, accuracy: p.accuracy, session: found.session, attSettings: rules.att });
  if (!geo.ok) refuse(geo.status || 403, geo.reason, 'PLACE');

  const trust = await evaluateDeviceTrust({
    student,
    payload: message(p),
    deviceProof: { signature: p.signature, ts: p.ts, installId: p.installId, fingerprintHash: p.fingerprintHash || '' },
    at: p.ts,
    location: { latitude: p.latitude, longitude: p.longitude, accuracy: p.accuracy, isClassroomRadiusOk: geo.isClassroomRadiusOk, isCampusGeofenceOk: geo.isCampusGeofenceOk, locationOk: geo.locationOk },
    ip: req.ip,
    deviceId: p.installId
  });
  if (!trust.allowed) refuse(403, trust.error, trust.code);
  if (!trust.security.deviceProofOk) refuse(403, 'Only your registered phone can send a late mark. Ask your teacher to mark you.', 'NOT_REGISTERED');

  const ids = [p.installId, trust.security.deviceTrackId].filter(Boolean);
  if (found.usedBy(ids)) refuse(403, 'This physical device was already used by another student for this session.', 'SHARED_DEVICE');

  const minsLate = Math.max(1, Math.round((now - p.ts) / 60000));
  const reason = `No network: arrived ${minsLate} minute${minsLate === 1 ? '' : 's'} late` + (relay ? `, sent by ${relay.name}` : '');
  const security = {
    ...trust.security,
    riskReasons: [reason, ...(trust.security.riskReasons || [])],
    teacherVerification: { required: true, result: null, by: null, at: null }
  };
  const record = {
    studentId: student._id,
    studentTrackId: student.trackId,
    studentName: student.fullName || student.name || '',
    regNo: student.registerNo || student.regNo || '',
    markedAt: new Date(p.ts),
    latitude: p.latitude, longitude: p.longitude, locationAccuracy: p.accuracy,
    ipAddress: req.ip || '',
    deviceId: p.installId,
    deviceSessionId: relay ? '' : (req.user.sessionId || ''),
    userAgent: relay ? '' : (req.headers['user-agent'] || ''),
    status: 'pending',
    security,
    late: { receivedAt: new Date(now), sentByName: relay ? relay.name : '', sentByTrackId: relay ? relay.trackId : '' }
  };

  const stored = p.mode === 'qp' ? await storeQuickPass(found, record) : await storeScan(found, record);
  if (!stored) return { ok: true, alreadyMarked: true, status: 'completed', message: 'You are already marked for this session.' };

  await logAction({
    req,
    action: 'Late attendance mark received',
    category: 'attendance',
    severity: 'warning',
    details: `${record.studentName} (${record.regNo || record.studentTrackId}): ${reason}. Waiting for the teacher's check.`,
    module: 'attendance',
    subType: 'late-mark',
    targetTrackId: student.trackId
  });

  return { ok: true, status: 'pending', requiresTeacherVerification: true, message: 'Sent. Your teacher will check it, because it arrived late.', studentName: record.studentName };
}

async function storeQuickPass(found, record) {
  const done = await M.QuickPassSession.updateOne(
    { _id: found.session._id, isFinalSaved: { $ne: true }, 'records.studentTrackId': { $ne: record.studentTrackId } },
    { $push: { records: { ...record, codeUsed: found.code, rotation: found.rotation } } }
  );
  return done.modifiedCount === 1;
}

async function storeScan(found, record) {
  const { sessionTrackId, qrTrackId, qr } = found;
  const shared = { qrTrackId, qrWindowIndex: qr.matchedWindowIndex, qrWindowType: qr.type };
  try {
    await M.LiveSessionsAtt.create({
      ...record, ...shared, sessionTrackId, liveSessionId: found.session._id,
      verificationDetails: { authOk: true, sessionOk: true, qrOk: true, expiryOk: true, deviceOk: true, deviceRegisteredOk: true, trustOk: true, riskOk: false, duplicateOk: true, locationOk: true, failReason: record.security.riskReasons[0] }
    });
  } catch (e) {
    if (e && e.code === 11000) return false;       // unique index: one record per student per session
    throw e;
  }
  await Promise.all([
    M.LiveSession.updateOne({ _id: found.session._id, 'markedStudents.studentId': { $ne: record.studentId } },
      { $push: { markedStudents: { studentId: record.studentId, regNo: record.regNo, time: record.markedAt, ip: record.ipAddress, deviceId: record.deviceId, source: 'qr', status: 'pending', security: record.security } } }),
    M.ScanLiveSession.updateOne({ sessionTrackId, 'records.studentId': { $ne: record.studentId } }, { $push: { records: { ...record, ...shared } } })
  ]);
  return true;
}

module.exports = { accept, policy, message, LateMarkError };
