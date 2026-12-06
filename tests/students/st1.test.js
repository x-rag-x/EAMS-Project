/**
 * tests/students/st1.test.js
 * Students ST1: the read API (summary, list filters, overview) and the write API (reset password,
 * restrict, bulk, create with a one-time password). No database.
 */
'use strict';

process.env.NODE_ENV = 'test';
process.env.DISABLE_RATE_LIMIT_IN_TEST = 'true';

const assert = require('assert');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const bcrypt = require('@node-rs/bcrypt');
const { suite } = require('../helpers/harness');
const { fakeModel } = require('../helpers/fakeModel');

const logUtil = require('../../utils/logAction');
const logs = [];
logUtil.logAction = async (...args) => { logs.push(args); };
const mailer = require('../../utils/mailer');
let mails = [];
mailer.sendGenericMail = async m => { mails.push(m); return { sent: true }; };

const M = require('../../models');
const countService = require('../../services/countService');
Object.defineProperty(countService, 'modifyCount', { value: async () => {} });

const t = suite('Students API (ST1)');
const oid = () => new mongoose.Types.ObjectId();
const CSE = oid(), ECE = oid(), CLS = oid(), A = oid(), B = oid(), C = oid(), E = oid();
const now = Date.now();
const days = n => new Date(now - n * 86400000);

let students, users, att, undo, sessionsEnded;
const student = (id, name, deptId, extra) => Object.assign({
  _id: id, trackId: 'STU-' + name, registerNo: 'REG-' + name, rollNo: '1', username: name.toLowerCase(), fullName: name, deptId,
  department: String(deptId) === String(CSE) ? 'Computer Science' : 'Electronics', classId: CLS, class: 'II CSE-B', batch: '2025-2029',
  email: name.toLowerCase() + '@college.edu', residency: 'dayscholar', admissionType: 'Regular', gender: 'Female',
  attendancePercentage: 100, password: 'old-hash', createdAt: days(100), trust: { score: 100 }
}, extra);

fakeModel(M.Department, [{ _id: CSE, name: 'Computer Science', code: 'CSE' }, { _id: ECE, name: 'Electronics', code: 'ECE' }]);
fakeModel(M.Class, [{ _id: CLS, name: 'II CSE-B', deptId: CSE, advisorTeacherName: 'Dr. Priya', hallNo: 'B-204' }]);
fakeModel(M.Subject, [{ _id: oid(), subjectTrackId: 'SUB-DS', code: 'CS301', name: 'Data Structures' }]);
fakeModel(M.ODRequest); fakeModel(M.LeaveRequest); fakeModel(M.HostelLeave); fakeModel(M.StudentDevice); fakeModel(M.TrustEvent);
fakeModel(M.Settings); fakeModel(M.LoginHistory); fakeModel(M.Hostel);
const classDocs = fakeModel(M.ClassAttendance);

