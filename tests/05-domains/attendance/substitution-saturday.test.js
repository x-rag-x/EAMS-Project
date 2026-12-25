'use strict';

// An accepted substitution reaches the month timetable, and goes away with its leave. Working Saturdays have class sessions.

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const mongoose = require('mongoose');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { NOW, seedScheduleWeek } = require('../../_fixtures/scheduleWeek');
const { generateDailyClassSessions } = require('../../../jobs/dayStart');
const M = require('../../../models');

const SATURDAY = '2026-12-26';
const MONDAY = '2026-12-28'; // nobody has opened this day in the month timetable

describe('Substitutions in the month timetable · sessions on working Saturdays', () => {
  let clock, app, w;

  before(async () => {
    clock = freezeIST(NOW);
    await startMongo({ replicaSet: true });
    // MongoDB would remove the sessions of this frozen day by the real clock
    await mongoose.connection.db.admin().command({ setParameter: 1, ttlMonitorEnabled: false });
    app = getApp();
  });
  after(async () => {
    if (clock) clock.restore();
    await stopMongo({ drop: true });
  });
  beforeEach(async () => {
    clock.setTime(NOW);
    await clearDatabase();
    w = await seedScheduleWeek();
  });

  const post = (who, url, body = {}) => request(app).post(url).set(who.authHeader).send(body);
  const monthDay = (date) => M.MxmDay.findOne({ classId: w.clsA._id, date, env: 'production' }).lean();
  const p1 = async (date) => (await monthDay(date)).slots.find(s => s.period === 1);

  /** Anu asks Bala to take Monday period 1 of II CSE A. */
  const askBala = (extra = {}) => M.TeacherLeaveRequest.create({
    requestId: 'FL-TEST-1', teacherId: w.anu.user._id, teacherTrackId: w.anu.trackId, teacherName: w.anu.user.fullName,
    deptId: w.dept._id, deptCode: 'CSE', leaveType: 'Casual Leave', category: 'Leave', fromDate: MONDAY, toDate: MONDAY, dates: [MONDAY],
    daysCount: 1, reason: 'Family function', status: 'pending_hod',
    substitutions: [{
      date: MONDAY, day: 'Monday', periodNumber: 1, classId: w.clsA._id, className: w.clsA.name, subjectName: w.ds.name, subjectCode: w.ds.code,
      hallNo: 'LH-204', substituteTeacherId: w.bala.user._id, substituteTeacherTrackId: w.bala.trackId, substituteTeacherName: w.bala.user.fullName,
      status: 'requested', ...extra,
    }],
  });
  const accept = async (leave) => {
    const res = await post(w.bala, `/api/substitution/${leave.substitutions[0]._id}/accept`, { leaveId: String(leave._id) });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body;
  };

  it('an accepted substitution creates the month day when it is missing, with its history', async () => {
    assert.equal(await monthDay(MONDAY), null);
    const res = await accept(await askBala());
    assert.equal(res.matrixSync.mxmUpdated, true);

    const slot = await p1(MONDAY);
    assert.equal(slot.state, 'sub');
    assert.equal(slot.now.teacherTrackId, w.bala.trackId);
    assert.equal(slot.now.subject, w.ds.name);
    assert.equal(slot.now.hall, 'LH-204');
    assert.equal(slot.base.teacherTrackId, w.anu.trackId, 'the timetable underneath is unchanged');
    assert.equal(await M.MxmOp.countDocuments({ date: MONDAY, action: 'substitute', period: 1 }), 1);
    assert.deepEqual((await M.MxmVersion.find({ date: MONDAY }).sort({ versionNumber: 1 }).lean()).map(v => v.versionNumber), [1, 2]);
  });

  it('does not touch an exam or a holiday', async () => {
    await M.CalendarDay.create({ CalendarTrackId: 'TR-CAL-HOL', date: new Date(`${MONDAY}T00:00:00.000Z`), day: 'Monday', details: [{ dayType: 'leave' }] });
    assert.equal((await accept(await askBala())).matrixSync.mxmUpdated, false);
    assert.equal((await p1(MONDAY)).state, 'same');
  });

  for (const [name, end] of [
    ['is withdrawn', (l) => post(w.anu, `/api/leave/faculty/${l._id}/withdraw`)],
    ['is rejected by the HOD', (l) => post(w.hod, `/api/leave/faculty/${l._id}/hod-reject`, { reason: 'Exam duty that day' })],
    ['is cancelled', (l) => request(app).put(`/api/leave/teacher/cancel/${l._id}`).set(w.anu.authHeader).send({})],
    ['loses its substitute', (l) => post(w.bala, `/api/substitution/${l.substitutions[0]._id}/reject`, { leaveId: String(l._id), reason: 'Not free any more' })],
  ]) {
    it(`gives the class back to its teacher when the leave ${name}`, async () => {
      const leave = await askBala();
      await accept(leave);
      const res = await end(leave);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const slot = await p1(MONDAY);
      assert.equal(slot.state, 'same');
      assert.equal(slot.now.teacherTrackId, w.anu.trackId);
      assert.equal(slot.sub.toName, '');
    });
  }

  it('leaves a substitution made by somebody else alone', async () => {
    const leave = await askBala();
    await accept(leave);
    await M.MxmDay.updateOne({ classId: w.clsA._id, date: MONDAY, 'slots.period': 1 }, { $set: { 'slots.$.sub.toTrackId': w.other.trackId } });
    assert.equal((await post(w.anu, `/api/leave/faculty/${leave._id}/withdraw`)).status, 200);
    assert.equal((await p1(MONDAY)).state, 'sub');
  });

  it('a working Saturday gets the sessions of the weekday it follows, and attendance can be saved', async () => {
    clock.setTime(`${SATURDAY}T09:05:00+05:30`);
    await clearDatabase();
    w = await seedScheduleWeek(); // sign in on Saturday
    const first = await generateDailyClassSessions(SATURDAY);
    assert.equal(first.created, 1);
    assert.equal((await generateDailyClassSessions(SATURDAY)).created, 0, 'a second run adds nothing');
    const [session] = await M.ClassSession.find({ date: SATURDAY }).lean();
    assert.equal(session.classId, String(w.clsA._id));
    assert.equal(session.periodNumber, 1);
    assert.equal(session.scheduledTeacher.trackId, w.anu.trackId);
    assert.equal(session.status, 'scheduled');

    const saved = await post(w.anu, '/api/attendance', {
      classId: String(w.clsA._id), subjectId: String(w.ds._id), date: SATURDAY, periodNumber: 1,
      records: w.students.map(s => ({ studentTrackId: s.trackId, status: 'present' })),
    });
    assert.ok([200, 201].includes(saved.status), JSON.stringify(saved.body));
  });

  it('a Saturday off has no sessions, and a class with its own Saturday keeps it', async () => {
    const saturday = { date: new Date(`${SATURDAY}T00:00:00.000Z`) };
    await M.CalendarDay.updateOne(saturday, { $set: { details: [{ dayType: 'leave' }] } });
    assert.equal((await generateDailyClassSessions(SATURDAY)).created, 0);

    await M.CalendarDay.updateOne(saturday, { $set: { details: [{ dayType: 'working' }] } });
    const doc = await M.SectionTimetable.findOne({ classId: w.clsA._id }).lean();
    const own = { ...doc.slots.Mon_1, day: 'Saturday', period: 2 };
    await M.SectionTimetable.updateOne({ _id: doc._id }, { $set: { 'slots.Sat_2': own } });
    require('../../../services/timetableEffective').invalidateEffectiveCache();
    await generateDailyClassSessions(SATURDAY);
    assert.deepEqual((await M.ClassSession.find({ date: SATURDAY }).lean()).map(s => s.periodNumber), [2]);
  });
});
