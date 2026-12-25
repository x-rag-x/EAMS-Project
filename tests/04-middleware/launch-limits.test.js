'use strict';

// Limits for the whole college at once, wrong passwords per address, and settings during a database fault.
// Launch fixes 3 and 5 (2026-12-24).

require('../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const express = require('express');
const { startMongo, stopMongo } = require('../_infra/mongo');
const cfg = require('../../config');
const M = require('../../models');
const limiters = require('../../utils/rateLimiters');
const { writeIpCeilingLimiter } = require('../../middleware/rateLimiter');
const { recordFailedAttempt, checkBlock } = require('../../utils/securityBlockService');
const { getSetting, getSettings, invalidateSettingsCache } = require('../../utils/settingsCache');

const CAMPUS = '203.0.113.10';

/** An app where the address and the person come from headers, so one test can be a whole college. */
async function withApp(limiter, answer, run) {
  const app = express();
  app.use((req, res, next) => {
    Object.defineProperty(req, 'ip', { value: req.headers['x-ip'] || CAMPUS });
    if (req.headers['x-user']) req.user = { trackId: req.headers['x-user'] };
    next();
  });
  app.post('/', limiter, answer);
  const server = http.createServer(app);
  server.keepAliveTimeout = 0; // on a busy computer the 5 seconds run out, and the closing connection resets a request
  await new Promise(resolve => server.listen({ port: 0, host: '127.0.0.1', backlog: 1000 }, resolve));
  const agent = new http.Agent({ keepAlive: true, maxSockets: 400 });
  const send = (headers = {}, tries = 20) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: server.address().port, method: 'POST', path: '/', agent, headers }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', err => (err.code === 'ECONNREFUSED' && tries ? setTimeout(() => send(headers, tries - 1).then(resolve, reject), 50) : reject(err)));
    req.end();
  });
  try { return await run(send); } finally { agent.destroy(); server.close(); }
}
const many = async (n, send, headersOf = () => ({})) => {
  const out = [];
  for (let i = 0; i < n; i += 300) {
    const group = [];
    // Windows refuses hundreds of new connections in one instant, so they open 40 at a time (and try again).
    for (let k = 0; k < Math.min(300, n - i); k++) {
      if (k && k % 40 === 0) await new Promise(resolve => setTimeout(resolve, 15));
      group.push(send(headersOf(i + k)));
    }
    out.push(...await Promise.all(group));
  }
  return code => out.filter(s => s === code).length;
};
const ok = (req, res) => res.json({ ok: true });
const wrong = (req, res) => res.status(401).json({ error: 'Invalid credentials' });

