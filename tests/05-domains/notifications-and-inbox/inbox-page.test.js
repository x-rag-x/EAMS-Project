'use strict';

/** What the Notifications page relies on: reasons, moving a group together, and the bell's address. */
require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const request = require('supertest');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { homeFor } = require('../../../services/notify/actions');

describe('Ring 5 · Notifications · what the page relies on', () => {
  let M, app;
  before(async () => { await startMongo({ replicaSet: true }); M = require('../../../models'); app = getApp(); });
  after(() => stopMongo({ drop: true }));
  beforeEach(() => clearDatabase());

  const add = async (who, { type = 'tt.deployed', actions = [], subject = {} } = {}) => {
    const eventId = new mongoose.Types.ObjectId();
    await M.NotificationEvent.collection.insertOne({ _id: eventId, type, category: type.split('.')[0], title: 'T', body: 'B', actions, subject, actor: { name: 'Muster', roleKey: 'sys' }, priority: 'Normal', createdAt: new Date() });
    const { insertedId } = await M.Inbox.collection.insertOne({
      eventId, recipientId: who.user._id, recipientModel: 'Teacher', category: 'tt', title: 'T', body: 'B', state: 'unread',
      needsAction: actions.length > 0, actionDone: { action: '', at: null, result: '' }, reason: { code: 'chosen', params: {} }, createdAt: new Date()
    });
    return String(insertedId);
  };

  it('a decline without a reason is refused and the request stays open', async () => {
    const who = await mintAuthSession('teacher');
    const id = await add(who, { type: 'leave.requested', actions: ['approve', 'decline'], subject: { kind: 'studentLeave', id: String(new mongoose.Types.ObjectId()) } });
    for (const body of [{ action: 'decline' }, { action: 'decline', note: '   ' }]) {
      const res = await request(app).post(`/api/inbox/${id}/act`).set(who.authHeader).send(body);
      assert.equal(res.status, 400);
      assert.equal(res.body.error, 'Write a short reason first');
    }
    const row = await M.Inbox.findById(id).lean();
    assert.equal(row.needsAction, true);
    assert.equal(row.actionDone.at, null);
  });

  it('moves several notices together, only my own', async () => {
    const [me, other] = [await mintAuthSession('teacher'), await mintAuthSession('teacher')];
    const [a, b, theirs] = [await add(me), await add(me), await add(other)];
    const res = await request(app).post('/api/inbox/move').set(me.authHeader).send({ ids: [a, b, theirs], to: 'archive' });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.changed, 2);
    assert.equal((await M.Inbox.findById(theirs).lean()).state, 'unread');
    await request(app).post('/api/inbox/move').set(me.authHeader).send({ ids: [a, b], to: 'restore' });
    assert.equal((await M.Inbox.findById(a).lean()).state, 'read');
    assert.equal((await request(app).post('/api/inbox/move').set(me.authHeader).send({ ids: [], to: 'archive' })).status, 400);
  });

  it('the bell leads to the person’s own portal', async () => {
    const who = await mintAuthSession('teacher');
    const res = await request(app).get('/api/inbox/summary').set(who.authHeader);
    assert.equal(res.body.data.home, '/teacher/notifications');
    assert.equal(homeFor({ kind: 'student' }), '/student/notifications');
    assert.equal(homeFor({ kind: 'staff', flags: { isHod: true }, pages: { admin: {} } }), '/hod/notifications');
    assert.equal(homeFor({ kind: 'staff', flags: { isSudo: true }, pages: { admin: {}, control: {} } }), '/admin/notifications');
    assert.equal(homeFor({ kind: 'staff', flags: {}, pages: { teacher: {}, bulk: {} } }), '/teacher/notifications');
  });
});
