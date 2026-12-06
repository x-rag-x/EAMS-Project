/**
 * tests/notify/n0.test.js
 * Notifications hotfix (dev/plan/ongoing/muster-features/01-notifications/PLAN.md, cards N0.1-N0.5).
 * No database: the Notification and Grievance models are replaced by in-memory stands-ins,
 * and filters are evaluated with sift (the matcher mongoose itself ships).
 */
'use strict';

process.env.NODE_ENV = 'test';

const assert = require('assert');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const sift = require('sift').default || require('sift');
const M = require('../../models');
const { suite } = require('../helpers/harness');

const t = suite('Notifications hotfix (N0)');
const oid = () => new mongoose.Types.ObjectId();

const ids = {
  teacher: oid(), other: oid(), sudo: oid(), grvAdmin: oid(), noTabAdmin: oid(),
  studentA: oid(), studentB: oid(), grievance: oid()
};

function notice(extra) {
  return Object.assign({
    _id: oid(), type: 'info', from: 'Someone', fromRole: 'Teacher', toUserId: null, toTeacherId: null,
    toTeacherTrackId: '', toStudentId: null, toStudentTrackId: '', grievanceId: null, leaveRequestId: null,
    timetableVersionId: null, message: 'x', status: 'Delivered', read: false, time: new Date()
  }, extra);
}

let records = [];
let grievanceWrites = 0;
const DOCS = () => ({
  grievance: notice({ type: 'request', grievanceId: ids.grievance, message: '[Grievance] Hall fan', status: 'Pending' }),
  broadcast: notice({ message: 'Unaddressed announcement' }),
  access: notice({ type: 'request', message: 'New Sub-Admin Access Request [R1]: A requested access' }),
  mine: notice({ toTeacherId: ids.teacher, toTeacherTrackId: 'T-1', message: 'Yours' }),
  others: notice({ toTeacherId: ids.other, toTeacherTrackId: 'T-2', message: 'Theirs' }),
  sudoOwn: notice({ toTeacherId: ids.sudo, message: 'Sudo own' }),
  byRegNo: notice({ toStudentTrackId: 'REG-A', message: 'For register number' }),
  forB: notice({ toStudentId: ids.studentB, toStudentTrackId: 'STU-B', message: 'For B' })
});
let docs = {};

function query(list) {
  const q = { sort: () => q, limit: () => q, lean: async () => list, then: (r, j) => Promise.resolve(list).then(r, j) };
  return q;
}
function hydrate(rec) {
  if (!rec) return null;
  const doc = Object.assign({}, rec);
  doc.save = async () => { Object.assign(rec, doc); return doc; };
  doc.toJSON = () => { const o = Object.assign({}, doc); delete o.save; delete o.toJSON; return o; };
  return doc;
}

M.Notification.find = (f = {}) => query(records.filter(sift(f)));
M.Notification.findOne = (f = {}) => Promise.resolve(hydrate(records.find(sift(f))));
M.Notification.findById = async (id) => hydrate(records.find(r => String(r._id) === String(id)));
M.Notification.countDocuments = async (f = {}) => records.filter(sift(f)).length;
M.Grievance.findByIdAndUpdate = async () => { grievanceWrites++; };

function reset() {
  docs = DOCS();
  records = Object.values(docs);
  grievanceWrites = 0;
}

const adminAccess = (allowedTabs) => ({
  pages: { admin: { module: '*', actions: ['view', 'edit'], allowedTabs } }
});

const USERS = {
  teacher: { user: { _id: String(ids.teacher), role: 'teacher', trackId: 'T-1', name: 'Plain' } },
  sudo: { user: { _id: String(ids.sudo), role: 'teacher', isSudoAdmin: true, name: 'Sudo' } },
  grvAdmin: { user: { _id: String(ids.grvAdmin), role: 'teacher', name: 'GrvAdmin' }, access: adminAccess(['dash', 'grievance']) },
  noTabAdmin: { user: { _id: String(ids.noTabAdmin), role: 'teacher', name: 'NoTab' }, access: adminAccess(['dash', 'students']) },
  studentA: { user: { _id: String(ids.studentA), role: 'student', trackId: 'STU-A', username: 'REG-A', registerNo: 'REG-A', name: 'A' } },
  studentB: { user: { _id: String(ids.studentB), role: 'student', trackId: 'STU-B', username: 'REG-A', registerNo: 'REG-B', name: 'B' } }
};

const app = express();
app.use(express.json());
app.use((req, res, next) => {
  const who = USERS[req.headers['x-who']];
  req.user = who.user;
  req.access = who.access || {};
  next();
});
app.use('/api/notifications', require('../../routes/notifications.routes'));

async function seen(who) {
  const res = await request(app).get('/api/notifications').set('x-who', who).expect(200);
  return res.body.map(n => n.message).sort();
}

t.test('N0.1 a plain teacher sees only notices addressed to them', async () => {
  reset();
  assert.deepStrictEqual(await seen('teacher'), ['Yours']);
});

