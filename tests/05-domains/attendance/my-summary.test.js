'use strict';

// GET /api/attendance/my-summary: the totals behind the teacher's home page and defaulter lists.
// Launch audit 2026-12-24, L4: the page counted from a list that stops at 200 marks and named the wrong students.

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { TODAY, NOW, seedScheduleWeek } = require('../../_fixtures/scheduleWeek');
const M = require('../../../models');

const FROM = '2026-09-23';
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

describe('Teacher summary', () => {
  let clock, app, w, ids;

  before(async () => {
    clock = freezeIST(NOW);
    await startMongo({ replicaSet: true });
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
    ids = w.students.map(s => s.trackId);
  });

  const register = (periodNumbers, marks, teacher = w.anu, subject = w.ds.subjectCode) => ({
    periodNumber: periodNumbers[0], periodNumbers, subjectTrackId: subject, teacherTrackId: teacher.trackId, markedBy: teacher.user.fullName, markedAt: new Date(),
    records: [...marks].map((m, i) => ({ studentTrackId: ids[i], status: m === 'P' ? 'P' : 'AB' })),
  });
  const day = (date, periods, cls = w.clsA) => M.ClassAttendance.create({
    batch: '2025-2029', year: 2, sem: 3, classId: String(cls._id), departmentCode: 'CSE', date: new Date(`${date}T00:00:00.000Z`), periods,
  });
  const get = (who, query = {}) => {
    const r = request(app).get('/api/attendance/my-summary').query({ from: FROM, to: TODAY, ...query });
    return who ? r.set(who.authHeader) : r;
  };
  const summary = async (who) => {
    const res = await get(who);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.data;
  };

  it('refuses visitors, students, wrong dates and questions about another teacher', async () => {
    assert.equal((await get(null)).status, 401);
    assert.equal((await get(w.students[0])).status, 403);
    assert.equal((await get(w.anu, { from: TODAY, to: FROM })).status, 400);
    assert.equal((await get(w.anu, { from: '2025-01-01' })).status, 400);
    assert.equal((await get(w.anu, { teacherId: w.other.trackId })).status, 400);
  });

  it('counts every mark, far past 200', async () => {
    for (let i = 0; i < 30; i++) await day(addDays('2026-11-01', i), [register([1], i < 24 ? 'PPPA' : 'APPA'), register([2], 'PPPA')]);
    const data = await summary(w.anu); // 240 marks
    assert.equal(data.registers.length, 60);
    const asha = data.students.find(s => s.studentTrackId === ids[0]);
    assert.deepEqual([asha.present, asha.total], [54, 60]);
    assert.equal(asha.studentId, String(w.students[0].user._id));
    assert.equal(asha.subjectId, String(w.ds._id));
    assert.equal(asha.classId, String(w.clsA._id));
  });

  it('lists each register once, with its day, periods and marks', async () => {
    await day(TODAY, [register([3], 'PPPA'), register([5, 6], 'PAAA')]);
    const data = await summary(w.anu);
    assert.deepEqual(data.registers, [
      { classId: String(w.clsA._id), subjectId: String(w.ds._id), date: TODAY, periods: [3], present: 3, total: 4 },
      { classId: String(w.clsA._id), subjectId: String(w.ds._id), date: TODAY, periods: [5, 6], present: 1, total: 4 },
    ]);
    const bharath = data.students.find(s => s.studentTrackId === ids[1]);
    assert.deepEqual([bharath.present, bharath.total], [1, 3]); // a double period is two classes, as in the official totals
  });

  it('names the class by every id the page may use', async () => {
    await day(TODAY, [register([3], 'P')]);
    const { classes } = await summary(w.anu);
    const cls = classes.find(c => c.id === String(w.clsA._id));
    assert.equal(cls.name, 'II CSE A');
    assert.ok(cls.ids.includes(cls.id) && cls.ids.includes('II CSE A'));
  });

  it('shows only the caller\'s own registers', async () => {
    await day(TODAY, [register([1], 'AAAA', w.other), register([3], 'PPPP')]);
    assert.equal((await summary(w.anu)).registers.length, 1);
    assert.equal((await summary(w.hod)).registers.length, 0);
  });
});
