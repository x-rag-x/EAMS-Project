'use strict';

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { startMongo, stopMongo } = require('../_infra/mongo');
const { createFakeMailer } = require('../_infra/fakes/fakeMailer');
const M = require('../../models');

describe('Ring 7 · Chaos Fault Injection & Rollback Resilience', () => {
  before(async () => {
    await startMongo({ replicaSet: true });
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('fakeMailer outage surfaces explicit error without crashing process', async () => {
    const mailer = createFakeMailer({ failNext: true });
    await assert.rejects(
      () => mailer.sendMail({ to: 'test@muster.test', subject: 'Chaos', text: 'Test' }),
      /FAKE_SMTP_UNAVAILABLE/
    );
    mailer.setFail(false);
    const ok = await mailer.sendMail({ to: 'test@muster.test', subject: 'Recovered', text: 'OK' });
    assert.ok(ok.messageId);
  });

  it('mid-transaction simulated disk-full fault rolls back cleanly leaving zero partial writes', async () => {
    const session = await mongoose.startSession();
    try {
      session.startTransaction();
      await M.Department.create([{ name: 'Chaos Dept', code: 'CHAO', trackId: 'TR-DEPT-CHAOS' }], { session });
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    } catch (err) {
      assert.equal(err.code, 'ENOSPC');
      await session.abortTransaction();
    } finally {
      await session.endSession();
    }
    const leaked = await M.Department.findOne({ trackId: 'TR-DEPT-CHAOS' }).lean();
    assert.equal(leaked, null, 'Mid-operation ENOSPC fault must leave zero partial documents');
  });
});
