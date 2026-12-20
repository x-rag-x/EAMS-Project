'use strict';

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');

describe('Ring 5 · Domain 08 · Archive, Record PDF & Vault Safety', () => {
  let app;
  let student;

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();
    student = await mintAuthSession('student');
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('loads archive recordPdf and vault services cleanly', () => {
    const recordPdf = require('../../../services/archive/recordPdf');
    const vault = require('../../../services/archive/vault');
    assert.ok(recordPdf && typeof recordPdf === 'object');
    assert.ok(vault && typeof vault === 'object');
  });

  it('blocks student from archive jobs and vault endpoints', async () => {
    for (const p of ['/api/archive/jobs', '/api/archive/vault']) {
      const res = await request(app).get(p).set(student.authHeader);
      assert.ok([401, 403, 404].includes(res.status), `Student GET ${p} must be denied`);
    }
  });
});