t.test('N0.1 an admin with the grievance tab sees grievance notices and nothing else unaddressed', async () => {
  reset();
  assert.deepStrictEqual(await seen('grvAdmin'), ['[Grievance] Hall fan']);
});

t.test('N0.1 an admin without the tab sees no unaddressed notice', async () => {
  reset();
  assert.deepStrictEqual(await seen('noTabAdmin'), []);
});

t.test('N0.1 a sudo admin sees the sudo set and their own addressed notices', async () => {
  reset();
  assert.deepStrictEqual(await seen('sudo'), [
    'New Sub-Admin Access Request [R1]: A requested access', 'Sudo own', 'Unaddressed announcement', '[Grievance] Hall fan'
  ].sort());
});

t.test('N0.2 a teacher cannot update another teacher\'s notice (404)', async () => {
  reset();
  await request(app).put(`/api/notifications/${docs.others._id}`).set('x-who', 'teacher').send({ read: true }).expect(404);
  assert.strictEqual(docs.others.read, false);
});

t.test('N0.2 a plain teacher cannot touch an unaddressed grievance notice (404)', async () => {
  reset();
  await request(app).put(`/api/notifications/${docs.grievance._id}`).set('x-who', 'teacher').send({ read: true }).expect(404);
});

t.test('N0.2 status Solved is refused and never touches the grievance', async () => {
  reset();
  await request(app).put(`/api/notifications/${docs.grievance._id}`).set('x-who', 'grvAdmin').send({ status: 'Solved' }).expect(400);
  assert.strictEqual(grievanceWrites, 0);
});

t.test('N0.2 the recipient can mark their own notice read', async () => {
  reset();
  await request(app).put(`/api/notifications/${docs.mine._id}`).set('x-who', 'teacher').send({ read: true, status: 'Read' }).expect(200);
  assert.strictEqual(docs.mine.read, true);
  assert.strictEqual(docs.mine.status, 'Read');
});

t.test('N0.3 POST /api/notifications is gone', async () => {
  await request(app).post('/api/notifications').set('x-who', 'sudo').send({ message: 'hi' }).expect(404);
});

t.test('N0.3 DELETE /api/notifications/all is gone', async () => {
  await request(app).delete('/api/notifications/all').set('x-who', 'sudo').expect(404);
});

t.test('N0.4 a register number in the track-ID field does not reach a student whose username matches', async () => {
  reset();
  assert.deepStrictEqual(await seen('studentB'), ['For B']);
  assert.deepStrictEqual(await seen('studentA'), []);
});

const LOST_TYPES = [
  'leave-status', 'leave-returned', 'substitution-request', 'substitution-accepted', 'substitution-rejected',
  'substitution-confirmed', 'substitution-assigned', 'substitution_cancelled', 'rep-share',
  'timetable-share-info', 'timetable-share-done', 'timetable-access-request'
];
LOST_TYPES.forEach(type => {
  t.test(`N0.5 type ${type} passes schema validation`, () => {
    const err = new M.Notification({ type, from: 'x', message: 'y' }).validateSync();
    assert.strictEqual(err, undefined, err && err.message);
  });
});

t.test('N0.5 a grievance reply notice reaches the filer, saves, and carries no complaint text', async () => {
  const { grievanceReplyNotice } = require('../../utils/notificationScope');
  const data = grievanceReplyNotice(
    { _id: ids.grievance, teacherId: ids.teacher, subject: 'Hall fan', detail: 'SECRET-DETAIL', status: 'Resolved', resolutionNote: 'n'.repeat(2000) },
    'Admin One'
  );
  assert.strictEqual(String(data.toTeacherId), String(ids.teacher));
  assert.ok(!data.message.includes('SECRET-DETAIL'));
  const err = new M.Notification(data).validateSync();
  assert.strictEqual(err, undefined, err && err.message);
});

t.test('N0.5 no notice write is swallowed silently', () => {
  const fs = require('fs');
  const path = require('path');
  const espree = require('espree');
  const root = path.join(__dirname, '..', '..');
  const bad = [];
  const isWrite = n => n && n.type === 'CallExpression' && /^sendNotices?$/.test(n.callee.name || '');
  const isEmpty = fn => fn && fn.body && fn.body.type === 'BlockStatement' && fn.body.body.length === 0;
  const visit = (node, file) => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && node.callee.property.name === 'catch'
      && isWrite(node.callee.object) && isEmpty(node.arguments[0])) {
      bad.push(path.relative(root, file) + ':' + node.loc.start.line);
    }
    Object.values(node).forEach(v => (Array.isArray(v) ? v : [v]).forEach(c => c && typeof c.type === 'string' && visit(c, file)));
  };
  const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).forEach(e => {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) return walk(file);
    if (!file.endsWith('.js')) return undefined;
    const src = fs.readFileSync(file, 'utf8');
    if (/sendNotices?\(/.test(src)) visit(espree.parse(src, { ecmaVersion: 2022, loc: true }), file);
    return undefined;
  });
  ['routes', 'services', 'jobs', 'utils'].forEach(d => walk(path.join(root, d)));
  assert.deepStrictEqual(bad, []);
});

t.run().then(() => process.exit(process.exitCode || 0));
