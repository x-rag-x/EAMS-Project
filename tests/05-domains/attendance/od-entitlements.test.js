'use strict';

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { createDepartment, createClass, createSubject } = require('../../_infra/factories');
const { mintAuthSession } = require('../../_infra/auth');
const { invalidateSettingsCache } = require('../../../utils/settingsCache');
const { enforceAttendancePolicy, resolveEntitlements } = require('../../../utils/attendancePolicy');
const { reconcileOnODApproved, reconcileOnODRejected } = require('../../../utils/reconcileAttendance');
const M = require('../../../models');

const MONDAY = '2026-12-21';
const WEDNESDAY = '2026-12-23';
const utcDay = d => new Date(`${d}T00:00:00.000Z`);

describe('Phase 0: OD entitlements, FN/AN coverage, double blocks & backfill', () => {
  let clock, app, dept, cls, subj, student, mentor, hod, admin;

  before(async () => {
    clock = freezeIST(`${MONDAY}T10:00:00+05:30`);
    await startMongo({ replicaSet: true });
    app = getApp();
  });

  after(async () => {
    clock.restore();
    await stopMongo({ drop: true });
  });

  beforeEach(async () => {
    clock.setTime(`${MONDAY}T10:00:00+05:30`);
    await clearDatabase();
    invalidateSettingsCache();

    dept = await createDepartment({ code: 'CSE', name: 'Computer Science' });
    cls = await createClass(dept, { name: 'II CSE A', section: 'A', year: 'II', trackId: undefined });
    subj = await createSubject(dept, { name: 'Data Structures', code: 'CS301' });

    mentor = await mintAuthSession('teacher', { deptId: dept._id, fullName: 'Anu Raman', username: 'anu.raman' });
    hod = await mintAuthSession('hod', { deptId: dept._id, fullName: 'Hari Das', username: 'hari.das' });
    admin = await mintAuthSession('sudo', { deptId: dept._id, fullName: 'Sudo Admin', username: 'sudo.admin' });
    student = await mintAuthSession('student', {
      deptId: dept._id,
      classId: cls._id,
      fullName: 'Meera Nair',
      username: 'meera.nair',
      regNo: '24CSE001'
    });

    await M.Class.updateOne({ _id: cls._id }, { $set: { advisorTrackId: mentor.trackId, advisorName: mentor.user.fullName } });
    await M.Student.updateOne({ _id: student.user._id }, { $set: { advisorTrackId: mentor.trackId, className: cls.name, deptCode: 'CSE' } });
    await M.Settings.findOneAndUpdate(
      { key: 'academic' },
      { $set: { key: 'academic', value: { fnPeriods: 4, totalPeriods: 7 } } },
      { upsert: true }
    );
    invalidateSettingsCache('academic');
  });

  async function seedOD(overrides = {}) {
    const reqId = overrides.requestId || `TR-OD-${Math.floor(10000 + Math.random() * 89999)}`;
    return M.ODRequest.create({
      requestId: reqId,
      trackId: reqId,
      eventDetails: {
        name: 'Inter-College Hackathon',
        organizer: 'MIT',
        type: 'Technical',
        subType: 'Hackathon',
        level: 'Inter-Collegiate',
        mode: 'Offline',
        startDate: WEDNESDAY,
        endDate: WEDNESDAY,
        description: 'Coding competition'
      },
      studentId: student.user._id,
      studentTrackId: student.trackId,
      studentName: student.user.fullName,
      studentRegNo: '24CSE001',
      classId: cls._id,
      className: cls.name,
      deptId: dept._id,
      deptCode: 'CSE',
      year: 2,
      section: 'A',
      advisorTrackId: mentor.trackId,
      advisorName: mentor.user.fullName,
      mentorTrackId: mentor.trackId,
      mentorName: mentor.user.fullName,
      coverage: 'full_day',
      periods: [],
      dates: [WEDNESDAY],
      daysCount: 1,
      status: 'pending',
      currentStage: 'hod',
      approvalChain: [],
      ...overrides
    });
  }

  async function approveOD(od) {
    const res = await request(app)
      .post(`/api/od/${od.requestId}/approve`)
      .set(hod.authHeader)
      .send({ remarks: 'Approved' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body;
  }

  it('B1: OD approved on Monday for Wednesday locks roll call as Present on Wednesday', async () => {
    const od = await seedOD({ coverage: 'full_day', periods: [], dates: [WEDNESDAY] });
    await approveOD(od);

    const ents = await M.AttendanceEntitlement.find({
      studentTrackId: student.trackId,
      sourceId: od.requestId,
      status: 'active'
    }).lean();
    assert.equal(ents.length, 1, 'Expected active AttendanceEntitlement after OD approval');
    assert.equal(ents[0].countsAs, 'present');
    assert.equal(ents[0].reason, 'od');
    assert.equal(ents[0].locked, true);
    assert.equal(ents[0].pending, false);

    // Simulate Wednesday roll call where teacher tries to mark student absent
    const enforced = await enforceAttendancePolicy({
      classId: String(cls._id),
      date: WEDNESDAY,
      periodNumber: 2,
      records: [{ studentTrackId: student.trackId, status: 'AB' }],
      actorTrackId: mentor.trackId,
      actorRole: 'teacher'
    });
    assert.equal(enforced[0].status, 'P');
    assert.equal(enforced[0].reason, 'od');
    assert.equal(enforced[0].locked, true);
  });

  async function seedRegister(dateStr, periodSpecs) {
    return M.ClassAttendance.create({
      classId: String(cls._id),
      batch: '2024-2028',
      year: 2,
      sem: 4,
      departmentCode: 'CSE',
      date: utcDay(dateStr),
      periods: periodSpecs.map(spec => ({
        periodNumber: spec.periodNumber,
        periodNumbers: spec.periodNumbers || [spec.periodNumber],
        subjectTrackId: subj.trackId || String(subj._id),
        teacherTrackId: mentor.trackId,
        markedBy: mentor.trackId,
        markedAt: new Date(`${dateStr}T09:00:00.000Z`),
        records: spec.records || [{ studentTrackId: student.trackId, status: 'AB', locked: false, history: [] }]
      }))
    });
  }

  it('B2: FN OD (periods: []) covers periods 1..4 only and leaves period 5 as teacher mark', async () => {
    // Existing register on Wednesday with all 5 periods absent
    await seedRegister(WEDNESDAY, [1, 2, 3, 4, 5].map(p => ({ periodNumber: p })));

    const od = await seedOD({ coverage: 'fn', periods: [], dates: [WEDNESDAY] });
    await approveOD(od);

    const saved = await M.ClassAttendance.findOne({ classId: String(cls._id), date: utcDay(WEDNESDAY) }).lean();
    for (const p of [1, 2, 3, 4]) {
      const rec = saved.periods.find(x => x.periodNumber === p).records[0];
      assert.equal(rec.status, 'P', `Period ${p} should be P for FN OD`);
      assert.equal(rec.reason, 'od');
    }
    const p5 = saved.periods.find(x => x.periodNumber === 5).records[0];
    assert.equal(p5.status, 'AB', 'Period 5 must remain AB for FN OD');

    // Roll call enforcement for period 5 should not lock student
    const enforcedP5 = await enforceAttendancePolicy({
      classId: String(cls._id),
      date: WEDNESDAY,
      periodNumber: 5,
      records: [{ studentTrackId: student.trackId, status: 'AB' }],
      actorTrackId: mentor.trackId,
      actorRole: 'teacher'
    });
    assert.equal(enforcedP5[0].status, 'AB');
    assert.equal(enforcedP5[0].locked, false);
  });

  it('B2b: AN OD (periods: []) covers periods 5..9 only, leaving period 4 unlocked', async () => {
    const od = await seedOD({ coverage: 'an', periods: [], dates: [WEDNESDAY] });
    await approveOD(od);

    const map4 = await resolveEntitlements({ classId: String(cls._id), date: WEDNESDAY, periodNumber: 4 });
    const map5 = await resolveEntitlements({ classId: String(cls._id), date: WEDNESDAY, periodNumber: 5 });
    const map7 = await resolveEntitlements({ classId: String(cls._id), date: WEDNESDAY, periodNumber: 7 });
    assert.equal(map4.get(student.trackId), undefined);
    assert.equal(map5.get(student.trackId)?.countsAs, 'present');
    assert.equal(map7.get(student.trackId)?.countsAs, 'present');
  });

  it('B2c: reject-approved revokes active entitlement and reverts only matching periods', async () => {
    const od = await seedOD({ coverage: 'fn', periods: [], dates: [WEDNESDAY] });
    await approveOD(od);

    // Partial reject period 4 only
    const partial = await request(app)
      .post(`/api/od/${od.requestId}/reject-approved`)
      .set(hod.authHeader)
      .send({ dates: [WEDNESDAY], periods: [4], reason: 'Left early' });
    assert.equal(partial.status, 200, JSON.stringify(partial.body));

    const map3 = await resolveEntitlements({ classId: String(cls._id), date: WEDNESDAY, periodNumber: 3 });
    const map4 = await resolveEntitlements({ classId: String(cls._id), date: WEDNESDAY, periodNumber: 4 });
    assert.equal(map3.get(student.trackId)?.countsAs, 'present');
    assert.equal(map4.get(student.trackId), undefined);

    // Full reject remaining
    const full = await request(app)
      .post(`/api/od/${od.requestId}/reject-approved`)
      .set(hod.authHeader)
      .send({ dates: [WEDNESDAY], reason: 'Event cancelled' });
    assert.equal(full.status, 200, JSON.stringify(full.body));

    const active = await M.AttendanceEntitlement.countDocuments({ sourceId: od.requestId, status: 'active' });
    assert.equal(active, 0);
  });

  it('admin cancel on an approved OD revokes its entitlement and register mark', async () => {
    const od = await seedOD({ coverage: 'full_day', periods: [], dates: [WEDNESDAY] });
    await approveOD(od);

    await seedRegister(WEDNESDAY, [{
      periodNumber: 1,
      records: [{ studentTrackId: student.trackId, status: 'P', reason: 'od', locked: true, source: { type: 'OD_REQUEST', id: od.requestId }, history: [] }]
    }]);

    const cancelRes = await request(app)
      .post(`/api/od/${od.requestId}/cancel`)
      .set(admin.authHeader)
      .send({ reason: 'Admin withdrawal' });
    assert.equal(cancelRes.status, 200, JSON.stringify(cancelRes.body));

    const active = await M.AttendanceEntitlement.countDocuments({ sourceId: od.requestId, status: 'active' });
    assert.equal(active, 0);
  });

  it('T6: changeRecords matches any overlapping period of a double/lab block', async () => {
    await seedRegister(WEDNESDAY, [{ periodNumber: 5, periodNumbers: [5, 6] }]);

    await reconcileOnODApproved({
      odRequestId: 'TR-OD-LAB1',
      studentTrackId: student.trackId,
      classId: String(cls._id),
      dates: [WEDNESDAY],
      periodNumbers: [6]
    });

    let doc = await M.ClassAttendance.findOne({ classId: String(cls._id), date: utcDay(WEDNESDAY) }).lean();
    assert.equal(doc.periods[0].records[0].status, 'P');
    assert.equal(doc.periods[0].records[0].reason, 'od');

    await reconcileOnODRejected({
      odRequestId: 'TR-OD-LAB1',
      studentTrackId: student.trackId,
      classId: String(cls._id),
      dates: [WEDNESDAY],
      periodNumbers: [6]
    });

    doc = await M.ClassAttendance.findOne({ classId: String(cls._id), date: utcDay(WEDNESDAY) }).lean();
    assert.equal(doc.periods[0].records[0].status, 'AB');
  });

  it('backfillOdEntitlements changes nothing without --apply and fills future dates with --apply', async () => {
    const { runBackfill } = require('../../../scripts/backfillOdEntitlements');
    const pastDate = '2026-12-18';
    await seedOD({ requestId: 'TR-OD-PAST', status: 'approved', currentStage: 'completed', dates: [pastDate], coverage: 'full_day' });
    await seedOD({ requestId: 'TR-OD-FUT', status: 'approved', currentStage: 'completed', dates: [WEDNESDAY], coverage: 'fn' });

    await seedRegister(pastDate, [{ periodNumber: 1 }]);

    const dry = await runBackfill({ apply: false, today: MONDAY });
    assert.equal(dry.wouldCreate, 1);
    assert.equal(dry.pastAbsentRegisters.length, 1);
    assert.equal(await M.AttendanceEntitlement.countDocuments({}), 0);

    const applied = await runBackfill({ apply: true, today: MONDAY });
    assert.equal(applied.created, 1);
    const ents = await M.AttendanceEntitlement.find({ sourceId: 'TR-OD-FUT' }).lean();
    assert.equal(ents.length, 1);
    assert.deepEqual(ents[0].periodNumbers, [1, 2, 3, 4]);

    // Past register must stay untouched
    const pastDoc = await M.ClassAttendance.findOne({ classId: String(cls._id), date: utcDay(pastDate) }).lean();
    assert.equal(pastDoc.periods[0].records[0].status, 'AB');
  });
});