describe('Launch limits', () => {
  before(() => startMongo({ replicaSet: false }));
  after(() => stopMongo());
  beforeEach(async () => {
    await M.Settings.deleteMany({});
    await M.SecurityBlock.deleteMany({});
    await M.Settings.collection.insertOne({ key: 'college_ips', value: [CAMPUS] });
    invalidateSettingsCache();
  });

  it('expects 5,000 people unless told otherwise', () => assert.equal(cfg.CAMPUS_PEOPLE, 5000));

  it('4,200 students on one address can all mark by Quick Pass and by QR', async () => {
    for (const limiter of [limiters.liveSessionMarkIpLimiter, limiters.qrAttendanceIpLimiter, writeIpCeilingLimiter]) {
      const count = await withApp(limiter, ok, send => many(4200, send));
      assert.equal(count(200), 4200);
    }
  });

  it('one student is still stopped after 10 Quick Pass tries', async () => {
    const count = await withApp(limiters.liveSessionMarkLimiter, ok, send => many(14, send, () => ({ 'x-user': 'STU-1' })));
    assert.equal(count(200), 10);
    assert.equal(count(429), 4);
  });

  it('300 correct sign-ins at the same moment are all let in', async () => {
    const slow = (req, res) => setTimeout(() => res.json({ ok: true }), 1500);
    const count = await withApp(limiters.loginLimiter, slow, send => many(300, send, () => ({ 'x-ip': '198.51.100.1' })));
    assert.equal(count(200), 300);
  });

  it('an outside address is stopped after 150 wrong passwords, the college after 1,000', async () => {
    const outside = await withApp(limiters.loginLimiter, wrong, async send => {
      for (let i = 0; i < 150; i += 50) await many(50, send, () => ({ 'x-ip': '198.51.100.2' }));
      return many(20, send, () => ({ 'x-ip': '198.51.100.2' }));
    });
    assert.equal(outside(429), 20);
    const college = await withApp(limiters.loginLimiter, wrong, async send => {
      const first = await many(900, send);
      assert.equal(first(401), 900);
      await many(100, send);
      return many(20, send);
    });
    assert.equal(college(429), 20);
  });

  it('answers that are not a wrong password are not counted', async () => {
    const busy = (req, res) => res.status(503).json({ error: 'maintenance' });
    const count = await withApp(limiters.loginLimiter, busy, send => many(300, send, () => ({ 'x-ip': '198.51.100.3' })));
    assert.equal(count(429), 0);
  });

  it('50 people who each mistype once lock an outside address, but not the college', async () => {
    for (let i = 0; i < 50; i++) await recordFailedAttempt(`out${i}`, `phone-o${i}`, '198.51.100.4');
    assert.equal((await checkBlock('someone', 'other-phone', '198.51.100.4')).blocked, true);
    for (let i = 0; i < 60; i++) await recordFailedAttempt(`in${i}`, `phone-i${i}`, CAMPUS);
    assert.equal((await checkBlock('someone', 'other-phone', CAMPUS)).blocked, false);
  });

  it('the college address is still locked at 1,000, and one account at 5', async () => {
    await M.SecurityBlock.create({ blockType: 'ip', identifier: CAMPUS, ip: CAMPUS, active: false, failedCount: 999, blockedAt: new Date(), expiresAt: new Date(Date.now() + 3600e3), createdBy: 'system' });
    await recordFailedAttempt('last-one', 'phone-x', CAMPUS);
    assert.equal((await checkBlock('someone', 'other-phone', CAMPUS)).blocked, true);
    for (let i = 0; i < 5; i++) await recordFailedAttempt('one-account', `phone-${i}`, '198.51.100.5');
    assert.equal((await checkBlock('one-account', 'new-phone', '198.51.100.6')).blocked, true);
  });
});

describe('Settings during a database fault', () => {
  before(() => startMongo({ replicaSet: false }));
  after(() => stopMongo());

  it('keeps the last good settings, and reads new ones once the database is back', async (t) => {
    await M.Settings.deleteMany({});
    await M.Settings.collection.insertOne({ key: 'attendance', value: { markAttendance: false } });
    invalidateSettingsCache();
    assert.equal((await getSetting('attendance')).markAttendance, false);

    const down = () => { throw new Error('connection pool cleared'); };
    const one = t.mock.method(M.Settings, 'findOne', down);
    const all = t.mock.method(M.Settings, 'find', down);
    invalidateSettingsCache();
    for (let i = 0; i < 2; i++) {
      assert.equal((await getSetting('attendance')).markAttendance, false);
      assert.equal((await getSettings(['attendance'])).attendance.markAttendance, false);
    }
    one.mock.restore();
    all.mock.restore();

    await M.Settings.collection.updateOne({ key: 'attendance' }, { $set: { 'value.markAttendance': true } });
    invalidateSettingsCache('attendance');
    assert.equal((await getSetting('attendance')).markAttendance, true);
  });
});

describe('A fault in one request does not stop the server', () => {
  let app, sudo;
  before(async () => {
    await startMongo({ replicaSet: false });
    app = require('../_infra/app').getApp();
    sudo = await require('../_infra/auth').mintAuthSession('sudo');
  });
  after(() => stopMongo());

  it('the department list answers with an error', async (t) => {
    t.mock.method(M.Department, 'find', () => { throw new Error('connection pool cleared'); });
    const res = await require('supertest')(app).get('/api/departments').set(sudo.authHeader).timeout(5000);
    assert.equal(res.status, 500);
  });

  it('the deploy retry check answers with an error', async (t) => {
    const ttAccess = require('../../services/ttAccess');
    t.mock.method(ttAccess, 'resolveCallerContext', async () => { throw new Error('connection pool cleared'); });
    const res = await require('supertest')(app).post('/api/timetable/deploys/RUN-1/retry').set(sudo.authHeader).send({ stage: 2 }).timeout(5000);
    assert.equal(res.status, 500, JSON.stringify(res.body));
  });

  it('the health check stays well through a short database fault', async () => {
    const request = require('supertest');
    assert.equal((await request(app).get('/livez')).status, 200);
    await require('mongoose').disconnect();
    assert.equal((await request(app).get('/livez')).status, 200);
    assert.equal((await request(app).get('/readyz')).status, 503);
  });
});
