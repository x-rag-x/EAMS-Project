'use strict';

// Data health page, and telling the Sudo Admin about crashes and failing pages. New features 1 and 5 (2026-12-24).

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const factories = require('../../_infra/factories');
const M = require('../../../models');

describe('Data health and error alerts', () => {
  let app, clock, sudo, teacher, dept, errorReports, opsAlert, told;
  const staff = { extra: { mustChangePassword: false } };
  before(async () => {
    clock = freezeIST('2026-12-24T10:00:00+05:30');
    await startMongo({ replicaSet: true });
    app = getApp();
    errorReports = require('../../../services/errorReports');
    opsAlert = require('../../../services/opsAlert');
  });
  after(async () => { errorReports.switchOn(false); opsAlert.setSender(null); clock.restore(); await stopMongo({ drop: true }); });
  beforeEach(async () => {
    await clearDatabase();
    dept = await factories.createDepartment({ code: 'CSE' });
    sudo = await mintAuthSession('sudo', staff);
    teacher = await mintAuthSession('teacher', staff);
    errorReports.switchOn();
    told = [];
    opsAlert.setSender(async (problem, message) => { told.push([problem, message]); });
  });
  const health = async who => request(app).get('/api/system/data-health').set((who || sudo).authHeader);
  const titles = rows => rows.map(r => r.title);

  it('lists classes with no advisor, or one who has left', async () => {
    const good = { advisorTeacherId: teacher.user._id, advisorTeacherName: 'Asha' };
    await factories.createClass(dept, { name: 'II CSE A', ...good });
    await factories.createClass(dept, { name: 'II CSE B' });
    await factories.createClass(dept, { name: 'II CSE C', advisorTeacherId: dept._id, advisorTeacherName: 'Ravi' });
    await factories.createClass(dept, { name: 'Old', status: 'archived' });
    const { status, body } = await health();
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual(titles(body.data.advisors), ['II CSE B', 'II CSE C']);
    assert.match(body.data.advisors[1].detail, /Ravi is no longer/);
    assert.equal(body.data.totals.classes, 3);
  });

  it('lists subjects nobody teaches, from the live timetable and the approved subject set', async () => {
    const cls = await factories.createClass(dept, { name: 'II CSE A', sem: '3' });
    const [maths, physics, drawing, old] = await Promise.all(['Maths', 'Physics', 'Drawing', 'Old subject'].map((name, i) =>
      factories.createSubject(dept, { name, shortForm: `S${i}`, code: `C${i}` })));
    await M.SectionTimetable.create({ classId: cls._id, className: cls.name, slots: {
      Monday_1: { day: 'Monday', period: 1, subject: 'Maths', teacher: '' },
      Monday_2: { day: 'Monday', period: 2, subject: 'Physics', teacher: 'Asha', teacherTrackId: teacher.trackId },
      Monday_3: { day: 'Monday', period: 3, subject: 'Library', activityId: 'LIB', teacher: '' }
    } });
    const set = (trackId, semester, status, list) => M.SemesterSubjectSet.create({ trackId, regulation: 'R25', deptId: dept._id, batch: '2024-2028', year: 'II', semester, status,
      classIds: [cls._id], subjects: list.map(s => ({ subjectId: s._id })) });
    await set('SET-1', 'III', 'Locked', [maths, physics, drawing]);
    await set('SET-0', 'II', 'Locked', [old]);
    const first = (await health()).body.data.subjects;
    assert.deepEqual(titles(first), ['Drawing, II CSE A', 'Maths, II CSE A']);
    assert.match(first[1].detail, /1 period a week/);
    await M.Assignment.create({ subjectId: String(drawing._id), classId: String(cls._id), teacherId: teacher.trackId });
    assert.deepEqual(titles((await health()).body.data.subjects), ['Maths, II CSE A']);
  });

  it('lists rooms without a board', async () => {
    const [a] = await Promise.all(['A101', 'A102'].map(hallNo => M.Room.create({ hallNo, capacity: 60 })));
    await M.Room.create({ hallNo: 'A103', capacity: 60, status: 'Inactive' });
    await M.SmartBoard.create({ boardName: 'B1', deviceId: 'dev-1', roomId: a._id });
    assert.deepEqual(titles((await health()).body.data.rooms), ['A102']);
  });

  it('is for Sudo Admins only and changes nothing', async () => {
    assert.equal((await health(teacher)).status, 403);
    assert.equal((await health(await mintAuthSession('hod', staff))).status, 403);
    assert.equal((await request(app).get('/api/system/data-health')).status, 401);
  });

  const failed = (over = {}, who = teacher) => request(app).post('/api/security/page-error').set(who.authHeader)
    .send({ message: "TypeError: Cannot read properties of null (reading 'x')", where: 'js/pages/a.js:12', page: '/teacher/attendance', ...over });

  it('counts the same page error once and tells the Sudo Admin at the third', async () => {
    for (let i = 0; i < 4; i++) assert.equal((await failed()).status, 200);
    const [row, ...rest] = await M.ErrorReport.find().lean();
    assert.deepEqual([rest.length, row.count, row.page], [0, 4, '/teacher/attendance']);
    assert.equal(told.length, 1);
    assert.match(told[0][1], /Data health/);
    assert.equal((await health()).body.data.errors[0].count, 4);
    clock.setTime('2026-12-25T10:00:00+05:30');
    const again = await errorReports.pageError({ message: row.message, where: row.where, page: '/x' });
    assert.deepEqual([again.count, again.today.count], [5, 1]);
    clock.setTime('2026-12-24T10:00:00+05:30');
  });

  it('keeps nothing that points at a person', async () => {
    await failed({ message: 'No student "Priya Devi" priya@college.test 9876543210 TRSTU8x7k2m9q4w1z at https://x.test/a?b=1', page: '/admin/student/q7m4x2k' });
    const text = JSON.stringify(await M.ErrorReport.findOne().lean());
    for (const part of ['Priya', 'priya@', '98765', 'TRSTU8x7', 'x.test', 'q7m4x2k', teacher.trackId]) assert.ok(!text.includes(part), part);
  });

  it('refuses strangers and odd input', async () => {
    assert.equal((await request(app).post('/api/security/page-error').send({ message: 'x', where: 'a.js:1', page: '/' })).status, 401);
    assert.equal((await failed({ where: 'https://evil.test/x.js:1' })).status, 400);
    assert.equal((await failed({ page: '/a?token=1' })).status, 400);
  });

  it('writes a crash down before stopping and tells once after the restart', async () => {
    await errorReports.crash(new TypeError('boom "Priya"'));
    const row = await M.ErrorReport.findOne({ kind: 'crash' }).lean();
    assert.match(row.message, /^TypeError: boom \(text\)$/);
    assert.match(row.where, /data-health\.test\.js:\d+$/);
    assert.equal(told.length, 0);
    assert.equal(await errorReports.tellCrashes(), 1);
    assert.equal(await errorReports.tellCrashes(), 0);
    assert.deepEqual(told.map(t => t[0]), ['crash']);
  });

  it('saves nothing until the live server switches it on', async () => {
    errorReports.switchOn(false);
    assert.equal((await failed()).status, 200);
    await errorReports.crash(new Error('x'));
    assert.equal(await M.ErrorReport.countDocuments(), 0);
  });

  it('the notice reaches the Sudo Admin and opens the page', async () => {
    const { opsNotice } = require('../../../services/notify/opsNotice');
    await opsNotice('crash', 'Muster stopped because of an error and started again.');
    const row = await M.Inbox.findOne({ recipientId: sudo.user._id }).lean();
    assert.ok(row);
    const res = await request(app).get(`/api/inbox/${row._id}/open`).set(sudo.authHeader);
    assert.equal(res.body.data && res.body.data.path, '/control/data-health', JSON.stringify(res.body));
  });
});
