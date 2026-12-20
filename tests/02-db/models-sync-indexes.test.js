'use strict';

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { startMongo, stopMongo, clearDatabase } = require('../_infra/mongo');
const M = require('../../models');

describe('Ring 2 · Real MongoDB Replica Set — All 65 Models, Unique/Partial/TTL Indexes & Schema Guards', () => {
  before(async () => {
    await startMongo({ replicaSet: true });
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('syncIndexes() succeeds cleanly on every registered Mongoose model', async () => {
    const modelNames = mongoose.modelNames();
    assert.ok(modelNames.length >= 40, `Expected >=40 registered Mongoose models, got ${modelNames.length}`);
    for (const name of modelNames) {
      await mongoose.model(name).syncIndexes();
    }
  });

  it('enforces real E11000 unique indexes on Teacher.username, Department.code, and LoginSession.sessionId', async () => {
    await clearDatabase();
    await M.Teacher.syncIndexes();
    await M.Department.syncIndexes();
    await M.LoginSession.syncIndexes();

    await M.Teacher.create({
      fullName: 'Dr. First',
      trackId: 'TR-TCH-UNIQ-1',
      username: 'unique_prof_1',
      password: '$2b$04$abcdefghijklmnopqrstuvABCDEFGHIJKLMNOPQRSTUVWXYZ01234',
    });
    await assert.rejects(
      () => M.Teacher.create({
        fullName: 'Dr. Duplicate',
        trackId: 'TR-TCH-UNIQ-2',
        username: 'unique_prof_1',
        password: '$2b$04$abcdefghijklmnopqrstuvABCDEFGHIJKLMNOPQRSTUVWXYZ01234',
      }),
      (err) => err && (err.code === 11000 || /E11000/.test(err.message)),
      'Duplicate Teacher.username must fail with E11000'
    );

    await M.Department.create({ name: 'Computer Science', code: 'CSE', trackId: 'TR-DEPT-U1' });
    await assert.rejects(
      () => M.Department.create({ name: 'Duplicate CSE', code: 'CSE', trackId: 'TR-DEPT-U2' }),
      (err) => err && (err.code === 11000 || /E11000/.test(err.message)),
      'Duplicate Department.code must fail with E11000'
    );

    const exp = new Date(Date.now() + 3600 * 1000);
    await M.LoginSession.create({ trackId: 'TR-S1', username: 'u1', sessionId: 'dup-sess-1', role: 'teacher', expiresAt: exp });
    await assert.rejects(
      () => M.LoginSession.create({ trackId: 'TR-S2', username: 'u2', sessionId: 'dup-sess-1', role: 'teacher', expiresAt: exp }),
      (err) => err && (err.code === 11000 || /E11000/.test(err.message)),
      'Duplicate LoginSession.sessionId must fail with E11000'
    );
  });

  it('enforces real AutoGenRun partial unique indexes (activeKey & runnerSlot) on active runs only', async () => {
    if (!M.AutoGenRun) return;
    await clearDatabase();
    await M.AutoGenRun.syncIndexes();
    const ws1 = new mongoose.Types.ObjectId();
    const ws2 = new mongoose.Types.ObjectId();

    await M.AutoGenRun.create({
      trackId: 'TR-AG-IDX-1',
      workspaceId: ws1,
      batch: 'IDX-TEST',
      status: 'running',
      activeKey: String(ws1),
      runnerSlot: 0,
      startedBy: 'Tester',
    });

    await assert.rejects(
      () => M.AutoGenRun.create({
        trackId: 'TR-AG-IDX-2',
        workspaceId: ws1,
        batch: 'IDX-TEST',
        status: 'queued',
        activeKey: String(ws1),
        runnerSlot: null,
        startedBy: 'Tester',
      }),
      (err) => err && (err.code === 11000 || /E11000/.test(err.message)),
      'Duplicate activeKey on active AutoGenRun must fail E11000'
    );

    await assert.rejects(
      () => M.AutoGenRun.create({
        trackId: 'TR-AG-IDX-3',
        workspaceId: ws2,
        batch: 'IDX-TEST',
        status: 'running',
        activeKey: String(ws2),
        runnerSlot: 0,
        startedBy: 'Tester',
      }),
      (err) => err && (err.code === 11000 || /E11000/.test(err.message)),
      'Duplicate runnerSlot=0 on active AutoGenRun must fail E11000'
    );

    // Completed runs must NOT collide on activeKey/runnerSlot (partial unique filter)
    const done = await M.AutoGenRun.create({
      trackId: 'TR-AG-IDX-DONE',
      workspaceId: ws1,
      batch: 'IDX-TEST',
      status: 'completed',
      activeKey: null,
      runnerSlot: null,
      startedBy: 'Tester',
    });
    assert.ok(done._id);
  });

  it('rejects invalid enum values at schema level (e.g. Hostel.status) and confirms LoginSession TTL index', async () => {
    const bad = new M.Hostel({ code: 'HX', name: 'Bad Hostel', gender: 'boys', status: 'invalid-status' }).validateSync();
    assert.ok(bad && bad.errors && bad.errors.status, 'Hostel.status enum must reject unknown status');

    await M.LoginSession.syncIndexes();
    const indexes = await M.LoginSession.collection.indexes();
    const ttlIdx = indexes.find((idx) => idx.key && idx.key.expiresAt === 1 && idx.expireAfterSeconds === 0);
    assert.ok(ttlIdx, 'LoginSession must have a real MongoDB TTL index on expiresAt (expireAfterSeconds: 0)');
  });
});
