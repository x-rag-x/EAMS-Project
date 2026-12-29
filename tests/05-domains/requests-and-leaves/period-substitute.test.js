'use strict';

// A teacher asks a colleague to take single periods: POST /api/leave/teacher/apply for "Specific Periods", sent by
// "Get a substitute" in My Schedule and by the leave form.

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const mongoose = require('mongoose');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { NOW, seedScheduleWeek } = require('../../_fixtures/scheduleWeek');
const { mintAuthSession } = require('../../_infra/auth');
const { getTeacherIdentity, resolveTeacherRange } = require('../../../utils/teacherSchedule');
const M = require('../../../models');

const TUESDAY = '2026-12-29'; // Anu: II CSE A periods 1, 3 and 4, II CSE B period 6
const WEDNESDAY = '2026-12-30'; // Anu: II CSE B period 2, a double in II CSE A in periods 5 and 6
const SATURDAY = '2026-12-26'; // a working Saturday that follows Monday: Anu has period 1

describe('Substitute for single periods', () => {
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
    clock.setTime(NOW);
    await clearDatabase();
    w = await seedScheduleWeek();
  });

  const call = (who, method, url, body) => {
    const req = request(app)[method](url).set(who.authHeader);
    return body ? req.send(body) : req;
  };
  const forBala = (periodNumber) => ({
    date: TUESDAY, day: 'Tuesday', periodNumber, classId: String(w.clsA._id), className: w.clsA.name, subjectName: w.ds.name, hallNo: 'LH-204',
    substituteTeacherTrackId: w.bala.trackId, substituteTeacherName: 'Bala Kumar', substituteTeacherId: String(w.bala.user._id),
  });
  const ask = (extra = {}) => call(w.anu, 'post', '/api/leave/teacher/apply', {
    category: 'Permission', leaveType: 'Casual Leave', slot: 'periods', periods: [3, 4], fromDate: TUESDAY, toDate: TUESDAY,
    reason: 'Meeting with the Principal', substitutions: [forBala(3), forBala(4)], ...extra,
  });

  it('saves the request with its periods and without using up leave days', async () => {
    const res = await ask();
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const saved = await M.TeacherLeaveRequest.findOne({ requestId: res.body.requestId }).lean();
    assert.equal(saved.coverage, 'periods');
    assert.deepEqual(saved.periods, [3, 4]);
    assert.equal(saved.daysCount, 0);
    assert.deepEqual(saved.substitutions.map(s => [s.periodNumber, s.substituteTeacherTrackId, s.status]), [[3, w.bala.trackId, 'pending'], [4, w.bala.trackId, 'pending']]);
  });

  it('takes the periods from the substitutes when the form does not list them', async () => {
    const res = await ask({ periods: undefined });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.deepEqual(res.body.leaveRequest.periods, [3, 4]);
  });

  it('refuses a request for single periods that names none', async () => {
    const res = await ask({ periods: undefined, substitutions: [], isEmergency: true });
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.match(res.body.error, /period/i);
    assert.equal(await M.TeacherLeaveRequest.countDocuments({}), 0);
  });

  it('can be saved as a draft before the periods are chosen', async () => {
    const res = await ask({ periods: undefined, substitutions: [], isDraft: true });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.leaveRequest.status, 'draft');
  });

  it('declining the second period leaves the first one alone', async () => {
    const leave = (await ask()).body.leaveRequest;
    const answer = (n, what, body = {}) => call(w.bala, 'post', `/api/substitution/${leave.substitutions[n]._id}/${what}`, { leaveId: String(leave._id), ...body });
    assert.equal((await answer(0, 'accept')).status, 200);
    assert.equal((await answer(1, 'reject', { reason: 'Lab duty' })).status, 200);
    const saved = await M.TeacherLeaveRequest.findById(leave._id).lean();
    assert.deepEqual(saved.substitutions.map(s => s.status), ['accepted', 'rejected']);
  });

  const dayOf = async (who, date) => {
    const range = await resolveTeacherRange(await getTeacherIdentity({ role: 'teacher', _id: who.user._id, trackId: who.trackId }), date, date);
    return (range.days || range)[0].slots;
  };
  const approve = async (leave) => {
    for (const s of leave.substitutions) {
      const res = await call(w.bala, 'post', `/api/substitution/${s._id}/accept`, { leaveId: String(leave._id) });
      assert.equal(res.status, 200, JSON.stringify(res.body));
    }
    const permit = await call(w.hod, 'post', `/api/leave/faculty/${leave._id}/hod-permit`, {});
    assert.equal(permit.status, 200, JSON.stringify(permit.body));
    const sudoTry = await call(w.sudo, 'post', `/api/leave/faculty/${leave._id}/principal-approve`, {});
    assert.equal(sudoTry.status, 403, 'Sudo Admin must not perform Principal approval');
    const principal = await mintAuthSession('principal', { fullName: 'Principal User', extra: { mustChangePassword: false } });
    const done = await call(principal, 'post', `/api/leave/faculty/${leave._id}/principal-approve`, {});
    assert.equal(done.status, 200, JSON.stringify(done.body));
  };

  it('hands over a double as one class, for both of its periods', async () => {
    const slots = (await call(w.anu, 'get', `/api/leave/affected-slots?fromDate=${WEDNESDAY}&toDate=${WEDNESDAY}&slot=periods&periods=5,6`)).body.affectedSlots;
    assert.deepEqual(slots.map(s => [s.periodNumber, s.span]), [[5, 2]]);
    const res = await ask({ periods: [5, 6], fromDate: WEDNESDAY, toDate: WEDNESDAY, substitutions: [{ ...forBala(5), date: WEDNESDAY, day: 'Wednesday', hallNo: 'LAB-1' }] });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    await approve(res.body.leaveRequest);
    assert.deepEqual((await dayOf(w.bala, WEDNESDAY)).map(s => [s.role, s.periods]), [['substitute', [5, 6]]]);
    assert.deepEqual((await dayOf(w.anu, WEDNESDAY)).map(s => [s.periodNumber, s.status]), [[2, 'scheduled'], [5, 'substituted']]);
  });

  describe('who is free', () => {
    const free = async (who, date, period) => {
      const res = await call(who, 'get', `/api/leave/substitutes/available?date=${date}&periodNumber=${period}`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body.availableTeachers.map(t => t.fullName);
    };

    it('leaves out somebody in the second period of a double', async () => {
      assert.ok(!(await free(w.bala, WEDNESDAY, 5)).includes('Anu Raman'));
      assert.ok(!(await free(w.bala, WEDNESDAY, 6)).includes('Anu Raman'));
      assert.ok((await free(w.bala, WEDNESDAY, 4)).includes('Anu Raman'));
    });

    it('knows the classes of a working Saturday', async () => {
      assert.ok(!(await free(w.bala, SATURDAY, 1)).includes('Anu Raman'));
      assert.ok((await free(w.bala, SATURDAY, 2)).includes('Anu Raman'));
    });

    it('leaves out somebody who already takes another class then', async () => {
      assert.ok(!(await free(w.other, '2026-12-24', 1)).includes('Bala Kumar'), 'an approved substitution');
      const leave = (await ask()).body.leaveRequest;
      assert.ok((await free(w.other, TUESDAY, 3)).includes('Bala Kumar'), 'asked, has not answered');
      await call(w.bala, 'post', `/api/substitution/${leave.substitutions[0]._id}/accept`, { leaveId: String(leave._id) });
      assert.ok(!(await free(w.other, TUESDAY, 3)).includes('Bala Kumar'), 'said yes');
      assert.ok((await free(w.other, TUESDAY, 4)).includes('Bala Kumar'), 'has not answered for period 4');
      const cancel = await call(w.anu, 'put', `/api/leave/teacher/cancel/${leave._id}`, {});
      assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
      assert.ok((await free(w.other, TUESDAY, 3)).includes('Bala Kumar'), 'free again once the request is withdrawn');
    });

    it('leaves out somebody on approved leave, but only in the periods they are away', async () => {
      const away = (extra) => M.TeacherLeaveRequest.create({ requestId: 'FL-T-' + Math.random(), teacherId: w.other.user._id, teacherTrackId: w.other.trackId, teacherName: 'Chitra Devi',
        leaveType: 'Casual Leave', fromDate: WEDNESDAY, toDate: WEDNESDAY, dates: [WEDNESDAY], reason: 'Away', daysCount: 1, status: 'approved', ...extra });
      const part = await away({ slot: 'Custom Hours', coverage: 'periods', periods: [5] });
      assert.ok(!(await free(w.bala, WEDNESDAY, 5)).includes('Chitra Devi'));
      assert.ok((await free(w.bala, WEDNESDAY, 3)).includes('Chitra Devi'));
      await part.deleteOne();
      await away({ slot: 'Full Day' });
      assert.ok(!(await free(w.bala, WEDNESDAY, 3)).includes('Chitra Devi'));
    });
  });

  it('hands over only those periods once Bala accepts and the request is approved', async () => {
    const leave = (await ask()).body.leaveRequest;
    assert.ok(leave, 'the request was saved');
    await approve(leave);

    const anu = Object.fromEntries((await dayOf(w.anu, TUESDAY)).map(s => [s.periodNumber, s.status]));
    assert.deepEqual(anu, { 1: 'scheduled', 3: 'substituted', 4: 'substituted', 6: 'scheduled' });
    assert.deepEqual((await dayOf(w.bala, TUESDAY)).filter(s => s.role === 'substitute').map(s => s.periodNumber), [3, 4]);
  });
});
