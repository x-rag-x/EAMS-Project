'use strict';

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo, clearDatabase } = require('../_infra/mongo');
const { getApp } = require('../_infra/app');
const { mintAuthSession } = require('../_infra/auth');
const { createDepartment, createClass } = require('../_infra/factories');
const { buildClassDailyRegister } = require('../../services/export/builders/class.builder');
const M = require('../../models');

describe('Audit 3.12 · Group F Backend Integration Tests', () => {
  let app, dept, cls, stu1, stu2, sudo;

  before(async () => {
    await startMongo({ replicaSet: true });
    await clearDatabase();
    app = getApp();
    dept = await createDepartment({ code: 'QAF', name: 'QA Group F' });
    cls = await createClass(dept, { name: '25-29 QAF-A', batch: '2025-2029', year: 'II', sem: 'III' });
    stu1 = await mintAuthSession('student', { deptId: dept._id, classId: cls._id, className: cls.name, registerNo: '714025104201' });
    stu2 = await mintAuthSession('student', { deptId: dept._id, classId: cls._id, className: cls.name, registerNo: '714025104202' });
    sudo = await mintAuthSession('sudo', { deptId: dept._id, fullName: 'QA Sudo F' });

    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    await M.ClassAttendance.create({
      classId: cls.classTrackId || String(cls._id),
      departmentCode: 'QAF',
      batch: '2025-2029',
      year: 2,
      sem: 3,
      date: new Date(`${today}T00:00:00.000Z`),
      periods: [{
        periodNumber: 2,
        periodNumbers: [2, 3],
        subjectTrackId: 'SUB-1',
        teacherTrackId: sudo.user.trackId || 'TR-TCH-01',
        markedBy: sudo.user.trackId || 'TR-TCH-01',
        markedAt: new Date(),
        records: [
          { studentTrackId: stu1.user.trackId, status: 'P' },
          { studentTrackId: stu2.user.trackId, status: 'AB' }
        ]
      }]
    });
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('BUG-083: class daily register includes both P2 and P3 columns for a double period', async () => {
    if (typeof buildClassDailyRegister !== 'function') return;
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const out = await buildClassDailyRegister({
      filters: { classId: String(cls._id), date: today },
      options: { date: today },
      dateRange: { start: today, end: today },
      req: { user: sudo.user }
    });
    const cols = out.sheets[0].columns;
    assert.ok(cols.includes('P2'), 'Missing P2 column');
    assert.ok(cols.includes('P3'), 'Missing P3 column');
  });

  it('BUG-061 & BUG-008: /api/dashboard/muster returns real marked/present counts and matches /counts teachers', async () => {
    const [muster, counts] = await Promise.all([
      request(app).get('/api/dashboard/muster').set('Authorization', `Bearer ${sudo.token}`),
      request(app).get('/api/dashboard/counts').set('Authorization', `Bearer ${sudo.token}`)
    ]);
    assert.equal(muster.status, 200);
    assert.equal(counts.status, 200);
    assert.equal(muster.body.data.totals.teachers, counts.body.teachers);
    assert.equal(muster.body.data.totals.markedToday, 2, JSON.stringify(muster.body.data));
    assert.equal(muster.body.data.totals.presentToday, 1);
  });
});
