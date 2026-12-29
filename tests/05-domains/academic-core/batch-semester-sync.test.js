'use strict';

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { createDepartment, createClass } = require('../../_infra/factories');
const M = require('../../../models');

// Until v3.15 a saved year moved the classes of its batches, and a saved class moved its batch. The semester change
// plan closes both ways (phase 3): one semester is changed for a whole batch, on its date, by the switch.
describe('A saved year or class does not change a semester', () => {
  let app, dept, sudo, yearDoc, clsA;

  before(async () => {
    await startMongo({ replicaSet: true });
    await clearDatabase();
    app = getApp();
    dept = await createDepartment({ code: 'SYN', name: 'Sync Dept' });
    sudo = await mintAuthSession('sudo', { deptId: dept._id, fullName: 'Sync Admin' });
    yearDoc = await M.Year.create({
      academicYear: '2026-2027',
      isCurrent: true,
      batches: [
        { batch: '2025-2029', batchTrackId: 'TR-BATCH-2529', currentYear: 'II', currentSem: 'III' },
        { batch: '2024-2028', batchTrackId: 'TR-BATCH-2428', currentYear: 'III', currentSem: 'V' }
      ]
    });
    clsA = await createClass(dept, { name: '25-29 SYN-A', batch: '2025-2029', year: 'II', sem: 'III' });
    await createClass(dept, { name: '25-29 SYN-B', batch: '2025-2029', year: 'II', sem: 'III' });
    await createClass(dept, { name: '25-29 SYN-OLD', batch: '2025-2029', year: 'II', sem: 'III', status: 'archived' });
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  const same = async () => {
    const classes = await M.Class.find({ batch: '2025-2029' }).sort({ name: 1 }).lean();
    assert.deepEqual(classes.map(c => [c.year, c.sem]), [['II', 'III'], ['II', 'III'], ['II', 'III']]);
  };
  const put = (path, body) => request(app).put(path).set(sudo.authHeader).send(body);

  it('refuses another semester for a batch of the current year', async () => {
    const batches = yearDoc.batches.map(b => ({ batchTrackId: b.batchTrackId, batch: b.batch, currentYear: b.currentYear, currentSem: b.batchTrackId === 'TR-BATCH-2529' ? 'IV' : b.currentSem }));
    const res = await put(`/api/year/${yearDoc._id}`, { batches });
    assert.deepEqual([res.status, res.body.code], [409, 'USE_SEMESTER_SWITCH'], JSON.stringify(res.body));
    await same();
  });

  it('refuses another semester for a class, and keeps its batch and its neighbours', async () => {
    const res = await put(`/api/classes/${clsA._id}`, { sem: 'IV' });
    assert.deepEqual([res.status, res.body.code], [409, 'USE_SEMESTER_SWITCH'], JSON.stringify(res.body));
    assert.equal((await M.Year.findById(yearDoc._id).lean()).batches[0].currentSem, 'III');
    await same();
  });

  it('a past academic year is a record: saving it moves nothing', async () => {
    const past = await M.Year.create({ academicYear: '2025-2026', isCurrent: false, batches: [{ batch: '2025-2029', batchTrackId: 'TR-BATCH-2529', currentYear: 'I', currentSem: 'I' }] });
    const res = await put(`/api/year/${past._id}`, { batches: [{ batch: '2025-2029', batchTrackId: 'TR-BATCH-2529', currentYear: 'I', currentSem: 'II' }] });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.batches[0].currentSem, 'II');
    await same();
  });

  it('a new current academic year shows the running semester and moves no class', async () => {
    const next = await M.Year.create({ academicYear: '2027-2028', isCurrent: false, batches: [{ batch: '2025-2029', batchTrackId: 'TR-BATCH-2529', currentYear: 'III', currentSem: 'V' }] });
    const res = await put(`/api/year/${next._id}`, { isCurrent: true });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual([res.body.isCurrent, res.body.batches[0].currentYear, res.body.batches[0].currentSem], [true, 'II', 'III']);
    assert.equal(await M.Year.countDocuments({ isCurrent: true }), 1);
    await same();
  });
});
