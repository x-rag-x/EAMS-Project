'use strict';

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo, clearDatabase } = require('../_infra/mongo');
const { getApp } = require('../_infra/app');
const { mintAuthSession } = require('../_infra/auth');
const { createDepartment, createClass } = require('../_infra/factories');
const { loadTodayPlan } = require('../../services/studentPortal/todayPlan');
const M = require('../../models');

describe('Audit 3.12 · Group E Backend Integration Tests', () => {
  let app, deptA, deptB, clsA, stuA, sudo;

  before(async () => {
    await startMongo({ replicaSet: true });
    await clearDatabase();
    app = getApp();
    deptA = await createDepartment({ code: 'CSE', name: 'Computer Science' });
    deptB = await createDepartment({ code: 'ECE', name: 'Electronics' });
    clsA = await createClass(deptA, { name: '25-29 CSE-A', batch: '2025-2029', year: 'II', sem: 'III' });
    stuA = await mintAuthSession('student', { deptId: deptA._id, classId: clsA._id, className: clsA.name, registerNo: '714025104001' });
    sudo = await mintAuthSession('sudo', { deptId: deptA._id, fullName: 'QA Sudo E' });

    await M.SectionTimetable.create({
      classId: clsA._id,
      className: clsA.name,
      deptId: deptA._id,
      deptName: deptA.name,
      slots: {
        Tuesday_1: {
          day: 'Tuesday',
          period: '1',
          periodNumber: 1,
          subject: 'Algorithms',
          teacher: 'Prof. Algo'
        }
      }
    });
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('BUG-026: /api/dashboard/attendance-overview marks CalendarDay holiday as weekend/holiday and working Saturday as working', async () => {
    await M.CalendarDay.create({
      date: new Date('2026-12-09T00:00:00.000Z'),
      day: 'Wednesday',
      CalendarTrackId: 'CAL-E-2026-12-09',
      details: [{ dayType: 'holiday', comments: 'Founders Day' }]
    });
    await M.CalendarDay.create({
      date: new Date('2026-12-12T00:00:00.000Z'),
      day: 'Saturday',
      CalendarTrackId: 'CAL-E-2026-12-12',
      details: [{ dayType: 'working', followsWeekday: 'Tuesday', comments: 'Follows Tuesday' }]
    });
    const res = await request(app)
      .get('/api/dashboard/attendance-overview?from=2026-12-09&to=2026-12-12')
      .set('Authorization', `Bearer ${sudo.token}`);
    assert.equal(res.status, 200);
    const byDate = Object.fromEntries((res.body.chartItems || []).map(x => [x.date, x]));
    assert.equal(byDate['2026-12-09'].dayType, 'holiday');
    assert.equal(byDate['2026-12-09'].type, 'weekend');
    assert.equal(byDate['2026-12-12'].dayType, 'working');
    assert.equal(byDate['2026-12-12'].type, 'nodata');
  });

  it('BUG-066 & BUG-074: working Saturday shows followed weekday classes and other-dept exam does not block CSE', async () => {
    // Exam for ECE (deptB) on 2026-12-12 should NOT block CSE (deptA)
    await M.CalendarDay.updateOne(
      { date: new Date('2026-12-12T00:00:00.000Z') },
      { $push: { details: { year: 'II', deptId: deptB._id, deptCode: 'ECE', dayType: 'exam', comments: 'ECE Internal', timing: { start: '09:00', end: '16:00' } } } }
    );
    const plan = await loadTodayPlan(stuA.user, { dateStr: '2026-12-12', day: 'Saturday', hhmm: '09:00' });
    assert.equal(plan.isHoliday, false, 'ECE exam must not block CSE student');
    assert.equal(plan.todaySchedule.length, 1, 'Working Saturday must show Tuesday classes');
    assert.equal(plan.todaySchedule[0].subject, 'Algorithms');
  });
});
