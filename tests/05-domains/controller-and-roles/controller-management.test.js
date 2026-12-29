'use strict';

/** v3.11 plan 9: Management screen of the Controller, and the rights of Principal, HOD and Acting HOD. */
require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { createDepartment, createClass } = require('../../_infra/factories');
const { invalidateSettingsCache } = require('../../../utils/settingsCache');
const { getTodayIST } = require('../../../middleware/scope');
const rights = require('../../../services/controllerRights');
const M = require('../../../models');

const API = '/api/controller';

describe('v3.11 Controller management', () => {
  let app, cse, ece, clsA, clsE, hod, eceHod, principal, sudo, anu, priya, ravi;
  const as = (who, method, path, body) => { const r = request(app)[method](API + path).set(who.authHeader); return body ? r.send(body) : r; };
  const setRight = async (role, key, on) => {
    await M.Settings.updateOne({ key: 'controllerRights' }, { $set: { [`value.${role}.${key}`]: on } }, { upsert: true });
    invalidateSettingsCache('controllerRights');
    return { status: 200 };
  };

  before(async () => { await startMongo({ replicaSet: true }); app = getApp(); });
  after(() => stopMongo({ drop: true }));
  beforeEach(async () => {
    await clearDatabase(); invalidateSettingsCache();
    cse = await createDepartment({ code: 'CSE', name: 'Computer Science' });
    ece = await createDepartment({ code: 'ECE', name: 'Electronics' });
    clsA = await createClass(cse, { name: 'II CSE A' }); clsE = await createClass(ece, { name: 'II ECE A' });
    const at = (d, code) => ({ deptId: d._id, department: d.name, deptCode: code, extra: { mustChangePassword: false } });
    hod = await mintAuthSession('hod', { fullName: 'Hari Das', ...at(cse, 'CSE') });
    eceHod = await mintAuthSession('hod', { fullName: 'Esha Nair', ...at(ece, 'ECE') });
    await M.Department.updateOne({ _id: cse._id }, { hodId: hod.user._id, hodName: 'Hari Das' });
    await M.Department.updateOne({ _id: ece._id }, { hodId: eceHod.user._id, hodName: 'Esha Nair' });
    principal = await mintAuthSession('principal', { fullName: 'Meena Raghavan', extra: { mustChangePassword: false } });
    sudo = await mintAuthSession('sudo', { fullName: 'Sudo Admin', ...at(cse, 'CSE') });
    anu = await mintAuthSession('teacher', { fullName: 'Anu Raman', ...at(cse, 'CSE') });
    const stu = (n, c, d) => mintAuthSession('student', { fullName: n, classId: c._id, className: c.name, deptId: d._id, department: d.name, extra: { mustChangePassword: false } });
    priya = await stu('Priya Devi', clsA, cse); ravi = await stu('Ravi Kumar', clsE, ece);
  });

  it('shows a HOD their classes and the Principal every department', async () => {
    const h = await as(hod, 'get', '/management');
    assert.equal(h.status, 200, JSON.stringify(h.body));
    assert.equal(h.body.data.view, 'classes');
    assert.deepEqual(h.body.data.classes.map(c => c.name), ['II CSE A']);
    assert.equal(h.body.data.classes[0].students, 1);
    assert.equal(h.body.data.classes[0].advisor, null);
    const p = await as(principal, 'get', '/management');
    assert.equal(p.body.data.view, 'departments');
    assert.deepEqual(p.body.data.departments.map(d => [d.code, d.hod, d.classes, d.noAdvisor]), [['CSE', 'Hari Das', 1, 1], ['ECE', 'Esha Nair', 1, 1]]);
    const one = await as(principal, 'get', `/management?deptId=${ece._id}`);
    assert.equal(one.body.data.view, 'classes');
    assert.deepEqual(one.body.data.classes.map(c => c.name), ['II ECE A']);
    assert.equal((await as(anu, 'get', '/management')).status, 403);
    assert.equal((await request(app).get(`${API}/management`)).status, 401);
  });

  it('counts registers, attendance and waiting requests, and agrees with the Shortage screen', async () => {
    const day = getTodayIST(), who = { studentId: priya.user._id, studentTrackId: priya.trackId, studentName: 'Priya Devi', studentRegNo: 'R1', classId: clsA._id, className: clsA.name };
    const session = (n, more) => ({ date: day, classId: String(clsA._id), className: clsA.name, deptCode: 'CSE', periodNumber: n, start: '09:00', end: '09:50', ...more });
    await M.ClassSession.create([session(1, { attendance: { savedAt: new Date() } }), session(2), session(3, { status: 'cancelled' })]);
    // Yesterday, in an academic year that began 30 days ago: 6 of 10 periods
    const yesterday = new Date(Date.parse(`${day}T00:00:00+05:30`) - 86400000);
    const began = new Date(Date.parse(`${day}T00:00:00Z`) - 30 * 86400000).toISOString().slice(0, 10), year = Number(began.slice(0, 4));
    await M.Settings.updateOne({ key: 'academic' }, { $set: { value: { academicYear: `${year}-${year + 1}`, academicYearStart: began.slice(5) } } }, { upsert: true });
    invalidateSettingsCache('academic');
    const block = (periodNumbers, status) => ({ periodNumbers, subjectTrackId: 'TR-SUB-1', teacherTrackId: anu.trackId, markedBy: 'Anu Raman', markedAt: new Date(), records: [{ studentTrackId: priya.trackId, status }] });
    await M.ClassAttendance.create({ batch: '2025-2029', year: 2, sem: 3, departmentCode: 'CSE', classId: String(clsA._id), date: yesterday, periods: [block([1, 2, 3, 4, 5, 6], 'P'), block([7, 8, 9, 10], 'AB')] });
    await M.LeaveRequest.create({ ...who, requestId: 'TR-LV-1', leaveType: 'Casual', fromDate: day, toDate: day, dates: [day], daysCount: 1, reason: 'Family function' });
    const row = async () => (await as(hod, 'get', '/management')).body.data.classes[0];
    const list = async () => { const r = await as(hod, 'get', '/defaulters'); assert.equal(r.status, 200, JSON.stringify(r.body)); return JSON.stringify(r.body).includes('Priya Devi') ? 1 : 0; };
    const c = await row();
    assert.deepEqual([c.registers, c.taken, c.attendance, c.short, c.waiting], [2, 1, 60, 1, 1]);
    assert.equal(await list(), 1);
    await M.AttendanceAdjustment.create({ studentId: priya.user._id, studentTrackId: priya.trackId, semester: 3, deltaPct: 20, kind: 'ADMIN_MANUAL', reason: 'Medical', appliedBy: 'Hari Das', appliedAt: new Date() });
    assert.equal((await row()).short, 0);
    assert.equal(await list(), 0);
  });

  it('assigns, changes and removes an advisor, only inside the own department', async () => {
    const path = `/management/classes/${clsA._id}/advisor`;
    const choices = await as(hod, 'get', `/management/classes/${clsA._id}/choices?role=advisor`);
    assert.ok(choices.body.data.choices.some(c => c.name === 'Anu Raman') && !choices.body.data.choices.some(c => c.name === 'Esha Nair'));
    const r = await as(hod, 'put', path, { which: 'advisor', teacherId: String(anu.user._id), expectedId: null });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(String((await M.Class.findById(clsA._id)).advisorTeacherId), String(anu.user._id));
    assert.equal((await as(hod, 'put', path, { which: 'advisor', teacherId: String(eceHod.user._id) })).status, 400, 'a teacher of another department');
    assert.equal((await as(eceHod, 'put', path, { which: 'advisor', teacherId: String(eceHod.user._id) })).status, 404, 'a class of another department');
    assert.equal((await as(hod, 'put', path, { which: 'advisor', teacherId: null })).status, 200);
    assert.equal((await M.Class.findById(clsA._id)).advisorTeacherId, null);
  });

  it('leaves the choice of advisors and reps to the HOD, not the Principal', async () => {
    assert.equal((await as(principal, 'put', `/management/classes/${clsA._id}/advisor`, { which: 'advisor', teacherId: null })).status, 403);
    assert.equal((await as(principal, 'get', '/init')).body.capabilities.assignClassRoles, false);
    assert.equal((await as(hod, 'get', '/init')).body.capabilities.assignClassRoles, true);
  });

  it('saves class reps, and refuses a student of another class', async () => {
    const path = `/management/classes/${clsA._id}/reps`;
    assert.equal((await as(hod, 'put', path, { studentIds: [String(ravi.user._id)] })).status, 400);
    assert.equal((await as(hod, 'put', path, { studentIds: [String(priya.user._id)] })).status, 200);
    assert.equal((await M.Student.findById(priya.user._id)).isRep, true);
    assert.deepEqual((await as(hod, 'get', '/management')).body.data.classes[0].reps, ['Priya Devi']);
  });

  it('keeps account help off until the Sudo Admin turns it on, and then only for ordinary people of the department', async () => {
    const pw = (who, kind, p) => as(who, 'post', `/management/people/${kind}/${p.user._id}/password`, {});
    assert.equal((await as(hod, 'get', '/management/people?q=priya')).status, 403);
    assert.equal((await pw(hod, 'student', priya)).status, 403);
    assert.equal((await setRight('hod', 'helpSignIn', true)).status, 200);
    const found = await as(hod, 'get', '/management/people?q=ra');
    assert.deepEqual(found.body.data.map(p => p.name), ['Anu Raman'], 'nobody of another department');
    const done = await pw(hod, 'student', priya);
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.ok(done.body.data.password.length >= 8);
    assert.match(done.headers['cache-control'], /no-store/);
    assert.equal(await M.LoginSession.countDocuments({ trackId: priya.trackId, active: true }), 0, 'signed out');
    assert.equal((await pw(hod, 'student', ravi)).status, 404, 'another department');
    assert.equal((await pw(hod, 'teacher', sudo)).status, 403, 'an admin');
    assert.equal((await pw(hod, 'teacher', hod)).status, 403, 'oneself');
    assert.equal((await as(hod, 'post', `/management/people/student/${priya.user._id}/access`, { op: 'pause', reason: 'Lost phone' })).status, 403, 'pausing is another right');
    assert.equal((await as(principal, 'get', '/management/people?q=priya')).status, 403, 'still off for the Principal');
  });

  it('pauses with a reason, resumes, and leaves a closed account closed', async () => {
    await setRight('hod', 'pauseAccounts', true);
    const path = `/management/people/student/${priya.user._id}/access`;
    const state = async () => (await M.User.findOne({ trackId: priya.trackId })).status;
    assert.equal((await as(hod, 'post', path, { op: 'pause' })).status, 400, 'no reason');
    assert.equal((await as(hod, 'post', path, { op: 'pause', reason: 'Lost phone' })).status, 200);
    assert.equal(await state(), 'restricted');
    assert.equal((await as(hod, 'post', path, { op: 'resume' })).status, 200);
    assert.equal(await state(), 'active');
    await M.User.updateOne({ trackId: priya.trackId }, { status: 'inactive' });
    assert.equal((await as(hod, 'post', path, { op: 'resume' })).status, 403);
  });

  it('blocks Sudo Admin from Controller Portal and /rights (strict Principal separation)', async () => {
    assert.equal((await as(sudo, 'get', '/init')).status, 403);
    assert.equal((await as(sudo, 'get', '/management')).status, 403);
    assert.equal((await as(sudo, 'get', '/rights')).status, 403);
    assert.equal((await as(sudo, 'put', '/rights', { role: 'hod', key: 'export', on: false })).status, 403);
    assert.equal((await as(hod, 'put', '/rights', { role: 'hod', key: 'export', on: false })).status, 403);
    assert.equal((await as(principal, 'put', '/rights', { role: 'hod', key: 'export', on: false })).status, 403);
    assert.notEqual((await as(hod, 'get', '/export/defaulters.csv')).status, 403);
    await setRight('hod', 'export', false);
    assert.equal((await as(hod, 'get', '/export/defaulters.csv')).status, 403);
    assert.equal((await as(hod, 'get', '/init')).body.capabilities.export, false);
    assert.notEqual((await as(principal, 'get', '/export/defaulters.csv')).status, 403, 'other roles keep it');
    const read = await as(hod, 'get', '/rights');
    assert.equal(read.body.data.mine, 'hod'); assert.equal(read.body.data.canEdit, false); assert.equal(read.body.data.values.hod.export, false);
  });

  it('refuses each guarded action when its right is off', async () => {
    const calls = { export: ['get', '/export/defaulters.csv'], extendLock: ['post', '/attendance/extend-lock', { hours: 1 }], warnStudents: ['post', '/defaulters/warn-batch', {}], editStaffLimits: ['patch', `/staff/${anu.trackId}/management`, { workloadOverride: { maxPerWeek: 20 } }], assignClassRoles: ['get', `/management/classes/${clsA._id}/choices?role=advisor`] };
    for (const [key, [m, path, body]] of Object.entries(calls)) {
      assert.notEqual((await as(hod, m, path, body)).status, 403, `${key} on`);
      await setRight('hod', key, false);
      assert.notEqual((await as(hod, m, path, body)).status, 200, `${key} off`);
    }
    assert.equal((await as(hod, 'patch', `/staff/${anu.trackId}/management`, { workloadOverride: { maxPerWeek: 20 } })).status, 403);
    await setRight('hod', 'setDeptLeavePolicy', false);
    assert.equal((await request(app).put('/api/leave/policy').set(hod.authHeader).send({ deptCode: 'CSE', annualLeaveQuota: 12, reason: 'Trying it out' })).status, 403);
  });

  it('gives an Acting HOD the smaller set', async () => {
    const today = getTodayIST();
    await M.ActingRole.create({ role: 'hod', key: 'ECE', holderTrackId: anu.trackId, from: today, to: today, status: 'active', appointedBy: 'TR-TCH-1' });
    const init = await as(anu, 'get', '/init');
    assert.equal(init.status, 200, JSON.stringify(init.body));
    assert.equal(init.body.capabilities.assignClassRoles, false);
    assert.equal(init.body.capabilities.assignSubstitute, true);
    assert.equal((await as(anu, 'get', '/rights')).body.data.mine, 'actingHod');
    assert.equal((await as(anu, 'put', `/management/classes/${clsE._id}/reps`, { studentIds: [String(ravi.user._id)] })).status, 403);
  });

  it('cannot be changed through the general settings route', async () => {
    const r = await request(app).put('/api/settings/controllerRights').set(sudo.authHeader).send({ value: { hod: { pauseAccounts: true } } });
    assert.equal(r.status >= 400, true, String(r.status));
    assert.equal(await M.Settings.countDocuments({ key: 'controllerRights' }), 0);
  });

  it('keeps everything that was on before this version', () => {
    const now = rights.resolve('hod', null), before = ['nudgeTeacher', 'assignSubstitute', 'cancelPeriod', 'moveRoom', 'extendLock', 'approveUnlockRequest', 'adjustAttendance', 'warnStudents', 'editStaffLimits', 'decideUnavailableSlots', 'setDeptLeavePolicy', 'broadcast', 'declareHoliday', 'export'];
    assert.deepEqual(before.filter(k => !now[k]), []);
  });
});
