/**
 * tests/students/st0-scope.test.js
 * Students hotfix, card ST0.2: the edit is scoped on the server, status is not an ordinary edit,
 * and restrict / allow have their own scoped routes. No database: model calls are stubbed.
 */
'use strict';

process.env.NODE_ENV = 'test';

const assert = require('assert');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { suite } = require('../helpers/harness');

const logUtil = require('../../utils/logAction');
logUtil.logAction = async () => {};
const M = require('../../models');

const t = suite('Students hotfix: scope (ST0.2)');
const oid = () => new mongoose.Types.ObjectId();
const CSE = oid(), ECE = oid(), CLS_CSE = oid(), CLS_ECE = oid(), CSE_STU = oid(), ECE_STU = oid();

let student, shadow, sessionsEnded, saved;
const chain = v => { const q = { select: () => q, lean: async () => v, then: (r, j) => Promise.resolve(v).then(r, j) }; return q; };

function reset() {
  saved = 0; sessionsEnded = 0;
  shadow = { username: 'abi', status: 'active', save: async () => {} };
  const base = { fullName: 'Abi', registerNo: 'R1', username: 'abi', trackId: 'STU-1', department: 'CSE' };
  const mk = (id, deptId) => {
    const doc = Object.assign({ _id: id, deptId }, base);
    doc.save = async () => { saved++; };
    doc.toObject = () => { const o = Object.assign({}, doc); delete o.save; delete o.toObject; return o; };
    return doc;
  };
  student = { [String(CSE_STU)]: mk(CSE_STU, CSE), [String(ECE_STU)]: mk(ECE_STU, ECE) };
}

M.Student.findById = id => chain(student[String(id)] || null);
M.User.findOne = () => chain(shadow);
M.LoginHistory.updateOne = async () => { sessionsEnded++; };
M.LoginSession.updateMany = async () => {};
M.Class.findOne = q => {
  const wanted = JSON.stringify(q);
  if (wanted.includes(String(CLS_CSE))) return chain({ _id: CLS_CSE, deptId: CSE });
  if (wanted.includes(String(CLS_ECE))) return chain({ _id: CLS_ECE, deptId: ECE });
  return chain(null);
};
M.Class.find = q => chain(q.name === 'II ECE-A' ? [{ _id: CLS_ECE, deptId: ECE }] : []);
M.Department.findOne = q => {
  const name = q.$or && q.$or[0].name;
  return chain(name === 'ECE' ? { _id: ECE } : name === 'CSE' ? { _id: CSE } : null);
};

const app = express();
app.use(express.json());
app.use((req, res, next) => {
  req.user = { _id: String(oid()), role: 'teacher', name: 'HOD' };
  req.access = { pages: { admin: { module: '*', allowedTabs: ['*'], actions: ['view', 'edit'], scope: 'department', deptId: String(CSE), dept: 'CSE' } } };
  next();
});
app.use('/api/students', require('../../routes/students.routes'));

const put = (id, body) => request(app).put(`/api/students/${id}`).send(body);

t.test('ST0.2 an HOD cannot move a student into another department (403)', async () => {
  for (const body of [{ deptId: String(ECE) }, { deptName: 'ECE' }, { deptId: String(CSE), deptName: 'ECE' },
    { classId: String(CLS_ECE) }, { className: 'II ECE-A' }, { deptId: null }]) {
    reset();
    const res = await put(CSE_STU, body);
    assert.strictEqual(res.status, 403, `${JSON.stringify(body)} -> ${res.status} ${JSON.stringify(res.body)}`);
    assert.strictEqual(saved, 0, JSON.stringify(body));
  }
});

t.test('ST0.2 an edit inside the department still saves', async () => {
  reset();
  const res = await put(CSE_STU, { deptId: String(CSE), deptName: 'CSE', classId: String(CLS_CSE), rollNo: '7' });
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  assert.strictEqual(saved, 1);
});

t.test('ST0.2 status and active in the PUT body are ignored', async () => {
  reset();
  await put(CSE_STU, { status: 'inactive', active: false }).expect(200);
  assert.strictEqual(shadow.status, 'active');
});

t.test('ST0.2 restrict sets the sign-in status and ends sessions; allow restores it', async () => {
  reset();
  await request(app).post(`/api/students/${CSE_STU}/restrict`).send({ reason: 'fees' }).expect(200);
  assert.strictEqual(shadow.status, 'restricted');
  assert.strictEqual(sessionsEnded, 1);
  await request(app).post(`/api/students/${CSE_STU}/allow`).send({}).expect(200);
  assert.strictEqual(shadow.status, 'active');
});

t.test('ST0.2 restricting a student outside the department answers 404', async () => {
  reset();
  await request(app).post(`/api/students/${ECE_STU}/restrict`).send({}).expect(404);
  assert.strictEqual(shadow.status, 'active');
});

t.run().then(() => process.exit(process.exitCode || 0));
