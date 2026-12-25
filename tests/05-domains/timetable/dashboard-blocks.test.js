'use strict';

// Timetable dashboard: a stored lab (root cell plus continuation cells) is one block and hides no class after it.

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const mongoose = require('mongoose');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { TODAY, NOW, seedScheduleWeek } = require('../../_fixtures/scheduleWeek');
const { invalidateEffectiveCache } = require('../../../services/timetableEffective');
const M = require('../../../models');

describe('Timetable dashboard · doubles and labs', () => {
  let clock, app, w;

  before(async () => {
    clock = freezeIST(NOW);
    await startMongo({ replicaSet: true });
    // MongoDB would remove the sessions of this frozen day by the real clock
    await mongoose.connection.db.admin().command({ setParameter: 1, ttlMonitorEnabled: false });
    app = getApp();
    w = await seedScheduleWeek();
  });
  after(async () => {
    if (clock) clock.restore();
    await stopMongo({ drop: true });
  });

  const cell = (period, subject, room, extra = {}) => ({
    day: 'Tuesday', period, subject, subjectName: subject, room, teacher: w.anu.user.fullName, teacherTrackId: w.anu.trackId,
    span: 1, spanRootPeriod: period, spanIndex: 0, isSpanContinuation: false, ...extra,
  });
  const labCell = (period) => cell(period, 'Lab', 'LAB-1', { span: 3, spanRootPeriod: 2, spanIndex: period - 2, isSpanContinuation: period > 2, isLab: true });
  const cockpit = async () => {
    invalidateEffectiveCache();
    const res = await request(app).get(`/api/timetable/dashboard-cockpit?date=${TODAY}`).set(w.sudo.authHeader);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.data;
  };
  const store = (cells) => M.SectionTimetable.updateOne({ classId: w.clsA._id },
    { $set: { slots: Object.fromEntries(cells.map(c => [`Tuesday_${c.period}`, c])) } });

  const cells = () => [cell(1, 'Maths', 'LH-204'), labCell(2), labCell(3), labCell(4), cell(5, 'Networks', 'LH-204'), cell(6, 'Compilers', 'LH-204')];
  for (const [name, arrange] of [['in order', c => c], ['in any order', c => c.reverse()]]) {
    it(`shows a lab once and the classes after it, cells stored ${name}`, async () => {
      await store(arrange(cells()));
      const { periods } = (await cockpit()).liveGrid.classes.find(c => c.classId === String(w.clsA._id));
      assert.deepEqual([1, 2, 3, 4, 5, 6].map(p => [periods[`P${p}`].subject, periods[`P${p}`].spanRootPeriod, periods[`P${p}`].span]), [
        ['Maths', 1, 1], ['Lab', 2, 3], ['Lab', 2, 3], ['Lab', 2, 3], ['Networks', 5, 1], ['Compilers', 6, 1],
      ]);
    });
  }

  it('a lab stored as a single entry still covers its periods', async () => {
    await store([labCell(2), cell(5, 'Networks', 'LH-204')]);
    const { periods } = (await cockpit()).liveGrid.classes.find(c => c.classId === String(w.clsA._id));
    assert.deepEqual([1, 2, 3, 4, 5].map(p => periods[`P${p}`].subject), ['Free', 'Lab', 'Lab', 'Lab', 'Networks']);
  });

  it('the lab room is in use during the lab only', async () => {
    await M.Room.collection.insertOne({ hallNo: 'LAB-1', name: 'LAB-1', status: 'Available', createdAt: new Date() });
    await store(cells());
    const inUse = async () => (await cockpit()).roomsMap.occupiedNow.some(r => r.hallNo === 'LAB-1');
    assert.equal(await inUse(), true, 'period 3 is running');
    clock.setTime(`${TODAY}T13:10:00+05:30`); // period 5
    await M.LoginSession.updateMany({}, { $set: { lastActivity: new Date(), expiresAt: new Date(Date.now() + 3600000) } });
    assert.equal(await inUse(), false);
  });
});
