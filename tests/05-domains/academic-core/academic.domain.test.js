'use strict';

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { createDepartment, createClass, createSubject } = require('../../_infra/factories');

describe('Ring 5 · Domain 03 · Academic Core (Dept, Class, Subject, Exams, Calendar, Year)', () => {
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

  it('creates Department -> Class -> Subject hierarchy in real MongoDB and serves via API', async () => {
    const dept = await createDepartment({ code: 'CSE', name: 'Computer Science' });
    const cls = await createClass(dept, { name: 'II-CSE-A' });
    const sub = await createSubject(dept, { code: 'CS301', name: 'Algorithms' });

    assert.ok(dept._id && cls._id && sub._id);

    const deptRes = await request(app).get('/api/departments').set(admin.authHeader);
    assert.equal(deptRes.status, 200);
  });

  it('exams, calendar, and year endpoints respond cleanly under authenticated admin session', async () => {
    for (const p of ['/api/exams', '/api/calendar', '/api/year']) {
      const res = await request(app).get(p).set(admin.authHeader);
      assert.notEqual(res.status, 500, `GET ${p} must not return 500 (got ${res.status})`);
    }
  });
});
