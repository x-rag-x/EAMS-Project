'use strict';

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const cfg = require('../../config');
const { startMongo, stopMongo } = require('../_infra/mongo');
const { getApp } = require('../_infra/app');
const { mintAuthSession, signTamperedToken, signAlgNoneToken } = require('../_infra/auth');
const { extractMountedRoutes } = require('../_infra/routePolicy.manifest');
const { assertCanonicalError, assertSecurityHeaders } = require('../_infra/assertions');

describe('Ring 3 · All-Route Contract, Real JWT Auth & RBAC Matrix Engine', () => {
  let app;
  let sessions = {};

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();
    sessions.student = await mintAuthSession('student');
    sessions.teacher = await mintAuthSession('teacher');
    sessions.admin = await mintAuthSession('admin');
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('ALL non-parameterized safe protected GET /api/* routes reject unauthenticated callers (never 200 or 500)', async () => {
    const targets = extractMountedRoutes(app)
      .filter((r) => r.isApi && !r.isPublic && r.method === 'GET' && !r.path.includes(':') && !r.isDestructive);

    assert.ok(targets.length >= 120, `Expected >=120 safe protected GET routes tested, got ${targets.length}`);

    const failures = [];
    for (const r of targets) {
      const res = await request(app).get(r.path);
      if (res.status === 200 || res.status >= 500) {
        failures.push(`GET ${r.path} -> HTTP ${res.status}`);
      }
    }
    assert.deepStrictEqual(
      failures,
      [],
      `Protected GET routes leaked 200 or crashed 5xx without auth:\n${failures.join('\n')}`
    );
  });

  it('rejects tampered HS256 JWT, alg:none JWT, expired JWT, and revoked LoginSession tokens with 401', async () => {
    const target = '/api/departments';
    const rTampered = await request(app).get(target).set('Authorization', `Bearer ${signTamperedToken()}`);
    assertCanonicalError(rTampered, 401, 'Tampered JWT');

    const rAlgNone = await request(app).get(target).set('Authorization', `Bearer ${signAlgNoneToken()}`);
    assertCanonicalError(rAlgNone, 401, 'alg:none JWT');

    const expired = jwt.sign(
      { role: 'teacher', trackId: sessions.teacher.trackId, sessionId: sessions.teacher.sessionId },
      cfg.JWT_SECRET,
      { algorithm: 'HS256', expiresIn: -60 }
    );
    const rExpired = await request(app).get(target).set('Authorization', `Bearer ${expired}`);
    assertCanonicalError(rExpired, 401, 'Expired JWT');

    const ephemeral = await mintAuthSession('teacher');
    await ephemeral.revoke();
    const rRevoked = await request(app).get(target).set(ephemeral.authHeader);
    assertCanonicalError(rRevoked, 401, 'Revoked LoginSession JWT');
  });

  it('blocks student role from admin, sudo, logs, settings, bulk-sudo, archive, and export-history APIs (BFLA)', async () => {
    const forbidden = [
      '/api/logs',
      '/api/settings',
      '/api/manage-admins',
      '/api/system/status',
      '/api/bulk/sudo',
      '/api/bulk/window',
      '/api/bulk/batches',
      '/api/archive/batches',
      '/api/export/history',
    ];
    for (const p of forbidden) {
      const res = await request(app).get(p).set(sessions.student.authHeader);
      assert.ok(
        [401, 403, 404].includes(res.status),
        `Student GET ${p} must be denied (got ${res.status})`
      );
      assert.notEqual(res.status, 500, `Student GET ${p} returned 500`);
    }
  });

  it('rejects malformed ObjectIds cleanly across core resource routes (no CastError 500)', async () => {
    const badId = 'not-a-valid-objectid-xyz';
    for (const p of [
      `/api/departments/${badId}`,
      `/api/classes/${badId}`,
      `/api/students/${badId}`,
      `/api/teachers/${badId}`,
      `/api/subjects/${badId}`,
      `/api/grievances/${badId}`,
      `/api/od/${badId}`,
    ]) {
      const res = await request(app).get(p).set(sessions.admin.authHeader);
      assert.ok([400, 404].includes(res.status), `GET ${p} must return 400/404 on malformed ObjectId (got ${res.status})`);
    }
  });

  it('undefined /api/* route returns canonical 404 JSON error and malformed JSON returns 400 with Helmet headers', async () => {
    const r404 = await request(app).get('/api/definitely-does-not-exist-muster-route');
    assertCanonicalError(r404, 404, 'Unknown /api route');

    const rBad = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"broken":');
    assert.equal(rBad.status, 400);
    assertSecurityHeaders(rBad, 'Malformed JSON response');
  });
});
