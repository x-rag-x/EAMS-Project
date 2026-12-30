'use strict';

require('../../_infra/bootstrap');
process.env.DISABLE_RATE_LIMIT_IN_TEST = 'true';
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const request = require('supertest');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { createDepartment, createClass, createSubject } = require('../../_infra/factories');
const { invalidateSettingsCache } = require('../../../utils/settingsCache');
const { buildBoardSessionPayload } = require('../../../utils/boardSessionBuilder');
const M = require('../../../models');

describe('Step 0 · Smart board QR window alignment (odd-second session start)', () => {
  let clock, app, dept, cls, sub, teacher, student, room, phone;

  before(async () => {
    // Odd second start (11:20:07 IST) so startMs % intervalMs !== 0
    clock = freezeIST('2026-11-25T11:20:07+05:30');
    await startMongo({ replicaSet: true });
    app = getApp();

    await M.Settings.updateOne(
      { key: 'attendance' },
      { $set: { value: { markAttendance: true, liveSessions: true, quickPass: true, enforceAttendanceGeofence: false, rotationCount: 4, rotationTimeSec: 20, qrIntervalSec: 20, timetableMatch: 'warn' } } },
      { upsert: true }
    );
    await M.Settings.updateOne({ key: 'college_ips' }, { $set: { value: ['127.0.0.1', '::1', '::ffff:127.0.0.1'] } }, { upsert: true });
    await M.Settings.updateOne({ key: 'models' }, { $set: { value: { timetable: { attendanceLink: false }, modelSmartBoards: true } } }, { upsert: true });
    invalidateSettingsCache('attendance');
    invalidateSettingsCache('college_ips');
    invalidateSettingsCache('models');

    dept = await createDepartment({ code: 'CSE', name: 'Computer Science' });
    cls = await createClass(dept, { name: '25-29 CSE-A' });
    sub = await createSubject(dept, { name: 'OS', code: 'CS302' });
    room = await M.Room.create({ hallNo: 'LH-202', name: 'LH-202', capacity: 80, deptId: dept._id, status: 'Available', floor: 2 });

    teacher = await mintAuthSession('teacher', { deptId: dept._id });
    student = await mintAuthSession('student', { deptId: dept._id, classId: cls._id, extra: { mustChangePassword: false } });
    await M.Student.updateOne({ _id: student.user._id }, { $set: { mustChangePassword: false } });
    await M.Assignment.create({ teacherId: teacher.user._id, teacherTrackId: teacher.trackId, classId: cls._id, classTrackId: cls.trackId, subjectId: sub._id, subjectTrackId: sub.trackId });

    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const installId = 'board-qr-dev-1';
    await M.StudentDevice.create({
      deviceTrackId: 'TR-BQD-1',
      studentId: student.user._id,
      studentTrackId: student.trackId,
      classId: cls._id,
      status: 'TRUSTED',
      publicKeyJwk: publicKey.export({ format: 'jwk' }),
      installId
    });
    phone = {
      installId,
      proof: (payload) => {
        const ts = Date.now();
        const sig = crypto.sign('SHA256', Buffer.from(`${JSON.stringify(payload)}:${ts}`), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('hex');
        return { ts, installId, fingerprintHash: '', signature: sig };
      }
    };
  });

  after(async () => {
    if (clock) clock.restore();
    await stopMongo();
  });

  it('accepts a smart board QR code built for a session started at an odd second', async () => {
    const start = await request(app).post('/api/live-session/start').set(teacher.authHeader).send({
      classId: String(cls._id),
      subjectId: String(sub._id),
      date: '2026-11-25',
      periodNumbers: [3],
      attendanceMode: 'qr',
      roomId: String(room._id)
    });
    assert.equal(start.status, 201, JSON.stringify(start.body));

    // Advance 9 seconds into the session (still window 0 from startMs, but crosses a 20s epoch boundary!)
    clock.restore();
    clock = freezeIST('2026-11-25T11:20:16+05:30');

    await M.LiveSession.updateOne({ trackId: start.body.trackId }, { $set: { showOnBoard: true, boardPushedAt: new Date() } });
    const payload = await buildBoardSessionPayload(room._id);
    assert.ok(payload && payload.type === 'scanlive', 'Expected scanlive board payload');
    assert.ok(Array.isArray(payload.windows) && payload.windows.length > 0, 'Expected at least one QR window');

    const startMs = new Date(start.body.startedAt).getTime();
    const diffMs = payload.windows[0].startsAtMs - startMs;
    assert.equal(diffMs % (payload.intervalSec * 1000) || 0, 0, `Board window start (${payload.windows[0].startsAtMs}) must align to session startMs (${startMs}), diff=${diffMs}`);

    const parsed = new URL('http://localhost' + payload.windows[0].qrPath);
    const encSid = parsed.searchParams.get('sid');
    const encQid = parsed.searchParams.get('qid');
    assert.ok(encSid && encQid, 'Board QR path must contain sid and qid');

    const submit = await request(app).post('/api/qr-attendance/submit').set(student.authHeader).send({
      sessionTrackId: encSid,
      qrTrackId: encQid,
      deviceId: phone.installId,
      deviceProof: phone.proof({ sessionTrackId: encSid, qrTrackId: encQid }),
      latitude: 11.01,
      longitude: 77.02,
      accuracy: 10
    });
    assert.equal(submit.status, 200, JSON.stringify(submit.body));

    const att = await M.LiveSessionsAtt.findOne({ sessionTrackId: start.body.trackId, studentId: student.user._id }).lean();
    assert.ok(att, 'Attendance record should exist');
    assert.equal(att.status, 'completed');
  });
});