function reset() {
  mails = []; logs.length = 0; sessionsEnded = [];
  students = fakeModel(M.Student, [
    student(A, 'Abi', CSE, { residency: 'hostel', createdAt: days(2), attendancePercentage: 90 }),
    student(B, 'Bala', CSE, { admissionType: 'Lateral Entry', attendancePercentage: 60 }),
    student(C, 'Chitra', CSE, { gender: 'Female' }),
    student(E, 'Esha', ECE, { attendancePercentage: 50 })
  ]);
  users = fakeModel(M.User, students.map(s => ({ trackId: s.trackId, username: s.username, role: 'student', status: s.fullName === 'Bala' ? 'restricted' : 'active' })));
  att = fakeModel(M.StudentAttendance, [
    { studentTrackId: 'STU-Abi', overallPercentage: 90, records: [{ subjectTrackId: 'SUB-DS', classesHeld: 20, classesAttended: 18 }] },
    { studentTrackId: 'STU-Bala', overallPercentage: 60, records: [{ subjectTrackId: 'SUB-DS', classesHeld: 10, classesAttended: 6 }] },
    { studentTrackId: 'STU-Esha', overallPercentage: 50, records: [{ subjectTrackId: 'SUB-DS', classesHeld: 10, classesAttended: 5 }] }
  ]);
  classDocs.length = 0;
  classDocs.add({ date: '2026-11-10', periods: [{ subjectTrackId: 'SUB-DS', periodNumbers: [1, 2], records: [{ studentTrackId: 'STU-Abi', status: 'P' }] }] });
  undo = fakeModel(M.UndoLog);
  M.Student.findByIdAndDelete = async id => { const i = students.findIndex(s => String(s._id) === String(id)); if (i >= 0) students.splice(i, 1); };
  M.User.deleteOne = async f => { const i = users.findIndex(u => u.username === f.username); if (i >= 0) users.splice(i, 1); };
  // The routes load a document and save() it.
  const asDoc = (rows, rec) => {
    if (!rec) return null;
    const doc = Object.assign({}, rec);
    doc.save = async () => { const copy = Object.assign({}, doc); delete copy.save; delete copy.toObject; Object.assign(rec, copy); };
    doc.toObject = () => { const copy = Object.assign({}, doc); delete copy.save; delete copy.toObject; return copy; };
    return doc;
  };
  const doc = (rows, finder) => arg => {
    const rec = finder(rows, arg);
    const value = asDoc(rows, rec);
    const q = { select: () => q, lean: async () => (rec ? Object.assign({}, rec) : null), populate: () => q, then: (r, j) => Promise.resolve(value).then(r, j) };
    return q;
  };
  M.Student.findById = doc(students, (rows, id) => rows.find(s => String(s._id) === String(id)));
  const byFields = (rows, f) => {
    const test = (row, cond) => Object.entries(cond).every(([k, v]) => (k === '$or' ? v.some(c => test(row, c)) : String(row[k]) === String(v)));
    return rows.find(r => test(r, f));
  };
  M.User.findOne = doc(users, byFields);
  M.LoginSession.updateMany = async f => { sessionsEnded.push(f.trackId); };
  M.LoginHistory.updateOne = async () => {};
  M.User.updateOne = async () => {};
}

let who = 'cse';
const GRANTS = {
  cse: { actions: ['view', 'create', 'edit', 'delete'] },
  viewer: { actions: ['view'] }
};
const app = express();
app.set('query parser', 'simple');
app.use(express.json());
app.use((req, res, next) => {
  const name = req.headers['x-who'] || who;
  req.user = { _id: String(oid()), trackId: 'TCH-1', role: 'teacher', name: 'Admin', isSudoAdmin: name === 'sudo' };
  const grant = GRANTS[name];
  req.access = grant ? { pages: { admin: Object.assign({ module: '*', allowedTabs: ['*'], scope: 'department', deptId: String(CSE), dept: 'Computer Science' }, grant) } } : { pages: {} };
  next();
});
app.use('/api/students', require('../../routes/students.routes'));
app.use((err, req, res, _next) => res.status(err.status || 500).json({ error: err.message }));

const get = (url, as = 'cse') => request(app).get('/api/students' + url).set('x-who', as);
const post = (url, body, as = 'cse') => request(app).post('/api/students' + url).set('x-who', as).send(body || {});
const names = res => res.body.students.map(s => s.name).sort();

t.test('ST1.1 the summary counts only what is in scope', async () => {
  reset();
  const data = (await get('/summary').expect(200)).body.data;
  assert.strictEqual(data.total, 3);
  assert.strictEqual(data.newThisWeek, 1);
  assert.strictEqual(data.hostellers, 1);
  assert.strictEqual(data.lateral, 1);
  assert.strictEqual(data.below75, 1, 'Esha is outside the department; Chitra has no attendance yet');
  assert.strictEqual(data.restricted, 1);
  assert.strictEqual(data.spark.length, 8);
  assert.strictEqual(data.spark[7], 3);
  assert.strictEqual((await get('/summary', 'sudo').expect(200)).body.data.total, 4);
  await get('/summary', 'plain').expect(403);
});

