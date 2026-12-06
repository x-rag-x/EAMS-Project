/**
 * tests/notify/n2.test.js
 * Card N2: every old writer goes through the dual-write helper. No database.
 */
'use strict';

process.env.NODE_ENV = 'test';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { suite } = require('../helpers/harness');
const { fakeModel } = require('../helpers/fakeModel');

const logUtil = require('../../utils/logAction');
logUtil.logAction = async () => {};
const M = require('../../models');
const legacy = require('../../services/notify/legacy');
const audience = require('../../services/notify/audience');
const { TYPES } = require('../../services/notify/types');

const t = suite('Notification writers (N2)');
const oid = () => new mongoose.Types.ObjectId();
const CSE = oid(), ADM = oid(), SUDO = oid(), DIVYA = oid(), LEAVE = oid();

fakeModel(M.Department, [{ _id: CSE, name: 'CSE', code: 'CSE' }]);
fakeModel(M.Teacher, [
  { _id: DIVYA, trackId: 'T-D', specials: [], role: 'teacher' },
  { _id: ADM, trackId: 'T-A', role: 'teacher', specials: [{ option: 'isAdmin', value: true }], pageRights: [{ page: 'admin', enabled: true, accessRole: 'staff', scope: 'department', deptId: String(CSE), module: 'grievance', actions: ['view'] }] },
  { _id: SUDO, trackId: 'T-S', role: 'teacher', specials: [{ option: 'isAdmin', value: true }], pageRights: [{ page: '*', enabled: true, accessRole: 'sudoAdmin', scope: 'institution' }] }
]);
fakeModel(M.User);
fakeModel(M.NotificationPref);
const old = fakeModel(M.Notification);
const events = fakeModel(M.NotificationEvent);
const inbox = fakeModel(M.Inbox);
legacy.options.always = true;

const wipe = () => { old.length = 0; events.length = 0; inbox.length = 0; };
const recipients = () => inbox.map(r => String(r.recipientId)).sort();

t.test('N2 a writer keeps its old row and raises the new notice for the same person', async () => {
  wipe();
  await legacy.sendNotice('leave.requested', { type: 'leave-request', from: 'Abinaya', fromRole: 'Student', toTeacherTrackId: 'T-D', message: 'Abinaya requested leave', priority: 'Normal' },
    { reason: 'class_advisor', subject: { kind: 'leaveReview', id: LEAVE } });
  assert.strictEqual(old.length, 1);
  assert.deepStrictEqual(recipients(), [String(DIVYA)]);
  assert.strictEqual(inbox[0].reason.code, 'class_advisor');
  assert.strictEqual(inbox[0].needsAction, true);
  assert.strictEqual(inbox[0].body, 'Abinaya requested leave');
});

t.test('N2 a grievance reaches the department handler and Sudo, without the complaint text', async () => {
  wipe();
  await legacy.sendNotice('grv.filed', { type: 'request', from: 'Divya', message: '[Grievance] Hall fan — SECRET-DETAIL' },
    { to: [audience.grievanceHandlers('CSE'), audience.sudoAdmins()], detail: false, params: { label: 'Hall fan' } });
  assert.deepStrictEqual(recipients(), [String(ADM), String(SUDO)].sort());
  assert.ok(!JSON.stringify(events.map(e => [e.title, e.body])).includes('SECRET-DETAIL'));
});

t.test('N2 a failing recipient lookup never stops the old write', async () => {
  wipe();
  await legacy.sendNotice('no.such.type', { type: 'info', from: 'x', toTeacherId: DIVYA, message: 'm' });
  assert.strictEqual(old.length, 1);
  assert.strictEqual(inbox.length, 0);
});

t.test('N2 no writer is left outside the helper, and every type it names is registered', () => {
  const root = path.join(__dirname, '..', '..');
  const direct = [], unknown = [];
  let calls = 0;
  const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).forEach(e => {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) return walk(file);
    if (!file.endsWith('.js') || file.includes(path.join('services', 'notify'))) return undefined;
    const src = fs.readFileSync(file, 'utf8');
    if (/M\.Notification\.(create|insertMany)\(|new M\.Notification\(/.test(src)) direct.push(path.relative(root, file));
    for (const m of src.matchAll(/sendNotices?\('([^']+)'/g)) {
      calls++;
      if (!TYPES[m[1]]) unknown.push(m[1]);
    }
    return undefined;
  });
  ['routes', 'services', 'jobs', 'utils'].forEach(d => walk(path.join(root, d)));
  assert.deepStrictEqual(direct, []);
  assert.deepStrictEqual(unknown, []);
  assert.ok(calls >= 80, 'expected at least 80 writers, found ' + calls);
});

t.run().then(() => process.exit(process.exitCode || 0));
