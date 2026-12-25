'use strict';

/** v3.11 plan 7: a roll call that waited on the teacher's phone must never undo a newer one. */
require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const mongoose = require('mongoose');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { TODAY, NOW, seedScheduleWeek } = require('../../_fixtures/scheduleWeek');
const M = require('../../../models');

const MIN = 60000;

describe('v3.11 roll call kept on the phone', () => {
  let clock, app, w;
  const at = async hhmm => { clock.setTime(`${TODAY}T${hhmm}:00+05:30`); await M.LoginSession.updateMany({}, { $set: { lastActivity: new Date(), expiresAt: new Date(Date.now() + 3600000) } }); };
  const send = (absent, more) => request(app).post('/api/attendance').set(w.anu.authHeader).send({
    classId: String(w.clsA._id), subjectId: String(w.ds._id), date: TODAY, periodNumber: 1, periodNumbers: [1], topic: 'Trees',
    records: w.students.map((s, i) => ({ studentTrackId: s.trackId, status: absent.includes(i) ? 'absent' : 'present' })), ...more
  });
  const absentNow = async () => { const d = await M.ClassAttendance.findOne({ classId: w.clsA._id }).lean(); return d.periods[0].records.filter(r => r.status !== 'present' && r.status !== 'P').length; };

  before(async () => {
    clock = freezeIST(NOW); await startMongo({ replicaSet: true });
    await mongoose.connection.db.admin().command({ setParameter: 1, ttlMonitorEnabled: false });
    app = getApp();
  });
  after(async () => { if (clock) clock.restore(); await stopMongo({ drop: true }); });
  beforeEach(async () => { clock.setTime(NOW); await clearDatabase(); w = await seedScheduleWeek(); await at('10:00'); });

  it('is saved when nothing was saved in between', async () => {
    const r = await send([0], { queuedMs: 20 * MIN });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(await absentNow(), 1);
  });

  it('is answered "already saved" when only the first answer got lost', async () => {
    assert.equal((await send([0])).status, 201);
    const r = await send([0], { queuedMs: 5 * MIN });
    assert.equal(r.status, 200); assert.equal(r.body.alreadySaved, true);
  });

  it('is refused when the period was saved again after it was marked', async () => {
    assert.equal((await send([0, 1])).status, 201);
    const r = await send([], { queuedMs: 5 * MIN });
    assert.equal(r.status, 409); assert.equal(r.body.code, 'NEWER_SAVED');
    assert.equal(await absentNow(), 2, 'the newer marks stay');
  });

  it('replaces an older sheet, like a normal correction', async () => {
    assert.equal((await send([0, 1])).status, 201);
    await at('10:30');
    assert.equal((await send([], { queuedMs: 5 * MIN })).status, 201);
    assert.equal(await absentNow(), 0);
  });

  it('refuses a made-up waiting time', async () => {
    for (const queuedMs of [-1, 30 * 24 * 60 * MIN, 'x']) assert.equal((await send([0], { queuedMs })).status, 400);
  });
});
