'use strict';

/** v3.11 plan 7: pictures leave the settings answer (it was 256 KB) and get their own address, kept by the phone. */
require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const bcrypt = require('@node-rs/bcrypt');
const { startMongo, stopMongo } = require('../_infra/mongo');
const { getApp } = require('../_infra/app');
const { mintAuthSession } = require('../_infra/auth');
const { invalidateSettingsCache } = require('../../utils/settingsCache');
const M = require('../../models');

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const set = async inst => { await M.Settings.updateOne({ key: 'institution' }, { $set: { value: inst } }, { upsert: true }); invalidateSettingsCache('institution'); };

describe('v3.11 logo addresses and short headers', () => {
  let app;
  before(async () => { await startMongo({ replicaSet: true }); app = getApp(); });
  after(() => stopMongo({ drop: true }));

  it('gives an address instead of the picture, and serves the picture there for good', async () => {
    await set({ name: 'Test College', collegeHeaderLogo: `data:image/png;base64,${PNG}` });
    const pub = await request(app).get('/api/settings/public');
    assert.equal(pub.status, 200);
    assert.equal(/data:image/.test(JSON.stringify(pub.body)), false, 'no picture inside the answer');
    const link = JSON.stringify(pub.body).match(/\/api\/settings\/logo\/header\?v=[\w-]+/);
    assert.ok(link, 'the address is there');
    const pic = await request(app).get(link[0]);
    assert.equal(pic.status, 200);
    assert.equal(pic.headers['content-type'].split(';')[0], 'image/png');
    assert.match(pic.headers['cache-control'], /immutable/);
    assert.equal(Buffer.from(pic.body).equals(Buffer.from(PNG, 'base64')), true);
    assert.match(pic.headers['content-security-policy'], /sandbox/);
  });

  it('answers 404 for a missing logo, an unknown name and a value that is no picture', async () => {
    await set({ name: 'Test College', logoUrl: 'data:text/html;base64,PHNjcmlwdD4=' });
    for (const n of ['header', 'logo', 'logo2']) assert.equal((await request(app).get(`/api/settings/logo/${n}`)).status, 404, n);
    assert.ok([400, 404].includes((await request(app).get('/api/settings/logo/secrets')).status));
  });

  it('gives data answers a short rule, and pages the full one', async () => {
    const data = await request(app).get('/api/settings/public'), page = await request(app).get('/signin');
    assert.equal(data.headers['content-security-policy'], "default-src 'none'; frame-ancestors 'none'");
    assert.match(page.headers['content-security-policy'], /script-src/);
  });

  it('gives a student their number at sign-in, so the phone finds its own signing key', async () => {
    const s = await mintAuthSession('student', { fullName: 'Priya Devi', username: 'priya.logo', passwordHash: await bcrypt.hash('Right@12345', 4), extra: { mustChangePassword: false } });
    const r = await request(app).post('/api/auth/login').send({ identifier: s.user.username, password: 'Right@12345', device: { installId: 'logo-test-phone', deviceName: 'Chrome on Android' }, location: { latitude: 11.04, longitude: 77.07, accuracy: 20, source: 'gps' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.user.trackId, s.trackId);
  });
});
