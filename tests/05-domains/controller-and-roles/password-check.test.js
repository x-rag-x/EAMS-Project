'use strict';

// Restore, clean up and role changes ask for the person's own password. New features, item 4 (2026-12-24).

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const bcrypt = require('@node-rs/bcrypt');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const factories = require('../../_infra/factories');
const M = require('../../../models');

const PASSWORD = 'Right@12345';
const START = '2026-12-24T10:00:00+05:30';

describe('Password before dangerous actions', () => {
  let app, clock, hash, sudo, dept;
  const mint = (preset, opts = {}) => mintAuthSession(preset, { passwordHash: hash, extra: { mustChangePassword: false }, ...opts });
  const send = (who, method, url, body, id) => {
    const r = request(app)[method](url).set(who.authHeader);
    if (id) r.set('X-Confirm-Id', id);
    return r.send(body || {});
  };
  const confirm = (who, use, password = PASSWORD) => send(who, 'post', '/api/auth/confirm-password', { password, use });
  const confirmId = async (who, use) => {
    const res = await confirm(who, use);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.data.confirmId;
  };
  const asks = (res, use) => { assert.equal(res.status, 403, JSON.stringify(res.body)); assert.deepEqual([res.body.code, res.body.use], ['CONFIRM_PASSWORD', use]); };

  before(async () => {
    clock = freezeIST(START);
    await startMongo({ replicaSet: true });
    app = getApp();
    hash = await bcrypt.hash(PASSWORD, 4);
  });
  after(async () => { clock.restore(); await stopMongo({ drop: true }); });
  beforeEach(async () => {
    clock.setTime(START);
    await clearDatabase();
    dept = await factories.createDepartment({ code: 'CSE' });
    sudo = await mint('sudo');
  });

  const setHod = (who, teacher) => send(who, 'put', `/api/roles/departments/${dept._id}/hod`, { teacherId: String(teacher.user._id) });

  it('a role change waits for the password, then stays open for ten minutes', async () => {
    const t = await mint('teacher', { deptId: dept._id });
    asks(await setHod(sudo, t), 'roles');
    assert.equal((await M.Department.findById(dept._id).lean()).hodId || null, null, 'nothing changed');
    await confirmId(sudo, 'roles');
    const done = await setHod(sudo, t);
    assert.equal(done.status, 200, JSON.stringify(done.body));
    clock.setTime('2026-12-24T10:09:00+05:30');
    assert.notEqual((await send(sudo, 'delete', `/api/roles/departments/${dept._id}/hod`)).body.code, 'CONFIRM_PASSWORD');
    clock.setTime('2026-12-24T10:11:00+05:30');
    asks(await setHod(sudo, t), 'roles');
  });

  it('a confirmation belongs to one person and one sign-in', async () => {
    const t = await mint('teacher', { deptId: dept._id });
    await confirmId(sudo, 'roles');
    asks(await setHod(await mint('sudo'), t), 'roles');
    const id = await confirmId(sudo, 'once');
    asks(await send(await mint('sudo'), 'post', `/api/system/restore/${'a'.repeat(24)}/execute`, {}, id), 'once');
  });

  it('someone without the right is refused before any password is asked', async () => {
    const t = await mint('teacher', { deptId: dept._id });
    const res = await setHod(t, t);
    assert.equal(res.status, 403);
    assert.notEqual(res.body.code, 'CONFIRM_PASSWORD');
  });

  it('a restore needs a fresh confirmation each time', async () => {
    const run = id => send(sudo, 'post', `/api/system/restore/${'a'.repeat(24)}/execute`, {}, id);
    asks(await run(), 'once');
    asks(await run(await confirmId(sudo, 'roles')), 'once');
    const id = await confirmId(sudo, 'once');
    assert.notEqual((await run(id)).body.code, 'CONFIRM_PASSWORD', 'the restore itself answers now');
    asks(await run(id), 'once');
    asks(await send(sudo, 'post', '/api/system/restore/RST-ABCD1234/undo'), 'once');
    const old = await confirmId(sudo, 'once');
    clock.setTime('2026-12-24T10:06:00+05:30');
    asks(await run(old), 'once');
  });

  it('five wrong passwords stop further tries, even the right one, for fifteen minutes', async () => {
    const atOnce = await Promise.all(Array.from({ length: 8 }, () => confirm(sudo, 'once', 'Wrong@12345')));
    assert.ok(atOnce.filter(r => r.body.code === 'WRONG_PASSWORD').length <= 5, 'many at once do not get more tries');
    for (let i = 0; i < 5; i++) await confirm(sudo, 'once', 'Wrong@12345');
    assert.equal((await confirm(sudo, 'once')).status, 429);
    await M.StepUpCode.updateMany({}, { $set: { createdAt: new Date(Date.now() - 16 * 60 * 1000) } });
    assert.equal((await confirm(sudo, 'once')).status, 200);
    const logs = await M.Log.find({ action: 'Password Check Failed' }).lean();
    assert.ok(logs.length && logs.every(l => !JSON.stringify(l).includes('Wrong@12345')));
  });

  it('clean up takes the own password and nothing else', async () => {
    const clean = password => send(sudo, 'post', '/api/system/cleanup/execute', { action: 'logs', scope: 'all', typedPhrase: 'NOT IT', password });
    const shared = await send(sudo, 'post', '/api/system/delete-adder', { collections: ['subjects'], password: process.env.deleteDataPassword || 'shared-delete-password' });
    assert.equal(shared.body.code, 'WRONG_PASSWORD', 'the shared delete password no longer counts');
    assert.equal((await clean(PASSWORD)).status, 400, 'the password is right, so the phrase is checked next');
  });
});
