'use strict';

// The percentages kept with each student after a register is saved, and the searches behind them.
// Launch audit 2026-12-24, L1: one save searched every register of the college once per student.

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { TODAY, NOW, seedScheduleWeek } = require('../../_fixtures/scheduleWeek');
const { computeStudentAttendance, computeStudentsAttendance } = require('../../../utils/attendanceCalculator');
const M = require('../../../models');

describe('Attendance counters', () => {
  let clock, app, w, ids;

  before(async () => {
    clock = freezeIST(NOW);
    await startMongo({ replicaSet: true });
    await Promise.all([M.ClassAttendance.init(), M.LiveSession.init(), M.StudentAttendance.init()]);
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
    ids = w.students.map(s => s.trackId); // Asha, Bharath, Chandru, Divya
  });

  const register = (periodNumbers, marks, who = ids, subject = w.ds.subjectCode) => ({
    periodNumber: periodNumbers[0], periodNumbers, subjectTrackId: subject, teacherTrackId: w.anu.trackId, markedBy: 'Anu Raman', markedAt: new Date(),
    records: [...marks].map((m, i) => ({ studentTrackId: who[i], status: m === 'P' ? 'P' : 'AB' })),
  });
  const day = (date, periods, cls = w.clsA) => M.ClassAttendance.create({
    batch: '2025-2029', year: 2, sem: 3, classId: String(cls._id), departmentCode: 'CSE', date: new Date(`${date}T00:00:00.000Z`), periods,
  });
  const kept = async (trackId) => ({
    onStudent: (await M.Student.findOne({ trackId }).lean()).attendancePercentage,
    totals: await M.StudentAttendance.findOne({ studentTrackId: trackId }).lean(),
  });
  /** How often `work` searches the registers. */
  async function searchesDuring(work) {
    const original = M.ClassAttendance.find;
    let count = 0;
    M.ClassAttendance.find = function (...args) { count++; return original.apply(this, args); };
    try { await work(); } finally { M.ClassAttendance.find = original; }
    return count;
  }

  it('saves a register without searching once per student, and keeps each percentage', async () => {
    await day('2026-12-21', [register([1], 'PPAA')]);
    let res;
    const searches = await searchesDuring(async () => {
      res = await request(app).post('/api/attendance').set(w.anu.authHeader).send({
        classId: String(w.clsA._id), subjectId: String(w.ds._id), date: TODAY, periodNumber: 3, periodNumbers: [3], topic: 'Trees',
        records: ids.map((studentTrackId, i) => ({ studentTrackId, status: i === 1 || i === 3 ? 'absent' : 'present' })),
      });
    });
    assert.ok(res.status < 300, JSON.stringify(res.body));
    assert.ok(searches < ids.length, `${searches} searches for ${ids.length} students`);
    const all = await Promise.all(ids.map(kept));
    assert.deepEqual(all.map(k => k.onStudent), [100, 50, 50, 0]);
    assert.deepEqual(all.map(k => k.totals.overallPercentage), [100, 50, 50, 0]);
  });

  it('still counts what a student earned in an earlier class', async () => {
    await day('2026-12-14', [register([1], 'P', [ids[0]])], w.clsB); // Asha was in II CSE B then
    await day('2026-12-21', [register([1], 'AP')]);
    const result = await computeStudentsAttendance(ids.slice(0, 2), String(w.clsA._id));
    assert.equal(result.get(ids[0]).overallPercentage, 50);
    assert.equal(result.get(ids[0]).totalHeld, 2);
    assert.equal(result.get(ids[1]).totalHeld, 1);
  });

  it('counts a double period as two classes, and each subject on its own', async () => {
    await day('2026-12-21', [register([1], 'P', ids, 'MA301'), register([5, 6], 'A')]);
    const one = await computeStudentAttendance(ids[0], String(w.clsA._id));
    assert.equal(one.totalHeld, 3);
    assert.equal(one.overallPercentage, 33.3);
    const { totals } = await kept(ids[0]);
    assert.deepEqual(totals.records.map(r => [r.subjectTrackId, r.classesHeld, r.classesAttended]).sort(), [[w.ds.subjectCode, 2, 0], ['MA301', 1, 1]].sort());
  });

  it('never recalculates totals that were frozen with the archive', async () => {
    await day('2026-12-21', [register([1], 'AA')]);
    await M.StudentAttendance.create({
      studentTrackId: ids[0], batch: '2025-2029', departmentCode: 'CSE', classId: String(w.clsA._id), overallPercentage: 80, frozenAt: new Date(),
      records: [{ subjectTrackId: 'CS301', sem: 3, classesHeld: 10, classesAttended: 8, updatedAt: new Date() }],
    });
    const result = await computeStudentsAttendance(ids.slice(0, 2), String(w.clsA._id));
    assert.deepEqual([result.get(ids[0]).overallPercentage, result.get(ids[0]).frozen], [80, true]);
    assert.equal((await kept(ids[0])).totals.overallPercentage, 80);
    assert.equal((await kept(ids[1])).totals.overallPercentage, 0);
  });

  it('leaves out an unknown student and still counts the others', async () => {
    await day('2026-12-21', [register([1], 'P')]);
    const result = await computeStudentsAttendance(['TR-NOBODY', ids[0]], String(w.clsA._id));
    assert.equal(result.has('TR-NOBODY'), false);
    assert.equal(result.get(ids[0]).overallPercentage, 100);
    assert.equal(await computeStudentAttendance('TR-NOBODY'), null);
  });

  it('finds registers by student or date, and live sessions, without reading the whole collection', async () => {
    for (let i = 1; i <= 20; i++) await day(`2026-11-${String(i).padStart(2, '0')}`, [register([1], 'P', [`TR-OTHER-${i}`])], w.clsB);
    await day('2026-12-21', [register([1], 'P')]);
    const examined = async (query) => (await query.explain('executionStats')).executionStats.totalDocsExamined;
    assert.equal(await examined(M.ClassAttendance.find({ 'periods.records.studentTrackId': { $in: [ids[0]] } })), 1);
    assert.equal(await examined(M.ClassAttendance.find({ date: new Date('2026-12-21T00:00:00.000Z') })), 1);
    const keys = (await M.LiveSession.collection.indexes()).map(i => Object.keys(i.key).join());
    assert.ok(keys.includes('classId,active') && keys.includes('trackId'), keys.join(' '));
  });
});
