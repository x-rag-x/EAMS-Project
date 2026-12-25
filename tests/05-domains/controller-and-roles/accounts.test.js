'use strict';

/** v3.11 plan 6: people list, account popup actions and one person's logs. */
require('../../_infra/bootstrap');
process.env.DISABLE_RATE_LIMIT_IN_TEST = 'true';
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const mongoose = require('mongoose');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession, confirmRoleChanges } = require('../../_infra/auth');
const M = require('../../../models');

const ok = res => { assert.equal(res.status, 200, JSON.stringify(res.body)); return res.body.data; };
const settle = () => new Promise(r => setTimeout(r, 250));

describe('v3.11 accounts', () => {
  let app, sudo, cse, ece, classA;
  const api = (method, url, s = sudo, body) => { const r = request(app)[method](`/api/accounts${url}`).set(s ? s.authHeader : {}); return body ? r.send(body) : r; };
  const mint = (preset, opts = {}) => mintAuthSession(preset, { deptId: cse._id, extra: { mustChangePassword: false }, ...opts });
  const group = (data, key) => data.groups.find(g => g.key === key);
  const grantFor = page => ({ _id: new mongoose.Types.ObjectId(), page, module: '*', allowedTabs: ['*'], actions: ['view'], scope: 'department', enabled: true, source: 'sudo', grantedBy: { name: 'Office' }, grantedAt: new Date() });

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();
    cse = await M.Department.create({ name: 'Computer Science', code: 'CSE', threeLetterCode: 'CSE' });
    ece = await M.Department.create({ name: 'Electronics', code: 'ECE', threeLetterCode: 'ECE' });
    classA = await M.Class.create({ name: 'III CSE A', deptId: cse._id, deptName: cse.name, deptCode: 'CSE', year: 'III', batch: '2024-2028', sem: '5', section: 'A' });
    sudo = await mint('sudo', { fullName: 'Head Admin' });
  });
  after(async () => { await stopMongo({ drop: true }); });

  it('groups people once each and shows only a few teachers and students', async () => {
    for (let i = 0; i < 9; i++) { await mint('teacher', { fullName: `Plain Teacher ${i}` }); await mint('student', { fullName: `Plain Student ${i}` }); }
    const given = await mint('teacher', { fullName: 'Given Pages' });
    await M.Teacher.updateOne({ _id: given.user._id }, { $set: { pageRights: { accessRole: 'none', version: 1, grants: [grantFor('rooms')] } } });
    const data = ok(await api('get', '/'));
    assert.equal(group(data, 'teachers').rows.length, 6);
    assert.ok(group(data, 'teachers').total >= 9);
    assert.equal(group(data, 'students').rows.length, 6);
    const row = group(data, 'granted').rows.find(r => r.name === 'Given Pages');
    assert.deepEqual(row.pages.map(p => p.key), ['rooms']);
    const ids = data.groups.flatMap(g => g.rows.map(r => r.id));
    assert.equal(new Set(ids).size, ids.length, 'nobody is listed twice');
    assert.equal(group(ok(await api('get', '/?q=plain student 7')), 'students').rows.length, 1);
    assert.ok(group(ok(await api('get', '/?group=teachers')), 'teachers').rows.length >= 9);
  });

  it('is closed to teachers, students and signed-out visitors', async () => {
    const teacher = await mint('teacher'); const student = await mint('student');
    for (const s of [teacher, student]) {
      assert.equal((await api('get', '/', s)).status, 403);
      assert.equal((await api('post', `/teacher/${sudo.user._id}/access`, s, { op: 'pause' })).status, 403);
    }
    assert.equal((await api('get', '/', null)).status, 401);
  });

  it('edits a teacher, keeps the sign-in record in step and writes a log', async () => {
    const t = await mint('teacher', { fullName: 'Old Name' });
    ok(await api('put', `/teacher/${t.user._id}`, sudo, { fullName: 'New Name', username: 'new.name', designation: 'Associate Professor', deptId: String(ece._id) }));
    const doc = await M.Teacher.findById(t.user._id).lean();
    assert.deepEqual([doc.fullName, doc.username, doc.designation, doc.department, doc.deptCode], ['New Name', 'new.name', 'Associate Professor', 'Electronics', 'ECE']);
    assert.equal((await M.User.findOne({ trackId: t.trackId }).lean()).username, 'new.name');
    await settle();
    assert.ok(await M.Log.findOne({ action: 'Teacher Updated', details: /New Name \(new\.name\)/ }));
    const other = await mint('student');
    assert.equal((await api('put', `/student/${other.user._id}`, sudo, { username: 'new.name' })).status, 409);
  });

  it('never changes the username of an admin account, but edits the rest', async () => {
    const admin = await mint('admin', { fullName: 'Other Admin' });
    const url = `/teacher/${admin.user._id}`;
    assert.equal(ok(await api('get', url)).can.username, false);
    assert.equal((await api('put', url, sudo, { username: 'renamed' })).status, 403);
    ok(await api('put', url, sudo, { designation: 'Registrar' }));
    const doc = await M.Teacher.findById(admin.user._id).lean();
    assert.equal(doc.username, admin.user.username);
    assert.equal(doc.designation, 'Registrar');
  });

  it('the older screens also keep an admin username, the Sudo Admin role and the account', async () => {
    const other = await mint('sudo', { fullName: 'Second Admin' });
    const plain = await mint('teacher', { fullName: 'Plain Person' });
    const call = (method, url, body) => { const r = request(app)[method](url).set(sudo.authHeader); return body ? r.send(body) : r; };
    const user = await M.User.findOne({ trackId: other.trackId }).lean();
    const before = await M.Teacher.findById(other.user._id).lean();
    for (const url of [`/api/teachers/${other.user._id}`, `/api/users/${user._id}`]) {
      const renamed = await call('put', url, { username: 'someone.else' });
      assert.equal(renamed.status, 403, url + JSON.stringify(renamed.body)); assert.match(renamed.body.error, /username of an admin/);
      const demoted = await call('put', url, { specials: [], pageRights: [] });
      const now = await M.Teacher.findById(other.user._id).lean();
      assert.deepEqual(now.pageRights, before.pageRights, url + demoted.status);
      assert.deepEqual(now.specials.map(x => x.option), before.specials.map(x => x.option), url);
      const gone = await call('delete', url);
      assert.equal(gone.status, 403, url + JSON.stringify(gone.body)); assert.match(gone.body.error, /cannot be deleted/);
    }
    assert.ok(await M.Teacher.exists({ _id: other.user._id, username: before.username }));
    assert.equal((await call('put', `/api/teachers/${plain.user._id}`, { username: 'plain.renamed' })).status, 200);
    assert.equal((await call('delete', `/api/teachers/${plain.user._id}`)).status, 200);
  });

  it('edits a student and refuses a class of another department', async () => {
    const s = await mint('student');
    const url = `/student/${s.user._id}`;
    ok(await api('put', url, sudo, { classId: String(classA._id), isRep: true, residency: 'hostel' }));
    const doc = await M.Student.findById(s.user._id).lean();
    assert.deepEqual([doc.class, doc.isRep, doc.residency], ['III CSE A', true, 'hostel']);
    assert.equal((await api('put', url, sudo, { deptId: String(ece._id) })).status, 400, 'the class must move too');
  });

  it('pauses, resumes, closes and reopens an account', async () => {
    const t = await mint('teacher');
    const act = (op, extra) => api('post', `/teacher/${t.user._id}/access`, sudo, { op, ...extra });
    ok(await act('pause', { reason: 'On long leave' }));
    assert.equal((await M.User.findOne({ trackId: t.trackId }).lean()).status, 'restricted');
    assert.equal((await request(app).get('/api/auth/recent-logins').set(t.authHeader)).status, 401, 'sessions end at once');
    assert.equal(ok(await api('get', `/teacher/${t.user._id}`)).status, 'paused');
    ok(await act('resume'));
    ok(await act('close'));
    assert.equal(ok(await api('get', `/teacher/${t.user._id}`)).status, 'closed');
    ok(await act('reopen'));
    assert.equal((await M.User.findOne({ trackId: t.trackId }).lean()).status, 'active');
  });

  it('does not let a Sudo Admin pause themselves', async () => {
    const res = await api('post', `/teacher/${sudo.user._id}/access`, sudo, { op: 'pause' });
    assert.equal(res.status, 403);
    assert.equal((await M.User.findOne({ trackId: sudo.trackId }).lean()).status, 'active');
  });

  it('takes away all given pages and leaves roles alone', async () => {
    const t = await mint('hod');
    await M.Teacher.updateOne({ _id: t.user._id }, { $set: { pageRights: { accessRole: 'subAdmin', version: 1, grants: [grantFor('rooms'), grantFor('export')] } } });
    assert.equal((await api('post', `/teacher/${t.user._id}/remove-pages`, sudo, { reason: 'Term over' })).body.code, 'CONFIRM_PASSWORD');
    await confirmRoleChanges(sudo);
    assert.equal(ok(await api('post', `/teacher/${t.user._id}/remove-pages`, sudo, { reason: 'Term over' })).removed, 2);
    const doc = await M.Teacher.findById(t.user._id).lean();
    assert.deepEqual([doc.pageRights.grants.length, doc.pageRights.accessRole], [0, 'none']);
    assert.ok(doc.specials.some(s => s.option === 'isHod'));
    assert.equal((await api('post', `/teacher/${t.user._id}/remove-pages`, sudo, {})).status, 400);
  });

  it('gives a one-time password that is not written to the logs', async () => {
    const t = await mint('teacher');
    const { password } = ok(await api('post', `/teacher/${t.user._id}/password`, sudo, {}));
    assert.ok(password.length >= 10);
    await settle();
    const logs = await M.Log.find({ action: 'Teacher Password Reset' }).lean();
    assert.ok(logs.length && logs.every(l => !JSON.stringify(l).includes(password)));
  });

  it('keeps a department Super Admin inside the department and away from admin accounts', async () => {
    const grant = { ...grantFor('admin'), allowedTabs: ['*'], actions: ['view', 'create', 'edit', 'delete', 'assign'], deptId: cse._id, dept: 'Computer Science' };
    const boss = await mint('teacher', { fullName: 'Dept Boss', department: 'Computer Science' });
    await M.Teacher.updateOne({ _id: boss.user._id }, { $set: { pageRights: { accessRole: 'subAdmin', version: 1, grants: [grant] } } });
    const mine = await mint('teacher'); const theirs = await mint('teacher', { deptId: ece._id });
    const list = await api('get', '/?group=teachers', boss);
    const names = ok(list).groups[0].rows.map(r => r.id);
    assert.ok(names.includes(String(mine.user._id)) && !names.includes(String(theirs.user._id)));
    ok(await api('put', `/teacher/${mine.user._id}`, boss, { designation: 'Lecturer' }));
    assert.equal((await api('put', `/teacher/${mine.user._id}`, boss, { deptId: String(ece._id) })).status, 403);
    assert.equal((await api('get', `/teacher/${theirs.user._id}`, boss)).status, 404);
    assert.equal((await api('put', `/teacher/${sudo.user._id}`, boss, { designation: 'x' })).status, 403);
    assert.equal((await api('get', `/teacher/${mine.user._id}/logs`, boss)).status, 403, 'logs stay with the Logs page right');
  });

  it('shows one person in the logs: what they did and what was done to them', async () => {
    const t = await mint('teacher', { fullName: 'Logged Person' }); const other = await mint('teacher');
    ok(await api('post', `/teacher/${t.user._id}/access`, sudo, { op: 'pause' }));
    ok(await api('post', `/teacher/${other.user._id}/access`, sudo, { op: 'pause' }));
    await M.Log.create({ userName: 'Logged Person', trackId: t.trackId, action: 'Own Entry', details: 'x', role: 'teacher' });
    await settle();
    const res = await request(app).get(`/api/logs?person=${t.trackId}`).set(sudo.authHeader);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.logs.map(l => l.action).sort(), ['Account Paused', 'Own Entry']);
    assert.equal(ok(await api('get', `/teacher/${t.user._id}/logs`)).length, 2);
    assert.equal((await request(app).get('/api/logs?person=TR-NOBODY').set(sudo.authHeader)).status, 404);
  });

  it('the by-page list stays short for pages everyone has, with the true total', async () => {
    const res = await request(app).get('/api/roles/page-access').set(sudo.authHeader);
    assert.equal(res.status, 200);
    const page = key => res.body.data.pages.find(p => p.key === key);
    assert.equal(page('student').users.length, 8);
    assert.equal(page('student').userCount, await M.Student.countDocuments({}));
    assert.equal(page('teacher').users.length, 8);
  });
});
