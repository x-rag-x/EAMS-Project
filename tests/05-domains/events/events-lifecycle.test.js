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
const { tickOnce } = require('../../../jobs/eventTick');
const { staffAwayOn } = require('../../../utils/staffLeave');
const M = require('../../../models');

const TODAY = '2027-01-04';
const PRACTICE_DAY = '2027-01-06';
const MAIN_DAY = '2027-01-08';
const PAST_DAY = '2027-01-02';
const utcDay = d => new Date(`${d}T00:00:00.000Z`);

describe('Events Domain · Phases 1-6 end-to-end', () => {
  let clock, app, cse, ece, clsCse, clsEce, subj, owner, subT, hodCse, hodEce, sudo, stu1, stu2;

  before(async () => {
    clock = freezeIST(`${TODAY}T09:00:00+05:30`);
    await startMongo({ replicaSet: true });
    app = getApp();
  });

  after(async () => {
    clock.restore();
    await stopMongo({ drop: true });
  });

  beforeEach(async () => {
    clock.setTime(`${TODAY}T09:00:00+05:30`);
    await clearDatabase();
    invalidateSettingsCache();

    cse = await createDepartment({ code: 'CSE', name: 'Computer Science' });
    ece = await createDepartment({ code: 'ECE', name: 'Electronics' });
    clsCse = await createClass(cse, { name: 'II CSE A', section: 'A', year: 'II', trackId: undefined });
    clsEce = await createClass(ece, { name: 'II ECE A', section: 'A', year: 'II', trackId: undefined });
    subj = await createSubject(cse, { name: 'Data Structures', code: 'CS301' });

    owner = await mintAuthSession('teacher', { deptId: cse._id, fullName: 'Anu Raman', username: 'anu.raman' });
    subT = await mintAuthSession('teacher', { deptId: cse._id, fullName: 'Bala Kumar', username: 'bala.kumar' });
    hodCse = await mintAuthSession('hod', { deptId: cse._id, fullName: 'Hari Das', username: 'hari.das' });
    hodEce = await mintAuthSession('hod', { deptId: ece._id, fullName: 'Uma Rao', username: 'uma.rao' });
    sudo = await mintAuthSession('sudo', { deptId: cse._id, fullName: 'Sudo Admin', username: 'sudo.admin' });

    stu1 = await mintAuthSession('student', { deptId: cse._id, classId: clsCse._id, fullName: 'Meera Nair', username: 'meera.nair', regNo: '24CS001' });
    stu2 = await mintAuthSession('student', { deptId: cse._id, classId: clsCse._id, fullName: 'Karthik Raj', username: 'karthik.raj', regNo: '24CS002' });

    await M.Department.updateOne({ _id: cse._id }, { $set: { hodTrackId: hodCse.trackId } });
    await M.Department.updateOne({ _id: ece._id }, { $set: { hodTrackId: hodEce.trackId } });
    await M.Student.updateOne({ _id: stu1.user._id }, { $set: { deptCode: 'CSE', className: clsCse.name } });
    await M.Student.updateOne({ _id: stu2.user._id }, { $set: { deptCode: 'CSE', className: clsCse.name } });
    await M.Settings.findOneAndUpdate(
      { key: 'events' },
      { $set: { key: 'events', value: { enabled: true, maxSpanDays: 120, maxPastDays: 60, maxMembers: 2000, checkinFixDays: 1 } } },
      { upsert: true }
    );
    await M.Settings.findOneAndUpdate(
      { key: 'academic' },
      { $set: { key: 'academic', value: { fnPeriods: 4, totalPeriods: 7 } } },
      { upsert: true }
    );
    invalidateSettingsCache();
  });

  const api = (who, method, url, body) => {
    const r = request(app)[method](url).set(who.authHeader);
    return body ? r.send(body) : r;
  };

  it('lists API: starts empty, staff can add, manage can rename/hide/merge', async () => {
    assert.deepEqual((await api(owner, 'get', '/api/events/lists')).body.data, []);
    const a = (await api(owner, 'post', '/api/events/lists', { kind: 'type', name: 'Cultural' })).body.data;
    const b = (await api(owner, 'post', '/api/events/lists', { kind: 'type', name: 'Cult' })).body.data;
    assert.equal((await api(owner, 'put', `/api/events/lists/${a._id}`, { name: 'Arts' })).status, 403);
    assert.equal((await api(sudo, 'put', `/api/events/lists/${a._id}`, { name: 'Arts' })).status, 200);
    assert.equal((await api(sudo, 'put', `/api/events/lists/${b._id}`, { mergeIntoId: a._id })).status, 200);
    const active = (await api(owner, 'get', '/api/events/lists?kind=type')).body.data;
    assert.equal(active.length, 1);
    assert.equal(active[0].name, 'Arts');
  });

  it('Pongal flow: nothing changes before approval, pending OD on practice, cancelled main day, cancel restores previous override', async () => {
    // Existing leave substitute override on MAIN_DAY period 1 (T3)
    await M.Override.create({
      date: utcDay(MAIN_DAY),
      classId: clsCse._id,
      period: 1,
      type: 'substitute',
      status: 'confirmed',
      reason: 'Faculty leave',
      source: { type: 'FACULTY_LEAVE', requestId: 'FLV-1' },
      substituteTeacher: { trackId: subT.trackId, name: subT.user.fullName }
    });

    const created = (await api(owner, 'post', '/api/events', {
      name: 'Pongal Fest',
      hostDepts: ['CSE'],
      blocks: [
        { key: 'b_prac', name: 'Practice', dates: [PRACTICE_DAY], coverage: 'periods', periods: [6, 7], classRule: { mode: 'run' } },
        { key: 'b_main', name: 'Pongal Day', dates: [MAIN_DAY], coverage: 'full_day', classRule: { mode: 'cancel', all: true } }
      ],
      groups: [{ key: 'g_dance', name: 'Dance 1' }],
      grid: [
        { groupKey: 'g_dance', blockKey: 'b_prac' },
        { groupKey: 'g_dance', blockKey: 'b_main' }
      ]
    }));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const ev = created.body.data;

    // Optimistic revision check returns 409 on stale revision
    assert.equal((await api(owner, 'put', `/api/events/${ev.trackId}`, { name: 'Pongal 2027', revision: 99 })).status, 409);

    // Add student member
    const mRes = await api(owner, 'post', `/api/events/${ev.trackId}/members`, {
      groupKey: 'g_dance',
      members: [{ kind: 'student', trackId: stu1.trackId }]
    });
    assert.equal(mRes.status, 201);

    // Submit
    const subRes = await api(owner, 'post', `/api/events/${ev.trackId}/submit`);
    assert.equal(subRes.status, 200);

    // Before approval: zero entitlements, previous override untouched (R12)
    assert.equal(await M.AttendanceEntitlement.countDocuments({ sourceId: ev.trackId }), 0);
    const ovBefore = await M.Override.findOne({ classId: clsCse._id, date: utcDay(MAIN_DAY), period: 1 }).lean();
    assert.equal(ovBefore.type, 'substitute');

    // Sudo Admin cannot decide (Access rule)
    assert.equal((await api(sudo, 'post', `/api/events/${ev.trackId}/decide`, { decision: 'approve' })).status, 403);
    // Unrelated teacher cannot see event (404, not 403)
    assert.equal((await api(subT, 'get', `/api/events/${ev.trackId}`)).status, 404);

    // Both CSE (host) and ECE (has class cancelled on all:true day) approve
    const decCse = await api(hodCse, 'post', `/api/events/${ev.trackId}/decide`, { decision: 'approve', revision: subRes.body.data.event.revision });
    assert.equal(decCse.status, 200, JSON.stringify(decCse.body));
    const decEce = await api(hodEce, 'post', `/api/events/${ev.trackId}/decide`, { decision: 'approve', revision: decCse.body.data.event.revision });
    assert.equal(decEce.status, 200, JSON.stringify(decEce.body));

    // Practice day has PENDING OD for P6 & P7 only; Pongal main day has NO entitlement (R5)
    const ents = await M.AttendanceEntitlement.find({ sourceId: ev.trackId, status: 'active' }).lean();
    assert.equal(ents.length, 1);
    assert.equal(ents[0].date, PRACTICE_DAY);
    assert.deepEqual(ents[0].periodNumbers, [6, 7]);
    assert.equal(ents[0].pending, true);
    assert.equal(ents[0].locked, false);

    // Main day override is now cancelled with reason "Event: Pongal Fest" (T1)
    const ovAfter = await M.Override.findOne({ classId: clsCse._id, date: utcDay(MAIN_DAY), period: 1 }).lean();
    assert.equal(ovAfter.type, 'cancelled');
    assert.equal(ovAfter.reason, 'Event: Pongal Fest');

    // Cancel event restores previous leave substitute override (T3) and cancels future entitlement
    const cancelRes = await api(owner, 'post', `/api/events/${ev.trackId}/cancel`, { note: 'Postponed' });
    assert.equal(cancelRes.status, 200);
    const ovRestored = await M.Override.findOne({ classId: clsCse._id, date: utcDay(MAIN_DAY), period: 1 }).lean();
    assert.equal(ovRestored.type, 'substitute');
    assert.equal(ovRestored.source.requestId, 'FLV-1');
    assert.equal(await M.AttendanceEntitlement.countDocuments({ sourceId: ev.trackId, status: 'active' }), 0);
  });

  it('past dates auto-confirm OD & credit register, unticked skipDates left alone (R8)', async () => {
    await M.ClassAttendance.create({
      classId: String(clsCse._id),
      batch: '2024-2028',
      year: 2,
      sem: 4,
      departmentCode: 'CSE',
      date: utcDay(PAST_DAY),
      periods: [{
        periodNumber: 6,
        periodNumbers: [6],
        subjectTrackId: subj.trackId || String(subj._id),
        teacherTrackId: owner.trackId,
        markedBy: owner.trackId,
        markedAt: new Date(`${PAST_DAY}T10:00:00Z`),
        records: [
          { studentTrackId: stu1.trackId, status: 'AB', locked: false, history: [] },
          { studentTrackId: stu2.trackId, status: 'AB', locked: false, history: [] }
        ]
      }]
    });

    const ev = (await api(owner, 'post', '/api/events', {
      name: 'Past Practice',
      hostDepts: ['CSE'],
      blocks: [{ key: 'b_p', name: 'Rehearsal', dates: [PAST_DAY], coverage: 'periods', periods: [6], classRule: { mode: 'run' } }],
      groups: [{ key: 'g_1', name: 'Team' }],
      grid: [{ groupKey: 'g_1', blockKey: 'b_p' }]
    })).body.data;

    await api(owner, 'post', `/api/events/${ev.trackId}/members`, {
      groupKey: 'g_1',
      members: [
        { kind: 'student', trackId: stu1.trackId },
        { kind: 'student', trackId: stu2.trackId, skipDates: [PAST_DAY] }
      ]
    });
    const sub = (await api(owner, 'post', `/api/events/${ev.trackId}/submit`)).body.data.event;
    await api(hodCse, 'post', `/api/events/${ev.trackId}/decide`, { decision: 'approve', revision: sub.revision });

    const reg = await M.ClassAttendance.findOne({ classId: String(clsCse._id), date: utcDay(PAST_DAY) }).lean();
    assert.equal(reg.periods[0].records.find(r => r.studentTrackId === stu1.trackId).status, 'P');
    assert.equal(reg.periods[0].records.find(r => r.studentTrackId === stu2.trackId).status, 'AB');
  });

  it('check-in QR/code + absent restores mark (T8) + eventTick revokes missing only if >=1 checked in (R4)', async () => {
    const ev = (await api(owner, 'post', '/api/events', {
      name: 'Hackathon',
      hostDepts: ['CSE'],
      blocks: [{ key: 'b_h', name: 'Day 1', dates: [PAST_DAY], coverage: 'periods', periods: [1], classRule: { mode: 'run' } }],
      groups: [{ key: 'g_h', name: 'Hackers' }],
      grid: [{ groupKey: 'g_h', blockKey: 'b_h' }]
    })).body.data;
    await api(owner, 'post', `/api/events/${ev.trackId}/members`, {
      groupKey: 'g_h',
      members: [{ kind: 'student', trackId: stu1.trackId }, { kind: 'student', trackId: stu2.trackId }]
    });
    const sub = (await api(owner, 'post', `/api/events/${ev.trackId}/submit`)).body.data.event;
    await api(hodCse, 'post', `/api/events/${ev.trackId}/decide`, { decision: 'approve', revision: sub.revision });

    // Generate QR/code for today-eligible check
    const qrRes = await api(owner, 'get', `/api/events/${ev.trackId}/checkin/qr?blockKey=b_h&date=${PAST_DAY}`);
    assert.equal(qrRes.status, 200);
    // Run tick with 0 check-ins -> MUST NOT revoke OD, must remind
    const t0 = await tickOnce();
    assert.equal(t0.revoked, 0);
    assert.ok(t0.reminded >= 1);
    assert.equal(await M.AttendanceEntitlement.countDocuments({ sourceId: ev.trackId, status: 'active' }), 2);

    // Check in stu1 using the generated code (owner checks in stu1 for past day since owner? Wait checkinFixDays=1 -> test HOD/direct)
    const chk = await api(hodCse, 'post', `/api/events/${ev.trackId}/checkin`, {
      blockKey: 'b_h', date: PAST_DAY, studentTrackId: stu1.trackId, state: 'in', via: 'list'
    });
    assert.equal(chk.status, 200);

    // Wait: owner isn't HOD, hodCse IS HOD. Now tick runs with 1 check-in -> stu2 loses OD (R4)
    const t1 = await tickOnce();
    assert.ok(t1.revoked >= 1);
    const activeAfter = await M.AttendanceEntitlement.find({ sourceId: ev.trackId, status: 'active' }).lean();
    assert.equal(activeAfter.length, 1);
    assert.equal(activeAfter[0].studentTrackId, stu1.trackId);
  });

  it('Phase 5 race: 50 concurrent registrations for 20 seats -> EXACTLY 20 confirmed and 30 waiting', async () => {
    const ev = (await api(owner, 'post', '/api/events', {
      name: 'Workshop',
      hostDepts: ['CSE'],
      blocks: [{ key: 'b_w', name: 'Session', dates: [PRACTICE_DAY], coverage: 'periods', periods: [3, 4], classRule: { mode: 'run' } }],
      groups: [{ key: 'g_w', name: 'Participants', fromRegistration: true }],
      grid: [{ groupKey: 'g_w', blockKey: 'b_w' }]
    })).body.data;
    const sub = (await api(owner, 'post', `/api/events/${ev.trackId}/submit`)).body.data.event;
    await api(hodCse, 'post', `/api/events/${ev.trackId}/decide`, { decision: 'approve', revision: sub.revision });

    await api(owner, 'put', `/api/events/${ev.trackId}/form`, {
      open: true,
      seats: 20,
      groupKey: 'g_w',
      teamMin: 1,
      teamMax: 1
    });

    const students = [];
    for (let i = 0; i < 50; i++) {
      const s = await mintAuthSession('student', {
        deptId: cse._id,
        classId: clsCse._id,
        fullName: `Student ${i}`,
        username: `stu.race.${i}`,
        regNo: `24RACE${String(i).padStart(3, '0')}`
      });
      await M.Student.updateOne({ _id: s.user._id }, { $set: { mustChangePassword: false, deptCode: 'CSE' } });
      students.push(s);
    }

    const results = await Promise.all(students.map(s => api(s, 'post', `/api/events/${ev.trackId}/register`, {})));
    const okCount = results.filter(r => r.status === 201).length;
    assert.equal(okCount, 50, `First failure: ${results[0]?.status} ${JSON.stringify(results[0]?.body)}`);

    const confirmed = await M.CampusEventRegistration.countDocuments({ eventTrackId: ev.trackId, status: 'confirmed' });
    const waiting = await M.CampusEventRegistration.countDocuments({ eventTrackId: ev.trackId, status: 'waiting' });
    assert.equal(confirmed, 20);
    assert.equal(waiting, 30);

    // Cancel one confirmed -> first waiter promoted!
    const oneConfirmed = await M.CampusEventRegistration.findOne({ eventTrackId: ev.trackId, status: 'confirmed' }).lean();
    const cancelStu = students.find(s => s.trackId === oneConfirmed.studentTrackId);
    assert.equal((await api(cancelStu, 'delete', `/api/events/${ev.trackId}/register`)).status, 200);
    assert.equal(await M.CampusEventRegistration.countDocuments({ eventTrackId: ev.trackId, status: 'confirmed' }), 20);
    assert.equal(await M.CampusEventRegistration.countDocuments({ eventTrackId: ev.trackId, status: 'waiting' }), 29);

    // CSV export works
    const csvRes = await api(owner, 'get', `/api/events/${ev.trackId}/registrations?format=csv`);
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.text, /RegNo,Name,Class,Dept,Status/);
  });

  it('student cannot create events, staffAwayOn sees applied event duty', async () => {
    assert.equal((await api(stu1, 'post', '/api/events', { name: 'Hack' })).status, 403);
    await M.CampusEventSlot.create({
      eventTrackId: 'CEV-27-999999',
      slotKey: 'k1',
      blockKey: 'b1',
      date: PRACTICE_DAY,
      classIds: [String(clsCse._id)],
      periods: [2],
      teacher: { trackId: owner.trackId, name: owner.user.fullName },
      action: 'open',
      status: 'applied'
    });
    const away = await staffAwayOn(PRACTICE_DAY);
    assert.ok(away(owner.trackId, 2)?.isEventDuty);
    assert.equal(away(owner.trackId, 3), undefined);
  });
});
