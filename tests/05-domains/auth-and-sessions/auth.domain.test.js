'use strict';

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const M = require('../../../models');

describe('Ring 5 · Domain 01 · Auth & Sessions', () => {
  let app;

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('rejects JWT passed via ?token= query parameter with 401', async () => {
    const sess = await mintAuthSession('teacher');
    const res = await request(app).get(`/api/departments?token=${encodeURIComponent(sess.token)}`);
    assert.equal(res.status, 401);
  });

  it('accepts valid real Bearer JWT backed by active LoginSession and rejects after revoke()', async () => {
    const sess = await mintAuthSession('admin');
    const okRes = await request(app).get('/api/departments').set(sess.authHeader);
    assert.notEqual(okRes.status, 401, 'Valid real session must pass authMiddleware');

    await sess.revoke();
    const afterRevoke = await request(app).get('/api/departments').set(sess.authHeader);
    assert.equal(afterRevoke.status, 401, 'Revoked LoginSession must immediately fail with 401');
  });

  it('blocks suspended shadow User account even with unexpired JWT', async () => {
    const sess = await mintAuthSession('teacher');
    await M.User.updateOne({ trackId: sess.trackId }, { $set: { status: 'suspended' } });
    const res = await request(app).get('/api/departments').set(sess.authHeader);
    assert.equal(res.status, 401);
  });
});