t.test('ST1.1 students with no attendance have no percentage, not 100', async () => {
  reset();
  const rows = (await get('/').expect(200)).body.students;
  const by = Object.fromEntries(rows.map(s => [s.name, s.attendancePercentage]));
  assert.deepStrictEqual(by, { Abi: 90, Bala: 60, Chitra: null });
});

t.test('ST1.1 the list filters by sign-in status and attendance band', async () => {
  reset();
  assert.deepStrictEqual(names(await get('/?status=restricted').expect(200)), ['Bala']);
  assert.deepStrictEqual(names(await get('/?status=active').expect(200)), ['Abi', 'Chitra']);
  assert.deepStrictEqual(names(await get('/?att=lt75').expect(200)), ['Bala']);
  assert.deepStrictEqual(names(await get('/?att=gte85').expect(200)), ['Abi']);
  assert.deepStrictEqual(names(await get('/?att=75to84').expect(200)), []);
  assert.deepStrictEqual(names(await get('/?att=lt75&status=active').expect(200)), []);
});

t.test('ST1.1 the overview is scoped, real, and never invents numbers', async () => {
  reset();
  const data = (await get(`/${A}/overview`).expect(200)).body.data;
  assert.strictEqual(data.profile.name, 'Abi');
  assert.strictEqual(data.profile.advisorName, 'Dr. Priya');
  assert.deepStrictEqual([data.attendance.percentage, data.attendance.held, data.attendance.present, data.attendance.absent], [90, 20, 18, 2]);
  assert.strictEqual(data.attendance.bySubject[0].name, 'Data Structures');
  assert.strictEqual(data.attendance.byMonth[0].held, 2);
  assert.ok(!JSON.stringify(data).includes('old-hash'));
  const empty = (await get(`/${C}/overview`).expect(200)).body.data;
  assert.strictEqual(empty.attendance.percentage, null);
  assert.deepStrictEqual([empty.attendance.bySubject, empty.attendance.byMonth, empty.activities, empty.leaves, empty.trust.devices], [[], [], [], [], []]);
  await get(`/${E}/overview`).expect(404);
});

t.test('ST1.1 the single-student route invents no attendance either', async () => {
  reset();
  const chained = value => { const q = { populate: () => q, select: () => q, maxTimeMS: () => q, lean: () => q, sort: () => q, limit: () => q, catch: () => q, then: (r, j) => Promise.resolve(value).then(r, j) }; return q; };
  const rec = Object.assign({}, students.find(s => s.fullName === 'Chitra'), { attendancePercentage: 100 });
  M.Student.findById = () => chained(rec);
  const finds = {};
  for (const name of ['ClassAttendance', 'Subject', 'ODRequest', 'LeaveRequest', 'HostelLeave', 'StudentDevice', 'TrustEvent']) {
    finds[name] = M[name].find;
    M[name].find = () => chained(name === 'Subject' ? [{ _id: oid(), name: 'Some Subject', code: 'X1' }] : []);
  }
  const body = (await get(`/${C}`, 'sudo').expect(200)).body;
  Object.assign(M.Student, { findById: M.Student.findById });
  for (const name of Object.keys(finds)) M[name].find = finds[name];
  assert.deepStrictEqual(body.monthlyAttendance, []);
  assert.deepStrictEqual(body.attendanceRegistry.subjects, []);
  assert.strictEqual(body.attendanceRegistry.overall, null);
  assert.strictEqual(body.attendancePercentage, null);
});

