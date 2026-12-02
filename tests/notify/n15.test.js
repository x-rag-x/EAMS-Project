/**
 * tests/notify/n15.test.js
 * Card N1.5: actions and links go through the owning module's own route. No database.
 */
'use strict';

process.env.NODE_ENV = 'test';

const assert = require('assert');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { suite } = require('../helpers/harness');
const { fakeModel } = require('../helpers/fakeModel');

const logUtil = require('../../utils/logAction');
logUtil.logAction = async () => {};
const M = require('../../models');

const t = suite('Notification actions (N1.5)');
const oid = () => new mongoose.Types.ObjectId();
const DIVYA = oid(), RAJESH = oid(), RECORD = oid();

const events = fakeModel(M.NotificationEvent);
const inbox = fakeModel(M.Inbox);
if (M.Settings) fakeModel(M.Settings);

// A stand-in for the owning module's routes: only the current advisor may act, and only once.
let advisor, status, calls;
const stub = express.Router();
stub.post('/:id/permit', (req, res) => {
  calls.push({ who: String(req.user._id), body: req.body });
  if (String(req.user._id) !== advisor) return res.status(403).json({ error: 'not yours' });
  if (status !== 'Pending') return res.status(400).json({ error: 'already ' + status });
  status = 'Approved';
  res.json({ ok: true });
});
stub.get('/:id', (req, res) => res.status(String(req.user._id) === advisor ? 200 : 403).json({}));
const routePath = require.resolve('../../routes/studentLeave.routes');
require.cache[routePath] = { id: routePath, filename: routePath, loaded: true, exports: stub };

let rowId;
function seed() {
  events.length = 0; inbox.length = 0; calls = []; status = 'Pending'; advisor = String(DIVYA);
  const ev = events.add({ type: 'leave.requested', category: 'leave', actions: ['approve', 'decline'], subject: { kind: 'studentLeave', id: String(RECORD) } });
  rowId = String(inbox.add({ eventId: ev._id, recipientId: DIVYA, recipientModel: 'Teacher', needsAction: true, state: 'unread', reason: { code: 'class_advisor' }, actionDone: { action: '', at: null, result: '' } })._id);
}

const app = express();
app.set('query parser', 'simple');
app.use(express.json());
app.use((req, res, next) => {
  req.user = { _id: String(req.headers['x-who'] === 'rajesh' ? RAJESH : DIVYA), role: 'teacher', name: 'x' };
  next();
});
app.use('/api/inbox', require('../../routes/inbox.routes'));
const act = (who, body) => request(app).post(`/api/inbox/${rowId}/act`).set('x-who', who).send(body);

t.test('N1.5 approve runs the module route as the caller and records the result', async () => {
  seed();
  const res = await act('divya', { action: 'approve', note: 'ok' }).expect(200);
  assert.strictEqual(res.body.data.result, 'done');
  assert.deepStrictEqual(calls, [{ who: String(DIVYA), body: { remarks: 'ok' } }]);
  assert.strictEqual(inbox[0].actionDone.result, 'done');
  assert.strictEqual(inbox[0].needsAction, false);
});

t.test('N1.5 acting twice answers 409 and reaches the module once', async () => {
  seed();
  await act('divya', { action: 'approve' }).expect(200);
  const res = await act('divya', { action: 'approve' }).expect(409);
  assert.strictEqual(res.body.code, 'ALREADY_DONE');
  assert.strictEqual(calls.length, 1);
});

t.test('N1.5 a record someone else already decided answers 409 STALE and changes nothing', async () => {
  seed();
  status = 'Rejected';
  const res = await act('divya', { action: 'approve' }).expect(409);
  assert.strictEqual(res.body.code, 'STALE');
  assert.strictEqual(status, 'Rejected');
});

t.test('N1.5 after the advisor changed the module refuses (403) and the row stays open', async () => {
  seed();
  advisor = String(RAJESH);
  await act('divya', { action: 'approve' }).expect(403);
  assert.strictEqual(inbox[0].actionDone.at, null);
  assert.strictEqual(status, 'Pending');
});

t.test('N1.5 another person\'s row is 404 and an action the type lacks is 400', async () => {
  seed();
  await act('rajesh', { action: 'approve' }).expect(404);
  await act('divya', { action: 'confirm' }).expect(400);
  assert.strictEqual(calls.length, 0);
});

t.test('N1.5 open returns an in-app path only while the record is reachable', async () => {
  seed();
  const ok = await request(app).get(`/api/inbox/${rowId}/open`).expect(200);
  assert.deepStrictEqual(ok.body.data, { path: '/teacher/approvals' });
  advisor = String(RAJESH);
  await request(app).get(`/api/inbox/${rowId}/open`).expect(404);
});

t.run().then(() => process.exit(process.exitCode || 0));
