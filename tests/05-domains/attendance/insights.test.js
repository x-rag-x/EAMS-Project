'use strict';

// GET /api/attendance/insights: the numbers behind My Classes -> Attendance Insights in the teacher portal.

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { NOW, seedScheduleWeek } = require('../../_fixtures/scheduleWeek');
const { invalidateSettingsCache } = require('../../../utils/settingsCache');
const M = require('../../../models');

const FROM = '2026-12-01';
const TO = '2026-12-22';
const dayMs = 86400000;
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * dayMs).toISOString().slice(0, 10);

describe('Attendance insights', () => {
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
    invalidateSettingsCache();
    w = await seedScheduleWeek();
    ids = w.students.map(s => s.trackId); // Asha, Bharath, Chandru, Divya
  });

  /** marks: one letter per student. P present, A absent, O on duty, L approved leave. */
  const register = (periodNumbers, marks, { teacher = w.anu, subject = w.ds, method = 'Manual' } = {}) => ({
    periodNumber: periodNumbers[0], periodNumbers, subjectTrackId: subject.subjectCode, teacherTrackId: teacher.trackId,
    markedBy: teacher.user.fullName, markedAt: new Date(), source: { method },
    records: [...marks].map((m, i) => ({
      studentTrackId: ids[i], status: m === 'P' || m === 'O' ? 'P' : 'AB', reason: m === 'O' ? 'od' : m === 'L' ? 'leave' : null,
    })),
  });
  const day = (date, periods, cls = w.clsA) => M.ClassAttendance.create({
    batch: '2025-2029', year: 2, sem: 3, classId: String(cls._id), departmentCode: 'CSE', date: new Date(`${date}T00:00:00.000Z`), periods,
  });
  const get = (who, query = {}) => {
    const r = request(app).get('/api/attendance/insights').query({ from: FROM, to: TO, ...query });
    return who ? r.set(who.authHeader) : r;
  };
  const insights = async (who, query) => {
    const res = await get(who, query);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.ok, true);
    return res.body.data;
  };
  const followUp = (data, name) => data.followUps.find(f => f.name === name);

  describe('who may ask, and for what', () => {
    it('refuses a visitor and a student', async () => {
      assert.equal((await get(null)).status, 401);
      assert.equal((await get(w.students[0])).status, 403);
    });
    it('refuses dates that are missing, reversed or too far apart', async () => {
      for (const q of [{ from: undefined }, { from: TO, to: FROM }, { from: '2026-01-01' }]) {
        const res = await get(w.anu, q);
        assert.equal(res.status, 400, JSON.stringify(q));
        assert.ok(res.body.error);
      }
    });
    it('has no way to ask for another teacher', async () => {
      assert.equal((await get(w.anu, { teacherId: w.other.trackId })).status, 400);
    });
    it('refuses a class the teacher does not teach', async () => {
      assert.equal((await get(w.other, { classId: String(w.clsA._id) })).status, 403);
    });
    it('counts only the periods the caller took, also for a HOD', async () => {
      await day('2026-12-21', [register([1], 'PPPA'), register([2], 'AAAA', { teacher: w.other })]);
      const data = await insights(w.anu);
      assert.equal(data.summary.classesTaken, 1);
      assert.equal(data.summary.pct, 75);
      assert.equal((await insights(w.hod)).summary.classesTaken, 0);
    });
  });

  describe('the summary', () => {
    it('counts every mark, past the 200 the attendance list stops at', async () => {
      for (let i = 0; i < 20; i++) await day(addDays('2026-12-01', i), [register([1], 'PPPA'), register([2], 'PPPA'), register([3], 'PPPA')]);
      const { summary } = await insights(w.anu);
      assert.equal(summary.classesTaken, 60);
      assert.equal(summary.marks, 240);
      assert.equal(summary.pct, 75);
    });
    it('counts a double period as two classes', async () => {
      await day('2026-12-16', [register([5, 6], 'PPPA')]);
      const data = await insights(w.anu);
      assert.equal(data.summary.classesTaken, 2);
      assert.equal(followUp(data, 'Divya P').total, 2);
    });
    it('compares with the same number of days before', async () => {
      await day('2026-12-21', [register([1], 'PPAA')]);
      await day('2026-11-20', [register([1], 'PPPA')]);
      const data = await insights(w.anu);
      assert.deepEqual(data.previous, { from: '2026-11-09', to: '2026-11-30' });
      assert.equal(data.summary.pct, 50);
      assert.equal(data.summary.previousPct, 75);
    });
    it('gives no percentage when nothing was taken', async () => {
      const { summary, followUps, trend, grid, classes, methods } = await insights(w.anu);
      assert.equal(summary.pct, null);
      assert.equal(summary.previousPct, null);
      assert.equal(summary.classesTaken, 0);
      assert.deepEqual([followUps, grid, classes, methods], [[], [], [], []]);
      assert.ok(trend.every(t => t.pct === null));
    });
  });

  describe('students to follow up', () => {
    it('lists a student below the configured minimum, with the classes needed to reach it', async () => {
      await M.Settings.findOneAndUpdate({ key: 'controller' }, { $set: { value: { defaulterPct: 80 } } }, { upsert: true });
      invalidateSettingsCache('controller');
      for (let i = 0; i < 4; i++) await day(addDays('2026-12-14', i), [register([1], i === 1 ? 'APPP' : 'PPPP')]);
      const data = await insights(w.anu);
      assert.equal(data.minimum, 80);
      assert.equal(data.summary.below, 1);
      const asha = followUp(data, 'Asha K');
      assert.equal(asha.pct, 75);
      assert.equal(asha.needed, 1); // 4 of 5 is 80%
      assert.equal(asha.regNo, 'REG901');
      assert.equal(asha.className, 'II CSE A');
      assert.equal(asha.subjectName, 'Data Structures');
      assert.equal(asha.lastAttended, '2026-12-17');
    });
    it('counts classes missed in a row, and leave or on-duty neither counts nor breaks it', async () => {
      // Asha: absent, leave, absent, on duty, absent. Bharath: only leave. Chandru: came back at the end.
      const days = ['APAP', 'LLAP', 'APAP', 'OPAP', 'APPP'];
      for (const [i, marks] of days.entries()) await day(addDays('2026-12-14', i), [register([1], marks)]);
      const data = await insights(w.anu);
      assert.equal(followUp(data, 'Asha K').missedInRow, 3);
      assert.equal(followUp(data, 'Bharath S'), undefined); // 4 of 5 is 80%, and his leave is not a miss
      assert.equal(followUp(data, 'Chandru M').missedInRow, 0);
      assert.equal(data.summary.missedInRow, 1);
    });
    it('judges every subject on its own', async () => {
      await day('2026-12-15', [register([1], 'APPP', { subject: w.maths }), register([3], 'PPPP')]);
      const data = await insights(w.anu);
      assert.deepEqual(data.followUps.map(f => [f.name, f.subjectName]), [['Asha K', 'Discrete Mathematics']]);
    });
    it('counts a student once in the summary, however many subjects they are behind in', async () => {
      for (let i = 0; i < 3; i++) await day(addDays('2026-12-14', i), [register([1], 'APPP', { subject: w.maths }), register([3], 'APPP')]);
      const data = await insights(w.anu);
      assert.equal(data.followUps.length, 2);
      assert.equal(data.summary.below, 1);
      assert.equal(data.summary.missedInRow, 1);
    });
    it('shows the latest classes oldest first, each with its mark', async () => {
      for (const [i, marks] of ['PPPP', 'LPPP', 'APPP', 'OPPP', 'APPP'].entries()) await day(addDays('2026-12-14', i), [register([1], marks)]);
      const asha = followUp(await insights(w.anu), 'Asha K');
      assert.deepEqual(asha.recent.map(r => r.mark), ['present', 'leave', 'absent', 'od', 'absent']);
      assert.deepEqual(asha.recent[4], { date: '2026-12-18', periods: [1], mark: 'absent' });
    });
    it('puts the longest run of missed classes first', async () => {
      for (let i = 0; i < 4; i++) await day(addDays('2026-12-14', i), [register([1], i === 0 ? 'PPAP' : 'APAP')]);
      assert.deepEqual((await insights(w.anu)).followUps.map(f => f.name), ['Chandru M', 'Asha K']);
    });
    it('leaves out a student who no longer exists, but keeps the register in the percentage', async () => {
      await day('2026-12-15', [register([1], 'APPP')]);
      await M.Student.deleteOne({ trackId: ids[0] });
      const data = await insights(w.anu);
      assert.equal(data.followUps.length, 0);
      assert.equal(data.summary.below, 0);
      assert.equal(data.summary.pct, 75);
    });
  });

  describe('where attendance slips', () => {
    it('gives each weekday and period its own percentage', async () => {
      await day('2026-12-15', [register([1], 'PPPA'), register([5, 6], 'PPAA')]); // a Tuesday
      await day('2026-12-22', [register([1], 'PPPP')]); // the next one
      const { grid } = await insights(w.anu);
      assert.deepEqual(grid, [
        { day: 2, period: 1, pct: 88, present: 7, total: 8, classes: 2 },
        { day: 2, period: 5, pct: 50, present: 2, total: 4, classes: 1 },
        { day: 2, period: 6, pct: 50, present: 2, total: 4, classes: 1 },
      ]);
    });
    it('follows the days in a short range and the weeks in a long one, with gaps kept', async () => {
      await day('2026-12-16', [register([1], 'PPAA')]);
      const short = (await insights(w.anu, { from: '2026-12-16', to: TO })).trend;
      assert.equal(short.length, 7);
      assert.deepEqual(short[0], { from: '2026-12-16', to: '2026-12-16', pct: 50, present: 2, total: 4, classes: 1 });
      assert.equal(short[1].pct, null);
      const long = (await insights(w.anu)).trend;
      assert.deepEqual(long.map(t => [t.from, t.to, t.pct]), [
        ['2026-12-01', '2026-12-06', null], ['2026-12-07', '2026-12-13', null], ['2026-12-14', '2026-12-20', 50], ['2026-12-21', '2026-12-22', null],
      ]);
    });
    it('compares classes and subjects, lowest first', async () => {
      await day('2026-12-15', [register([1], 'PPPA', { subject: w.maths }), register([3], 'PPPP')]);
      await day('2026-12-15', [register([6], 'PPAA')], w.clsB);
      await day('2026-11-20', [register([6], 'PPPP')], w.clsB);
      const { classes } = await insights(w.anu);
      assert.deepEqual(classes.map(c => [c.className, c.subjectName, c.pct, c.previousPct, c.classes, c.below]), [
        ['II CSE B', 'Data Structures', 50, 100, 1, 2],
        ['II CSE A', 'Discrete Mathematics', 75, null, 1, 1],
        ['II CSE A', 'Data Structures', 100, null, 1, 0],
      ]);
    });
    it('says how attendance was marked, most used first', async () => {
      await day('2026-12-15', [register([1], 'PPPP', { method: 'Live QR' }), register([3], 'PPPP'), register([4], 'PPPP', { method: 'Live QR' })]);
      await day('2026-12-16', [register([1], 'PPPP', { method: 'QuickPass Code' })]);
      const { methods } = await insights(w.anu);
      assert.deepEqual(methods.slice(0, 1), [{ method: 'Live QR', classes: 2 }]);
      assert.deepEqual(methods.map(m => m.method).sort(), ['Live QR', 'Manual', 'QuickPass Code']);
    });
  });

  describe('filters', () => {
    beforeEach(async () => {
      await day('2026-12-15', [register([1], 'PPPP', { subject: w.maths }), register([3], 'PPAA')]);
      await day('2026-12-15', [register([6], 'PPPA')], w.clsB);
    });
    it('takes a class by its id or its name', async () => {
      for (const classId of [String(w.clsB._id), 'II CSE B']) {
        const data = await insights(w.anu, { classId });
        assert.equal(data.summary.classesTaken, 1);
        assert.equal(data.summary.pct, 75);
      }
    });
    it('takes a subject by its id although registers hold its subject code', async () => {
      const data = await insights(w.anu, { subjectId: String(w.maths._id) });
      assert.equal(data.summary.classesTaken, 1);
      assert.equal(data.summary.pct, 100);
    });
    it('puts both together', async () => {
      const data = await insights(w.anu, { classId: String(w.clsA._id), subjectId: String(w.ds._id) });
      assert.equal(data.summary.pct, 50);
    });
  });
});
