/**
 * tests/grievances/g0.test.js
 * Grievances hotfix, card G0.1: students and boards get 403, staff see only what is in scope.
 * No database: models are stubbed and filters are evaluated with sift.
 */
'use strict';

process.env.NODE_ENV = 'test';

const assert = require('assert');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const sift = require('sift').default || require('sift');
const { suite } = require('../helpers/harness');
const { fakeModel } = require('../helpers/fakeModel');

const logUtil = require('../../utils/logAction');
logUtil.logAction = async () => {};
const M = require('../../models');

const t = suite('Grievances hotfix (G0.1)');
const oid = () => new mongoose.Types.ObjectId();
const CSE = oid(), ECE = oid(), DIVYA = oid(), MEENA = oid(), ADMIN = oid();

const rows = fakeModel(M.Grievance);
const messages = fakeModel(M.GrievanceMessage);
const make = (extra) => Object.assign({ _id: oid(), subject: 's', detail: 'd', status: 'Pending', teacherName: 'x', category: 'Other', createdAt: new Date() }, extra);
const CSE_G = make({ teacherId: String(DIVYA), teacherDept: 'CSE', subject: 'cse fan' });
const ECE_G = make({ teacherId: String(MEENA), teacherDept: 'Electronics', subject: 'ece lab' });

let sent;
function reset() {
  rows.length = 0;
  messages.length = 0;
  rows.add(Object.assign({}, CSE_G));
  rows.add(Object.assign({}, ECE_G));
  sent = [];
}

require('../../services/notify').notify = async (type, opts) => { sent.push({ type, to: (await Promise.all(opts.to)).flat().map(e => e.id) }); };
fakeModel(M.Notification);
fakeModel(M.Teacher, [{ _id: DIVYA, fullName: 'Divya' }, { _id: MEENA, fullName: 'Meena' }]);
fakeModel(M.User);
fakeModel(M.Settings);
fakeModel(M.Department, [{ _id: CSE, name: 'Computer Science', code: 'CSE' }]);

const grant = (tabs) => ({ pages: { admin: { module: '*', allowedTabs: tabs, actions: ['view', 'edit'], scope: 'department', deptId: String(CSE), dept: 'CSE' } } });
const USERS = {
  divya: { user: { _id: String(DIVYA), role: 'teacher' } },
  meena: { user: { _id: String(MEENA), role: 'teacher' } },
  student: { user: { _id: String(oid()), role: 'student' } },
  board: { user: { _id: String(oid()), role: 'board' } },
  cseAdmin: { user: { _id: String(ADMIN), role: 'teacher' }, access: grant(['grievance']) },
  noTab: { user: { _id: String(ADMIN), role: 'teacher' }, access: grant(['students']) },
  sudo: { user: { _id: String(oid()), role: 'teacher', isSudoAdmin: true } },
  principal: { user: { _id: String(oid()), role: 'teacher', isPrincipal: true } }
};

const app = express();
app.set('query parser', 'simple');
app.use(express.json());
app.use((req, res, next) => {
  const who = USERS[req.headers['x-who']];
  req.user = Object.assign({ name: 'T' }, who.user);
  req.access = who.access || {};
  next();
});
app.use('/api/grievances', require('../../routes/grievances.routes'));

async function list(who, qs = '') {
  const res = await request(app).get('/api/grievances' + qs).set('x-who', who).expect(200);
  return res.body.data.map(g => g.subject).sort();
}

t.test('G0.1 students and boards get 403 on every route', async () => {
  reset();
  for (const who of ['student', 'board']) {
    await request(app).get('/api/grievances').set('x-who', who).expect(403);
    await request(app).post('/api/grievances').set('x-who', who).send({ subject: 'abcde', detail: 'x' }).expect(403);
    await request(app).patch(`/api/grievances/${CSE_G._id}`).set('x-who', who).send({ priority: 'Low' }).expect(403);
  }
});

t.test('G0.1 a plain teacher sees only their own, whatever dept they ask for', async () => {
  reset();
  assert.deepStrictEqual(await list('divya'), ['cse fan']);
  assert.deepStrictEqual(await list('divya', '?dept=Electronics'), [], 'dept only narrows, it never widens');
  assert.deepStrictEqual(await list('noTab'), []);
});

t.test('G0.1 a department admin with the tab sees their department only', async () => {
  reset();
  assert.deepStrictEqual(await list('cseAdmin'), ['cse fan']);
  await request(app).get('/api/grievances?dept=Electronics').set('x-who', 'cseAdmin').expect(403);
  assert.deepStrictEqual(await list('cseAdmin', '?view=filed'), []);
});

t.test('G0.1 sudo and principal see all departments', async () => {
  reset();
  assert.deepStrictEqual(await list('sudo'), ['cse fan', 'ece lab']);
  assert.deepStrictEqual(await list('principal'), ['cse fan', 'ece lab']);
});

t.test('G0.1 a CSE admin cannot change an ECE ticket (404); a teacher without the tab cannot change any (403)', async () => {
  reset();
  await request(app).patch(`/api/grievances/${ECE_G._id}`).set('x-who', 'cseAdmin').send({ priority: 'Low' }).expect(404);
  await request(app).patch(`/api/grievances/${CSE_G._id}`).set('x-who', 'noTab').send({ priority: 'Low' }).expect(403);
  await request(app).patch(`/api/grievances/${CSE_G._id}`).set('x-who', 'divya').send({ priority: 'Low' }).expect(403);
  assert.ok(rows.every(r => r.status === 'Pending' && !r.priority));
});

t.test('G0.1 the admin can decline a ticket in scope, and the filer is told', async () => {
  reset();
  await request(app).post(`/api/grievances/${CSE_G._id}/decline`).set('x-who', 'cseAdmin').send({ reason: 'other', message: 'No' }).expect(200);
  assert.strictEqual(rows[0].status, 'declined');
  assert.deepStrictEqual(sent.find(n => n.type === 'grv.status').to, [String(DIVYA)]);
});

t.test('G0.1 regex characters in the search match literally', async () => {
  reset();
  const started = Date.now();
  assert.deepStrictEqual(await list('sudo', '?q=' + encodeURIComponent('(a+)+$')), []);
  assert.ok(Date.now() - started < 1000);
});

t.run().then(() => process.exit(process.exitCode || 0));
