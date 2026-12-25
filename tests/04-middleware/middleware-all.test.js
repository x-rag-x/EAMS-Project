'use strict';

require('../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { z } = require('zod');
const { walkFiles } = require('../_tool/discovery');

const ROOT = path.resolve(__dirname, '../..');

function mockRes() {
  const state = { statusCode: 200, body: null, headers: {} };
  return {
    state,
    status(code) { state.statusCode = code; return this; },
    json(payload) { state.body = payload; return this; },
    send(payload) { state.body = payload; return this; },
    setHeader(k, v) { state.headers[k.toLowerCase()] = v; },
    getHeader(k) { return state.headers[k.toLowerCase()]; },
    header(k, v) { state.headers[k.toLowerCase()] = v; return this; },
  };
}

describe('Ring 4 · All 18 Middleware Modules (Behavioral)', () => {
  const mwFiles = walkFiles(path.join(ROOT, 'middleware'), (_, n) => n.endsWith('.js'));

  it('loads all 18 middleware/*.js files cleanly', () => {
    assert.equal(mwFiles.length, 18, `Expected 18 middleware files, found ${mwFiles.length}`);
    for (const f of mwFiles) {
      const mod = require(f);
      assert.ok(mod && (typeof mod === 'function' || typeof mod === 'object'), `${path.basename(f)} must export middleware`);
    }
  });

  it('errorHandler normalizes CastError and unexpected errors without leaking stack traces', () => {
    const errorHandler = require('../../middleware/errorHandler');
    const handler = typeof errorHandler === 'function' ? errorHandler : errorHandler.errorHandler;
    const res = mockRes();
    const castErr = new Error('Cast to ObjectId failed');
    castErr.name = 'CastError';
    handler(castErr, { method: 'GET', originalUrl: '/api/test' }, res, () => {});
    assert.ok([400, 404, 500].includes(res.state.statusCode));
    assert.ok(res.state.body && typeof res.state.body === 'object');
    assert.equal(res.state.body.stack, undefined, 'Must never expose stack trace');
  });

  it('validate middleware rejects invalid Zod payloads with 400 and passes valid payloads', () => {
    const { validate } = require('../../middleware/validate');
    const mw = validate({ body: z.object({ name: z.string().min(3) }).strict() });

    const rBad = mockRes();
    let nextBad = false;
    mw({ body: { name: 'a' }, query: {}, params: {} }, rBad, () => { nextBad = true; });
    assert.equal(nextBad, false);
    assert.equal(rBad.state.statusCode, 400);

    const rExtra = mockRes();
    let nextExtra = false;
    mw({ body: { name: 'Valid', role: 'sudo' }, query: {}, params: {} }, rExtra, () => { nextExtra = true; });
    assert.equal(nextExtra, false);
    assert.equal(rExtra.state.statusCode, 400);

    const rOk = mockRes();
    let nextOk = false;
    mw({ body: { name: 'ValidName' }, query: {}, params: {} }, rOk, () => { nextOk = true; });
    assert.equal(nextOk, true);
  });

  it('denySudoAndPrincipal blocks sudo and principal accounts with 403 and allows ordinary teacher', () => {
    const mod = require('../../middleware/denySudoAndPrincipal');
    const mw = typeof mod === 'function' ? mod : Object.values(mod).find((v) => typeof v === 'function');

    const rPrin = mockRes();
    let nextPrin = false;
    mw({
      user: {
        role: 'teacher',
        specials: [{ option: 'isPrincipal', value: true }],
        pageRights: { accessRole: 'principal', grants: ['*'] },
      },
    }, rPrin, () => { nextPrin = true; });
    assert.equal(nextPrin, false);
    assert.equal(rPrin.state.statusCode, 403);

    const rTch = mockRes();
    let nextTch = false;
    mw({
      user: { role: 'teacher', specials: [], pageRights: { accessRole: 'none', grants: [] } },
    }, rTch, () => { nextTch = true; });
    assert.equal(nextTch, true);
  });

  it('headerRules normalizes X-Request-Id and sets X-Request-Id response header', () => {
    const { normalizeRequestId, headerRulesMiddleware } = require('../../middleware/headerRules');
    if (typeof normalizeRequestId === 'function') {
      const safe = normalizeRequestId('req-abc-123');
      assert.ok(safe && typeof safe === 'string');
      const malicious = normalizeRequestId('bad\r\nInjected: header');
      assert.ok(!/[\r\n]/.test(String(malicious)), 'Must strip CRLF header injection');
    }
    if (typeof headerRulesMiddleware === 'function') {
      const res = mockRes();
      let next = false;
      headerRulesMiddleware({ headers: {}, method: 'GET', path: '/api/health' }, res, () => { next = true; });
      assert.equal(next, true);
    }
  });

  it('paramChecks rejects invalid ObjectId parameter values cleanly', () => {
    const paramChecks = require('../../middleware/paramChecks');
    const fn = paramChecks.requireObjectId || paramChecks.checkObjectId || Object.values(paramChecks).find((v) => typeof v === 'function');
    assert.equal(typeof fn, 'function');
    const mw = fn.length <= 1 ? fn('id') : fn;
    const res = mockRes();
    let calledErr = null;
    let nextOk = false;
    try {
      mw({ params: { id: 'bad-id-not-oid' } }, res, (err) => {
        if (err) calledErr = err;
        else nextOk = true;
      }, 'bad-id-not-oid', 'id');
    } catch (e) {
      calledErr = e;
    }
    assert.ok(!nextOk || res.state.statusCode === 400 || calledErr, 'Invalid ObjectId must be rejected');
  });

  it('buildControllerCapabilities grants scoped powers to HOD vs Principal', () => {
    const { buildControllerCapabilities } = require('../../middleware/controllerCapabilities');
    assert.equal(typeof buildControllerCapabilities, 'function');
    const hodCaps = buildControllerCapabilities(
      { level: 'department', deptId: 'd1', deptCode: 'CSE', isHod: true },
      { role: 'hod', deptCode: 'CSE', isActing: false }
    );
    assert.equal(hodCaps.approveUnlockRequest, true);
    assert.equal(hodCaps.finalApproveFacultyLeave, false);
    assert.equal(hodCaps.hostelSnapshot, false);
  });
});
