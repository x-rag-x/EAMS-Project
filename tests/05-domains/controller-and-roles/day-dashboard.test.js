'use strict';

// GET /api/controller/day-dashboard: today's dashboard on the controller Overview, limited to the person's departments.

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const mongoose = require('mongoose');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { createDepartment, createClass } = require('../../_infra/factories');
const { TODAY, NOW, seedScheduleWeek } = require('../../_fixtures/scheduleWeek');
const M = require('../../../models');

describe('Controller · today’s dashboard', () => {
  let clock, app, w, ece, eceClass, principal, actingEce;

  const get = (who, query = '') => request(app).get(`/api/controller/day-dashboard${query}`).set(who.authHeader);
  const day = async (who, query) => {
    const res = await get(who, query);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.data;
  };
  const classNames = (d) => d.liveGrid.classes.map(c => c.className).sort();
  const leave = (teacher, dept, name) => ({
    requestId: `TR-FL-${name}`, teacherId: teacher.user._id, teacherTrackId: teacher.trackId, teacherName: teacher.user.fullName,
    deptId: dept._id, deptName: dept.name, fromDate: TODAY, toDate: TODAY, dates: [TODAY], daysCount: 1, reason: 'Personal', status: 'Approved', createdAt: new Date(),
  });

  before(async () => {
    clock = freezeIST(NOW); // Tuesday, period 3 is running
    await startMongo({ replicaSet: true });
    // MongoDB would remove the sessions of this frozen day by the real clock
    await mongoose.connection.db.admin().command({ setParameter: 1, ttlMonitorEnabled: false });
    app = getApp();
    w = await seedScheduleWeek();
    ece = await createDepartment({ code: 'ECE', name: 'Electronics' });
    eceClass = await createClass(ece, { name: 'II ECE A', section: 'A', year: 'II', trackId: undefined });
    const eceTeacher = await mintAuthSession('teacher', { deptId: ece._id, fullName: 'Esha Rao', username: 'esha.rao' });
    actingEce = await mintAuthSession('teacher', { deptId: ece._id, fullName: 'Farid Ali', username: 'farid.ali' });
    principal = await mintAuthSession('principal', { fullName: 'Prema Nair', username: 'prema.nair' });
    await M.SectionTimetable.create({ classId: eceClass._id, className: eceClass.name, deptId: ece._id, deptName: ece.name, slots: {
      Tuesday_3: { day: 'Tuesday', period: 3, span: 1, subject: 'Circuits', subjectName: 'Circuits', teacher: 'Esha Rao', teacherTrackId: eceTeacher.trackId, room: 'LH-900', type: 'theory' },
    } });
    await M.Room.collection.insertMany(['LH-900', 'LH-901'].map(hallNo => ({ hallNo, name: hallNo, status: 'Available', createdAt: new Date() })));
    await M.ActingRole.collection.insertOne({ holderTrackId: actingEce.trackId, role: 'hod', key: 'ECE', status: 'active', from: TODAY, to: TODAY, createdAt: new Date() });
    await M.TeacherLeaveRequest.collection.insertMany([leave(eceTeacher, ece, 'ECE'), leave(w.bala, w.dept, 'CSE')]);
  });
  after(async () => {
    if (clock) clock.restore();
    await stopMongo({ drop: true });
  });

  it('an HOD gets the classes, registers and leave of their own department', async () => {
    const d = await day(w.hod);
    assert.deepEqual(classNames(d), ['II CSE A', 'II CSE B']);
    assert.deepEqual(d.absentCoverage.map(a => a.teacherName), ['Bala Kumar']);
    assert.ok(d.unmarkedAlerts.length > 0);
    assert.ok(d.unmarkedAlerts.every(a => a.className.startsWith('II CSE')));
    assert.equal(d.disruptions.uncoveredSlots.length, 0, 'the uncovered class is in the other department');
  });

  it('a department cannot be asked for by an HOD of another one', async () => {
    assert.deepEqual(classNames(await day(w.hod, `?deptId=${ece._id}`)), ['II CSE A', 'II CSE B']);
  });

  it('a room used by another department is not shown as free', async () => {
    const { roomsMap } = await day(w.hod);
    assert.deepEqual(roomsMap.occupiedNow.map(r => [r.hallNo, r.className]), [['LH-900', 'II ECE A']]);
    assert.deepEqual(roomsMap.freeNow.map(r => r.hallNo), ['LH-901']);
  });

  it('an Acting HOD gets the department they act for', async () => {
    const d = await day(actingEce);
    assert.deepEqual(classNames(d), ['II ECE A']);
    assert.deepEqual(d.absentCoverage.map(a => a.teacherName), ['Esha Rao']);
    assert.equal(d.disruptions.uncoveredSlots.length, 1);
  });

  it('the Principal gets every department, or the one they pick', async () => {
    assert.deepEqual(classNames(await day(principal)), ['II CSE A', 'II CSE B', 'II ECE A']);
    assert.deepEqual(classNames(await day(principal, `?deptId=${ece._id}`)), ['II ECE A']);
  });

  it('an overdue register carries the session its reminder is sent for', async () => {
    const { unmarkedAlerts } = await day(w.hod);
    const alert = unmarkedAlerts.find(a => a.className === 'II CSE A' && a.period === 'P1');
    const session = await M.ClassSession.findById(alert.sessionId).lean();
    assert.deepEqual([session.className, session.periodNumber], ['II CSE A', 1]);
    const res = await request(app).post(`/api/controller/sessions/${alert.sessionId}/nudge`).set(w.hod.authHeader);
    assert.equal(res.status, 200, JSON.stringify(res.body));
  });

  it('marks classes as leave on both TT and controller dashboards when calendar declares a holiday', async () => {
    const calDate = new Date(`${TODAY}T00:00:00.000Z`);
    await M.CalendarDay.create({
      CalendarTrackId: 'CAL-TEST-LEAVE',
      date: calDate,
      day: 'Tuesday',
      details: [{ dayType: 'leave', comments: 'Founder Day' }]
    });
    try {
      const ctrl = await day(principal);
      assert.equal(ctrl.isLeaveDay, true);
      assert.equal(ctrl.dayType, 'leave');
      assert.equal(ctrl.leaveReason, 'Founder Day');
      assert.ok(ctrl.liveGrid.classes.length > 0);
      assert.ok(ctrl.liveGrid.classes.every(c => c.isLeave === true && c.dayType === 'leave' && c.leaveReason === 'Founder Day'));
      assert.ok(ctrl.liveGrid.classes.every(c => Object.values(c.periods).every(p => p.status === 'leave' && p.subject === 'Leave')));
      assert.equal(ctrl.unmarkedAlerts.length, 0);
      assert.equal(ctrl.disruptions.uncoveredSlots.length, 0);
      assert.equal(ctrl.roomsMap.occupiedNow.length, 0);

      const ttRes = await request(app).get(`/api/timetable/dashboard-cockpit?date=${TODAY}`).set(w.sudo.authHeader);
      assert.equal(ttRes.status, 200, JSON.stringify(ttRes.body));
      assert.equal(ttRes.body.data.isLeaveDay, true);
      assert.equal(ttRes.body.data.dayType, 'leave');
      assert.equal(ttRes.body.data.leaveReason, 'Founder Day');
      assert.ok(ttRes.body.data.liveGrid.classes.every(c => c.isLeave === true && c.periods.P1.status === 'leave' && c.periods.P1.subject === 'Leave'));
    } finally {
      await M.CalendarDay.deleteOne({ date: calDate });
    }
  });

  it('marks only the affected class as leave when MXM dayType is leave without a calendar row', async () => {
    await M.MxmDay.create({
      trackId: 'MXM-TEST-LEAVE-ECE',
      classId: eceClass._id,
      className: eceClass.name,
      deptId: ece._id,
      deptCode: ece.code,
      date: TODAY,
      month: TODAY.slice(0, 7),
      env: 'production',
      dayType: 'leave',
      notes: 'Department leave',
      slots: []
    });
    try {
      const ctrl = await day(principal);
      assert.equal(ctrl.isLeaveDay, false);
      const eceRow = ctrl.liveGrid.classes.find(c => c.className === 'II ECE A');
      const cseRow = ctrl.liveGrid.classes.find(c => c.className === 'II CSE A');
      assert.equal(eceRow.isLeave, true);
      assert.equal(eceRow.leaveReason, 'Department leave');
      assert.equal(eceRow.periods.P1.status, 'leave');
      assert.equal(eceRow.periods.P1.subject, 'Leave');
      assert.equal(cseRow.isLeave, false);
      assert.equal(ctrl.roomsMap.occupiedNow.length, 0);

      const actingCtrl = await day(actingEce);
      assert.equal(actingCtrl.isLeaveDay, true);
      assert.equal(actingCtrl.leaveReason, 'Department leave');
    } finally {
      await M.MxmDay.deleteOne({ trackId: 'MXM-TEST-LEAVE-ECE' });
    }
  });

  it('refuses teachers, students, unknown queries and people who are not signed in', async () => {
    assert.equal((await get(w.anu)).status, 403);
    assert.equal((await get(w.students[0])).status, 403);
    assert.equal((await get(w.hod, '?env=development')).status, 400);
    assert.equal((await request(app).get('/api/controller/day-dashboard')).status, 401);
  });
});
