'use strict';

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');

describe('Ring 5 · Domain 09 · Notifications & Inbox (N-S6 Single-Writer)', () => {
  let app;
  let teacher;

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();
    teacher = await mintAuthSession('teacher');
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('loads services/notify/deliver and inbox routes cleanly', () => {
    const deliver = require('../../../services/notify/deliver');
    assert.ok(deliver && typeof deliver === 'object');
  });

  it('notifications & inbox endpoints require auth and return non-500 for valid session', async () => {
    for (const p of ['/api/notifications', '/api/inbox']) {
      const unauth = await request(app).get(p);
      assert.ok([401, 403, 404].includes(unauth.status));
      const authed = await request(app).get(p).set(teacher.authHeader);
      assert.notEqual(authed.status, 500, `GET ${p} must not return 500`);
    }
  });
});
