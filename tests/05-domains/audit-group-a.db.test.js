'use strict';

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { freezeIST } = require('../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../_infra/mongo');
const { getApp } = require('../_infra/app');
const { mintAuthSession } = require('../_infra/auth');
const { createDepartment, createClass } = require('../_infra/factories');
const M = require('../../models');

const DAY = '2026-12-22';

describe('Audit 3.12 · Group A Backend Integration Tests', () => {
  let clock, app, dept, cls, advisor, sudo, stu;

  before(async () => {
    clock = freezeIST(`${DAY}T10:00:00+05:30`);
    await startMongo({ replicaSet: true });
    await clearDatabase();
    app = getApp();

    dept = await createDepartment({ code: 'QAA', name: 'QA Group A' });
    sudo = await mintAuthSession('sudo', { deptId: dept._id, fullName: 'QA Sudo' });
    advisor = await mintAuthSession('teacher', { deptId: dept._id, fullName: 'QA Advisor' });
    cls = await createClass(dept, {
      name: '25-29 QAA-A',
      trackId: 'TR-CLS-QAA1',
      year: 'II',
      advisorTeacherId: advisor.user._id,
      advisorTeacherTrackId: advisor.trackId
    });
    stu = await mintAuthSession('student', {
      deptId: dept._id,
      classId: cls._id,
      className: cls.name,
      fullName: 'QA Student 1',
      registerNo: '714025999001'
    });
  });

  after(async () => {
    if (clock) clock.restore();
    await stopMongo({ drop: true });
  });

  it('BUG-104: GroupODInvite allows finalizing status transition in Mongoose', async () => {
    const inv = await M.GroupODInvite.create({
      inviteId: 'TR-GOD-TEST01',
      facultyTrackId: advisor.trackId,
      facultyName: 'QA Advisor',
      teamHeadTrackId: stu.trackId,
      teamHeadName: 'QA Student 1',
      status: 'submitted_by_student',
      eventDetails: { name: 'QA Symposium', startDate: DAY, endDate: DAY },
      members: [{ studentTrackId: stu.trackId, studentName: 'QA Student 1', studentRegNo: '714025999001' }]
    });
    const claimed = await M.GroupODInvite.findOneAndUpdate(
      { _id: inv._id, status: 'submitted_by_student' },
      { $set: { status: 'finalizing' } },
      { returnDocument: 'after' }
    );
    assert.equal(claimed.status, 'finalizing');
  });

  it('BUG-106 & BUG-034: /roster returns null dayPct when unrecorded and /roster/student accepts class name', async () => {
    const r1 = await request(app)
      .get('/api/attendance-records/roster')
      .query({ classId: cls.name, date: DAY })
      .set('Authorization', `Bearer ${advisor.token}`);
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    const row = r1.body.data.students.find(s => s.trackId === stu.trackId);
    assert.ok(row, 'student missing from roster');
    assert.equal(row.dayPct, null);

    const r2 = await request(app)
      .get('/api/attendance-records/roster/student')
      .query({ classId: cls.name, date: DAY, studentTrackId: stu.trackId })
      .set('Authorization', `Bearer ${advisor.token}`);
    assert.equal(r2.status, 200, JSON.stringify(r2.body));
    assert.equal(r2.body.data.student.trackId, stu.trackId);
  });

  it('BUG-081: POST /api/devices/windows accepts datetime-local format and rejects reversed range', async () => {
    const okRes = await request(app)
      .post('/api/devices/windows')
      .set('Authorization', `Bearer ${sudo.token}`)
      .send({
        scope: 'department',
        deptId: String(dept._id),
        from: '2026-12-26T09:00',
        to: '2026-12-28T17:30',
        note: 'QA window'
      });
    assert.equal(okRes.status, 200, JSON.stringify(okRes.body));
    assert.equal(okRes.body.ok, true);

    const badRes = await request(app)
      .post('/api/devices/windows')
      .set('Authorization', `Bearer ${sudo.token}`)
      .send({
        scope: 'department',
        deptId: String(dept._id),
        from: '2026-12-28T17:30',
        to: '2026-12-26T09:00',
        note: 'Reversed'
      });
    assert.equal(badRes.status, 400);
  });

  it('BUG-075: PUT /api/exams/:id accepts status=cancelled and clears calendar mark', async () => {
    const examDate = '2026-12-29';
    const created = await request(app)
      .post('/api/exams')
      .set('Authorization', `Bearer ${sudo.token}`)
      .send({
        title: 'QA Cancel Test',
        examType: 'Internal 1',
        academicYear: '2026-2027',
        year: 'II',
        semester: 'III',
        batch: '2025-2029',
        deptId: String(dept._id),
        deptName: dept.name,
        Dates: [examDate],
        timing: { start: '09:30', end: '12:30' }
      });
    assert.equal(created.status, 201, JSON.stringify(created.body));

    const updated = await request(app)
      .put(`/api/exams/${created.body.ExamTrackId}`)
      .set('Authorization', `Bearer ${sudo.token}`)
      .send({ status: 'cancelled' });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.status, 'cancelled');

    const calDay = await M.CalendarDay.findOne({ date: new Date(`${examDate}T00:00:00.000Z`) }).lean();
    const stillExam = calDay && (calDay.details || []).some(d => d.examTrackId === created.body.ExamTrackId && d.dayType === 'exam');
    assert.equal(Boolean(stillExam), false, 'Exam calendar mark should be cleared when cancelled');
  });

  it('BUG-032: GET /api/trust/students returns true total and paginates beyond 200', async () => {
    const bulk = [];
    for (let i = 0; i < 205; i++) {
      bulk.push({
        trackId: `TR-STU-P${String(i).padStart(4, '0')}`,
        fullName: `Paged Student ${i}`,
        username: `paged_${i}`,
        registerNo: `71402588${String(i).padStart(4, '0')}`,
        password: 'hashed_placeholder_value',
        role: 'student',
        deptId: dept._id,
        classId: cls._id,
        class: cls.name,
        section: 'A',
        trust: { score: 85, band: 'normal' }
      });
    }
    await M.Student.insertMany(bulk);

    const p1 = await request(app)
      .get('/api/trust/students')
      .query({ page: 1, limit: 100 })
      .set('Authorization', `Bearer ${sudo.token}`);
    assert.equal(p1.status, 200, JSON.stringify(p1.body));
    assert.equal(p1.body.total, 206); // 205 bulk + 1 fixture student
    assert.equal(p1.body.stats.total, 206);
    assert.equal(p1.body.pages, 3);
    assert.equal(p1.body.students.length, 100);

    const p3 = await request(app)
      .get('/api/trust/students')
      .query({ page: 3, limit: 100 })
      .set('Authorization', `Bearer ${sudo.token}`);
    assert.equal(p3.status, 200);
    assert.equal(p3.body.students.length, 6);
  });

  it('BUG-012: POST /api/logs accepts admin action payload without _id', async () => {
    const res = await request(app)
      .post('/api/logs')
      .set('Authorization', `Bearer ${sudo.token}`)
      .send({
        role: 'admin',
        userName: 'QA Sudo',
        action: 'Department Added',
        details: '"QA" (QAA)',
        type: 'add',
        timestamp: new Date().toISOString()
      });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.ok, true);
  });
});
