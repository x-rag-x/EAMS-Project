'use strict';

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');

describe('Ring 5 · Domain 13 · MXM, Maintenance & Security Controls', () => {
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

  it('loads mxmService, maintenanceWindow.service, and securityBlockService cleanly', () => {
    const mxm = require('../../../services/mxmService');
    const maint = require('../../../services/maintenanceWindow.service');
    const secBlock = require('../../../utils/securityBlockService');
    assert.ok(mxm && maint && secBlock);
  });

  it('mxm, maintenance, and security endpoints respond cleanly without 500', async () => {
    for (const p of ['/api/mxm/status', '/api/maintenance/status', '/api/security/status']) {
      const res = await request(app).get(p).set(admin.authHeader);
      assert.notEqual(res.status, 500, `GET ${p} returned 500`);
    }
  });
});
