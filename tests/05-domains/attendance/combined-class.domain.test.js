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
const { encryptSid, encryptQid, getQrWindowInfo } = require('../../../utils/qrCrypto');
const { buildBoardSessionPayload } = require('../../../utils/boardSessionBuilder');
const { invalidateProductionCache } = require('../../../utils/teacherSchedule');
const TaLogic = require('../../../public/js/shared/taLogic.shared');
const M = require('../../../models');

describe('Ring 5 · Domain 02 · Combined Class Attendance (single QR/code, per-class save, separate rep share)', () => {
  let clock, app, dept, clsA, clsB, clsC, sub, teacher, stuA, repA1, repA2, stuB, repB1, stuC, room;
  let phones = {}, devN = 0;

  const DATE = '2026-11-25'; // Wednesday
  const signPhone = async (student) => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const installId = 'comb-dev-' + (++devN);
    await M.StudentDevice.create({
      deviceTrackId: 'TR-CDEV-' + devN,
      studentId: student.user._id,
      studentTrackId: student.trackId,
      classId: student.user.classId,
      status: 'TRUSTED',
      publicKeyJwk: publicKey.export({ format: 'jwk' }),
      installId
    });
    return {
      installId,
      proof: (payload) => {
        const ts = Date.now();
        const sig = crypto.sign('SHA256', Buffer.from(`${JSON.stringify(payload)}:${ts}`), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('hex');
        return { ts, installId, fingerprintHash: '', signature: sig };
      }
    };
  };

  before(async () => {
    clock = freezeIST('2026-11-25T11:20:00+05:30');
    await startMongo({ replicaSet: true });
    app = getApp();

    await M.Settings.updateOne(
      { key: 'attendance' },
      { $set: { value: { markAttendance: true, liveSessions: true, quickPass: true, forwardToRep: true, enforceAttendanceGeofence: false, rotationCount: 2, rotationTimeSec: 60, qrIntervalSec: 60, allowAttendanceEdit: true, maxAttendanceBackdateDays: 3, timetableMatch: 'block' } } },
      { upsert: true }
    );
    await M.Settings.updateOne({ key: 'college_ips' }, { $set: { value: ['127.0.0.1', '::1', '::ffff:127.0.0.1'] } }, { upsert: true });
    await M.Settings.updateOne({ key: 'models' }, { $set: { value: { timetable: { attendanceLink: false }, modelSmartBoards: true } } }, { upsert: true });
    invalidateSettingsCache('attendance');
    invalidateSettingsCache('college_ips');
    invalidateSettingsCache('models');

    dept = await createDepartment({ code: 'CSE', name: 'Computer Science' });
    clsA = await createClass(dept, { name: '25-29 CSE-A' });
    clsB = await createClass(dept, { name: '25-29 CSE-B' });
    clsC = await createClass(dept, { name: '25-29 CSE-C' });
    sub = await createSubject(dept, { name: 'DBMS', code: 'CS301' });
    room = await M.Room.create({ hallNo: 'LH-101', name: 'LH-101', capacity: 150, deptId: dept._id, status: 'Available', floor: 1 });

    teacher = await mintAuthSession('teacher', { deptId: dept._id });
    stuA = await mintAuthSession('student', { deptId: dept._id, classId: clsA._id, extra: { mustChangePassword: false } });
    repA1 = await mintAuthSession('student', { deptId: dept._id, classId: clsA._id, extra: { isRep: true, mustChangePassword: false } });
    repA2 = await mintAuthSession('student', { deptId: dept._id, classId: clsA._id, extra: { isRep: true, mustChangePassword: false } });
    stuB = await mintAuthSession('student', { deptId: dept._id, classId: clsB._id, extra: { mustChangePassword: false } });
    repB1 = await mintAuthSession('student', { deptId: dept._id, classId: clsB._id, extra: { isRep: true, mustChangePassword: false } });
    stuC = await mintAuthSession('student', { deptId: dept._id, classId: clsC._id, extra: { mustChangePassword: false } });
    await M.Student.updateMany({}, { $set: { mustChangePassword: false } });

    await M.Class.updateOne({ _id: clsA._id }, { $set: { classRepresentatives: [{ studentId: repA1.user._id, studentTrackId: repA1.trackId, isPrimary: true }, { studentId: repA2.user._id, studentTrackId: repA2.trackId }] } });
    await M.Class.updateOne({ _id: clsB._id }, { $set: { classRepresentatives: [{ studentId: repB1.user._id, studentTrackId: repB1.trackId, isPrimary: true }] } });

    // Assign teacher to clsA and clsB ONLY (NOT clsC)
    await M.Assignment.insertMany([
      { teacherId: teacher.user._id, teacherTrackId: teacher.trackId, classId: clsA._id, classTrackId: clsA.trackId, subjectId: sub._id, subjectTrackId: sub.trackId },
      { teacherId: teacher.user._id, teacherTrackId: teacher.trackId, classId: clsB._id, classTrackId: clsB.trackId, subjectId: sub._id, subjectTrackId: sub.trackId }
    ]);

    // Seed SectionTimetable combined slots on Wednesday (2026-11-25) P3-P4 for clsA + clsB ONLY
    await M.SectionTimetable.insertMany([
      {
        classId: clsA._id,
        className: clsA.name,
        deptId: dept._id,
        deptName: dept.code,
        slots: {
          Wednesday_3: { day: 'Wednesday', period: 3, span: 2, subject: 'DBMS', subjectId: sub._id, teacher: teacher.user.fullName || 'Teacher', teacherId: teacher.user._id, teacherTrackId: teacher.trackId, room: 'LH-101', roomId: room._id, type: 'Combined', kind: 'combined', combinedWith: [String(clsB._id)], primaryClassId: clsA._id, primaryClassName: clsA.name },
          Wednesday_4: { day: 'Wednesday', period: 4, span: 1, spanRootPeriod: 3, spanIndex: 1, isSpanContinuation: true, subject: 'DBMS', subjectId: sub._id, teacher: teacher.user.fullName || 'Teacher', teacherId: teacher.user._id, teacherTrackId: teacher.trackId, room: 'LH-101', roomId: room._id, type: 'Combined', kind: 'combined', combinedWith: [String(clsB._id)], primaryClassId: clsA._id, primaryClassName: clsA.name }
        }
      },
      {
        classId: clsB._id,
        className: clsB.name,
        deptId: dept._id,
        deptName: dept.code,
        slots: {
          Wednesday_3: { day: 'Wednesday', period: 3, span: 2, subject: 'DBMS', subjectId: sub._id, teacher: teacher.user.fullName || 'Teacher', teacherId: teacher.user._id, teacherTrackId: teacher.trackId, room: 'LH-101', roomId: room._id, type: 'Combined', kind: 'combined', combinedWith: [String(clsA._id)], primaryClassId: clsA._id, primaryClassName: clsA.name },
          Wednesday_4: { day: 'Wednesday', period: 4, span: 1, spanRootPeriod: 3, spanIndex: 1, isSpanContinuation: true, subject: 'DBMS', subjectId: sub._id, teacher: teacher.user.fullName || 'Teacher', teacherId: teacher.user._id, teacherTrackId: teacher.trackId, room: 'LH-101', roomId: room._id, type: 'Combined', kind: 'combined', combinedWith: [String(clsA._id)], primaryClassId: clsA._id, primaryClassName: clsA.name }
        }
      }
    ]);
    invalidateProductionCache();

    phones[stuA.trackId] = await signPhone(stuA);
    phones[stuB.trackId] = await signPhone(stuB);
    phones[stuC.trackId] = await signPhone(stuC);
  });

  after(async () => {
    if (clock) clock.restore();
    await stopMongo({ drop: true });
  });

  it('my-schedule resolves ObjectId combinedWith references into names and combinedClassIds', async () => {
    const res = await request(app).get(`/api/timetable/my-schedule?from=${DATE}&to=${DATE}`).set(teacher.authHeader);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const slots = res.body.data.days[0].slots;
    assert.equal(slots.length, 2);
    const slotA = slots.find(s => s.classId === String(clsA._id));
    const slotB = slots.find(s => s.classId === String(clsB._id));
    assert.ok(slotA && slotB);
    assert.equal(slotA.isCombined, true);
    assert.deepEqual(slotA.combinedClassIds, [String(clsB._id)]);
    assert.deepEqual(slotA.combinedWith, ['25-29 CSE-B']);
    assert.equal(slotA.primaryClassId, String(clsA._id));
    assert.equal(slotB.isCombined, true);
    assert.deepEqual(slotB.combinedClassIds, [String(clsA._id)]);
    assert.deepEqual(slotB.combinedWith, ['25-29 CSE-A']);
  });

  it('MXM published faculty week & day endpoints return combined metadata and merge into 1 block (including legacy MxmDay edits)', async () => {
    const weekRes = await request(app).get(`/api/mxm/published/faculty/week?date=${DATE}`).set(teacher.authHeader);
    assert.equal(weekRes.status, 200, JSON.stringify(weekRes.body).slice(0, 400));
    const weekDays = weekRes.body.data.days || weekRes.body.data;
    const wedWeek = weekDays.find(d => d.date === DATE);
    assert.ok(wedWeek, 'Wednesday missing from week response');
    assert.equal(wedWeek.slots.length, 2, 'Expected 2 raw partner slots before mergeBlocks');
    const wkA = wedWeek.slots.find(s => s.classId === String(clsA._id));
    const wkB = wedWeek.slots.find(s => s.classId === String(clsB._id));
    assert.equal(wkA.isCombined, true);
    assert.deepEqual(wkA.combinedClassIds, [String(clsB._id)]);
    assert.deepEqual(wkA.combinedWith, ['25-29 CSE-B']);
    assert.equal(wkA.primaryClassId, String(clsA._id));
    assert.equal(wkB.isCombined, true);
    assert.deepEqual(wkB.combinedClassIds, [String(clsA._id)]);
    assert.deepEqual(wkB.combinedWith, ['25-29 CSE-A']);

    const mergedWeek = TaLogic.mergeBlocks(wedWeek.slots, { mergeCombined: true });
    assert.equal(mergedWeek.length, 1);
    assert.equal(mergedWeek[0].className, '25-29 CSE-A + 25-29 CSE-B');
    assert.equal(mergedWeek[0].combinedClasses.length, 2);

    // Seed a legacy MxmDay hall edit for clsA WITHOUT combinedWith stored on base/now
    await M.MxmDay.create({
      trackId: 'MXM-LEG-1',
      classId: clsA._id,
      className: clsA.name,
      deptId: dept._id,
      date: DATE,
      month: DATE.slice(0, 7),
      env: 'production',
      slots: [{
        period: 3,
        kind: 'single',
        span: 2,
        state: 'edited',
        base: { subject: 'DBMS', teacher: teacher.user.fullName || 'Teacher', hall: 'LH-101', kind: 'single', span: 2 },
        now: { subject: 'DBMS', teacher: teacher.user.fullName || 'Teacher', hall: 'LH-202', kind: 'single', span: 2 }
      }]
    });

    const dayRes = await request(app).get(`/api/mxm/published/faculty/day?date=${DATE}`).set(teacher.authHeader);
    assert.equal(dayRes.status, 200, JSON.stringify(dayRes.body).slice(0, 400));
    const daySlots = (dayRes.body.data.day || dayRes.body.data).slots || [];
    assert.equal(daySlots.length, 2);
    const mergedDay = TaLogic.mergeBlocks(daySlots, { mergeCombined: true });
    assert.equal(mergedDay.length, 1);
    assert.equal(mergedDay[0].isCombined, true);
    assert.equal(mergedDay[0].className, '25-29 CSE-A + 25-29 CSE-B');
    assert.equal(mergedDay[0].room, 'LH-202');

    await M.MxmDay.deleteOne({ trackId: 'MXM-LEG-1' });
  });

  it('Quick Pass: one single code covers combined classes, rejects unauthorized class on start, prevents cross-class proxy, and finalizes only after all classes save', async () => {
    // Attempt to attach unassigned clsC -> must fail 403
    const denied = await request(app).post('/api/quick-pass/start').set(teacher.authHeader).send({
      classId: String(clsA._id),
      classIds: [String(clsA._id), String(clsC._id)],
      subjectId: String(sub._id),
      date: DATE,
      periodNumbers: [3, 4]
    });
    assert.equal(denied.status, 403);

    // Start single Quick Pass for clsA + clsB
    const start = await request(app).post('/api/quick-pass/start').set(teacher.authHeader).send({
      classId: String(clsA._id),
      classIds: [String(clsA._id), String(clsB._id)],
      classSubjects: [
        { classId: String(clsA._id), subjectId: String(sub._id) },
        { classId: String(clsB._id), subjectId: String(sub._id) }
      ],
      subjectId: String(sub._id),
      roomId: String(room._id),
      date: DATE,
      periodNumbers: [3, 4]
    });
    assert.equal(start.status, 200, JSON.stringify(start.body));
    assert.equal(start.body.combinedClassIds.length, 2);
    const { sessionId, currentCode } = start.body;

    // Both clsA and clsB students see it as active; clsC does not
    const actA = await request(app).get('/api/quick-pass/active').set(stuA.authHeader);
    const actB = await request(app).get('/api/quick-pass/active').set(stuB.authHeader);
    const actC = await request(app).get('/api/quick-pass/active').set(stuC.authHeader);
    assert.equal(actA.body.active, true);
    assert.equal(actB.body.active, true);
    assert.equal(actC.body.active, false);

    // Smart Board payload shows combined label and combined totalStudents (3 in A + 2 in B = 5)
    await M.QuickPassSession.updateOne({ _id: sessionId }, { $set: { showOnBoard: true, boardPushedAt: new Date() } });
    const board = await buildBoardSessionPayload(room._id);
    assert.equal(board.className, '25-29 CSE-A + 25-29 CSE-B');
    assert.equal(board.totalStudents, 5);

    // Mark stuA with single code
    const mA = await request(app).post('/api/quick-pass/mark').set(stuA.authHeader).send({
      code: currentCode,
      deviceId: phones[stuA.trackId].installId,
      deviceProof: phones[stuA.trackId].proof({ sessionTrackId: '', code: currentCode }),
      latitude: 11.01, longitude: 77.02, locationAccuracy: 10
    });
    assert.equal(mA.status, 200, JSON.stringify(mA.body));

    // Mark stuB reusing stuA's physical device -> blocked 403 cross-class anti-proxy!
    const proxy = await request(app).post('/api/quick-pass/mark').set(stuB.authHeader).send({
      code: currentCode,
      deviceId: phones[stuA.trackId].installId,
      deviceProof: phones[stuB.trackId].proof({ sessionTrackId: '', code: currentCode }),
      latitude: 11.01, longitude: 77.02, locationAccuracy: 10
    });
    assert.equal(proxy.status, 403);

    // Mark stuB with own device -> allowed!
    const mB = await request(app).post('/api/quick-pass/mark').set(stuB.authHeader).send({
      code: currentCode,
      deviceId: phones[stuB.trackId].installId,
      deviceProof: phones[stuB.trackId].proof({ sessionTrackId: '', code: currentCode }),
      latitude: 11.01, longitude: 77.02, locationAccuracy: 10
    });
    assert.equal(mB.status, 200, JSON.stringify(mB.body));

    // Unrelated clsC student rejected
    const mC = await request(app).post('/api/quick-pass/mark').set(stuC.authHeader).send({
      code: currentCode,
      deviceId: phones[stuC.trackId].installId,
      deviceProof: phones[stuC.trackId].proof({ sessionTrackId: '', code: currentCode }),
      latitude: 11.01, longitude: 77.02, locationAccuracy: 10
    });
    assert.equal(mC.status, 404);

    // Teacher status shows combined totalStudents = 5 and completedCount = 2
    const st = await request(app).get('/api/quick-pass/status/' + sessionId).set(teacher.authHeader);
    assert.equal(st.status, 200);
    assert.equal(st.body.totalStudents, 5);
    assert.equal(st.body.completedCount, 2);

    // Save clsA normally -> isFinalSaved MUST remain false until clsB is also saved!
    const saveA = await request(app).post('/api/attendance').set(teacher.authHeader).send({
      classId: String(clsA._id), subjectId: String(sub._id), date: DATE, periodNumbers: [3, 4], topic: 'Normalization',
      quickPassSessionId: String(sessionId),
      records: [{ studentTrackId: stuA.trackId, status: 'present' }]
    });
    assert.equal(saveA.status, 201, JSON.stringify(saveA.body));
    let qpDoc = await M.QuickPassSession.findById(sessionId).lean();
    assert.equal(qpDoc.isFinalSaved, false);
    assert.deepEqual(qpDoc.savedClassIds.map(String), [String(clsA._id)]);

    // Save clsB normally -> NOW isFinalSaved becomes true!
    const saveB = await request(app).post('/api/attendance').set(teacher.authHeader).send({
      classId: String(clsB._id), subjectId: String(sub._id), date: DATE, periodNumbers: [3, 4], topic: 'Normalization',
      quickPassSessionId: String(sessionId),
      records: [{ studentTrackId: stuB.trackId, status: 'present' }]
    });
    assert.equal(saveB.status, 201, JSON.stringify(saveB.body));
    qpDoc = await M.QuickPassSession.findById(sessionId).lean();
    assert.equal(qpDoc.isFinalSaved, true);
  });

  it('Scan Live (QR): one single rotating QR covers combined classes in pulse, active, and submit, and saves per class', async () => {
    const start = await request(app).post('/api/live-session/start').set(teacher.authHeader).send({
      classId: String(clsA._id),
      classIds: [String(clsA._id), String(clsB._id)],
      subjectId: String(sub._id),
      date: DATE,
      periodNumbers: [3, 4],
      attendanceMode: 'qr',
      roomId: String(room._id)
    });
    assert.equal(start.status, 201, JSON.stringify(start.body));
    assert.equal(start.body.combinedClassIds.length, 2);

    const trackId = start.body.trackId;
    const pulseA = await request(app).get('/api/student/pulse').set(stuA.authHeader);
    const pulseB = await request(app).get('/api/student/pulse').set(stuB.authHeader);
    const pulseC = await request(app).get('/api/student/pulse').set(stuC.authHeader);
    assert.equal(pulseA.status, 200, JSON.stringify(pulseA.body));
    assert.equal(pulseB.status, 200, JSON.stringify(pulseB.body));
    assert.equal(pulseC.status, 200, JSON.stringify(pulseC.body));
    assert.equal(pulseA.body.liveSession.active, true);
    assert.equal(pulseB.body.liveSession.active, true);
    assert.equal(pulseC.body.liveSession.active, false);

    // stuB scans the single QR (anchored to session startedAt per BUG-098)
    const qrEpochMs = start.body.startedAt ? new Date(start.body.startedAt).getTime() : 0;
    const wInfo = getQrWindowInfo(start.body.qrSecret, start.body.qrIntervalSec || 60, 2, Date.now(), qrEpochMs);
    const encSid = encryptSid(trackId);
    const encQid = encryptQid(wInfo.currentQrTrackId);
    const qrSubB = await request(app).post('/api/qr-attendance/submit').set(stuB.authHeader).send({
      sessionTrackId: encSid,
      qrTrackId: encQid,
      deviceId: phones[stuB.trackId].installId,
      deviceProof: phones[stuB.trackId].proof({ sessionTrackId: encSid, qrTrackId: encQid }),
      latitude: 11.01, longitude: 77.02, accuracy: 10
    });
    assert.equal(qrSubB.status, 200, JSON.stringify(qrSubB.body));

    const attRec = await M.LiveSessionsAtt.findOne({ sessionTrackId: trackId, studentId: stuB.user._id }).lean();
    assert.equal(String(attRec.classId), String(clsB._id));
    assert.equal(attRec.className, '25-29 CSE-B');

    // stuC rejected
    const qrSubC = await request(app).post('/api/qr-attendance/submit').set(stuC.authHeader).send({
      sessionTrackId: encSid,
      qrTrackId: encQid,
      deviceId: phones[stuC.trackId].installId,
      deviceProof: phones[stuC.trackId].proof({ sessionTrackId: encSid, qrTrackId: encQid }),
      latitude: 11.01, longitude: 77.02, accuracy: 10
    });
    assert.equal(qrSubC.status, 403);

    // Per-class finalization on ScanLiveSession
    await request(app).post('/api/attendance').set(teacher.authHeader).send({
      classId: String(clsA._id), subjectId: String(sub._id), date: DATE, periodNumbers: [3, 4], topic: 'QR Combined',
      scanLiveSessionId: trackId,
      records: [{ studentTrackId: stuA.trackId, status: 'absent' }]
    }).expect(201);
    let scanDoc = await M.ScanLiveSession.findOne({ sessionTrackId: trackId }).lean();
    assert.equal(scanDoc.isFinalSaved, false);

    await request(app).post('/api/attendance').set(teacher.authHeader).send({
      classId: String(clsB._id), subjectId: String(sub._id), date: DATE, periodNumbers: [3, 4], topic: 'QR Combined',
      scanLiveSessionId: trackId,
      records: [{ studentTrackId: stuB.trackId, status: 'present' }]
    }).expect(201);
    scanDoc = await M.ScanLiveSession.findOne({ sessionTrackId: trackId }).lean();
    assert.equal(scanDoc.isFinalSaved, true);
  });

  it('Rep Share: each class reps are informed separately via pulse/pending and cannot mark another class roster', async () => {
    const groupId = 'CG_DOMAIN_1';
    const reqA = await request(app).post('/api/rep-share/request').set(teacher.authHeader).send({
      classId: String(clsA._id), subjectId: String(sub._id), date: DATE, periodNumbers: [3, 4], topic: 'Combined Rep', combinedGroupId: groupId
    });
    const reqB = await request(app).post('/api/rep-share/request').set(teacher.authHeader).send({
      classId: String(clsB._id), subjectId: String(sub._id), date: DATE, periodNumbers: [3, 4], topic: 'Combined Rep', combinedGroupId: groupId
    });
    assert.equal(reqA.status, 201, JSON.stringify(reqA.body));
    assert.equal(reqB.status, 201, JSON.stringify(reqB.body));
    assert.equal(reqA.body.session.combinedGroupId, groupId);
    assert.equal(reqB.body.session.combinedGroupId, groupId);

    // Co-rep #2 of clsA sees clsA session in /pulse!
    const pulseA2 = await request(app).get('/api/student/pulse').set(repA2.authHeader);
    assert.equal(pulseA2.status, 200, JSON.stringify(pulseA2.body));
    assert.equal(pulseA2.body.repShare.hasPending, true);
    assert.equal(String(pulseA2.body.repShare.sessionId), String(reqA.body.session._id));

    // repB1 sees ONLY clsB roster in /pending
    const pendB = await request(app).get('/api/rep-share/pending').set(repB1.authHeader);
    assert.equal(pendB.body.hasPending, true);
    assert.equal(String(pendB.body.session._id), String(reqB.body.session._id));
    assert.deepEqual(
      pendB.body.students.map(s => s.trackId).sort(),
      [stuB.trackId, repB1.trackId].sort()
    );

    // repB1 cannot edit clsA draft -> 403
    const crossEdit = await request(app).put('/api/rep-share/draft/' + reqA.body.session.sessionTrackId).set(repB1.authHeader).send({
      marks: [{ studentTrackId: stuA.trackId, status: 'Absent' }]
    });
    assert.equal(crossEdit.status, 403);
  });
});
