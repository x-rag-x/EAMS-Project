/**
 * tests/notify/n3.test.js
 * Card N3.1: history migration. No database.
 */
'use strict';

process.env.NODE_ENV = 'test';

const assert = require('assert');
const mongoose = require('mongoose');
const { suite } = require('../helpers/harness');
const { fakeModel } = require('../helpers/fakeModel');
const M = require('../../models');
const { migrate, TYPE_MAP } = require('../../scripts/migrate-notifications');
const { TYPES } = require('../../services/notify/types');

const t = suite('Notification migration (N3)');
const oid = () => new mongoose.Types.ObjectId();
const TEACHER = oid(), STUDENT = oid();
const seq = n => new mongoose.Types.ObjectId(String(n).padStart(24, '0'));

fakeModel(M.Teacher, [{ _id: TEACHER, trackId: 'T-1' }]);
fakeModel(M.Student, [{ _id: STUDENT, trackId: 'S-1' }]);
fakeModel(M.User);
fakeModel(M.Notification, [
  { _id: seq(1), type: 'leave-approval', from: 'HOD', toTeacherTrackId: 'T-1', message: 'Approved', read: true, time: new Date('2026-11-01') },
  { _id: seq(2), type: 'attendance-alert', from: 'Admin', toStudentId: STUDENT, message: 'Low', read: false },
  { _id: seq(3), type: 'request', from: 'x', message: 'no recipient' },
  { _id: seq(4), type: 'info', from: 'x', toStudentTrackId: 'S-404', message: 'gone' }
]);
const events = fakeModel(M.NotificationEvent);
const inbox = fakeModel(M.Inbox);

// The fake find ignores sort/limit paging operators on ids, so compare ids as the script does.
t.test('N3.1 every mapped type is registered', () => {
  for (const type of Object.values(TYPE_MAP)) assert.ok(TYPES[type], type);
});

t.test('N3.1 a dry run counts and writes nothing', async () => {
  const counts = await migrate();
  assert.strictEqual(counts.migrated, 2);
  assert.strictEqual(counts.droppedNoRecipient, 1);
  assert.strictEqual(counts.droppedUnknownRecipient, 1);
  assert.strictEqual(events.length + inbox.length, 0);
});

t.test('N3.1 apply keeps recipient and read state, and a second run adds nothing', async () => {
  await migrate({ apply: true });
  assert.strictEqual(inbox.length, 2);
  const teacher = inbox.find(r => String(r.recipientId) === String(TEACHER));
  assert.strictEqual(teacher.recipientModel, 'Teacher');
  assert.strictEqual(teacher.state, 'read');
  assert.strictEqual(inbox.find(r => r.recipientModel === 'Student').state, 'unread');
  const again = await migrate({ apply: true });
  assert.strictEqual(again.migrated, 0);
  assert.strictEqual(again.alreadyDone, 2);
  assert.strictEqual(inbox.length, 2);
});

t.run().then(() => process.exit(process.exitCode || 0));
