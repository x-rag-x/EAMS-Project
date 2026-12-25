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
  let principal;

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();
    student = await mintAuthSession('student');
    controller = await mintAuthSession('controller');
    principal = await mintAuthSession('principal');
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

  it('controller endpoints block students and respond cleanly for principal/controller hub role', async () => {
    const denied = await request(app).get('/api/controller/init').set(student.authHeader);
    assert.ok([401, 403].includes(denied.status));

    const coordDenied = await request(app).get('/api/controller/init').set(controller.authHeader);
    assert.equal(coordDenied.status, 403);

    const ok = await request(app).get('/api/controller/init').set(principal.authHeader);
    assert.equal(ok.status, 200);
    assert.ok(ok.body && typeof ok.body === 'object');
    assert.ok(ok.body.capabilities && typeof ok.body.capabilities === 'object');
  });

  it('v4.5.0-ctrl read endpoints respond 200 with expected JSON shape for principal', async () => {
    const paths = [
      ['/api/controller/free-rooms?period=1', 'rooms'],
      ['/api/controller/exam-eligibility', 'students'],
      ['/api/controller/timetable-overview', 'commits'],
      ['/api/controller/delegation-overview', 'delegations'],
      ['/api/controller/department-scorecard', 'departments'],
      ['/api/controller/staff/management', 'staff'],
      ['/api/controller/reports/weekly', 'days'],
      ['/api/controller/reports/subjects', 'subjects'],
      ['/api/controller/alerts/digest', 'digest'],
    ];
    for (const [p, key] of paths) {
      const res = await request(app).get(p).set(principal.authHeader);
      assert.equal(res.status, 200, `${p} returned ${res.status}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.ok, true, `${p} missing ok:true`);
      assert.ok(key in res.body, `${p} missing key ${key}`);
    }
  });

  it('PATCH /api/controller/staff/:trackId/management validates range and updates overrides', async () => {
    const M = require('../../../models');
    const teacher = await M.Teacher.findOne({ trackId: principal.user.trackId }).lean();
    assert.ok(teacher, 'principal teacher doc should exist');

    const bad = await request(app)
      .patch(`/api/controller/staff/${encodeURIComponent(teacher.trackId)}/management`)
      .set(principal.authHeader)
      .send({ workloadOverride: { minPerWeek: 25, maxPerWeek: 10 } });
    assert.equal(bad.status, 400);

    const good = await request(app)
      .patch(`/api/controller/staff/${encodeURIComponent(teacher.trackId)}/management`)
      .set(principal.authHeader)
      .send({
        workloadOverride: { minPerWeek: 12, maxPerWeek: 20 },
        leaveBalanceOverride: { casualLeave: 9, remainingLeaves: 14 }
      });
    assert.equal(good.status, 200);
    assert.equal(good.body.ok, true);
    assert.equal(good.body.workloadOverride.minPerWeek, 12);
    assert.equal(good.body.leaveBalanceOverride.casualLeave, 9);

    const list = await request(app).get('/api/controller/staff/management').set(principal.authHeader);
    assert.equal(list.status, 200);
    const row = list.body.staff.find(s => s.trackId === teacher.trackId);
    assert.ok(row, 'updated teacher missing from staff/management list');
    assert.equal(row.hasWorkloadOverride, true);
    assert.equal(row.hasLeaveOverride, true);
    assert.equal(row.leaveBalance.casualLeave, 9);
    assert.equal(row.leaveBalance.remainingLeaves, 14);
  });
});
