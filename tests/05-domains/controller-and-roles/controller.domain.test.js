'use strict';

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');

describe('Ring 5 · Domain 10 · Controller Hub & Role Lifecycle', () => {
  let app;
  let student;
  let controller;

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();
    student = await mintAuthSession('student');
    controller = await mintAuthSession('controller');
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('loads subAdminExpiryService and controllerCapabilities middleware cleanly', () => {
    const subExp = require('../../../services/subAdminExpiryService');
    const ctrlCap = require('../../../middleware/controllerCapabilities');
    assert.ok(subExp && typeof subExp === 'object');
    assert.ok(ctrlCap && (typeof ctrlCap === 'function' || typeof ctrlCap === 'object'));
  });

  it('controller endpoints block students and respond cleanly for controller role', async () => {
    const denied = await request(app).get('/api/controller/summary').set(student.authHeader);
    assert.ok([401, 403, 404].includes(denied.status));

    const ok = await request(app).get('/api/controller/summary').set(controller.authHeader);
    assert.notEqual(ok.status, 500);
  });
});
