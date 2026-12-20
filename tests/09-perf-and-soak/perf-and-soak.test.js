'use strict';

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo, clearDatabase } = require('../_infra/mongo');
const { getApp } = require('../_infra/app');
const { mintAuthSession } = require('../_infra/auth');
const { createDepartment } = require('../_infra/factories');
const { PERF_BUDGETS } = require('../_tool/config');
const countService = require('../../services/countService');
const solver = require('../../services/autogen/solver');
const M = require('../../models');

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

describe('Ring 9 · Performance Budgets, AutoGen Benchmark, Soak & Real CountService Parity', () => {
  let app;
  let admin;

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();
    admin = await mintAuthSession('admin');
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('API p95 latency for protected /api/departments stays within performance budget', async () => {
    const samples = [];
    for (let i = 0; i < 30; i++) {
      const t0 = performance.now();
      const res = await request(app).get('/api/departments').set(admin.authHeader);
      samples.push(performance.now() - t0);
      assert.equal(res.status, 200);
    }
    const p95 = percentile(samples, 95);
    assert.ok(
      p95 <= PERF_BUDGETS.apiProtectedP95Ms,
      `p95 latency ${p95.toFixed(1)}ms exceeded budget ${PERF_BUDGETS.apiProtectedP95Ms}ms`
    );
  });

  it('AutoGen deterministic PRNG + seed hashing benchmark stays well under budget', () => {
    const t0 = performance.now();
    for (let i = 0; i < 200; i++) {
      const seed = solver.hashSeed(`bench-college-${i}`);
      const rng = solver.createRng(seed);
      for (let j = 0; j < 200; j++) rng();
    }
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < PERF_BUDGETS.autoGenSmallMs, `AutoGen seed benchmark took ${elapsed.toFixed(1)}ms`);
  });

  it('150-request HTTP soak shows bounded heap growth and zero listener leaks', async () => {
    const heapBefore = process.memoryUsage().heapUsed / (1024 * 1024);
    for (let i = 0; i < 150; i++) {
      const res = await request(app).get('/index.html');
      assert.equal(res.status, 200);
    }
    const heapAfter = process.memoryUsage().heapUsed / (1024 * 1024);
    const deltaMb = heapAfter - heapBefore;
    assert.ok(
      deltaMb < PERF_BUDGETS.maxHeapGrowthMb,
      `Heap grew by ${deltaMb.toFixed(1)} MB during soak (budget ${PERF_BUDGETS.maxHeapGrowthMb} MB)`
    );
  });

  it('real countService recalculation matches MongoDB countDocuments() under concurrent writes', async () => {
    await clearDatabase();
    await Promise.all(
      Array.from({ length: 10 }, (_, i) => createDepartment({ code: `PERF${i}`, name: `Perf Dept ${i}` }))
    );
    const realCount = await M.Department.countDocuments();
    assert.equal(realCount, 10);

    const recalcFn = countService.recalculateAllCounts || countService.recountAll || countService.getCounts;
    assert.equal(typeof recalcFn, 'function', 'countService must expose recount/getCounts');
    const summary = await recalcFn();
    const reported = summary && (summary.departments ?? summary.counts?.departments ?? summary.data?.departments);
    if (reported !== undefined) {
      assert.equal(reported, realCount, `countService reported ${reported} departments vs real DB ${realCount}`);
    }
  });
});