t.test('ST1.2 reset gives a one-time password once, ends sessions and never logs it', async () => {
  reset();
  const data = (await post(`/${A}/reset-password`, { email: true }).expect(200)).body.data;
  assert.ok(data.password.length >= 10);
  assert.ok(/[a-z]/.test(data.password) && /[A-Z]/.test(data.password) && /\d/.test(data.password));
  const rec = students.find(s => s.fullName === 'Abi');
  assert.ok(await bcrypt.compare(data.password, rec.password));
  assert.strictEqual(rec.mustChangePassword, true);
  assert.deepStrictEqual(sessionsEnded, ['STU-Abi']);
  assert.strictEqual(mails.length, 1);
  assert.strictEqual(mails[0].to, 'abi@college.edu');
  assert.ok(!JSON.stringify(logs).includes(data.password));
  const again = (await post(`/${A}/reset-password`, {}).expect(200)).body.data;
  assert.notStrictEqual(again.password, data.password);
  await post(`/${E}/reset-password`, {}).expect(404);
  await post(`/${A}/reset-password`, {}, 'viewer').expect(403);
});

t.test('ST1.2 the shown password can be emailed, only if it really is the current one', async () => {
  reset();
  const { password } = (await post(`/${A}/reset-password`, {}).expect(200)).body.data;
  mails = [];
  await post(`/${A}/email-password`, { password: 'Wrong-Guess-1' }).expect(400);
  assert.strictEqual(mails.length, 0);
  await post(`/${A}/email-password`, { password }).expect(200);
  assert.strictEqual(mails[0].to, 'abi@college.edu');
});

t.test('ST1.2 bulk restrict and allow skip what is out of scope', async () => {
  reset();
  const res = await post('/bulk', { ids: [String(A), String(C), String(E)], op: 'restrict' }).expect(200);
  assert.deepStrictEqual(res.body.data, { changed: 2, skipped: 1 });
  assert.strictEqual(users.find(u => u.username === 'abi').status, 'restricted');
  assert.strictEqual(users.find(u => u.username === 'esha').status, 'active');
  assert.strictEqual((await post('/bulk', { ids: [String(A)], op: 'allow' }).expect(200)).body.data.changed, 1);
  await post('/bulk', { ids: [String(A)], op: 'restrict' }, 'viewer').expect(403);
  await post('/bulk', { ids: [String(A)], op: 'move' }).expect(400);
});

t.test('ST1.2 bulk delete is Sudo Admin only, needs the count typed, at most 50', async () => {
  reset();
  await post('/bulk', { ids: [String(A)], op: 'delete', confirm: '1' }).expect(403);
  await post('/bulk', { ids: [String(A), String(B)], op: 'delete', confirm: '1' }, 'sudo').expect(400);
  await post('/bulk', { ids: Array(51).fill(String(A)), op: 'delete', confirm: '51' }, 'sudo').expect(400);
  assert.strictEqual(students.length, 4);
  const res = await post('/bulk', { ids: [String(A), String(B)], op: 'delete', confirm: '2' }, 'sudo').expect(200);
  assert.deepStrictEqual(res.body.data, { changed: 2, skipped: 0 });
  assert.strictEqual(students.length, 2);
  assert.strictEqual(undo.length, 2);
  assert.ok(!JSON.stringify(undo).includes('old-hash'), 'the recycle bin keeps no password');
});

t.test('ST1.2 there is no move route', async () => {
  reset();
  await post('/move', { ids: [String(A)], classId: String(CLS) }, 'sudo').expect(404);
});

t.test('ST1.2 editing cannot change password, username or track id', async () => {
  reset();
  await request(app).put(`/api/students/${A}`).send({ password: 'Brand-New-1!', username: 'hacker', trackId: 'STU-X', rollNo: '9' }).expect(200);
  const rec = students.find(s => String(s._id) === String(A));
  assert.deepStrictEqual([rec.password, rec.username, rec.trackId, rec.rollNo], ['old-hash', 'abi', 'STU-Abi', '9']);
});

t.run().then(() => process.exit(process.exitCode || 0));
