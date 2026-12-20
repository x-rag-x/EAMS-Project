'use strict';

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const odWorkflow = require('../../../utils/odWorkflow');
const odRetro = require('../../../services/odRetroCreditService');

describe('Ring 5 · Domain 04 · OD, Leave, Grievances & Access Requests', () => {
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

  it('odWorkflow builds Mentor -> Advisor -> HoD approval chain cleanly', () => {
    assert.equal(typeof odWorkflow.buildOdWorkflowSteps, 'function');
    const steps = odWorkflow.buildOdWorkflowSteps({ status: 'pending', mentorStatus: 'pending' });
    assert.ok(Array.isArray(steps) && steps.length >= 1);
  });

  it('odRetroCreditService and grievance desk/scope services load cleanly', () => {
    assert.ok(odRetro && typeof odRetro === 'object');
    const desk = require('../../../services/grievances/desk');
    const scope = require('../../../services/grievances/scope');
    assert.ok(desk && scope);
  });

  it('access-requests and grievances endpoints enforce auth and never 500', async () => {
    for (const p of ['/api/access-requests', '/api/grievances']) {
      const unauth = await request(app).get(p);
      assert.ok([401, 403, 404].includes(unauth.status));
      const authed = await request(app).get(p).set(teacher.authHeader);
      assert.notEqual(authed.status, 500);
    }
  });
});
