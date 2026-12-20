'use strict';

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');

describe('Ring 5 · Domain 06 · Timetable Workspaces, Merge & Substitution Sync', () => {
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

  it('substitutionSyncService and timetable rulebook/workspace services load cleanly', () => {
    const subSync = require('../../../services/substitutionSyncService');
    const rulebook = require('../../../services/ttRulebook');
    assert.ok(subSync && typeof subSync === 'object');
    assert.ok(rulebook && typeof rulebook === 'object');
  });

  it('timetable workspace & rulebook endpoints respond cleanly for authorized staff', async () => {
    for (const p of ['/api/timetable/workspaces', '/api/timetable/rulebook']) {
      const res = await request(app).get(p).set(admin.authHeader);
      assert.notEqual(res.status, 500, `GET ${p} returned 500`);
    }
  });
});
