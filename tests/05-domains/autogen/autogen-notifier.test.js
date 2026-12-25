'use strict';

/** AutoGen "run finished" notice and email: one each, class names escaped, and a mailer that hangs never leaves the run open. */
require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { createNotifier } = require('../../../services/autogen/notifier');
const M = require('../../../models');

const oid = () => new M.Class()._id;

function setup(mailer) {
  const run = {
    _id: oid(), trackId: 'TR-AGR-0001', status: 'completed', startedByUserId: oid(), startedBy: 'Anu Raman', startedByEmail: 'anu@college.test',
    classResults: [{ className: 'II CSE <script>alert(1)</script>', options: [] }], notifications: { claimedAt: null, inApp: { status: 'pending' }, email: { status: 'pending' } }
  };
  const put = $set => Object.entries($set).forEach(([path, v]) => { const keys = path.split('.'), last = keys.pop(); keys.reduce((o, k) => (o[k] = o[k] || {}), run)[last] = v; });
  const RunModel = {
    findOneAndUpdate: async (q, u) => { if (run.notifications.claimedAt) return null; put(u.$set); return run; },
    updateOne: async (q, u) => { put(u.$set); return { modifiedCount: 1 }; }
  };
  const notices = [];
  const sendNotice = async (type, doc) => { notices.push(doc); return { _id: oid(), recipients: 1 }; };
  return { run, notices, notifier: createNotifier({ RunModel, sendNotice, TeacherModel: null, mailer, mailTimeoutMs: 60 }) };
}

describe('AutoGen notifier', () => {
  before(() => startMongo());
  after(() => stopMongo({ drop: true }));

  it('sends one notice and one email, with class names escaped', async () => {
    const mails = [];
    const { run, notices, notifier } = setup(async m => { mails.push(m); return { sent: true }; });
    assert.equal((await notifier.notifyRunFinished(run._id)).ok, true);
    assert.equal((await notifier.notifyRunFinished(run._id)).alreadyClaimed, true);
    assert.deepEqual([notices.length, mails.length], [1, 1]);
    assert.ok(!mails[0].html.includes('<script>alert(1)</script>'));
    assert.ok(mails[0].html.includes('&lt;script&gt;alert(1)'), 'the class is named, escaped');
    assert.deepEqual([run.notifications.inApp.status, run.notifications.email.status], ['sent', 'sent']);
  });

  it('records a failed email when the mailer hangs, throws or only simulates', async () => {
    for (const mailer of [() => new Promise(() => {}), async () => { throw new Error('down'); }, async () => ({ sent: true, simulated: true })]) {
      const { run, notifier } = setup(mailer);
      await notifier.notifyRunFinished(run._id);
      assert.deepEqual([run.status, run.notifications.inApp.status, run.notifications.email.status], ['completed', 'sent', 'failed']);
    }
  });
});
