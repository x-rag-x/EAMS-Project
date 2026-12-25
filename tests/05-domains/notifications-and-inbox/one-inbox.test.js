'use strict';

/** One inbox: sendNotice raises only the new notice, once-only keys hold, handled requests stop asking. */
require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { walkFiles } = require('../../_tool/discovery');

const ROOT = path.resolve(__dirname, '../../..');

describe('Ring 5 · Notifications · one inbox', () => {
  let M;
  let legacy;
  let notify;
  let person;

  before(async () => {
    await startMongo({ replicaSet: true });
    M = require('../../../models');
    legacy = require('../../../services/notify/legacy');
    notify = require('../../../services/notify');
    await Promise.all([M.NotificationEvent.init(), M.Inbox.init()]);
  });
  after(() => stopMongo({ drop: true }));
  beforeEach(async () => {
    await clearDatabase();
    person = await M.Teacher.collection.insertOne({ trackId: 'TR-TCH-1', fullName: 'Divya S', email: 'divya@example.test' });
  });

  const doc = extra => Object.assign({ type: 'timetable-deploy', from: 'Coordinator', fromRole: 'Coordinator', toTeacherId: person.insertedId, message: 'Your timetable is live.' }, extra);

  it('writes the new notice and no old row', async () => {
    const out = await legacy.sendNotice('tt.deployed', doc());
    assert.equal(out.recipients, 1);
    assert.ok(out._id);
    assert.equal(await M.Inbox.countDocuments(), 1);
    assert.equal(await M.Notification.countDocuments(), 0);
  });

  it('sends a once-only notice once, and respects a key the old inbox already used', async () => {
    await legacy.sendNotice('tt.deployed', doc({ dedupeKey: 'C1:teacher:1' }), { once: true });
    const second = await legacy.sendNotice('tt.deployed', doc({ dedupeKey: 'C1:teacher:1' }), { once: true });
    assert.equal(second.recipients, 0);
    assert.equal(await M.Inbox.countDocuments(), 1);
    assert.equal(await notify.alreadySent('C1:teacher:1'), true);

    await M.Notification.collection.insertOne({ dedupeKey: 'OLD:teacher:1', createdAt: new Date() });
    assert.equal(await notify.alreadySent('OLD:teacher:1'), true);
    assert.equal((await legacy.sendNotice('tt.deployed', doc({ dedupeKey: 'OLD:teacher:1' }), { once: true })).recipients, 0);
    assert.equal(await notify.alreadySent('NEW:teacher:1'), false);
  });

  it('keeps sending when a key is only a label', async () => {
    await legacy.sendNotice('tt.update', doc({ dedupeKey: 'C1_rejected' }));
    await legacy.sendNotice('tt.update', doc({ dedupeKey: 'C1_rejected' }));
    assert.equal(await M.Inbox.countDocuments(), 2);
  });

  it('never throws into the action that raised it, and says nobody was reached', async () => {
    const out = await legacy.sendNotice('no.such_type', doc());
    assert.deepEqual({ id: out._id, n: out.recipients }, { id: null, n: 0 });
    assert.equal((await legacy.sendNotices('no.such_type', [doc()])).recipients, 0);
  });

  it('settles only the kind that was decided', async () => {
    const leave = new mongoose.Types.ObjectId();
    const raise = kind => legacy.sendNotice('leave.requested', doc({ type: 'leave-request' }), { subject: { kind, id: leave } });
    await raise('facultyLeaveHod');
    await raise('facultyLeavePrincipal');
    const mine = { recipientId: person.insertedId, recipientModel: 'Teacher' };
    assert.equal((await notify.summary(mine)).needsYou, 2);
    assert.equal(await notify.settle({ kind: 'facultyLeaveHod', id: leave }), 1);
    assert.equal((await notify.summary(mine)).needsYou, 1);
    const rows = (await notify.list(mine, {})).data;
    const done = rows.find(r => r.actionDone);
    assert.equal(done.actionDone.result, 'settled');
    assert.deepEqual(done.actions, []);

    assert.equal(await notify.settle({ kind: 'facultyLeavePrincipal', id: leave, archive: true }), 1);
    assert.equal((await notify.list(mine, {})).data.length, 1);
  });

  it('every notice type used by a sender is registered', () => {
    const { TYPES } = require('../../../services/notify/types');
    const unknown = [];
    for (const dir of ['routes', 'services', 'jobs', 'utils', 'middleware']) {
      for (const file of walkFiles(path.join(ROOT, dir), (_, n) => n.endsWith('.js'))) {
        if (file.includes(`${path.sep}notify${path.sep}`)) continue;
        const text = fs.readFileSync(file, 'utf8');
        for (const m of text.matchAll(/\b(?:sendNotices?|notify|tell)\(\s*'([\w.]+)'/g)) {
          if (!TYPES[m[1]]) unknown.push(`${path.relative(ROOT, file)}: ${m[1]}`);
        }
      }
    }
    assert.deepEqual(unknown, []);
  });
});
