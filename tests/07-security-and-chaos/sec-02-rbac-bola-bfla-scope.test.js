'use strict';

/**
 * Ring 7 · Security Suite 02 · RBAC, BOLA/IDOR, BFLA, Department Scoping, Last-Sudo Guard & Mass Assignment
 * Ports real security invariants from legacy security/audit-c1-h15, grievances/g0, trust/disputes, students/st0-scope.
 */

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo, clearDatabase } = require('../_infra/mongo');
const { getApp } = require('../_infra/app');
const { mintAuthSession } = require('../_infra/auth');
const { createDepartment, createClass } = require('../_infra/factories');
const { assertNotLastSudoAdmin } = require('../../utils/adminGuards');
const { issueDeleteToken, consumeDeleteToken } = require('../../utils/deleteAuth');
const M = require('../../models');

describe('Ring 7 · SEC-02 · RBAC, BOLA/IDOR, BFLA, Scope Isolation & Admin Guards', () => {
  let app;
  let cseDept;
  let eceDept;
  let studentA;
  let studentB;
  let teacherCse;
  let hodCse;
  let admin;
  let sudo;

  before(async () => {
    await startMongo({ replicaSet: true });
    await clearDatabase();
    app = getApp();

    cseDept = await createDepartment({ code: 'CSE', name: 'Computer Science' });
    eceDept = await createDepartment({ code: 'ECE', name: 'Electronics' });
    const clsCse = await createClass(cseDept, { name: 'II-CSE-A' });
    const clsEce = await createClass(eceDept, { name: 'II-ECE-A' });

    studentA = await mintAuthSession('student', { deptId: cseDept._id, classId: clsCse._id, department: 'CSE' });
    studentB = await mintAuthSession('student', { deptId: eceDept._id, classId: clsEce._id, department: 'ECE' });
    teacherCse = await mintAuthSession('teacher', { deptId: cseDept._id, deptCode: 'CSE' });
    hodCse = await mintAuthSession('hod', { deptId: cseDept._id, deptCode: 'CSE', deptTrackId: cseDept.trackId });
    admin = await mintAuthSession('admin');
    sudo = await mintAuthSession('sudo');
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('BOLA/IDOR: Student A cannot read or mutate Student B records across departments', async () => {
    const rRead = await request(app).get(`/api/students/${studentB.user._id}`).set(studentA.authHeader);
    assert.ok([401, 403, 404].includes(rRead.status), `Student A read Student B -> ${rRead.status}`);

    const rEdit = await request(app)
      .put(`/api/students/${studentB.user._id}`)
      .set(studentA.authHeader)
      .send({ fullName: 'Hacked Name' });
    assert.ok([401, 403, 404].includes(rEdit.status), `Student A edited Student B -> ${rEdit.status}`);
  });

  it('BFLA: Students are denied across all privileged admin, sudo, bulk, archive, grievance & trust endpoints', async () => {
    const deniedGets = [
      '/api/logs',
      '/api/settings',
      '/api/manage-admins',
      '/api/system/status',
      '/api/bulk/sudo',
      '/api/bulk/window',
      '/api/bulk/batches',
      '/api/archive/batches',
      '/api/archive/jobs',
      '/api/archive/vault',
      '/api/export/history',
      '/api/grievances',
      '/api/controller/summary',
      '/api/users',
    ];
    for (const p of deniedGets) {
      const res = await request(app).get(p).set(studentA.authHeader);
      assert.ok([401, 403, 404].includes(res.status), `Student GET ${p} must be denied (got ${res.status})`);
      assert.notEqual(res.status, 500, `Student GET ${p} returned 500`);
    }

    const rMutateSettings = await request(app)
      .put('/api/settings/security')
      .set(studentA.authHeader)
      .send({ maxLoginAttempts: 99 });
    assert.ok([401, 403, 404].includes(rMutateSettings.status));

    const rDispute = await request(app)
      .post('/api/trust/disputes')
      .set(studentA.authHeader)
      .send({ eventId: '507f1f77bcf86cd799439011', reason: 'Self dispute attempt' });
    assert.ok([400, 401, 403].includes(rDispute.status));

    const rFileGrv = await request(app)
      .post('/api/grievances')
      .set(studentA.authHeader)
      .send({ subject: 'Student ticket', detail: 'Should be forbidden' });
    assert.ok([401, 403].includes(rFileGrv.status));
  });

  it('BFLA: Plain teacher cannot access sudo-only manage-admins, logs, or settings mutations', async () => {
    for (const p of ['/api/logs', '/api/manage-admins', '/api/bulk/sudo']) {
      const res = await request(app).get(p).set(teacherCse.authHeader);
      assert.ok([401, 403, 404].includes(res.status), `Plain teacher GET ${p} must be denied (got ${res.status})`);
    }
    const rSettings = await request(app)
      .put('/api/settings/security')
      .set(teacherCse.authHeader)
      .send({ maxLoginAttempts: 99 });
    assert.ok([401, 403, 404].includes(rSettings.status));
  });

  it('Scope isolation: CSE HOD cannot read ECE student grievance or mutate ECE dept ticket', async () => {
    const eceGrv = await M.Grievance.create({
      subject: 'ECE Lab Fan',
      detail: 'Broken fan in ECE lab',
      status: 'new',
      teacherId: admin.user._id,
      teacherName: 'ECE Staff',
      teacherDept: 'ECE',
      deptId: eceDept._id,
      category: 'other',
    });

    const listRes = await request(app).get('/api/grievances?dept=ECE').set(hodCse.authHeader);
    if (listRes.status === 200) {
      const rows = listRes.body.data || [];
      assert.ok(
        !rows.some((r) => String(r._id) === String(eceGrv._id)),
        'CSE HOD must never see ECE grievance even with ?dept=ECE'
      );
    } else {
      assert.ok([401, 403].includes(listRes.status), `Unexpected status ${listRes.status}`);
    }

    const patchRes = await request(app)
      .patch(`/api/grievances/${eceGrv._id}`)
      .set(hodCse.authHeader)
      .send({ priority: 'Low' });
    assert.ok([401, 403, 404].includes(patchRes.status), `CSE HOD must not patch ECE grievance (got ${patchRes.status})`);
  });

  it('Mass assignment: student/teacher cannot elevate own role or pageRights via profile update', async () => {
    await request(app)
      .put('/api/profile')
      .set(teacherCse.authHeader)
      .send({ role: 'sudo', isSudoAdmin: true, isAdmin: true, pageRights: { accessRole: 'sudoAdmin', grants: ['*'] } });

    const fresh = await M.Teacher.findById(teacherCse.user._id).lean();
    assert.equal(fresh.pageRights?.accessRole, 'none', 'Mass assignment must not elevate pageRights.accessRole');
    assert.ok(
      !(fresh.specials || []).some((s) => s.option === 'isAdmin' && s.value === true),
      'Mass assignment must not inject isAdmin special'
    );
  });

  it('Last-Sudo guard rejects deleting/demoting the sole active Sudo Administrator', async () => {
    await M.Teacher.deleteMany({ 'pageRights.accessRole': 'sudoAdmin' });
    const soloSudo = await M.Teacher.create({
      fullName: 'Solo Sudo',
      trackId: 'TR-SOLO-SUDO',
      username: 'solo_sudo_guard',
      password: '$2b$04$abcdefghijklmnopqrstuvABCDEFGHIJKLMNOPQRSTUVWXYZ01234',
      specials: [{ option: 'isAdmin', value: true }],
      pageRights: { accessRole: 'sudoAdmin', version: 1, grants: ['*'] },
    });
    await M.User.create({
      username: 'solo_sudo_guard',
      trackId: 'TR-SOLO-SUDO',
      role: 'teacher',
      fullName: 'Solo Sudo',
      status: 'active',
    });

    const guard = await assertNotLastSudoAdmin(soloSudo._id);
    assert.equal(guard.allowed, false, 'Must refuse removing the last active Sudo Admin');

    // Clean up solo sudo so other tests stay isolated
    await M.Teacher.deleteOne({ _id: soloSudo._id });
    await M.User.deleteOne({ trackId: 'TR-SOLO-SUDO' });
    assert.ok(sudo.token);
  });

  it('deleteAuth tokens are strictly single-use and bound to issuing user identity', () => {
    const owner = { trackId: 'TR-SUDO-A', _id: 'id-a' };
    const attacker = { trackId: 'TR-SUDO-B', _id: 'id-b' };

    const t1 = issueDeleteToken(owner);
    assert.equal(consumeDeleteToken(t1, attacker), false, 'Attacker must not consume owner delete token');
    // Failed consume still invalidates single-use token (anti-replay)
    assert.equal(consumeDeleteToken(t1, owner), false, 'Token must be consumed after first check');

    const t2 = issueDeleteToken(owner);
    assert.equal(consumeDeleteToken(t2, owner), true, 'Owner must consume valid single-use token once');
    assert.equal(consumeDeleteToken(t2, owner), false, 'Replayed delete token must fail');
  });
});
