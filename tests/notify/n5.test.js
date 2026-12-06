/**
 * tests/notify/n5.test.js
 * Cards N5.1 (who gets what, and what must fail) and N5.2 (cleanup). No database.
 */
'use strict';

process.env.NODE_ENV = 'test';

const assert = require('assert');
const mongoose = require('mongoose');
const sift = require('sift').default || require('sift');
const { suite } = require('../helpers/harness');
const { fakeModel } = require('../helpers/fakeModel');
const M = require('../../models');
const { purge } = require('../../services/notify/retention');

const t = suite('Notification cleanup (N5.2)');
const oid = () => new mongoose.Types.ObjectId();
const DAY = 86400000;
const NOW = new Date('2026-11-30T00:00:00Z');
const ago = d => new Date(NOW.getTime() - d * DAY);

const events = fakeModel(M.NotificationEvent);
const inbox = fakeModel(M.Inbox);
function remover(Model, rows) {
  Model.deleteMany = async filter => {
    const test = sift(JSON.parse(JSON.stringify(filter), (k, v) => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? new Date(v) : v)));
    const doomed = rows.filter(r => test(Object.assign({}, r, { _id: String(r._id), eventId: String(r.eventId) })));
    doomed.forEach(r => rows.splice(rows.indexOf(r), 1));
    return { deletedCount: doomed.length };
  };
}
remover(M.Inbox, inbox);
remover(M.NotificationEvent, events);

t.test('N5.2 each state is kept for its own window, and empty events go', async () => {
  const make = (label, extra) => {
    const ev = events.add({ _id: oid(), createdAt: ago(200), label });
    inbox.add(Object.assign({ eventId: ev._id, label, createdAt: ago(200) }, extra));
  };
  make('read-old', { state: 'read', readAt: ago(91) });
  make('read-new', { state: 'read', readAt: ago(89) });
  make('arch-old', { state: 'archived', archivedAt: ago(31) });
  make('arch-new', { state: 'archived', archivedAt: ago(29) });
  make('unread-old', { state: 'unread', createdAt: ago(181) });
  make('unread-new', { state: 'unread', createdAt: ago(179) });
  const counts = await purge(NOW);
  assert.deepStrictEqual(inbox.map(r => r.label).sort(), ['arch-new', 'read-new', 'unread-new']);
  assert.deepStrictEqual(events.map(e => e.label).sort(), ['arch-new', 'read-new', 'unread-new']);
  assert.deepStrictEqual(counts, { read: 1, archived: 1, unread: 1, events: 3 });
});

t.run().then(() => process.exit(process.exitCode || 0));
