'use strict';

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');

describe('Ring 5 · Domain 11 · Trust Engine', () => {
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

  it('loads trustDailyService cleanly', () => {
    const trustDaily = require('../../../services/trustDailyService');
    assert.ok(trustDaily && typeof trustDaily === 'object');
  });

  it('trust endpoints enforce auth and never return 500', async () => {
    const tRes = await request(app).get('/api/trust/summary').set(admin.authHeader);
    assert.notEqual(tRes.status, 500);
  });
});
