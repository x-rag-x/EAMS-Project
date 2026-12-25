'use strict';

// Substitute, cancel and room change from the controller page, and holidays of the college or one department.
// Audit 2026-12-23: D1, D2, D3, D4 and S9.

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const mongoose = require('mongoose');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { createDepartment, createClass, createRoom } = require('../../_infra/factories');
const { TODAY, NOW, seedScheduleWeek } = require('../../_fixtures/scheduleWeek');
const { generateDailyClassSessions } = require('../../../jobs/dayStart');
const { resolveTeacherRange, getTeacherIdentity } = require('../../../utils/teacherSchedule');
const { verifyTeacherAssignment } = require('../../../utils/assignmentAuth');
const M = require('../../../models');

const THURSDAY = '2026-12-31'; // no class sessions exist yet
const LAB_DAY = '2026-12-23'; // II CSE A has a double in periods 5 and 6

describe('Class changes and holidays', () => {
  let clock, app, w, principal, ece, hodEce, clsEce;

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
    ece = await createDepartment({ code: 'ECE', name: 'Electronics' });
    clsEce = await createClass(ece, { name: 'II ECE A', year: 'II' });
    hodEce = await mintAuthSession('hod', { deptId: ece._id, deptCode: 'ECE', department: 'ECE', deptTrackId: ece.trackId });
    principal = await mintAuthSession('principal', { fullName: 'Meera Nair' });
    try { require('../../../services/deptHolidays').invalidateDeptHolidays(); } catch (_) { /* added with these fixes */ }
  });

  const post = (who, url, body = {}) => request(app).post(`/api/controller${url}`).set(who.authHeader).send(body);
  const sessionAt = (cls, date, periodNumber) => M.ClassSession.findOne({ classId: String(cls._id), date, periodNumber });
  const overrides = (cls, date, period) => M.Override.find({
    classId: cls._id, date: new Date(`${date}T00:00:00.000Z`), period, status: { $nin: ['released', 'cancelled'] },
  }).lean();
  const noticesFor = (who) => M.Inbox.find({ recipientId: who.user._id, recipientModel: 'Teacher' }).lean();
  const room = (doc) => createRoom({ type: 'Theory', ...doc });
  const dayOf = async (who, date) => {
    const teacher = await M.Teacher.findOne({ trackId: who.trackId }).lean();
    const range = await resolveTeacherRange(await getTeacherIdentity(teacher), date, date);
    return (range.days || range)[0].slots;
  };

  describe('Controller substitute (D4)', () => {
    const substitute = async (who, session, teacher) => post(who, `/sessions/${session._id}/substitute`, { substituteTeacherTrackId: teacher.trackId, reason: 'Anu is at a meeting' });

    it('refuses a teacher who has a class in that period, and changes nothing', async () => {
      const s = await sessionAt(w.clsA, TODAY, 1); // Chitra teaches II CSE B in period 1
      const res = await substitute(w.hod, s, w.other);
      assert.equal(res.status, 409, JSON.stringify(res.body));
      assert.match(res.body.error, /not free in period 1/);
      assert.equal((await sessionAt(w.clsA, TODAY, 1)).source, 'timetable');
      assert.equal((await overrides(w.clsA, TODAY, 1)).length, 0);
    });

    it('refuses a teacher on approved leave, the class\'s own teacher, and the HOD themself', async () => {
      await M.TeacherLeaveRequest.create({
        requestId: 'FL-1', teacherId: w.bala.user._id, teacherTrackId: w.bala.trackId, teacherName: 'Bala Kumar', leaveType: 'Casual Leave',
        fromDate: TODAY, toDate: TODAY, dates: [TODAY], daysCount: 1, reason: 'Family function', status: 'Approved',
      });
      const s = await sessionAt(w.clsA, TODAY, 4);
      assert.equal((await substitute(w.hod, s, w.bala)).status, 409);
      assert.equal((await substitute(w.hod, s, w.anu)).status, 400);
      assert.equal((await substitute(w.hod, s, w.hod)).status, 403);
      assert.equal((await sessionAt(w.clsA, TODAY, 4)).source, 'timetable');
    });

    it('writes one override, tells both teachers, and both see it in My Schedule', async () => {
      const s = await sessionAt(w.clsA, TODAY, 4);
      const res = await substitute(w.hod, s, w.bala);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.session.actualTeacher.trackId, w.bala.trackId);

      const [ov, ...more] = await overrides(w.clsA, TODAY, 4);
      assert.equal(more.length, 0);
      assert.equal(ov.type, 'substitute');
      assert.equal(ov.substituteTeacher.trackId, w.bala.trackId);
      assert.equal(ov.originalTeacher.trackId, w.anu.trackId);
      assert.equal((await noticesFor(w.bala)).length, 1);
      assert.equal((await noticesFor(w.anu)).length, 1);

      assert.equal((await dayOf(w.anu, TODAY)).find(x => x.periodNumber === 4).status, 'substituted');
      const extra = (await dayOf(w.bala, TODAY)).find(x => x.periodNumber === 4);
      assert.equal(extra.role, 'substitute');
      assert.equal(extra.room, 'LH-204');
    });

    it('a second substitute replaces the first in the same override', async () => {
      const s = await sessionAt(w.clsA, TODAY, 4);
      assert.equal((await substitute(w.hod, s, w.bala)).status, 200);
      assert.equal((await substitute(w.hod, s, w.other)).status, 200);
      const rows = await overrides(w.clsA, TODAY, 4);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].substituteTeacher.trackId, w.other.trackId);
      assert.equal((await noticesFor(w.bala)).length, 2, 'Bala also hears that the class was given to someone else');
    });

    it('a lab over two periods changes as one class', async () => {
      await generateDailyClassSessions(LAB_DAY);
      const res = await substitute(w.hod, await sessionAt(w.clsA, LAB_DAY, 6), w.bala);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      for (const p of [5, 6]) assert.equal((await sessionAt(w.clsA, LAB_DAY, p)).actualTeacher.trackId, w.bala.trackId, `period ${p}`);
      assert.equal((await overrides(w.clsA, LAB_DAY, 5)).length, 1);
      await generateDailyClassSessions(LAB_DAY);
      for (const p of [5, 6]) assert.equal((await sessionAt(w.clsA, LAB_DAY, p)).actualTeacher.trackId, w.bala.trackId, `period ${p} after the hourly job`);
    });

    it('a HOD cannot change a class of another department', async () => {
      const s = await sessionAt(w.clsA, TODAY, 4);
      assert.equal((await substitute(hodEce, s, w.bala)).status, 403);
    });
  });

  describe('Controller cancel and room change (D4)', () => {
    it('a cancelled class stays cancelled after the hourly job, and the teacher is told', async () => {
      const s = await sessionAt(w.clsA, TODAY, 4);
      const res = await post(w.hod, `/sessions/${s._id}/cancel`, { reason: 'Guest lecture' });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      await generateDailyClassSessions(TODAY);
      assert.equal((await sessionAt(w.clsA, TODAY, 4)).status, 'cancelled');
      assert.equal((await noticesFor(w.anu)).length, 1);
      assert.equal((await dayOf(w.anu, TODAY)).find(x => x.periodNumber === 4).status, 'cancelled');
    });

    it('refuses an unknown room, a room in use, a booked room and a room under repair', async () => {
      await room({ hallNo: 'LH-204' });
      await room({ hallNo: 'LH-205' });
      await room({ hallNo: 'LH-300', status: 'Maintenance' });
      await room({
        hallNo: 'LH-301', bookings: [{ bookingId: 'B1', title: 'Placement talk', date: new Date(`${TODAY}T00:00:00.000Z`), startTime: '09:30', endTime: '11:00' }],
      });
      const s = await sessionAt(w.clsA, TODAY, 1); // II CSE B is in LH-205 in period 1
      const move = (room) => post(w.hod, `/sessions/${s._id}/room`, { room, reason: 'Projector fault' });
      assert.equal((await move('the big hall')).status, 404);
      for (const room of ['LH-205', 'lh-300', 'LH-301']) assert.equal((await move(room)).status, 409, room);
      assert.equal((await sessionAt(w.clsA, TODAY, 1)).room, 'LH-204');
    });

    it('moves to a free room, and the move and an earlier substitute both survive the hourly job', async () => {
      const lh204 = await room({ hallNo: 'LH-204' });
      const free = await room({ hallNo: 'LH-206' });
      const s = await sessionAt(w.clsA, TODAY, 4);
      assert.equal((await post(w.hod, `/sessions/${s._id}/substitute`, { substituteTeacherTrackId: w.bala.trackId })).status, 200);
      const res = await post(w.hod, `/sessions/${s._id}/room`, { room: 'lh-206' });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.session.room, 'LH-206');

      await generateDailyClassSessions(TODAY);
      const now = await sessionAt(w.clsA, TODAY, 4);
      assert.equal(now.room, 'LH-206');
      assert.equal(String(now.roomId), String(free._id));
      assert.notEqual(String(now.roomId), String(lh204._id));
      assert.equal(now.actualTeacher.trackId, w.bala.trackId);
      assert.equal((await overrides(w.clsA, TODAY, 4)).length, 1);
    });

    it('accepts any room name while the college has no rooms set up', async () => {
      const s = await sessionAt(w.clsA, TODAY, 4);
      assert.equal((await post(w.hod, `/sessions/${s._id}/room`, { room: 'Seminar hall' })).status, 200);
    });
  });

  describe('Holidays (D1, D2, D3)', () => {
    const declare = (who, body) => post(who, '/calendar/holiday', { comments: 'Heavy rain', ...body });

    it('a half-day leaves cancelled and exam classes alone and keeps other flags (D1)', async () => {
      await M.ClassSession.updateOne({ classId: String(w.clsA._id), date: TODAY, periodNumber: 1 }, { $set: { status: 'cancelled', flags: ['lock_extended'] } });
      await M.ClassSession.updateOne({ classId: String(w.clsA._id), date: TODAY, periodNumber: 3 }, { $set: { status: 'exam' } });
      await M.ClassSession.updateOne({ classId: String(w.clsA._id), date: TODAY, periodNumber: 4 }, { $set: { flags: ['lock_extended'] } });
      assert.equal((await declare(principal, { date: TODAY, type: 'half-day' })).status, 200);

      const at = async (p) => sessionAt(w.clsA, TODAY, p);
      assert.equal((await at(1)).status, 'cancelled');
      assert.deepEqual([...(await at(1)).flags], ['lock_extended']);
      assert.equal((await at(3)).status, 'exam');
      assert.equal((await at(4)).status, 'scheduled');
      assert.deepEqual([...(await at(4)).flags].sort(), ['calendar_half-day', 'lock_extended']);
    });

    it('a day off that becomes a half-day gives its classes back (D1)', async () => {
      await M.ClassSession.updateOne({ classId: String(w.clsA._id), date: TODAY, periodNumber: 1 }, { $set: { status: 'cancelled' } });
      await declare(principal, { date: TODAY, type: 'holiday' });
      assert.equal((await sessionAt(w.clsA, TODAY, 4)).status, 'holiday');
      await declare(principal, { date: TODAY, type: 'half-day' });
      assert.equal((await sessionAt(w.clsA, TODAY, 4)).status, 'scheduled');
      assert.equal((await sessionAt(w.clsA, TODAY, 1)).status, 'cancelled');
    });

    it('a holiday for one department is not written on the college calendar (D2)', async () => {
      const res = await declare(principal, { date: THURSDAY, type: 'holiday', deptCode: 'CSE' });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.scoped, 'department');
      assert.equal(await M.CalendarDay.countDocuments({ date: new Date(`${THURSDAY}T00:00:00.000Z`) }), 0);
      assert.equal((await declare(principal, { date: THURSDAY, type: 'holiday', deptCode: 'NOPE' })).status, 404);
    });

    it('a holiday for the whole college still goes on the college calendar', async () => {
      const res = await declare(principal, { date: THURSDAY, type: 'holiday' });
      assert.equal(res.body.scoped, 'institution');
      assert.equal(await M.CalendarDay.countDocuments({ date: new Date(`${THURSDAY}T00:00:00.000Z`) }), 1);
    });

    it('a HOD\'s holiday for a coming day is kept: sessions created later are a holiday, for that department only (D3)', async () => {
      await M.SectionTimetable.create({
        classId: clsEce._id, className: clsEce.name, deptId: ece._id, deptName: ece.name,
        slots: { Thursday_1: { day: 'Thursday', period: 1, subject: 'Circuits', teacher: 'Someone', room: 'E-1' } },
      });
      assert.equal((await declare(w.hod, { date: THURSDAY, type: 'holiday' })).status, 200);
      await generateDailyClassSessions(THURSDAY);
      assert.equal((await sessionAt(w.clsA, THURSDAY, 1)).status, 'holiday');
      assert.equal((await sessionAt(clsEce, THURSDAY, 1)).status, 'scheduled');
      assert.equal((await dayOf(w.anu, THURSDAY)).find(x => x.classId === String(w.clsA._id)).status, 'holiday');
    });

    it('only the department itself can remove its holiday, and its classes then run again (D3)', async () => {
      await declare(w.hod, { date: THURSDAY, type: 'holiday' });
      await generateDailyClassSessions(THURSDAY);
      const list = await request(app).get('/api/controller/calendar/dept-holidays').set(w.hod.authHeader);
      assert.equal(list.body.data.length, 1);
      const url = `/api/controller/calendar/dept-holidays/${list.body.data[0]._id}`;
      assert.equal((await request(app).get('/api/controller/calendar/dept-holidays').set(hodEce.authHeader)).body.data.length, 0);
      assert.equal((await request(app).delete(url).set(hodEce.authHeader)).status, 403);
      assert.equal((await request(app).delete(url).set(w.anu.authHeader)).status, 403);
      assert.equal((await request(app).delete(url).set(w.hod.authHeader)).status, 200);
      assert.equal((await sessionAt(w.clsA, THURSDAY, 1)).status, 'scheduled');
      await generateDailyClassSessions(THURSDAY);
      assert.equal((await sessionAt(w.clsA, THURSDAY, 1)).status, 'scheduled');
    });
  });

  describe('Attendance rights for a class that does not run (S9)', () => {
    const rights = () => verifyTeacherAssignment(
      { ...w.anu.user.toObject(), role: 'teacher' }, String(w.clsA._id), String(w.ds._id), { date: TODAY, periodNumber: 3 }
    );
    for (const status of ['cancelled', 'holiday']) {
      it(`are refused when the class is ${status}`, async () => {
        await M.ClassSession.updateOne({ classId: String(w.clsA._id), date: TODAY, periodNumber: 3 }, { $set: { status } });
        const res = await rights();
        assert.equal(res.allowed, false);
        assert.ok(res.reason);
      });
    }
    it('are given when the class runs', async () => {
      assert.equal((await rights()).allowed, true);
    });
  });
});
