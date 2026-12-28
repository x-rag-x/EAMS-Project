'use strict';

// The bugs that 3.13 left open, as the server answers them.

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo, clearDatabase } = require('../_infra/mongo');
const { getApp } = require('../_infra/app');
const { mintAuthSession } = require('../_infra/auth');
const { createDepartment, createClass, createSubject } = require('../_infra/factories');
const M = require('../../models');
const { logAction } = require('../../utils/logAction');
const { validateSettingDomain } = require('../../config/settingsSchema');
const { toolNumbers } = require('../../services/controllerDesk');
const BoardSignal = require('../../public/js/shared/boardSignal.shared');

describe('3.14: bugs left open by 3.13', () => {
  let app; let cse; let ece; let sudo; let teacher; let other; let deptAdmin;
  const get = (who, path) => request(app).get(path).set('Authorization', `Bearer ${who.token}`);

  before(async () => {
    await startMongo({ replicaSet: true });
    await clearDatabase();
    app = getApp();
    [cse, ece] = await Promise.all([createDepartment({ code: 'CSE', name: 'Computer Science' }), createDepartment({ code: 'ECE', name: 'Electronics' })]);
    sudo = await mintAuthSession('sudo', { fullName: 'QA Sudo' });
    [teacher, other] = [await mintAuthSession('teacher', { deptId: cse._id, fullName: 'QA One' }), await mintAuthSession('teacher', { deptId: ece._id, fullName: 'QA Two' })];
    deptAdmin = await mintAuthSession('admin', {
      deptId: cse._id, fullName: 'QA Dept Admin',
      pageRights: { accessRole: 'superAdmin', version: 1, grants: [{ page: 'admin', module: '*', accessRole: 'superAdmin', scope: 'department', deptId: String(cse._id), actions: ['view', 'edit'], enabled: true }] },
    });
    for (const [who, dept] of [[teacher, cse], [other, ece]]) {
      const cls = await createClass(dept, { name: `II ${dept.code} A` });
      const subject = await createSubject(dept, { name: `Subject ${dept.code}`, code: `${dept.code}1` });
      await M.Assignment.create({ teacherId: String(who.user._id), teacherName: who.user.fullName, classId: String(cls._id), className: cls.name, subjectId: String(subject._id), subjectName: subject.name });
    }
  });
  after(async () => { await stopMongo({ drop: true }); });

  it('BUG-073: a Sudo Admin is written into the log and the change history as Sudo Admin, a teacher as teacher', async () => {
    const save = await request(app).put('/api/settings/academic').set('Authorization', `Bearer ${sudo.token}`).send({ value: { minAttendance: 80 } });
    assert.equal(save.status, 200, JSON.stringify(save.body));
    assert.equal((await M.SettingHistory.findOne({ field: 'minAttendance' }).lean()).updatedBy.role, 'Sudo Admin');
    await logAction(sudo.trackId, 'QA Sudo', 'teacher', 'Room Updated', 'LH-1', 'facilities', 'info', '127.0.0.1');
    await logAction(teacher.trackId, 'QA One', 'teacher', 'Attendance Marked', 'P1', 'attendance', 'info', '127.0.0.1');
    await logAction({ req: { user: { ...sudo.user, role: 'teacher', isSudoAdmin: true }, headers: {} }, action: 'Room Closed', details: 'LH-2', category: 'facilities' });
    const roleOf = async (action) => (await M.Log.findOne({ action }).lean()).role;
    assert.deepEqual([await roleOf('Room Updated'), await roleOf('Room Closed'), await roleOf('Attendance Marked')], ['Sudo Admin', 'Sudo Admin', 'teacher']);
    assert.equal(await M.Log.countDocuments({ userName: 'QA Sudo', role: 'teacher' }), 0);
  });

  it('BUG-041: the facility trail names the log, the person and the address', async () => {
    const r = await get(sudo, '/api/timetable/facility-logs?limit=30');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const row = r.body.data.find((l) => l.action === 'Room Updated');
    assert.match(row.logId, /^(?:AUD-\d{2}-\d{6,}|TR-LOG-)/);
    assert.equal(row.performedBy, 'QA Sudo');
    assert.equal(row.ip, '127.0.0.1');
  });

  it('BUG-070: every refused value of the settings says in plain words what is wrong', () => {
    const say = (key, value) => validateSettingDomain(key, value).details[0].message;
    assert.equal(say('academic', { minAttendance: 150 }), 'This cannot be more than 100');
    assert.equal(say('teachers', { annualLeaveQuota: -5 }), 'This cannot be less than 0');
    assert.equal(say('teachers', { annualLeaveQuota: 2.5 }), 'Enter a whole number');
    assert.equal(say('institution', { institutionEmail: 'nobody' }), 'Enter a valid email address');
    assert.equal(say('backup', { time: '25:00' }), 'Enter a time such as 09:30');
    assert.equal(say('mailer', { provider: 'pigeon' }), 'Choose one of the listed options');
  });

  it('BUG-088: the tools count only changes that wait for this person', async () => {
    const row = (i, status, extra = {}) => ({ trackId: `TT-2026-0009${i}`, seq: 900 + i, type: 'workspace', message: 'm', status, approvals: [{ deptId: cse._id, deptName: 'CSE', status: 'pending' }], ...extra });
    await M.TimetableCommit.create([row(1, 'pending_approval'), row(2, 'withdrawn'), row(3, 'rejected'), row(4, 'pending_approval', { author: { id: teacher.user._id, name: 'QA One' } })]);
    const count = async (codes, wholeCollege, me) => (await toolNumbers({ codes, wholeCollege, me, today: '2026-12-27' })).commits;
    assert.equal(await count(['CSE'], false, teacher.user._id), 1, 'nobody approves their own change');
    assert.equal(await count(['CSE'], false, other.user._id), 2);
    assert.equal(await count(['ECE'], false, other.user._id), 0);
  });

  it('BUG-027: a board is online only while its last signal is fresh', () => {
    const now = Date.parse('2026-12-27T10:00:00Z');
    const board = (connectionStatus, minutes) => ({ connectionStatus, lastSeenAt: new Date(now - minutes * 60000) });
    assert.equal(BoardSignal.state(board('Connected', 1), now), 'online');
    assert.equal(BoardSignal.state(board('Connected', 6), now), 'offline');
    assert.equal(BoardSignal.state(board('Disconnected', 1), now), 'offline');
    assert.equal(BoardSignal.state({ connectionStatus: 'Connected' }, now), 'never');
  });

  it('BUG-017: all allocations for an admin whose account role is teacher, only the own ones for a teacher', async () => {
    const names = async (who, path) => { const r = await get(who, path); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.map((a) => a.teacherName).sort(); };
    assert.deepEqual(await names(sudo, '/api/assignments?all=true'), ['QA One', 'QA Two']);
    assert.deepEqual(await names(teacher, '/api/assignments'), ['QA One']);
    assert.deepEqual(await names(deptAdmin, '/api/assignments?all=true'), ['QA One'], 'an admin of one department');
    assert.equal((await get(teacher, '/api/assignments?all=true')).status, 403);
  });

  it('BUG-008: the counters count teacher records', async () => {
    await M.User.create({ username: 'only.account', role: 'teacher', status: 'active', trackId: 'TR-USR-ONLY', name: 'Only Account', password: 'x'.repeat(60) }).catch((e) => assert.fail(e.message));
    const { recountAll } = require('../../services/countService');
    await recountAll('test');
    const records = await M.Teacher.countDocuments();
    const [counts, muster, list] = await Promise.all(['/api/dashboard/counts', '/api/dashboard/muster', '/api/teachers'].map((p) => get(sudo, p)));
    assert.equal(counts.body.teachers, records);
    assert.equal(muster.body.data.totals.teachers, records);
    assert.equal(list.body.length, records);
  });
});
