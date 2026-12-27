'use strict';

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo, clearDatabase } = require('../_infra/mongo');
const { getApp } = require('../_infra/app');
const { mintAuthSession } = require('../_infra/auth');
const { createDepartment, createClass } = require('../_infra/factories');
const { countWorkingLeaveDays, expandPeriodNumbers } = require('../../utils/teacherMatch');
const { resolveTeacherRange, getTeacherIdentity } = require('../../utils/teacherSchedule');
const { pathFor } = require('../../services/notify/actions');
const M = require('../../models');

describe('Audit 3.12 · Group C Backend Integration Tests', () => {
  let app, dept, cls, tAlice, tBob, tCarol, hod;

  before(async () => {
    await startMongo({ replicaSet: true });
    await clearDatabase();
    app = getApp();
    dept = await createDepartment({ code: 'QAC', name: 'QA Group C' });
    cls = await createClass(dept, { name: '25-29 QAC-A', batch: '2025-2029', year: 'II', sem: 'III' });
    tAlice = await mintAuthSession('teacher', { deptId: dept._id, deptCode: 'QAC', department: 'QA Group C', fullName: 'Alice Teacher' });
    tBob = await mintAuthSession('teacher', { deptId: dept._id, deptCode: 'QAC', department: 'QA Group C', fullName: 'Bob Busy' });
    tCarol = await mintAuthSession('teacher', { deptId: dept._id, deptCode: 'QAC', department: 'QA Group C', fullName: 'Carol Free' });
    hod = await mintAuthSession('hod', { deptId: dept._id, deptCode: 'QAC', department: 'QA Group C', fullName: 'HOD QAC' });

    // Stored timetable where Bob has ONLY teacherId (empty teacherTrackId) on Monday P3,
    // and Alice has a 3-period Lab on Monday P3-P5? Use separate classes so Alice teaches class2? Wait:
    // Give Bob P3 on cls, and Alice P3-P5 lab on a second class.
    const cls2 = await createClass(dept, { name: '25-29 QAC-B', batch: '2025-2029', year: 'II', sem: 'III' });
    await M.SectionTimetable.create({
      classId: cls._id,
      className: cls.name,
      deptId: dept._id,
      deptName: dept.name,
      slots: {
        Monday_3: {
          day: 'Monday',
          period: '3',
          periodNumber: 3,
          subject: 'Networks',
          teacherId: tBob.user._id,
          teacherTrackId: '', // intentionally empty — BUG-048 root cause
          teacher: tBob.user.fullName
        }
      }
    });
    await M.SectionTimetable.create({
      classId: cls2._id,
      className: cls2.name,
      deptId: dept._id,
      deptName: dept.name,
      slots: {
        Monday_3: {
          day: 'Monday',
          period: '3',
          periodNumber: 3,
          span: 3,
          isLab: true,
          type: 'Lab',
          subject: 'OS Lab',
          teacherId: tAlice.user._id,
          teacherTrackId: tAlice.user.trackId,
          teacher: tAlice.user.fullName
        }
      }
    });
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('BUG-048: GET /api/leave/substitutes/available excludes teacherId-only busy teacher and POST accept refuses clash', async () => {
    const monday = '2026-12-28'; // Monday
    const res = await request(app)
      .get(`/api/leave/substitutes/available?date=${monday}&periodNumber=3`)
      .set('Authorization', `Bearer ${tAlice.token}`);
    assert.equal(res.status, 200);
    const ids = (res.body.availableTeachers || []).map(t => t.trackId);
    assert.ok(!ids.includes(tBob.user.trackId), 'Bob (busy via teacherId only) must be excluded');
    assert.ok(ids.includes(tCarol.user.trackId), 'Carol (free) must be included');

    // Create a leave request asking Bob to cover Monday P3 and ensure accept returns 409 clash
    const leave = await M.TeacherLeaveRequest.create({
      teacherId: tAlice.user._id,
      teacherTrackId: tAlice.user.trackId,
      teacherName: tAlice.user.fullName,
      deptId: dept._id,
      deptCode: 'QAC',
      fromDate: monday,
      toDate: monday,
      dates: [monday],
      daysCount: 1,
      reason: 'Check clash',
      status: 'pending_hod',
      substitutions: [{
        date: monday,
        day: 'Monday',
        periodNumber: 3,
        className: '25-29 QAC-B',
        subjectName: 'OS Lab',
        substituteTeacherId: tBob.user._id,
        substituteTeacherTrackId: tBob.user.trackId,
        substituteTeacherName: tBob.user.fullName,
        status: 'pending'
      }]
    });
    const subId = leave.substitutions[0]._id;
    const acc = await request(app)
      .post(`/api/substitution/${subId}/accept`)
      .set('Authorization', `Bearer ${tBob.token}`)
      .send({ leaveId: String(leave._id) });
    assert.equal(acc.status, 409, 'Busy teacher accepting clash must be refused with 409');
  });

  it('BUG-049 & BUG-055: expandPeriodNumbers handles 3-period lab and accepted cover shows per-period in schedule', async () => {
    assert.deepEqual(expandPeriodNumbers(3, 3), [3, 4, 5]);
    const monday = '2026-12-28';
    const leave = await M.TeacherLeaveRequest.create({
      teacherId: tAlice.user._id,
      teacherTrackId: tAlice.user.trackId,
      teacherName: tAlice.user.fullName,
      deptId: dept._id,
      deptCode: 'QAC',
      fromDate: monday,
      toDate: monday,
      dates: [monday],
      daysCount: 1,
      reason: 'Lab split',
      status: 'pending_hod',
      substitutions: [
        { date: monday, day: 'Monday', periodNumber: 3, className: '25-29 QAC-B', subjectName: 'OS Lab', substituteTeacherId: tCarol.user._id, substituteTeacherTrackId: tCarol.user.trackId, substituteTeacherName: tCarol.user.fullName, status: 'accepted' },
        { date: monday, day: 'Monday', periodNumber: 4, className: '25-29 QAC-B', subjectName: 'OS Lab', substituteTeacherId: tBob.user._id, substituteTeacherTrackId: tBob.user.trackId, substituteTeacherName: tBob.user.fullName, status: 'rejected', rejectionReason: 'Busy' }
      ]
    });
    const carolIdn = await getTeacherIdentity(tCarol.user, tCarol.user.trackId);
    const days = await resolveTeacherRange(carolIdn, monday, monday);
    const carolSubSlots = days[0].slots.filter(s => s.role === 'substitute');
    assert.equal(carolSubSlots.length, 1);
    assert.equal(carolSubSlots[0].periodNumber, 3);
    assert.equal(carolSubSlots[0].span, 1);

    // BUG-054: HOD emergency approval confirms only accepted period 3, not rejected period 4
    await M.TeacherLeaveRequest.updateOne({ _id: leave._id }, { $set: { isEmergency: true, status: 'Pending' } });
    const appr = await request(app)
      .put(`/api/leave/teacher/${leave._id}/hod-approve`)
      .set('Authorization', `Bearer ${hod.token}`);
    assert.equal(appr.status, 200);
    const after = await M.TeacherLeaveRequest.findById(leave._id).lean();
    const p3 = after.substitutions.find(s => s.periodNumber === 3);
    const p4 = after.substitutions.find(s => s.periodNumber === 4);
    assert.equal(p3.status, 'confirmed');
    assert.equal(p4.status, 'rejected', 'Declined period must NOT become confirmed');
  });

  it('BUG-057: countWorkingLeaveDays returns 0 for Sunday and CalendarDay holiday', async () => {
    const sunday = '2026-12-27';
    assert.equal(await countWorkingLeaveDays([sunday], 'QAC'), 0);
    await M.CalendarDay.create({
      date: new Date('2026-12-29T00:00:00.000Z'),
      day: 'Tuesday',
      CalendarTrackId: 'CAL-TEST-2026-12-29',
      details: [{ dayType: 'holiday', comments: 'Test Holiday' }]
    });
    assert.equal(await countWorkingLeaveDays(['2026-12-28', '2026-12-29'], 'QAC'), 1);
  });

  it('BUG-051: pathFor appends ?request=<id> for HOD inbox leave notices', () => {
    const p = pathFor({
      type: 'leave.requested',
      kind: 'facultyLeaveHod',
      model: 'Teacher',
      reason: 'hod_of',
      access: { pages: { controller: {} } },
      subjectId: 'abc123'
    });
    assert.equal(p, '/hod/inbox?request=abc123');
  });

  it('BUG-053: declining a substitution notifies the department HOD', async () => {
    const leave = await M.TeacherLeaveRequest.create({
      teacherId: tAlice.user._id,
      teacherTrackId: tAlice.user.trackId,
      teacherName: tAlice.user.fullName,
      deptId: dept._id,
      deptCode: 'QAC',
      fromDate: '2026-12-30',
      toDate: '2026-12-30',
      dates: ['2026-12-30'],
      daysCount: 1,
      reason: 'Test decline notice',
      status: 'pending_hod',
      substitutions: [{
        date: '2026-12-30',
        day: 'Wednesday',
        periodNumber: 2,
        className: '25-29 QAC-B',
        subjectName: 'OS',
        substituteTeacherId: tCarol.user._id,
        substituteTeacherTrackId: tCarol.user.trackId,
        substituteTeacherName: tCarol.user.fullName,
        status: 'pending'
      }]
    });
    const res = await request(app)
      .post(`/api/substitution/${leave.substitutions[0]._id}/reject`)
      .set('Authorization', `Bearer ${tCarol.token}`)
      .send({ leaveId: String(leave._id), reason: 'Doctor visit' });
    assert.equal(res.status, 200);
    const hodNotifs = await M.NotificationEvent.find({ type: 'sub.declined' }).lean();
    assert.ok(hodNotifs.length >= 1, 'sub.declined notification event must be created');
  });
});
