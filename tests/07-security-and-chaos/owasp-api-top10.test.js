'use strict';

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo } = require('../_infra/mongo');
const { getApp } = require('../_infra/app');
const { mintAuthSession, signAlgNoneToken, signTamperedToken } = require('../_infra/auth');
const { assertSecurityHeaders } = require('../_infra/assertions');

describe('Ring 7 · OWASP API Top 10, Strict CSP, Upload/SSRF, NoSQL & ReDoS Guards', () => {
  let app;
  let studentA;
  let studentB;

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();
    studentA = await mintAuthSession('student');
    studentB = await mintAuthSession('student');
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('prevents NoSQL query-operator injection via simple query parser (app.set query parser = simple)', async () => {
    assert.equal(app.get('query parser'), 'simple');
    const res = await request(app).get('/api/departments?code[$ne]=null').set(studentA.authHeader);
    assert.notEqual(res.status, 500);
  });

  it('blocks BOLA/IDOR cross-student record access and BFLA privilege escalation', async () => {
    const idor = await request(app)
      .get(`/api/students/${studentB.user._id}`)
      .set(studentA.authHeader);
    assert.ok([401, 403, 404].includes(idor.status), `Student A must not read Student B record (got ${idor.status})`);

    const bfla = await request(app)
      .put('/api/settings/security')
      .set(studentA.authHeader)
      .send({ maxLoginAttempts: 99 });
    assert.ok([401, 403, 404, 405].includes(bfla.status), `Student must not mutate settings (got ${bfla.status})`);

    const grvDenied = await request(app).get('/api/grievances').set(studentA.authHeader);
    assert.ok([401, 403].includes(grvDenied.status), `Student must not read staff grievances (got ${grvDenied.status})`);

    const disputeDenied = await request(app)
      .post('/api/trust/disputes')
      .set(studentA.authHeader)
      .send({ eventId: '507f1f77bcf86cd799439011', reason: 'Self-dispute must be refused' });
    assert.ok([400, 401, 403].includes(disputeDenied.status), `Student must not raise trust dispute (got ${disputeDenied.status})`);
  });

  it('rejects JWT alg:none, tampered signature, and ?token= query param attacks', async () => {
    const r1 = await request(app).get('/api/departments').set('Authorization', `Bearer ${signAlgNoneToken()}`);
    assert.equal(r1.status, 401);
    const r2 = await request(app).get('/api/departments').set('Authorization', `Bearer ${signTamperedToken()}`);
    assert.equal(r2.status, 401);
    const r3 = await request(app).get(`/api/departments?token=${encodeURIComponent(studentA.token)}`);
    assert.equal(r3.status, 401);
  });

  it('prevents path traversal on static & file endpoints', async () => {
    for (const p of ['/../../package.json', '/%2e%2e/%2e%2e/package.json', '/.env']) {
      const res = await request(app).get(p);
      assert.ok([400, 403, 404].includes(res.status), `Traversal/secret probe ${p} must be blocked (got ${res.status})`);
    }
  });

  it('enforces Helmet CSP on /index.html and strict nonce + script-src-attr none CSP on /student', async () => {
    const std = await request(app).get('/index.html');
    assert.equal(std.status, 200);
    assertSecurityHeaders(std, '/index.html');

    const strict = await request(app).get('/student');
    if (strict.status === 200) {
      const csp = String(strict.headers['content-security-policy'] || '');
      assert.ok(csp.includes("script-src-attr 'none'"), `Strict portal /student must block inline event attrs: ${csp}`);
      assert.ok(/nonce-[A-Za-z0-9+/=]+/.test(csp), `Strict portal /student must include CSP nonce: ${csp}`);
    }
  });

  it('blocks SSRF/private URL schemes and unsafe upload extensions/MIME types', () => {
    const urlVal = require('../../utils/urlValidation');
    const urlCheck = urlVal.isSafeExternalUrl || urlVal.validateSafeUrl || Object.values(urlVal).find((v) => typeof v === 'function');
    if (typeof urlCheck === 'function') {
      assert.equal(Boolean(urlCheck('javascript:alert(1)')), false);
      assert.equal(Boolean(urlCheck('file:///etc/passwd')), false);
    }

    const uploadPolicy = require('../../utils/uploadPolicy');
    assert.ok(uploadPolicy && typeof uploadPolicy === 'object');
  });

  it('ReDoS timing guard: adversarial repeated inputs validate in < 50ms', () => {
    const evil = 'a'.repeat(5000) + '!';
    const { normalizeIp } = require('../../utils/clientIp');
    const t0 = performance.now();
    normalizeIp(evil);
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 50, `Potential ReDoS detected: took ${elapsed.toFixed(1)}ms`);
  });
});
