'use strict';

// BUG-114 and BUG-115: a half-day leave needs cover for its own half only, by the setting academic.fnPeriods, and the search
// for a substitute looks at every period of a double class or lab.

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const mongoose = require('mongoose');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { NOW, seedScheduleWeek } = require('../../_fixtures/scheduleWeek');
const { invalidateSettingsCache, getSetting } = require('../../../utils/settingsCache');
const { getTeacherIdentity, resolveTeacherRange, invalidateProductionCache } = require('../../../utils/teacherSchedule');
const { invalidateEffectiveCache } = require('../../../services/timetableEffective');
const { getLeaveAffectedSlotsWithCandidates } = require('../../../services/substitutionSyncService');
const M = require('../../../models');

const TUESDAY = '2026-12-29'; // Anu: II CSE A periods 1, 3 and 4, II CSE B period 6
const WEDNESDAY = '2026-12-30'; // Anu: II CSE B period 2, a double in II CSE A in periods 5 and 6

describe('Cover for half a day and for whole blocks', () => {
  let clock, app, w;

  before(async () => {
    clock = freezeIST(NOW);
    await startMongo({ replicaSet: true });
    await mongoose.connection.db.admin().command({ setParameter: 1, ttlMonitorEnabled: false });
    app = getApp();
  });
  after(async () => {
    if (clock) clock.restore();
    await stopMongo({ drop: true });
  });
  beforeEach(async () => {
    await clearDatabase();
    w = await seedScheduleWeek();
    invalidateSettingsCache('academic');
  });

  const call = (method, url, body) => {
    const req = request(app)[method](url).set(w.anu.authHeader);
    return body ? req.send(body) : req;
  };
  const cover = (date, periodNumber) => ({
    date, day: date === TUESDAY ? 'Tuesday' : 'Wednesday', periodNumber, substituteTeacherTrackId: w.bala.trackId, substituteTeacherName: 'Bala Kumar', substituteTeacherId: String(w.bala.user._id),
  });
  const affected = async (date, slot) => {
    const res = await call('get', `/api/leave/affected-slots?fromDate=${date}&toDate=${date}&slot=${slot}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.affectedSlots;
  };
  const forenoonIs = async (fnPeriods) => {
    await M.Settings.updateOne({ key: 'academic' }, { $set: { key: 'academic', value: { ...(await getSetting('academic')), fnPeriods } } }, { upsert: true });
    invalidateSettingsCache('academic');
  };

  for (const [slot, coverage, own, other] of [['FN', 'fn', [1, 3, 4], [6]], ['AN', 'an', [6], [1, 3, 4]]]) {
    it(`the form lists only the ${slot} classes`, async () => {
      assert.deepEqual((await affected(TUESDAY, slot)).map((s) => s.periodNumber), own);
    });

    for (const [url, extra] of [['/api/leave/teacher/apply', { slot, category: 'Leave' }], ['/api/leave/faculty', { coverage }]]) {
      const apply = (periods) => call('post', url, {
        leaveType: 'Casual Leave', fromDate: TUESDAY, toDate: TUESDAY, reason: 'Family function', substitutions: periods.map((p) => cover(TUESDAY, p)), ...extra,
      });

      it(`${url} takes a ${slot} leave with cover for its own classes`, async () => {
        const res = await apply(own);
        assert.equal(res.status, 201, JSON.stringify(res.body));
        assert.deepEqual(res.body.leaveRequest.substitutions.map((s) => s.periodNumber), own);
      });

      it(`${url} still asks for the ${slot} classes that have no cover, and names only those`, async () => {
        const res = await apply(other);
        assert.equal(res.status, 400);
        for (const p of own) assert.match(res.body.error, new RegExp(`P${p}\\b`));
        for (const p of other) assert.doesNotMatch(res.body.error, new RegExp(`P${p}\\b`));
      });
    }
  }

  it('a double that runs over the middle of the day needs cover for the half on leave only', async () => {
    await forenoonIs(5);
    const [, fn] = await affected(WEDNESDAY, 'FN');
    assert.deepEqual([fn.periodNumber, fn.span, fn.start, fn.end], [5, 1, '13:00', '13:45']);
    const [an] = await affected(WEDNESDAY, 'AN');
    assert.deepEqual([an.periodNumber, an.span, an.start, an.end], [6, 1, '13:45', '14:30']);
    const res = await call('post', '/api/leave/teacher/apply', {
      leaveType: 'Casual Leave', category: 'Leave', slot: 'FN', fromDate: WEDNESDAY, toDate: WEDNESDAY, reason: 'Family function', substitutions: [cover(WEDNESDAY, 2), cover(WEDNESDAY, 5)],
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.deepEqual(res.body.leaveRequest.substitutions.map((s) => s.periodNumber), [2, 5]);
  });

  it('an approved forenoon leave leaves the afternoon classes with the teacher, in the schedule and in the HOD list', async () => {
    await M.TeacherLeaveRequest.create({
      requestId: 'FL-1', teacherId: w.anu.user._id, teacherTrackId: w.anu.trackId, teacherName: 'Anu Raman', deptId: w.dept._id, deptCode: 'CSE', category: 'Leave', leaveType: 'Casual Leave',
      slot: 'FN', coverage: 'fn', fromDate: TUESDAY, toDate: TUESDAY, dates: [TUESDAY], daysCount: 0.5, reason: 'x', status: 'Approved',
    });
    await forenoonIs(3);
    invalidateProductionCache(); invalidateEffectiveCache();
    const [day] = await resolveTeacherRange(await getTeacherIdentity({ trackId: w.anu.trackId }, w.anu.trackId), TUESDAY, TUESDAY);
    assert.deepEqual(day.slots.filter((s) => s.status === 'leave').map((s) => s.periodNumber), [1, 3]);
    const listed = await getLeaveAffectedSlotsWithCandidates({ leaveReq: await M.TeacherLeaveRequest.findOne({ requestId: 'FL-1' }).lean() });
    assert.deepEqual(listed.map((s) => s.periodNumber), [1, 3]);
  });

  const leaveOf = (slot, more) => M.TeacherLeaveRequest.create({
    requestId: 'FL-2', teacherId: w.anu.user._id, teacherTrackId: w.anu.trackId, teacherName: w.anu.user.fullName, deptId: w.dept._id, deptCode: 'CSE', category: 'Leave', leaveType: 'Casual Leave',
    slot, coverage: slot.toLowerCase(), fromDate: TUESDAY, toDate: TUESDAY, dates: [TUESDAY], daysCount: 0.5, reason: 'x', ...more,
  });
  for (const [slot, own] of [['FN', [1, 3, 4]], ['AN', [6]]]) {
    it(`the HOD inbox lists only the ${slot} classes of a ${slot} leave as uncovered`, async () => {
      await leaveOf(slot, { status: 'pending_hod' });
      const res = await request(app).get('/api/controller/inbox').set(w.hod.authHeader);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const item = res.body.items.find((i) => i.type === 'faculty_leave');
      assert.deepEqual(item.context.substitutions.map((s) => s.periodNumber), own);
      assert.equal(item.context.uncoveredCount, own.length);
    });

    it(`the timetable dashboard and the dated class view miss a teacher only in the ${slot} classes of a ${slot} leave`, async () => {
      await leaveOf(slot, { status: 'Approved' });
      invalidateProductionCache(); invalidateEffectiveCache();
      const board = await request(app).get(`/api/timetable/dashboard-cockpit?date=${TUESDAY}`).set(w.sudo.authHeader);
      assert.equal(board.status, 200, JSON.stringify(board.body));
      const periods = (list) => list.map((s) => Number(s.periodNumber || s.period)).sort();
      assert.deepEqual(periods(board.body.data.disruptions.uncoveredSlots), own);
      const view = await request(app).get(`/api/timetable/section/${w.clsA._id}/substitution-overlay?from=${TUESDAY}&to=${TUESDAY}`).set(w.sudo.authHeader);
      assert.equal(view.status, 200, JSON.stringify(view.body));
      const { slots } = view.body.data;
      assert.deepEqual(periods(slots.filter((s) => s.status === 'needs_substitute')), own.filter((p) => p !== 6)); // period 6 is in II CSE B
    });
  }

  it('a student on leave for the forenoon is not marked absent in the afternoon', async () => {
    const student = await M.Student.findOne({ classId: w.clsA._id }).lean();
    assert.ok(student, 'the fixture has a student in II CSE A');
    await M.LeaveRequest.create({
      requestId: 'SL-1', studentId: student._id, studentTrackId: student.trackId, studentName: student.fullName, studentRegNo: student.registerNo || '731621104001', classId: w.clsA._id, className: 'II CSE A',
      category: 'Leave', leaveType: 'Casual Leave', slot: 'FN', coverage: 'fn', fromDate: WEDNESDAY, toDate: WEDNESDAY, dates: [WEDNESDAY], daysCount: 0.5, reason: 'x', status: 'Approved',
    });
    await forenoonIs(3);
    const res = await call('get', `/api/leave/approved-for-date?classId=${w.clsA._id}&date=${WEDNESDAY}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual([res.body[0].slot, res.body[0].fnPeriods], ['FN', 3]);
  });

  describe('BUG-055 the week view of a block that is covered in part', () => {
    const week = async (who) => {
      const res = await request(app).get(`/api/mxm/published/faculty/week?date=${WEDNESDAY}`).set(who.authHeader);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body.data.days.find((d) => d.date === WEDNESDAY).slots
        .filter((s) => s.className === 'II CSE A').map((s) => `${s.periodNumbers.join('+')} ${s.role} ${s.status} ${s.start}-${s.blockEnd}`);
    };
    const accept = async (periods) => {
      const leave = await M.TeacherLeaveRequest.create({
        requestId: 'FL-9', teacherId: w.anu.user._id, teacherTrackId: w.anu.trackId, teacherName: 'Anu Raman', category: 'Leave', leaveType: 'Casual Leave', slot: 'Full Day', coverage: 'full_day',
        fromDate: WEDNESDAY, toDate: WEDNESDAY, dates: [WEDNESDAY], daysCount: 1, reason: 'x', status: 'Pending',
        substitutions: periods.map((p) => ({ ...cover(WEDNESDAY, p), classId: w.clsA._id, className: 'II CSE A', subjectName: 'Maths', status: 'pending' })),
      });
      for (const s of leave.substitutions) {
        const res = await request(app).post(`/api/substitution/${s._id}/accept`).set(w.bala.authHeader).send({ leaveId: String(leave._id) });
        assert.equal(res.status, 200, JSON.stringify(res.body));
      }
    };

    for (const [taken, sub, owner] of [
      [[5], ['5 substitute scheduled 13:00-13:45'], ['5 owner substituted 13:00-13:45', '6 owner scheduled 13:45-14:30']],
      [[6], ['6 substitute scheduled 13:45-14:30'], ['5 owner scheduled 13:00-13:45', '6 owner substituted 13:45-14:30']],
      [[5, 6], ['5+6 substitute scheduled 13:00-14:30'], ['5+6 owner substituted 13:00-14:30']],
    ]) {
      it(`cover for period ${taken.join(' and ')}`, async () => {
        await accept(taken);
        assert.deepEqual(await week(w.bala), sub);
        assert.deepEqual(await week(w.anu), owner);
      });
    }
  });

  describe('search for a substitute', () => {
    const free = async (query) => {
      const res = await call('get', `/api/leave/substitutes/available?date=${WEDNESDAY}&${query}`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body.availableTeachers.map((t) => t.trackId);
    };

    it('offers only teachers who are free in all periods of the block', async () => {
      const row = await M.SectionTimetable.findOne({ classId: w.clsB._id }).lean();
      await M.SectionTimetable.updateOne({ _id: row._id }, { $set: { slots: { ...row.slots, Wed_6: { ...row.slots.Tue_1, day: 'Wednesday', period: 6 } } } });
      invalidateProductionCache(); invalidateEffectiveCache();
      assert.ok((await free('periodNumber=5')).includes(w.other.trackId), 'Chitra is free in period 5');
      const both = await free('periods=5,6');
      assert.ok(!both.includes(w.other.trackId), 'but teaches in period 6');
      assert.ok(both.includes(w.bala.trackId));
    });

    it('a teacher on leave for the forenoon can cover the afternoon', async () => {
      await M.TeacherLeaveRequest.create({
        requestId: 'FL-2', teacherId: w.bala.user._id, teacherTrackId: w.bala.trackId, teacherName: 'Bala Kumar', category: 'Leave', leaveType: 'Casual Leave',
        slot: 'FN', coverage: 'fn', fromDate: WEDNESDAY, toDate: WEDNESDAY, dates: [WEDNESDAY], daysCount: 0.5, reason: 'x', status: 'Approved',
      });
      assert.ok(!(await free('periodNumber=4')).includes(w.bala.trackId));
      assert.ok(!(await free('periods=4,5')).includes(w.bala.trackId));
      assert.ok((await free('periods=5,6')).includes(w.bala.trackId));
    });
  });
});
