'use strict';

// GET /api/grievances/link-options: what the teacher's "Raise a grievance" form shows before anything is filed.

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { NOW, seedScheduleWeek } = require('../../_fixtures/scheduleWeek');
const { invalidateSettingsCache } = require('../../../utils/settingsCache');
const M = require('../../../models');

const ist = (day, time) => new Date(`${day}T${time}:00+05:30`).toISOString();

describe('Raise a grievance form', () => {
  let clock, app, w;

  before(async () => {
    clock = freezeIST(NOW); // Tuesday 22 Dec 2026, 11:00
    await startMongo({ replicaSet: true });
    app = getApp();
  });
  after(async () => {
    if (clock) clock.restore();
    await stopMongo({ drop: true });
  });
  beforeEach(async () => {
    clock.setTime(NOW);
    await clearDatabase();
    invalidateSettingsCache();
    w = await seedScheduleWeek();
  });

  const options = async (who = w.anu) => {
    const res = await request(app).get('/api/grievances/link-options').set(who.authHeader);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body;
  };
  const setting = async (key, value) => {
    await M.Settings.findOneAndUpdate({ key }, { key, value }, { upsert: true });
    invalidateSettingsCache();
  };
  const departmentAdmin = (dept = w.dept) => mintAuthSession('teacher', {
    deptId: dept._id, fullName: 'Divya Admin',
    pageRights: {
      accessRole: 'admin', version: 1,
      grants: [{ page: 'admin', module: 'grievance', accessRole: 'admin', scope: 'department', deptId: String(dept._id), dept: dept.code, actions: ['view', 'edit'], enabled: true }],
    },
  });

  it('shows when each priority is answered and solved, in working hours', async () => {
    const { due, hours } = (await options()).meta;
    assert.deepEqual(due.Urgent, { replyBy: ist('2026-12-22', '12:00'), resolveBy: ist('2026-12-23', '11:00') });
    assert.deepEqual(due.Normal, { replyBy: ist('2026-12-23', '11:00'), resolveBy: ist('2026-12-28', '11:00') });
    assert.deepEqual(Object.keys(due), ['Low', 'Normal', 'High', 'Urgent']);
    assert.deepEqual(hours, { from: '09:00', to: '17:00', days: [1, 2, 3, 4, 5, 6] });
  });
  it('shows the same times the filed ticket then gets', async () => {
    const { due } = (await options()).meta;
    const res = await request(app).post('/api/grievances').set(w.anu.authHeader)
      .field('subject', 'Projector not working').field('detail', 'Since Monday').field('category', 'facilities').field('priority', 'High');
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.due.replyBy, due.High.replyBy);
    assert.equal(res.body.data.due.resolveBy, due.High.resolveBy);
  });
  it('names the department only when somebody there handles grievances', async () => {
    assert.equal((await options()).meta.dept, '');
    await departmentAdmin();
    assert.equal((await options()).meta.dept, 'CSE');
  });
  it('does not name the department when its only grievance admin is the one filing', async () => {
    const admin = await departmentAdmin();
    assert.equal((await options(admin)).meta.dept, '');
  });
  it('gives the file limits that really apply', async () => {
    assert.deepEqual((await options()).meta.files, { on: true, max: 3, maxMB: 5, types: ['pdf', 'jpg', 'png'] });
    await setting('evidence', { maxMB: 2, types: ['pdf'] });
    assert.deepEqual((await options()).meta.files, { on: true, max: 3, maxMB: 2, types: ['pdf'] });
    await setting('evidence', { maxMB: 20, types: ['pdf', 'jpg', 'png'] });
    assert.equal((await options()).meta.files.maxMB, 5);
  });
  it('says so when files cannot be stored', async () => {
    await setting('driveSync', { enabled: false });
    assert.equal((await options()).meta.files.on, false);
  });
  it('lists only the teacher\'s own classes and leaves, latest first', async () => {
    const leave = (who, requestId) => M.TeacherLeaveRequest.create({
      requestId, teacherId: who.user._id, teacherTrackId: who.trackId, teacherName: who.user.fullName,
      fromDate: '2026-12-10', toDate: '2026-12-11', daysCount: 2, reason: 'Family function',
    });
    await leave(w.anu, 'FL-1');
    await leave(w.other, 'FL-2');
    const labels = (await options()).data.map(o => o.label);
    assert.deepEqual(labels.map(l => l.split(' · ').slice(0, 3).join(' ')), [
      'II CSE B 2026-12-22 P6', 'II CSE A 2026-12-22 P4', 'II CSE A 2026-12-22 P3', 'II CSE A 2026-12-22 P1', 'II CSE A 2026-12-21 P1',
      'FL-1 Casual Leave 2026-12-10 to 2026-12-11',
    ]);
  });
  it('is for signed-in staff only', async () => {
    assert.equal((await request(app).get('/api/grievances/link-options')).status, 401);
    assert.equal((await request(app).get('/api/grievances/link-options').set(w.students[0].authHeader)).status, 403);
  });
});
