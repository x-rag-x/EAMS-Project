'use strict';

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { startMongo, stopMongo, clearDatabase } = require('../_infra/mongo');
const M = require('../../models');

describe('Ring 2 · Replica-Set Transactions & Concurrent Atomic Races', () => {
  before(async () => {
    await startMongo({ replicaSet: true });
    await M.Department.syncIndexes();
    await M.LoginSession.syncIndexes();
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('aborted multi-document replica-set transaction rolls back all writes cleanly', async () => {
    await clearDatabase();
    const session = await mongoose.startSession();
    try {
      session.startTransaction();
      await M.Department.create([{ name: 'Transient Dept', code: 'TRNS', trackId: 'TR-DEPT-TX1' }], { session });
      await session.abortTransaction();
    } finally {
      await session.endSession();
    }

    const found = await M.Department.findOne({ trackId: 'TR-DEPT-TX1' }).lean();
    assert.equal(found, null, 'Aborted transaction must leave zero persisted documents');
  });

  it('Promise.all concurrent duplicate inserts allow exactly 1 winner and reject N-1 with E11000', async () => {
    await clearDatabase();
    const sharedSessionId = 'race-sess-atomic-001';
    const expiresAt = new Date(Date.now() + 3600 * 1000);

    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, idx) =>
        M.LoginSession.create({
          trackId: `TR-RACE-${idx}`,
          username: `race_${idx}`,
          sessionId: sharedSessionId,
          role: 'teacher',
          expiresAt,
        })
      )
    );

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1, 'Exactly one concurrent writer must win the unique index race');
    assert.equal(rejected.length, 7, 'All other 7 concurrent writers must be rejected');
  });
});
