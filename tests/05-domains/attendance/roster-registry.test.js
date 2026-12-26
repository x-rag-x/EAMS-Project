'use strict';

// Attendance Roster, Attendance Registry and the student popup, for a class and a subject that have track ids.

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { createDepartment, createClass, createSubject } = require('../../_infra/factories');
const { overview } = require('../../../services/students/overview');
const { getTeacherInsights } = require('../../../services/attendanceInsights');
const M = require('../../../models');

const DAY = '2026-12-22'; // a Tuesday
const NAMES = ['Asha K', 'Bharath S', 'Chandru M'];

describe('Attendance roster and registry of a class with a track id', () => {
  let clock, app, cls, ds, maths, advisor, outsider, students;

  before(async () => {
    clock = freezeIST(`${DAY}T15:00:00+05:30`);
    await startMongo({ replicaSet: true });
    await clearDatabase();
    app = getApp();

    const dept = await createDepartment({ code: 'CSE', name: 'Computer Science' });
    advisor = await mintAuthSession('teacher', { deptId: dept._id, fullName: 'Anu Raman' });
    outsider = await mintAuthSession('teacher', { deptId: dept._id, fullName: 'Chitra Devi' });
    cls = await createClass(dept, {
      name: 'II CSE A', trackId: 'TR-CLS-0003', year: 'II', advisorTeacherId: advisor.user._id, advisorTeacherTrackId: advisor.trackId,
    });
    ds = await createSubject(dept, { name: 'Data Structures', code: 'CS301', shortForm: 'DS', trackId: 'TR-SUB-0007' });
    maths = await createSubject(dept, { name: 'Discrete Mathematics', code: 'MA301', shortForm: 'DM', trackId: 'TR-SUB-0008' });
    students = [];
    for (const [i, fullName] of NAMES.entries()) {
      students.push(await mintAuthSession('student', { deptId: dept._id, classId: cls._id, className: cls.name, fullName, registerNo: `REG90${i + 1}` }));
    }
    // a register holds a subject by its track id, or by its code when a teacher saved it from the page
    const register = (n, subjectId, marks) => ({
      periodNumber: n, periodNumbers: [n], subjectTrackId: subjectId, teacherTrackId: advisor.trackId, markedBy: 'Anu Raman', markedAt: new Date(),
      source: { method: 'Manual' }, records: students.map((s, i) => ({ studentTrackId: s.trackId, status: marks[i] === 'P' ? 'P' : 'AB', reason: null })),
    });
    await M.ClassAttendance.create({
      batch: '2025-2029', year: 2, sem: 3, classId: 'TR-CLS-0003', departmentCode: 'CSE', date: new Date(`${DAY}T00:00:00.000Z`),
      periods: [register(1, 'TR-SUB-0007', 'PPA'), register(2, maths.subjectCode, 'PAP')],
    });
    const held = (subjectTrackId, classesAttended) => ({ subjectTrackId, sem: 3, classesHeld: 4, classesAttended, updatedAt: new Date() });
    await M.StudentAttendance.create({
      studentTrackId: students[0].trackId, batch: '2025-2029', departmentCode: 'CSE', classId: String(cls._id),
      records: [held('TR-SUB-0007', 3), held(maths.subjectCode, 4), held(String(ds._id), 2)],
    });
  });
  after(async () => {
    if (clock) clock.restore();
    await stopMongo({ drop: true });
  });

  const get = (path, query, who = advisor) => request(app).get(`/api/attendance-records${path}`).query(query).set(who.authHeader);

  it('the roster lists the students, by the class id and by the track id', async () => {
    for (const classId of [String(cls._id), 'TR-CLS-0003']) {
      const res = await get('/roster', { classId, date: DAY, period: 1 });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.deepEqual(res.body.data.students.map(s => [s.name, s.status]), [['Asha K', 'P'], ['Bharath S', 'P'], ['Chandru M', 'AB']]);
      assert.equal(res.body.data.strength.enrolled, 3);
    }
  });

  it('the registry has one row for each student', async () => {
    const res = await get('/registry', { classId: 'TR-CLS-0003', from: DAY, to: DAY });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.students.length, 3);
  });

  it('both still refuse a teacher who is not the advisor', async () => {
    assert.equal((await get('/roster', { classId: 'TR-CLS-0003', date: DAY }, outsider)).status, 403);
    assert.equal((await get('/registry', { classId: 'TR-CLS-0003', from: DAY, to: DAY }, outsider)).status, 403);
  });

  it('the roster side panel names the subject of every period', async () => {
    const res = await get('/roster/student', { classId: 'TR-CLS-0003', date: DAY, studentTrackId: students[0].trackId });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.data.periods.map(p => [p.subject, p.subjectName]), [
      ['TR-SUB-0007', 'Data Structures'], [maths.subjectCode, 'Discrete Mathematics'],
    ]);
  });

  it('the student popup names each subject, however the register holds it', async () => {
    const { attendance } = await overview(await M.Student.findById(students[0].user._id).lean());
    assert.deepEqual(attendance.bySubject.map(s => [s.name, s.code]), [
      ['Data Structures', 'CS301'], ['Discrete Mathematics', 'MA301'], ['Data Structures', 'CS301'],
    ]);
  });

  it('attendance insights name the subject when a register holds its track id', async () => {
    const ask = (subjectId) => getTeacherInsights({ user: advisor.user, from: '2026-12-15', to: DAY, subjectId });
    assert.deepEqual((await ask()).classes.map(c => c.subjectName).sort(), ['Data Structures', 'Discrete Mathematics']);
    assert.deepEqual((await ask(String(ds._id))).classes.map(c => c.subjectName), ['Data Structures'], 'the filter finds the register too');
  });
});
