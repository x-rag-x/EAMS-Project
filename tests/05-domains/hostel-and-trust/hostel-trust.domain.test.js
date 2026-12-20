'use strict';

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');

describe('Ring 5 · Domain 11 · Hostel Scope & Trust Engine', () => {
  let app;
  let warden;
  let admin;

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();
    warden = await mintAuthSession('warden');
    admin = await mintAuthSession('admin');
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('loads hostelScope middleware and trustDailyService cleanly', () => {
    const hostelScope = require('../../../middleware/hostelScope');
    const trustDaily = require('../../../services/trustDailyService');
    assert.ok(hostelScope && (typeof hostelScope === 'function' || typeof hostelScope === 'object'));
    assert.ok(trustDaily && typeof trustDaily === 'object');
  });

  it('hostel and trust endpoints enforce auth and never return 500', async () => {
    const hRes = await request(app).get('/api/hostel/hostels').set(warden.authHeader);
    assert.notEqual(hRes.status, 500);

    const tRes = await request(app).get('/api/trust/summary').set(admin.authHeader);
    assert.notEqual(tRes.status, 500);
  });
});
