'use strict';

// Weekly early warning to class advisors and students. New feature 2 (2026-12-24).

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { seedScheduleWeek } = require('../../_fixtures/scheduleWeek');
const { invalidateSettingsCache } = require('../../../utils/settingsCache');
const M = require('../../../models');

const MONDAY = '2026-12-21';
const add = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

describe('Early warning', () => {
  let clock, w, warning, job;
  before(async () => {
    clock = freezeIST(`${MONDAY}T07:45:00+05:30`);
    await startMongo({ replicaSet: true });
    getApp();
    require('../../../services/notify/legacy').options.always = true;
    warning = require('../../../services/attendanceWarning');
    job = require('../../../jobs/attendanceWarning');
  });
  after(async () => { clock.restore(); await stopMongo({ drop: true }); });
  beforeEach(async () => {
    clock.setTime(`${MONDAY}T07:45:00+05:30`);
    await clearDatabase();
    invalidateSettingsCache();
    w = await seedScheduleWeek();
    await M.Settings.findOneAndUpdate({ key: 'academic' }, { $set: { value: { academicYear: '2026-2027', minAttendance: 75 } } }, { upsert: true });
    invalidateSettingsCache();
    await M.Class.updateOne({ _id: w.clsA._id }, { $set: { advisorTeacherId: w.anu.user._id, advisorTeacherName: 'Anu' } });
  });

  /** `days` class days of 5 periods ending `last`; marks[i] = periods student i attended a day. */
  const taught = async (last, days, marks) => {
    for (let d = 0; d < days; d++) {
      await M.ClassAttendance.create({
        batch: '2025-2029', year: 2, sem: 3, classId: String(w.clsA._id), departmentCode: 'CSE', date: new Date(`${add(last, -d)}T00:00:00.000Z`),
        periods: [1, 2, 3, 4, 5].map(p => ({
          periodNumber: p, periodNumbers: [p], subjectTrackId: 'DS', teacherTrackId: w.anu.trackId, markedBy: 'Anu', markedAt: new Date(),
          records: marks.map((n, i) => ({ studentTrackId: w.students[i].trackId, status: p <= n ? 'P' : 'AB' }))
        }))
      });
    }
  };
  const inbox = who => M.Inbox.find({ recipientId: who.user._id }).lean();

  // Before: Asha 100, Bharath 80, Chandru 60, Divya 80. Last week: 100, 40, 80, 80.
  const seed = async () => { await taught('2026-11-30', 20, [5, 4, 3, 4]); await taught('2026-12-18', 5, [5, 2, 4, 4]); };

  it('lists only students who fell and are less than 5 points above the minimum', async () => {
    await seed();
    const list = await warning.fallingInClass(await M.Class.findById(w.clsA._id).lean(), { today: MONDAY, win: { start: '2026-06-01', end: '2027-05-31' } });
    assert.deepEqual(list.map(s => [String(s.id), s.before, s.now, s.minimum]), [[String(w.students[1].user._id), 80, 72, 75]]);
  });

  it('a student who fell but is well above, or low but rising, is left out', async () => {
    await taught('2026-11-30', 20, [5, 5, 3, 4]);
    await taught('2026-12-18', 5, [4, 4, 4, 5]);
    assert.deepEqual(await warning.warnWeek(MONDAY), { classes: 0, students: 0 });
    assert.equal(await M.Inbox.countDocuments(), 0);
  });

  it('tells the advisor and the student, once a week', async () => {
    await seed();
    assert.deepEqual(await warning.warnWeek(MONDAY), { classes: 1, students: 1 });
    const [mine, ...more] = await inbox(w.students[1]);
    assert.equal(more.length, 0);
    assert.match(mine.body, /fell from 80% to 72%.*below the minimum of 75%/);
    const [adv] = await inbox(w.anu);
    assert.match(adv.body, /1 student is near or under/);
    assert.match(adv.body, /72%/);
    assert.equal((await inbox(w.students[0])).length, 0);
    assert.deepEqual(await warning.warnWeek(MONDAY), { classes: 0, students: 0 });
    assert.equal((await inbox(w.students[1])).length, 1);
  });

  it('counts corrections, and says nothing before there are two weeks to compare', async () => {
    await seed();
    await M.AttendanceAdjustment.collection.insertOne({ studentId: w.students[1].user._id, studentTrackId: w.students[1].trackId, deltaPct: 10, appliedAt: new Date() });
    assert.deepEqual(await warning.warnWeek(MONDAY), { classes: 0, students: 0 });
    await M.ClassAttendance.deleteMany({ date: { $lt: new Date('2026-12-07T00:00:00Z') } });
    await M.AttendanceAdjustment.collection.deleteMany({});
    assert.deepEqual(await warning.warnWeek(MONDAY), { classes: 0, students: 0 });
  });

  it('a class without an advisor still reaches the student', async () => {
    await seed();
    await M.Class.updateMany({}, { $unset: { advisorTeacherId: 1, secondaryAdvisorTeacherId: 1 } });
    assert.deepEqual(await warning.warnWeek(MONDAY), { classes: 0, students: 1 });
  });

  it('runs on Monday from 07:30 only', async () => {
    await seed();
    assert.equal(await job.run(new Date('2026-12-22T09:00:00+05:30')), null);
    assert.equal(await job.run(new Date(`${MONDAY}T07:00:00+05:30`)), null);
    assert.equal((await job.run(new Date(`${MONDAY}T07:45:00+05:30`))).students, 1);
    assert.equal(await job.run(new Date(`${MONDAY}T08:00:00+05:30`)), null);
  });
});
