'use strict';

// GET /api/controller/attendance/board: the class board on Attendance -> Summary.

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const mongoose = require('mongoose');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { createClass } = require('../../_infra/factories');
const { seedControllerHub } = require('../../_fixtures/controllerHub');
const M = require('../../../models');

const TUE = '2026-12-22';
const WED = '2026-12-23';
const TIMES = [['09:00', '09:45'], ['09:45', '10:30'], ['10:45', '11:30'], ['11:30', '12:15'], ['13:00', '13:45'], ['13:45', '14:30']];

describe('Controller · attendance board', () => {
  let clock, app, hub, second;

  const get = (who, query = '') => request(app).get(`/api/controller/attendance/board${query}`).set(who.authHeader);
  const board = async (who, query) => {
    const res = await get(who, query);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.data;
  };
  const row = (d, name) => d.classes.find(c => c.name === name);
  const cell = (d, name, key) => row(d, name).cells[d.columns.findIndex(c => c.key === key)];

  // marks: one entry per period; [present, total], or null when nobody took attendance
  const sessions = (cls, deptCode, date, marks, extra = {}) => marks.map((mark, i) => ({
    date, classId: String(cls._id), className: cls.name, deptCode, year: 2, section: 'A', periodNumber: i + 1, span: 1,
    start: TIMES[i][0], end: TIMES[i][1], slotType: 'theory', status: 'scheduled', subjectName: `Subject ${i + 1}`,
    scheduledTeacher: { trackId: 'TR-TCH-1', name: 'Anu Raman' },
    ...(mark ? { attendance: { savedAt: new Date(`${date}T09:05:00+05:30`), present: mark[0], total: mark[1] } } : {}),
    ...extra
  }));

  before(async () => {
    clock = freezeIST(`${WED}T11:00:00+05:30`); // Wednesday, period 3 is running
    await startMongo({ replicaSet: true });
    // MongoDB would remove the sessions of this frozen day by the real clock
    await mongoose.connection.db.admin().command({ setParameter: 1, ttlMonitorEnabled: false });
    app = getApp();
    hub = await seedControllerHub();
    second = await createClass(hub.cse, { name: 'II-CSE-B', section: 'B' });
    await M.ClassSession.insertMany([
      ...sessions(hub.clsCse, 'CSE', '2026-12-15', [[50, 50], [40, 50]]), // the week before: 90%
      ...sessions(hub.clsCse, 'CSE', TUE, [[40, 50], [30, 50], [30, 50], [30, 50], [30, 50], [20, 50]]), // every period marked: 60%
      ...sessions(second, 'CSE', TUE, [[45, 50], null, [45, 50]]), // one register missing: 90%
      ...sessions(second, 'CSE', WED, [null, null, null, null]), // two are over, one is running, one is still to come
      ...sessions(hub.clsCse, 'CSE', '2026-12-24', [null, null], { status: 'holiday' }),
      ...sessions(hub.clsCse, 'CSE', '2026-12-21', [[10, 50]], { status: 'cancelled' }),
      ...sessions(hub.clsEce, 'ECE', TUE, [[25, 50]])
    ]);
  });
  after(async () => {
    if (clock) clock.restore();
    await stopMongo({ drop: true });
  });

  it('a day with every period marked has nothing missing, also when it has fewer than 7 periods', async () => {
    const c = cell(await board(hub.hodCse), 'II-CSE-A', TUE);
    assert.deepEqual([c.state, c.pct, c.marked, c.due], ['marked', 60, 6, 6]);
  });

  it('a register nobody took is missed, not 0% present', async () => {
    const d = await board(hub.hodCse);
    const today = cell(d, 'II-CSE-B', WED);
    assert.deepEqual([today.state, today.pct, today.marked, today.due, today.later], ['missed', null, 0, 2, 2]);
    assert.equal(row(d, 'II-CSE-B').pct, 90, 'the missing registers do not pull the class down');
    assert.deepEqual([d.total.marked, d.total.due], [8, 11]);
  });

  it('a holiday, a cancelled class and a day without classes are not attendance', async () => {
    const d = await board(hub.hodCse);
    assert.equal(cell(d, 'II-CSE-A', '2026-12-24').state, 'holiday');
    assert.equal(cell(d, 'II-CSE-A', '2026-12-21'), null);
    assert.equal(cell(d, 'II-CSE-A', '2026-12-25'), null);
  });

  it('a week without any class has no percentage and nothing to compare', async () => {
    const d = await board(hub.hodCse, '?date=2026-11-04');
    assert.deepEqual([d.total.pct, d.total.previousPct, row(d, 'II-CSE-A').pct], [null, null, null]);
    assert.equal(d.columns.length, 6);
  });

  it('compares each class with the same length of time before', async () => {
    const d = await board(hub.hodCse);
    assert.deepEqual([row(d, 'II-CSE-A').pct, row(d, 'II-CSE-A').previousPct], [60, 90]);
    assert.equal(row(d, 'II-CSE-B').previousPct, null);
    assert.deepEqual([d.from, d.to, d.previous.from, d.previous.to], ['2026-12-21', '2026-12-26', '2026-12-14', '2026-12-19']);
  });

  it('one day has a square per period, with its subject, teacher and what is still to come', async () => {
    const d = await board(hub.hodCse, `?range=daily&date=${WED}`);
    assert.deepEqual(d.columns.map(c => c.key), ['P1', 'P2', 'P3', 'P4']);
    assert.deepEqual(row(d, 'II-CSE-B').cells.map(c => c.state), ['missed', 'missed', 'now', 'later']);
    assert.deepEqual([cell(d, 'II-CSE-B', 'P1').subject, cell(d, 'II-CSE-B', 'P1').teacher], ['Subject 1', 'Anu Raman']);
    assert.deepEqual([cell(d, 'II-CSE-B', 'P1').periodNumber, cell(d, 'II-CSE-B', 'P1').span, cell(d, 'II-CSE-B', 'P1').teacherTrackId], [1, 1, 'TR-TCH-1']);
    assert.deepEqual(row(d, 'II-CSE-A').cells, [null, null, null, null]);
  });

  it('90 days has a square per week, and Sundays without a class are left out of 30 days', async () => {
    const long = await board(hub.hodCse, '?range=semester');
    assert.ok(long.columns.length >= 13 && long.columns.length <= 14, String(long.columns.length));
    assert.equal(cell(long, 'II-CSE-A', '2026-12-14').pct, 90);
    const month = await board(hub.hodCse, '?range=monthly');
    assert.ok(month.columns.every(c => new Date(`${c.key}T00:00:00Z`).getUTCDay() !== 0));
    assert.equal(month.columns.at(-1).key, WED);
  });

  it('gives the same percentage as the Overview card', async () => {
    const d = await board(hub.hodCse);
    const card = await request(app).get('/api/controller/attendance/overview?range=weekly').set(hub.hodCse.authHeader);
    assert.equal(d.total.pct, card.body.headlinePct);
    assert.equal(d.minimum, card.body.threshold);
  });

  it('an HOD gets their own department only, whatever they ask for', async () => {
    const names = (d) => d.classes.map(c => c.name);
    assert.deepEqual(names(await board(hub.hodCse)), ['II-CSE-A', 'II-CSE-B']);
    assert.deepEqual(names(await board(hub.hodCse, `?deptId=${hub.ece._id}`)), ['II-CSE-A', 'II-CSE-B']);
    assert.deepEqual(names(await board(hub.actingCse)), ['II-CSE-A', 'II-CSE-B']);
    const other = await get(hub.hodCse, `?classId=${hub.clsEce._id}`);
    assert.equal(other.status, 404);
  });

  it('the Principal gets every department, one department, or one class', async () => {
    const names = async (q) => (await board(hub.principal, q)).classes.map(c => c.name);
    assert.deepEqual(await names(''), ['II-CSE-A', 'II-CSE-B', 'II-ECE-A']);
    assert.deepEqual(await names(`?deptId=${hub.ece._id}`), ['II-ECE-A']);
    assert.deepEqual(await names(`?classId=${second._id}`), ['II-CSE-B']);
  });

  it('refuses teachers, students, visitors without a session and unknown input', async () => {
    for (const role of ['teacher', 'student']) {
      const res = await get(await mintAuthSession(role));
      assert.ok([401, 403].includes(res.status), `${role} got ${res.status}`);
    }
    assert.equal((await request(app).get('/api/controller/attendance/board')).status, 401);
    for (const q of ['?range=yearly', '?date=23-12-2026', '?extra=1']) assert.equal((await get(hub.hodCse, q)).status, 400, q);
  });
});
