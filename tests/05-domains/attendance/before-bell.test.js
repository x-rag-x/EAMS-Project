'use strict';

// Ten minutes before a period: classes with no teacher, double-booked rooms, boards that are off. New feature 3 (2026-12-24).

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { TODAY, seedScheduleWeek } = require('../../_fixtures/scheduleWeek');
const { mintAuthSession } = require('../../_infra/auth');
const M = require('../../../models');

const at = hhmm => new Date(`${TODAY}T${hhmm}:00+05:30`);

describe('Check before the bell', () => {
  let clock, w, bell, coord;
  before(async () => {
    clock = freezeIST(`${TODAY}T08:00:00+05:30`);
    await startMongo({ replicaSet: true });
    getApp();
    bell = require('../../../services/beforeBell');
  });
  after(async () => { clock.restore(); await stopMongo({ drop: true }); });
  beforeEach(async () => {
    clock.setTime(`${TODAY}T08:00:00+05:30`);
    await clearDatabase();
    bell._forget();
    w = await seedScheduleWeek();
    coord = await mintAuthSession('teacher', { deptId: w.dept._id, fullName: 'Kavin Raj', username: 'kavin.raj' });
    await M.RoleAssignment.create({ role: 'ttCoordinator', scopeType: 'department', scopeId: w.dept._id, deptId: w.dept._id,
      teacherId: coord.user._id, teacherTrackId: coord.trackId, teacherName: 'Kavin Raj', active: true });
  });
  const inbox = who => M.Inbox.find({ recipientId: who.user._id }).lean();
  const leave = (who, over = {}) => M.TeacherLeaveRequest.create({ teacherId: who.user._id, teacherTrackId: who.trackId, teacherName: who.user.fullName,
    fromDate: TODAY, toDate: TODAY, dates: [TODAY], daysCount: 1, reason: 'Fever', status: 'approved', ...over });

  it('says nothing when all is well, or too early, or after the start', async () => {
    assert.deepEqual(await bell.checkUpcoming(at('08:49')), []);
    assert.deepEqual(await bell.checkUpcoming(at('08:50')), [{ start: '09:00', departments: 0, boards: 0 }]);
    assert.deepEqual(await bell.checkUpcoming(at('09:00')), []);
    assert.equal(await M.Inbox.countDocuments(), 0);
  });

  it('tells the HOD and the coordinator once about a class whose teacher is on leave', async () => {
    await leave(w.anu);
    await bell.checkUpcoming(at('08:51'));
    await bell.checkUpcoming(at('08:52'));
    bell._forget(); // a restarted server
    await bell.checkUpcoming(at('08:53'));
    for (const who of [w.hod, coord]) {
      const rows = await inbox(who);
      assert.equal(rows.length, 1);
      assert.match(rows[0].body, /^Period 1, 09:00: II CSE A, Discrete Mathematics, has no teacher: Anu Raman is on leave\.$/);
    }
    assert.equal((await inbox(w.sudo)).length, 0);
  });

  it('a substitute, a leave for other periods or a cancelled class is no problem', async () => {
    await leave(w.anu, { coverage: 'periods', periods: [3] });
    assert.equal((await bell.checkUpcoming(at('08:51')))[0].departments, 0);
    assert.equal((await bell.checkUpcoming(at('10:40')))[0].departments, 1);
    bell._forget();
    await M.NotificationEvent.deleteMany({});
    await M.Override.create({ date: new Date(`${TODAY}T00:00:00Z`), classId: w.clsA._id, period: 3, type: 'substitute', status: 'confirmed',
      substituteTeacher: { trackId: w.bala.trackId, name: 'Bala Kumar' } });
    assert.equal((await bell.checkUpcoming(at('10:40')))[0].departments, 0);
    await leave(w.bala);
    bell._forget();
    assert.equal((await bell.checkUpcoming(at('10:40')))[0].departments, 1);
    await M.Override.updateMany({ period: 3 }, { $set: { type: 'cancelled' } });
    bell._forget();
    await M.NotificationEvent.deleteMany({});
    assert.equal((await bell.checkUpcoming(at('10:40')))[0].departments, 0);
  });

  it('counts a substitute who said yes before the day is rewritten', async () => {
    await leave(w.anu, { substitutions: [{ date: TODAY, day: 'Tuesday', periodNumber: 1, classId: w.clsA._id, substituteTeacherTrackId: w.bala.trackId, substituteTeacherName: 'Bala Kumar', status: 'accepted' }] });
    assert.equal((await bell.checkUpcoming(at('08:51')))[0].departments, 0);
  });

  it('finds a class with no teacher at all, but not a library hour', async () => {
    await M.ClassSession.updateOne({ date: TODAY, classId: String(w.clsA._id), periodNumber: 1 }, { $set: { scheduledTeacher: { trackId: '', name: '' } } });
    assert.equal((await bell.checkUpcoming(at('08:51')))[0].departments, 1);
    assert.match((await inbox(w.hod))[0].body, /II CSE A, Discrete Mathematics, has no teacher\./);
    bell._forget();
    await M.NotificationEvent.deleteMany({});
    await M.ClassSession.updateOne({ date: TODAY, classId: String(w.clsA._id), periodNumber: 1 }, { $set: { slotType: 'library' } });
    assert.equal((await bell.checkUpcoming(at('08:51')))[0].departments, 0);
  });

  it('finds a room given to two classes, but not one class taught together', async () => {
    await M.ClassSession.updateMany({ date: TODAY, periodNumber: 1 }, { $set: { room: 'LH-204' } });
    await bell.checkUpcoming(at('08:51'));
    assert.match((await inbox(w.hod))[0].body, /Room LH-204 is given to II CSE A and II CSE B\.$/);
    bell._forget();
    await M.NotificationEvent.deleteMany({});
    await M.ClassSession.updateMany({ date: TODAY, periodNumber: 1 }, { $set: { scheduledTeacher: { trackId: w.anu.trackId, name: 'Anu Raman' } } });
    assert.equal((await bell.checkUpcoming(at('08:51')))[0].departments, 0);
  });

  it('tells the Sudo Admin about a board that is off, once a day until it is back', async () => {
    const room = await M.Room.create({ hallNo: 'LH-204', capacity: 60 });
    const board = await M.SmartBoard.create({ boardName: 'Board 4', deviceId: 'd4', roomId: room._id, status: 'Active', connectionStatus: 'Disconnected' });
    assert.equal((await bell.checkUpcoming(at('08:51')))[0].boards, 1);
    assert.match((await inbox(w.sudo))[0].body, /the smart board in LH-204 \(Board 4\) is off/);
    assert.equal((await bell.checkUpcoming(at('10:40')))[0].boards, 0);
    await M.SmartBoard.updateOne({ _id: board._id }, { $set: { connectionStatus: 'Connected', lastSeenAt: new Date() } });
    bell._forget();
    assert.equal((await bell.checkUpcoming(at('10:40')))[0].boards, 0);
    assert.equal((await inbox(w.hod)).length, 0);
  });
});
