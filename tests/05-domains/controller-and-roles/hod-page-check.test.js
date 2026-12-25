'use strict';

// What an HOD ran into while opening every controller screen: search without names, refused requests in the activity log.

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const mongoose = require('mongoose');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { seedControllerHub } = require('../../_fixtures/controllerHub');
const M = require('../../../models');

const DAY = '2026-12-23';

describe('Controller · every screen as an HOD', () => {
  let clock, app, hub;
  const get = (who, url) => request(app).get(url).set(who.authHeader);
  const ok = async (who, url) => {
    const res = await get(who, url);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body;
  };
  const period = (n, start, end) => ({
    date: DAY, classId: String(hub.clsCse._id), className: 'II-CSE-A', deptCode: 'CSE', year: 2, section: 'A', periodNumber: n, span: 1,
    start, end, slotType: 'theory', status: 'scheduled', subjectName: `Subject ${n}`, scheduledTeacher: { trackId: 'T1', name: 'Anu Raman' }
  });

  before(async () => {
    clock = freezeIST(`${DAY}T10:35:00+05:30`); // the break after period 2
    await startMongo({ replicaSet: true });
    await mongoose.connection.db.admin().command({ setParameter: 1, ttlMonitorEnabled: false });
    app = getApp();
    hub = await seedControllerHub();
    // Student records often hold only the department's full name
    await M.Student.collection.insertMany([
      { trackId: 'TR-S1', fullName: 'Ragul Selvan', registerNo: '7140251', username: 'ragul1', class: 'II-CSE-A', classId: hub.clsCse._id, department: 'Computer Science Engineering' },
      { trackId: 'TR-S2', fullName: 'Ragul Kumar', registerNo: '7140252', username: 'ragul2', class: 'II-ECE-A', classId: hub.clsEce._id, department: 'Electronics Engineering' }
    ]);
    await M.ClassSession.insertMany([period(1, '09:00', '09:45'), period(2, '09:45', '10:30'), period(3, '10:45', '11:30')]);
  });
  after(async () => {
    if (clock) clock.restore();
    await stopMongo({ drop: true });
  });

  it('search finds teachers, students and classes by name, only in the own department', async () => {
    const titles = async q => (await ok(hub.hodCse, `/api/controller/search?q=${encodeURIComponent(q)}`)).results.map(r => r.title);
    assert.ok((await titles('arun')).includes('Arun Prakash'), 'a teacher by name');
    assert.deepEqual(await titles('suresh'), [], 'a teacher of another department');
    assert.deepEqual(await titles('ragul'), ['Ragul Selvan']);
    assert.ok((await titles('II-CSE')).includes('II-CSE-A'));
    assert.deepEqual(await titles('II-ECE'), []);
  });

  it('in a break the class popup shows the period just over, not the first of the day', async () => {
    assert.equal((await ok(hub.hodCse, `/api/controller/class/${hub.clsCse._id}/live`)).nowSession.periodNumber, 2);
  });

  it('with nothing marked there is no percentage, instead of 0%', async () => {
    const res = await ok(hub.hodCse, `/api/controller/board?date=${DAY}`);
    assert.equal((res.kpis || res.data.kpis).presentPct, null);
  });

  it('opening the students list is not logged as a refusal; someone without rights is still refused and logged', async () => {
    // The log line is written just after the answer
    const denied = async () => { await new Promise(r => setTimeout(r, 400)); return M.Log.countDocuments({ action: 'Access Denied' }); };
    const start = await denied();
    await ok(hub.hodCse, '/api/students/summary');
    assert.equal(await denied(), start, 'the HOD left no refusal behind');
    const plain = await mintAuthSession('teacher', { fullName: 'No Rights', deptId: hub.cse._id, deptCode: 'CSE', department: 'CSE' });
    assert.equal((await get(plain, '/api/students/summary')).status, 403);
    assert.equal(await denied(), start + 1);
  });

  it('the workspace list tells an HOD which workspaces can be opened, and the refusal itself stays', async () => {
    const ws = await M.TimetableWorkspace.create({
      trackId: 'TR-WS-T1', name: 'Draft week', slug: 'draft-week', ownerId: hub.actingCse.user._id, deptId: hub.cse._id, deptCode: 'CSE', classIds: [hub.clsCse._id], status: 'open'
    });
    const before = await M.Log.countDocuments({ action: /Timetable Permission Denied/ });
    const row = (await ok(hub.hodCse, `/api/timetable/workspaces`)).workspaces.find(w => String(w._id) === String(ws._id));
    assert.equal(row.canOpen, false);
    assert.equal(await M.Log.countDocuments({ action: /Timetable Permission Denied/ }), before, 'listing logs nothing');
    assert.equal((await get(hub.hodCse, `/api/timetable/workspaces/${ws._id}/details`)).status, 403);
  });

  it('the history says how much each push changed', async () => {
    await M.TimetableCommit.collection.insertOne({ trackId: 'TT-T-1', seq: 1, message: 'Week 1', status: 'deployed', classIds: [hub.clsCse._id], createdAt: new Date() });
    await M.TimetableCommitClass.collection.insertMany([
      { commitTrackId: 'TT-T-1', classId: hub.clsCse._id, changedSlots: [{ op: 'add' }, { op: 'add' }, { op: 'remove' }, { op: 'update' }] },
      { commitTrackId: 'TT-T-1', classId: new mongoose.Types.ObjectId(), changedSlots: [], diff: { added: 3, modified: 0, removed: 1 } }
    ]);
    const c = (await ok(hub.hodCse, '/api/timetable/commits')).data.find(x => x.trackId === 'TT-T-1');
    assert.deepEqual(c.diffSummary, { totalAdded: 5, totalModified: 1, totalRemoved: 2 });
  });
});
