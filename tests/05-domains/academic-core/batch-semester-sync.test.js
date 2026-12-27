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

describe('Bidirectional Year <-> Class semester sync', () => {
  let app, dept, sudo, yearDoc, clsA, clsB, clsArchived;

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
    clsB = await createClass(dept, { name: '25-29 SYN-B', batch: '2025-2029', year: 'II', sem: 'III' });
    clsArchived = await createClass(dept, { name: '25-29 SYN-OLD', batch: '2025-2029', year: 'II', sem: 'III', status: 'archived' });
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('updating Year.batches[].currentSem updates all active classes in that batch and skips archived ones', async () => {
    const batches = yearDoc.batches.map(b =>
      b.batchTrackId === 'TR-BATCH-2529'
        ? { batchTrackId: b.batchTrackId, batch: b.batch, currentYear: 'II', currentSem: 'IV', regulation: '' }
        : { batchTrackId: b.batchTrackId, batch: b.batch, currentYear: b.currentYear, currentSem: b.currentSem, regulation: '' }
    );
    const res = await request(app)
      .put(`/api/year/${yearDoc._id}`)
      .set(sudo.authHeader)
      .send({ batches });
    assert.equal(res.status, 200, JSON.stringify(res.body));

    const [a, b, old] = await Promise.all([
      M.Class.findById(clsA._id).lean(),
      M.Class.findById(clsB._id).lean(),
      M.Class.findById(clsArchived._id).lean()
    ]);
    assert.equal(a.sem, 'IV');
    assert.equal(b.sem, 'IV');
    assert.equal(old.sem, 'III', 'archived class must not be modified');
  });

  it('updating one active class sem updates Year.batches[].currentSem, records history, and syncs sibling classes', async () => {
    const res = await request(app)
      .put(`/api/classes/${clsA._id}`)
      .set(sudo.authHeader)
      .send({ sem: 'III' });
    assert.equal(res.status, 200, JSON.stringify(res.body));

    const [freshYear, b, old] = await Promise.all([
      M.Year.findById(yearDoc._id).lean(),
      M.Class.findById(clsB._id).lean(),
      M.Class.findById(clsArchived._id).lean()
    ]);
    const entry = freshYear.batches.find(x => x.batchTrackId === 'TR-BATCH-2529');
    assert.equal(entry.currentSem, 'III');
    assert.ok(freshYear.history.some(h => h.field === 'batches.TR-BATCH-2529.currentSem' && h.oldValue === 'IV' && h.newValue === 'III'));
    assert.equal(b.sem, 'III');
    assert.equal(old.sem, 'III');
  });

  it('editing a non-current historical academic year does not modify active classes', async () => {
    const histYear = await M.Year.create({
      academicYear: '2025-2026',
      isCurrent: false,
      batches: [{ batch: '2025-2029', batchTrackId: 'TR-BATCH-2529', currentYear: 'I', currentSem: 'I' }]
    });
    const res = await request(app)
      .put(`/api/year/${histYear._id}`)
      .set(sudo.authHeader)
      .send({ batches: [{ batch: '2025-2029', batchTrackId: 'TR-BATCH-2529', currentYear: 'I', currentSem: 'II' }] });
    assert.equal(res.status, 200, JSON.stringify(res.body));

    const a = await M.Class.findById(clsA._id).lean();
    assert.equal(a.year, 'II');
    assert.equal(a.sem, 'III');
  });

  it('switching isCurrent to a new academic year syncs active classes and updates timingSetCode when year changes', async () => {
    const nextYear = await M.Year.create({
      academicYear: '2027-2028',
      isCurrent: false,
      batches: [{ batch: '2025-2029', batchTrackId: 'TR-BATCH-2529', currentYear: 'III', currentSem: 'V' }]
    });
    const res = await request(app)
      .put(`/api/year/${nextYear._id}`)
      .set(sudo.authHeader)
      .send({ isCurrent: true });
    assert.equal(res.status, 200, JSON.stringify(res.body));

    const a = await M.Class.findById(clsA._id).lean();
    assert.equal(a.year, 'III');
    assert.equal(a.sem, 'V');
    assert.equal(a.timingSetCode, 'SET_2');

    // Move batch to IV Year -> SET_1
    const res2 = await request(app)
      .put(`/api/year/${nextYear._id}`)
      .set(sudo.authHeader)
      .send({ batches: [{ batch: '2025-2029', batchTrackId: 'TR-BATCH-2529', currentYear: 'IV', currentSem: 'VII' }] });
    assert.equal(res2.status, 200, JSON.stringify(res2.body));

    const a2 = await M.Class.findById(clsA._id).lean();
    assert.equal(a2.year, 'IV');
    assert.equal(a2.sem, 'VII');
    assert.equal(a2.timingSetCode, 'SET_1');
  });
});
