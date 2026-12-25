'use strict';

// The live headcount of a hostel roll call. Audit 2026-12-23: D5.

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { generateQRToken } = require('../../../utils/qrToken');
const M = require('../../../models');

const SECRET = 'roll-call-test-secret';

describe('Hostel roll call counts (D5)', () => {
  let app, warden, students, rollCall;

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();
    const hostel = await M.Hostel.create({ code: 'BH', name: 'Boys Hostel', gender: 'boys', curfew: '23:59' });
    const block = await M.Block.create({ hostelId: hostel._id, code: 'BH-A', name: 'Cauvery' });
    warden = await mintAuthSession('warden');
    await M.Block.updateOne({ _id: block._id }, { $set: { wardenTrackId: warden.trackId } });
    students = [];
    for (let i = 0; i < 4; i++) students.push(await mintAuthSession('student', { extra: { residency: 'hostel', blockId: block._id, mustChangePassword: false } }));
    rollCall = await M.RollCall.create({ date: '2026-12-22', blockId: block._id, status: 'open', qrSecret: SECRET, counts: { total: 4, unmarked: 4 } });
    await M.HostelAttendance.create(students.map(s => ({
      rollCallId: rollCall._id, blockId: block._id, date: '2026-12-22', studentTrackId: s.trackId, status: 'Absent (unverified)', method: 'system', markedBy: 'SYSTEM',
    })));
  });
  after(() => stopMongo({ drop: true }));

  const scan = async (s) => {
    const res = await request(app).post('/api/hostel/checkin').set(s.authHeader).send({ token: generateQRToken(String(rollCall._id), SECRET, 15) });
    assert.equal(res.status, 200, JSON.stringify(res.body));
  };
  const counts = async () => {
    const { present, late, absent, unmarked, total } = (await M.RollCall.findById(rollCall._id).lean()).counts;
    return { here: present + late, absent, unmarked, total };
  };

  it('a student who scans three times is counted once', async () => {
    for (let i = 0; i < 3; i++) await scan(students[0]);
    assert.deepEqual(await counts(), { here: 1, absent: 0, unmarked: 3, total: 4 });
  });

  it('students who scan at the same moment are all counted', async () => {
    await Promise.all(students.slice(1, 3).map(scan));
    await scan(students[2]);
    assert.deepEqual(await counts(), { here: 3, absent: 0, unmarked: 1, total: 4 });
  });

  it('a warden who marks the last one absent leaves nobody unmarked', async () => {
    const res = await request(app).post(`/api/hostel/rollcalls/${rollCall._id}/mark`).set(warden.authHeader)
      .send({ items: [{ studentTrackId: students[3].trackId, status: 'Absent (confirmed)' }] });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(await counts(), { here: 3, absent: 1, unmarked: 0, total: 4 });
  });
});
