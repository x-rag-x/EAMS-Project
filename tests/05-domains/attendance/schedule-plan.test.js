'use strict';

// My Schedule: one plan per class (topic, private notes, files, cast), and attendance that opens with the period.

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const mongoose = require('mongoose');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { TODAY, NOW, seedScheduleWeek } = require('../../_fixtures/scheduleWeek');
const boardCast = require('../../../services/boardCast.service');
const { decryptLog } = require('../../../utils/logCrypto');
const { invalidateEffectiveCache } = require('../../../services/timetableEffective');
const M = require('../../../models');

const API = '/api/board-materials';

describe('My Schedule · class plans and attendance opening', () => {
  let clock, app, w;

  const slots = async (who, from = TODAY, days = 7) => {
    const res = await request(app).get(`${API}/slots?from=${from}&days=${days}`).set(who.authHeader);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.slots;
  };
  const row = async (who, date, cls, period) =>
    (await slots(who, date, 1)).find(s => s.classId === String(cls._id) && s.periodNumbers.includes(period));
  const ref = (date, cls, period) => `tt:${date}:${cls._id}:${period}`;
  const savePlan = (who, sessionId, body) => request(app).put(`${API}/plan`).set(who.authHeader).send({ sessionId, ...body });
  const mark = (who, body) => request(app).post('/api/attendance').set(who.authHeader).send({
    classId: String(w.clsA._id), subjectId: String(w.ds._id), date: TODAY,
    records: w.students.map(s => ({ studentTrackId: s.trackId, status: 'present' })), ...body,
  });

  /** Move the clock and keep everybody signed in (the idle timeout is 7 minutes). */
  const at = async (hhmm) => {
    clock.setTime(`${TODAY}T${hhmm}:00+05:30`);
    await M.LoginSession.updateMany({}, { $set: { lastActivity: new Date(), expiresAt: new Date(Date.now() + 3600000) } });
  };

  before(async () => {
    clock = freezeIST(NOW);
    await startMongo({ replicaSet: true });
    // MongoDB would remove the sessions of this frozen day by the real clock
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

  it('lists the classes of any week, with back-to-back periods and doubles as one row', async () => {
    const week = await slots(w.anu, '2026-12-21');
    const seen = week.map(s => `${s.date} ${s.className} ${s.periodNumbers.join('+')} ${s.start}-${s.end}`);
    assert.deepEqual(seen, [
      '2026-12-21 II CSE A 1 09:00-09:45',
      '2026-12-22 II CSE A 1 09:00-09:45',
      '2026-12-22 II CSE A 3+4 10:45-12:15',
      '2026-12-22 II CSE B 6 13:45-14:30',
      '2026-12-23 II CSE B 2 09:45-10:30',
      '2026-12-23 II CSE A 5+6 13:00-14:30',
      '2026-12-24 II CSE A 1 09:00-09:45',
      '2026-12-24 II CSE B 3 10:45-11:30',
      '2026-12-26 II CSE A 1 09:00-09:45', // working Saturday follows Monday; Friday's cancelled class is not listed
    ]);
    const nextWeek = await slots(w.anu, '2026-12-28');
    assert.ok(nextWeek.length > 0 && nextWeek.every(s => s.date >= '2026-12-28'));
    assert.equal((await request(app).get(`${API}/slots?from=22-12-2026`).set(w.anu.authHeader)).status, 400);
  });

  it('shows the same classes as the week view', async () => {
    const res = await request(app).get('/api/mxm/published/faculty/week?date=2026-12-21').set(w.anu.authHeader);
    assert.equal(res.status, 200, JSON.stringify(res.body).slice(0, 300));
    const days = res.body.data.days || res.body.data;
    const fromWeek = days.flatMap(d => (d.slots || [])
      .filter(s => !s.isSpanContinuation && s.status !== 'cancelled')
      .map(s => `${d.date}|${s.classId}|${s.periodNumber}`)).sort();
    const fromPlans = (await slots(w.anu, '2026-12-21'));
    const covered = new Set(fromPlans.flatMap(s => s.periodNumbers.map(p => `${s.date}|${s.classId}|${p}`)));
    assert.ok(fromWeek.length >= 9, `week view returned ${fromWeek.length} classes`);
    for (const key of fromWeek) assert.ok(covered.has(key), `${key} is in the week view but has no plan row`);
  });

  it('saves topic and notes once for back-to-back periods, and only the fields that were sent', async () => {
    const first = await savePlan(w.anu, ref(TODAY, w.clsA, 4), { topic: '  Binary trees ', notes: 'Recap, demo' });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.data.topic, 'Binary trees');
    await savePlan(w.anu, first.body.data.sessionId, { notes: 'Two problems' }).expect(200);

    const r = await row(w.anu, TODAY, w.clsA, 3);
    assert.equal(r.plan.topic, 'Binary trees');
    assert.equal(r.plan.notes, 'Two problems');
    assert.equal(await M.SlotPlan.countDocuments(), 1);

    assert.equal((await savePlan(w.anu, r.sessionId, {})).status, 400);
    assert.equal((await savePlan(w.anu, r.sessionId, { topic: 'x'.repeat(121) })).status, 400);
    assert.equal((await savePlan(w.anu, r.sessionId, { topic: { $gt: '' } })).status, 400);
    assert.equal((await savePlan(w.anu, r.sessionId, { topic: 'ok', updatedByTrackId: 'x' })).status, 400);
  });

  it('keeps notes private to the teacher of the class and its substitute', async () => {
    const thursday = ref('2026-12-24', w.clsA, 1);
    const saved = await savePlan(w.anu, thursday, { topic: 'Heaps', notes: 'Page 41' });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));

    const forSub = await row(w.bala, '2026-12-24', w.clsA, 1);
    assert.ok(forSub, 'the substitute sees the class');
    assert.equal(forSub.isSubstitute, true);
    assert.equal(forSub.plan.notes, 'Page 41');
    await savePlan(w.bala, thursday, { notes: 'Page 41, then quiz' }).expect(200);

    for (const [name, who] of Object.entries({ other: w.other, hod: w.hod, sudo: w.sudo, student: w.students[0] })) {
      for (const target of [thursday, saved.body.data.sessionId]) {
        const res = await savePlan(who, target, { notes: 'changed' });
        assert.equal(res.status, 403, `${name} must not edit the plan`);
      }
      if (name === 'student') continue;
      assert.ok(!JSON.stringify(await slots(who, '2026-12-24', 1)).includes('Page 41'), `${name} must not read the notes`);
    }
    assert.equal((await request(app).put(`${API}/plan`).send({ sessionId: thursday, notes: 'x' })).status, 401);
    assert.equal((await M.SlotPlan.findOne().lean()).notes, 'Page 41, then quiz');
  });

  it('gives students the shared files of the day, never the topic or notes', async () => {
    await savePlan(w.anu, ref(TODAY, w.clsA, 3), { topic: 'Binary trees', notes: 'Ask roll 12 first' }).expect(200);
    await request(app).post(`${API}/link`).set(w.anu.authHeader)
      .send({ title: 'Trees demo', url: 'https://example.com/trees', sessionIds: [ref(TODAY, w.clsA, 3)], visibility: 'class_students' }).expect(201);
    const res = await request(app).get(`${API}/student/today`).set(w.students[0].authHeader);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const seen = JSON.stringify(res.body);
    assert.ok(seen.includes('Trees demo'));
    assert.ok(!seen.includes('Ask roll 12') && !seen.includes('Binary trees'));
  });

  it('refuses a plan for a cancelled class and for a class that does not exist', async () => {
    assert.equal((await savePlan(w.anu, ref('2026-12-25', w.clsA, 2), { topic: 'x' })).status, 409);
    assert.equal((await savePlan(w.anu, ref(TODAY, w.clsA, 6), { topic: 'x' })).status, 403);
    assert.equal((await savePlan(w.anu, 'ffffffffffffffffffffffff', { topic: 'x' })).status, 404);
    assert.equal(await M.ClassSession.countDocuments({ date: '2026-12-25' }), 0, 'no session may appear for a cancelled class');
  });

  it('locks topic and notes together with attendance, and still lets files be shared', async () => {
    const yesterday = ref('2026-12-21', w.clsA, 1);
    assert.ok([200, 201].includes((await mark(w.anu, { date: '2026-12-21', periodNumber: 1 })).status));
    await savePlan(w.anu, yesterday, { topic: 'Stacks' }).expect(200); // saved attendance can still be edited, so the plan can too

    await M.ClassAttendance.updateMany({}, { $set: { 'periods.$[].markedAt': new Date(Date.now() - 25 * 3600000) } }); // lock is 24 hours
    const late = await savePlan(w.anu, yesterday, { topic: 'Queues' });
    assert.equal(late.status, 403);
    assert.equal(late.body.planLocked, true);

    await request(app).post(`${API}/link`).set(w.anu.authHeader)
      .send({ title: 'Stacks notes', url: 'https://example.com/stacks', sessionIds: [yesterday] }).expect(201);
    const old = await row(w.anu, '2026-12-21', w.clsA, 1);
    assert.equal(old.planLocked, true);
    assert.equal(old.plan.topic, 'Stacks');
    await request(app).patch(`${API}/links/${old.materials[0].linkId}`).set(w.anu.authHeader).send({ visibility: 'class_students' }).expect(200);

    // unmarked and past the 3 days for late marking
    assert.equal((await savePlan(w.anu, ref('2026-12-14', w.clsA, 1), { topic: 'x' })).body.planLocked, true);
  });

  it('writes an audit entry without the text of the plan', async () => {
    await savePlan(w.anu, ref(TODAY, w.clsA, 3), { notes: 'private words 8841' }).expect(200);
    const logs = await M.Log.find({ action: 'SLOT_PLAN_SAVE' }).lean();
    assert.equal(logs.length, 1);
    const stored = JSON.stringify(logs) + JSON.stringify(decryptLog(logs[0].encryptedPayload));
    assert.ok(stored.includes('II CSE A'), 'the entry can be read');
    assert.ok(!stored.includes('private words'));
    await savePlan(w.anu, ref(TODAY, w.clsA, 3), { notes: 'private words 8841' }).expect(200);
    assert.equal(await M.Log.countDocuments({ action: 'SLOT_PLAN_SAVE' }), 1, 'nothing changed, so nothing is logged');
  });

  it('keeps one cast across back-to-back periods, under control from either of them', async () => {
    const { body } = await request(app).post(`${API}/link`).set(w.anu.authHeader)
      .send({ title: 'Trees demo', url: 'https://example.com/trees', sessionIds: [ref(TODAY, w.clsA, 3)] });
    const start = await request(app).post(`${API}/cast/start`).set(w.anu.authHeader)
      .send({ sessionId: ref(TODAY, w.clsA, 3), materialId: body.material.id || body.material._id });
    assert.equal(start.status, 200, JSON.stringify(start.body));
    assert.deepEqual(start.body.state.periodNumbers, [3, 4]);
    assert.equal(start.body.state.endTime, '12:15');

    await at('11:40'); // period 4
    assert.ok((await row(w.anu, TODAY, w.clsA, 4)).activeCast, 'still live in the next period');
    const control = (who, sessionId) => request(app).post(`${API}/cast/control`).set(who.authHeader).send({ sessionId, action: 'blank' });
    assert.equal((await control(w.anu, ref(TODAY, w.clsA, 4))).status, 200);
    assert.equal((await control(w.other, ref(TODAY, w.clsA, 4))).status, 403, 'another teacher cannot control it');

    await at('12:16');
    assert.equal((await row(w.anu, TODAY, w.clsA, 3)).activeCast, null, 'over once the class ends');
    boardCast.clearRoomCastState(boardCast.normalizeRoomKey('LH-204'));
  });

  const addFile = async (who, sessionId, extra) => {
    const mat = await M.SessionMaterial.create({
      trackId: `MAT-${new mongoose.Types.ObjectId()}`, ownerTeacherTrackId: who.trackId, ownerTeacherName: 'T', title: 'Notes', ...extra,
    });
    return { sessionId, materialId: String(mat._id) };
  };
  const cast = (who, action, body) => request(app).post(`${API}/cast/${action}`).set(who.authHeader).send(body);
  const LINK = { kind: 'link', externalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' };

  it('opens casting exactly from the start to the end of the class', async () => {
    const body = await addFile(w.anu, ref(TODAY, w.clsA, 3), LINK);
    for (const [time, status, message] of [
      ['10:44', 400, /opens at 10:45 AM/], ['10:45', 200], ['12:14', 200], ['12:15', 400, /over/],
    ]) {
      await at(time);
      const res = await cast(w.anu, 'start', body);
      assert.equal(res.status, status, `${time}: ${JSON.stringify(res.body)}`);
      if (message) assert.match(res.body.error, message);
    }
    boardCast.clearRoomCastState('LH-204');
  });

  it('ends a cast with the class, so a board that reloads does not get it back', async () => {
    const body = await addFile(w.anu, ref(TODAY, w.clsA, 3), LINK);
    assert.equal((await cast(w.anu, 'start', body)).status, 200);
    await at('12:15');
    assert.equal(boardCast.getRoomCastState('LH-204'), null);
    assert.equal((await cast(w.anu, 'control', { sessionId: body.sessionId, action: 'blank' })).status, 404);
  });

  it('refuses a substitute-covered class to its usual teacher', async () => {
    await M.Override.create({
      date: new Date(`${TODAY}T00:00:00.000Z`), classId: w.clsA._id, period: 3, type: 'substitute', status: 'confirmed',
      originalSlot: { teacher: w.anu.user.fullName, teacherTrackId: w.anu.trackId, subject: w.ds.name, room: 'LH-204' },
      newSlot: { teacher: w.bala.user.fullName, teacherTrackId: w.bala.trackId, subject: w.ds.name, room: 'LH-204' },
    });
    invalidateEffectiveCache();
    const start = async (who) => cast(who, 'start', await addFile(who, ref(TODAY, w.clsA, 3), LINK));
    const usual = await start(w.anu);
    assert.equal(usual.status, 403, JSON.stringify(usual.body));
    const substitute = await start(w.bala);
    assert.equal(substitute.status, 200, JSON.stringify(substitute.body));
    boardCast.clearRoomCastState('LH-204');
  });

  it('shows a QR code for a site that cannot open inside the board, and embeds the ones that can', async () => {
    const sessionId = ref(TODAY, w.clsA, 3);
    const web = await cast(w.anu, 'start', await addFile(w.anu, sessionId, { kind: 'link', externalUrl: 'https://example.com/trees', embedUrl: 'https://example.com/trees', embeddable: true }));
    assert.equal(web.status, 200, JSON.stringify(web.body));
    assert.equal(web.body.state.embeddable, false);
    assert.equal(web.body.state.streamUrl, '');
    assert.match(web.body.state.qrDataUrl, /^data:image\/png;base64,/);
    const video = await cast(w.anu, 'start', await addFile(w.anu, sessionId, LINK));
    assert.equal(video.body.state.embeddable, true);
    assert.match(video.body.state.streamUrl, /^https:\/\/www\.youtube(-nocookie)?\.com\/embed\//);
    boardCast.clearRoomCastState('LH-204');
  });

  it('asks for a PDF instead of casting a PowerPoint', async () => {
    const res = await cast(w.anu, 'start', await addFile(w.anu, ref(TODAY, w.clsA, 3), { kind: 'ppt', originalName: 'a.pptx' }));
    assert.equal(res.status, 400);
    assert.match(res.body.error, /PDF/);
  });

  it('keeps the place in a video for boards that join late', async () => {
    const body = await addFile(w.anu, ref(TODAY, w.clsA, 3), { kind: 'video', originalName: 'a.mp4', mimeType: 'video/mp4' });
    assert.equal((await cast(w.anu, 'start', body)).status, 200);
    const seen = () => Math.round(boardCast.withVideoTime(boardCast.getRoomCastState('LH-204')).videoTime);
    clock.advance(60000);
    assert.equal(seen(), 60);
    await cast(w.anu, 'control', { sessionId: body.sessionId, action: 'pause' });
    clock.advance(30000);
    assert.equal(seen(), 60, 'stands still while paused');
    await cast(w.anu, 'control', { sessionId: body.sessionId, action: 'seek', value: -20 });
    await cast(w.anu, 'control', { sessionId: body.sessionId, action: 'play' });
    clock.advance(5000);
    assert.equal(seen(), 45);
    boardCast.clearRoomCastState('LH-204');
  });

  it('does not save attendance before the period starts today', async () => {
    await at('10:44');
    const early = await mark(w.anu, { periodNumber: 3, periodNumbers: [3, 4] });
    assert.equal(early.status, 403, JSON.stringify(early.body));
    assert.equal(early.body.periodNotStarted, true);
    assert.equal(early.body.opensAt, '10:45');
    assert.match(early.body.error, /10:45 AM/);
    assert.equal(await M.ClassAttendance.countDocuments(), 0);

    await at('10:45');
    const onTime = await mark(w.anu, { periodNumber: 3, periodNumbers: [3, 4] }); // both periods are marked once
    assert.ok([200, 201].includes(onTime.status), JSON.stringify(onTime.body));
    assert.equal((await row(w.anu, TODAY, w.clsA, 3)).attendance.marked, true);
  });

  it('gives the saved sheet back when it is opened again by subject id', async () => {
    const records = w.students.map((s, i) => ({ studentTrackId: s.trackId, status: i === 3 ? 'absent' : 'present' }));
    assert.ok([200, 201].includes((await mark(w.anu, { periodNumber: 3, periodNumbers: [3, 4], records })).status));
    const sheet = (subject) => request(app).get(`/api/attendance?classId=${w.clsA._id}&date=${TODAY}&subjectId=${subject._id}`).set(w.anu.authHeader);
    const saved = await sheet(w.ds);
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.map(r => r.status).sort(), ['absent', 'present', 'present', 'present']);
    assert.deepEqual((await sheet(w.maths)).body, [], 'another subject has nothing saved');
  });

  it('gives back every student of a large class, next to another saved class of the day', async () => {
    await at('11:05'); // past the route's one-minute subject cache, which still holds the previous test's subjects
    const big = (absent) => Array.from({ length: 62 }, (_, i) => ({ studentTrackId: `TR-STU-BIG-${i}`, status: i >= absent ? 'absent' : 'present' }));
    for (const [subject, n, absent] of [[w.maths, 1, 62], [w.ds, 3, 58]]) {
      const res = await mark(w.anu, { subjectId: String(subject._id), periodNumber: n, records: big(absent) });
      assert.ok([200, 201].includes(res.status), JSON.stringify(res.body).slice(0, 200));
    }
    const res = await request(app).get(`/api/attendance?classId=${w.clsA._id}&date=${TODAY}&subjectId=${w.ds._id}&limit=all`).set(w.anu.authHeader);
    assert.equal(res.body.length, 62);
    assert.equal(res.body.filter(r => r.status === 'absent').length, 4);
  });

  it('does not let a started period carry a later one with a gap between them', async () => {
    const res = await mark(w.anu, { classId: String(w.clsB._id), periodNumber: 6, periodNumbers: [1, 6], records: [] });
    assert.equal(res.status, 403, JSON.stringify(res.body));
  });

  it('still accepts late marking within the limit', async () => {
    const res = await mark(w.anu, { date: '2026-12-21', periodNumber: 1 });
    assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
  });
});
