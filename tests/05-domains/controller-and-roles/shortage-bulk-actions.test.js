'use strict';

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const mongoose = require('mongoose');
const { freezeIST } = require('../../_infra/clock');
const { seedControllerHub } = require('../../_fixtures/controllerHub');
const M = require('../../../models');

describe('Controller · Shortage Bulk Actions (adjust / revert / notify-advisors)', () => {
  let app, hub, stuCse, stuEce, clock;

  before(async () => {
    await startMongo({ replicaSet: true });
    // The database has the real date, and would throw away the sign-ins of this day once it has passed
    await mongoose.connection.db.admin().command({ setParameter: 1, ttlMonitorEnabled: false });
    clock = freezeIST('2026-12-21T10:00:00+05:30');
    app = getApp();
    hub = await seedControllerHub();

    stuCse = await M.Student.create({
      trackId: 'TR-ADJ-CSE1',
      fullName: 'Logesh R',
      registerNo: '714025104128',
      username: 'logesh_adj',
      password: 'TestOnlyPassword123!',
      class: 'II-CSE-A',
      classId: hub.clsCse._id,
      deptId: hub.cse._id,
      deptCode: 'CSE',
      department: 'CSE'
    });
    stuEce = await M.Student.create({
      trackId: 'TR-ADJ-ECE1',
      fullName: 'Priya E',
      registerNo: '714025204001',
      username: 'priya_adj',
      password: 'TestOnlyPassword123!',
      class: 'II-ECE-A',
      classId: hub.clsEce._id,
      deptId: hub.ece._id,
      deptCode: 'ECE',
      department: 'ECE'
    });

    await M.StudentAttendance.create([
      {
        studentTrackId: stuCse.trackId,
        batch: '2025-2029',
        departmentCode: 'CSE',
        classId: String(hub.clsCse._id),
        overallPercentage: 50,
        records: [{ subjectTrackId: 'SUB-1', sem: 3, classesHeld: 20, classesAttended: 10, updatedAt: new Date() }]
      },
      {
        studentTrackId: stuEce.trackId,
        batch: '2025-2029',
        departmentCode: 'ECE',
        classId: String(hub.clsEce._id),
        overallPercentage: 50,
        records: [{ subjectTrackId: 'SUB-2', sem: 3, classesHeld: 20, classesAttended: 10, updatedAt: new Date() }]
      }
    ]);

    // The registers of this academic year: 10 of 20 periods for both
    for (const [cls, student] of [[hub.clsCse, stuCse], [hub.clsEce, stuEce]]) {
      await M.ClassAttendance.create(['14', '15', '16', '17'].map((day, i) => ({
        batch: '2025-2029', year: 2, sem: 3, classId: String(cls._id), departmentCode: student.deptCode || 'CSE', date: new Date(`2026-12-${day}T00:00:00+05:30`),
        periods: [{ periodNumbers: [1, 2, 3, 4, 5], subjectTrackId: 'SUB-1', teacherTrackId: 'TR-T', markedBy: 'QA', markedAt: new Date(), records: [{ studentTrackId: student.trackId, status: i < 2 ? 'P' : 'AB' }] }]
      })));
    }

    // Pre-existing dispute bonus must survive revert of ADMIN_MANUAL
    await M.AttendanceAdjustment.create({
      studentId: stuCse._id,
      studentTrackId: stuCse.trackId,
      semester: 3,
      deltaPct: 2,
      kind: 'DISPUTE_BONUS',
      reason: 'Accepted dispute bonus',
      appliedBy: 'System'
    });
  });

  after(async () => {
    if (clock) clock.restore();
    await stopMongo({ drop: true });
  });

  it('rejects Acting HOD from adjusting attendance (403)', async () => {
    const res = await request(app)
      .post('/api/controller/defaulters/adjust')
      .set(hub.actingCse.authHeader)
      .send({
        studentTrackIds: [stuCse.trackId],
        mode: 'target',
        targetPct: 75,
        reason: 'Attempt by acting HOD'
      });
    assert.equal(res.status, 403);
  });

  it('rejects HOD adjusting another department student (403)', async () => {
    const res = await request(app)
      .post('/api/controller/defaulters/adjust')
      .set(hub.hodCse.authHeader)
      .send({
        studentTrackIds: [stuEce.trackId],
        mode: 'target',
        targetPct: 75,
        reason: 'Cross-department attempt'
      });
    assert.equal(res.status, 403);
  });

  it('rejects short reason (<5 chars) via Zod validation (400)', async () => {
    const res = await request(app)
      .post('/api/controller/defaulters/adjust')
      .set(hub.hodCse.authHeader)
      .send({
        studentTrackIds: [stuCse.trackId],
        mode: 'target',
        targetPct: 75,
        reason: 'ok'
      });
    assert.equal(res.status, 400);
  });

  it('resets CSE student to 75% via non-destructive AttendanceAdjustment and clears Shortage', async () => {
    // Before: raw 50% + 2% dispute = 52%
    const beforeDef = await request(app)
      .get('/api/controller/defaulters')
      .set(hub.hodCse.authHeader);
    assert.equal(beforeDef.status, 200);
    const row = beforeDef.body.defaulters.find(d => d.studentTrackId === stuCse.trackId);
    assert.ok(row, 'CSE student should be in defaulters initially');
    assert.equal(row.rawPct, 50);
    assert.equal(row.pct, 52);
    assert.equal(row.adjustmentPct, 2);

    const adjRes = await request(app)
      .post('/api/controller/defaulters/adjust')
      .set(hub.hodCse.authHeader)
      .send({
        studentTrackIds: [stuCse.trackId],
        mode: 'target',
        targetPct: 75,
        reason: 'Approved medical condonation reset to 75%'
      });
    assert.equal(adjRes.status, 200);
    assert.equal(adjRes.body.ok, true);
    assert.equal(adjRes.body.data.updatedCount, 1);
    assert.equal(adjRes.body.data.results[0].deltaPct, 23);
    assert.equal(adjRes.body.data.results[0].newPct, 75);

    // Cleared from <75% Shortage list
    const afterDef = await request(app)
      .get('/api/controller/defaulters')
      .set(hub.hodCse.authHeader);
    assert.equal(afterDef.status, 200);
    assert.equal(afterDef.body.defaulters.find(d => d.studentTrackId === stuCse.trackId), undefined);

    // Eligible in Exam eligibility
    const elig = await request(app)
      .get('/api/controller/exam-eligibility?band=eligible')
      .set(hub.hodCse.authHeader);
    assert.equal(elig.status, 200);
    const eRow = elig.body.students.find(s => s.studentTrackId === stuCse.trackId);
    assert.ok(eRow, 'Reset student should appear as eligible');
    assert.equal(eRow.pct, 75);
    assert.equal(eRow.rawPct, 50);
  });

  it('reverts only ADMIN_MANUAL adjustments and preserves DISPUTE_BONUS', async () => {
    const revRes = await request(app)
      .post('/api/controller/defaulters/revert-adjustments')
      .set(hub.hodCse.authHeader)
      .send({
        studentTrackIds: [stuCse.trackId],
        reason: 'Reverting mistaken manual adjustment'
      });
    assert.equal(revRes.status, 200);
    assert.equal(revRes.body.data.revertedCount, 1);

    const remaining = await M.AttendanceAdjustment.find({ studentTrackId: stuCse.trackId }).lean();
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].kind, 'DISPUTE_BONUS');
    assert.equal(remaining[0].deltaPct, 2);

    const afterRev = await request(app)
      .get('/api/controller/defaulters')
      .set(hub.hodCse.authHeader);
    const row = afterRev.body.defaulters.find(d => d.studentTrackId === stuCse.trackId);
    assert.ok(row);
    assert.equal(row.pct, 52);
  });

  it('supports notify-advisors within scope and enforces cross-dept check', async () => {
    const cross = await request(app)
      .post('/api/controller/defaulters/notify-advisors')
      .set(hub.hodCse.authHeader)
      .send({ studentTrackIds: [stuEce.trackId] });
    assert.equal(cross.status, 403);

    const ok = await request(app)
      .post('/api/controller/defaulters/notify-advisors')
      .set(hub.hodCse.authHeader)
      .send({ studentTrackIds: [stuCse.trackId], customNote: 'Follow up this week' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.ok, true);
  });
});
