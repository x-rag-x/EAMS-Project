'use strict';

/** v3.11 plan 7: marks signed on a phone without network, one-request QR marks, and older roll-call copies. */
require('../../_infra/bootstrap');
process.env.DISABLE_RATE_LIMIT_IN_TEST = 'true';
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const request = require('supertest');
const mongoose = require('mongoose');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const M = require('../../../models');
const { invalidateSettingsCache } = require('../../../utils/settingsCache');
const { encryptSid, encryptQid, generateQrTrackId } = require('../../../utils/qrCrypto');
const lateMark = require('../../../services/lateMark');

const MIN = 60000;

describe('v3.11 late marks', () => {
  let app, cse, cls, other, priya, ravi, stranger, teacher, otherTeacher, phones = {}, n = 0;

  const settings = async over => {
    await M.Settings.updateOne({ key: 'attendance' }, { $set: { value: { markAttendance: true, liveSessions: true, quickPass: true, lateMarks: true, lateMarkMinutes: 15, ...over } } }, { upsert: true });
    invalidateSettingsCache('attendance');
  };
  const collegeNetwork = async ips => { await M.Settings.updateOne({ key: 'college_ips' }, { $set: { value: ips } }, { upsert: true }); invalidateSettingsCache('college_ips'); };
  /** Registers a phone and returns a signer that works like DeviceKey.createDeviceProof. */
  async function phone(student) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const installId = 'install-' + (++n);
    await M.StudentDevice.create({ deviceTrackId: 'TR-DEV-' + n, studentId: student.user._id, studentTrackId: student.trackId, classId: student.user.classId, status: 'TRUSTED', publicKeyJwk: publicKey.export({ format: 'jwk' }), installId });
    const sign = (payload, ts = Date.now()) => ({ ts, installId, fingerprintHash: '', signature: crypto.sign('SHA256', Buffer.from(`${typeof payload === 'string' ? payload : JSON.stringify(payload)}:${ts}`), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('hex') });
    return { installId, sign };
  }
  const packetOf = (student, fields, ts) => {
    const p = { mode: 'qp', student: student.trackId, latitude: 11.01, longitude: 77.02, accuracy: 12, ...fields };
    const s = phones[student.trackId].sign(lateMark.message(p), ts);
    return { ...p, ts: s.ts, installId: s.installId, signature: s.signature };
  };
  const hand = (who, packet) => request(app).post('/api/late-mark').set(who.authHeader).send({ packet });
  const code = () => Array.from(crypto.randomBytes(12), b => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');

  async function quickPass(over = {}) {
    const now = Date.now(), c = code();
    const s = await M.QuickPassSession.create({
      sessionTrackId: 'QP-' + (++n), teacherId: teacher.user._id, teacherTrackId: teacher.trackId, classId: cls._id, subjectId: new mongoose.Types.ObjectId(),
      date: '2026-12-24', periodNumber: 1, periodNumbers: [1], rotationCount: 1, rotationTimeSec: 60, currentRotation: 1, active: true, startedAt: new Date(now - 6 * MIN),
      codes: [{ code: c, rotation: 1, generatedAt: new Date(now - 6 * MIN), expiresAt: new Date(now - 5 * MIN) }], records: [], ...over
    });
    return { s, c, at: now - 5.5 * MIN, reload: () => M.QuickPassSession.findById(s._id).lean() };
  }
  async function scan(over = {}) {
    const now = Date.now(), id = 'TR_LS_' + (++n), secret = 'secret-' + n;
    const startedAt = over.startedAt ? new Date(over.startedAt).getTime() : (now - 6 * MIN);
    const base = { teacherId: teacher.user._id, teacherTrackId: teacher.trackId, classId: cls._id, subjectId: new mongoose.Types.ObjectId(), date: '2026-12-24' };
    await M.LiveSession.create({ ...base, trackId: id, attendanceMode: 'qr', qrSecret: secret, qrIntervalSec: 60, expiresAt: new Date(now + 4 * MIN), active: true, markedStudents: [] });
    await M.ScanLiveSession.create({ ...base, sessionTrackId: id, periodNumber: 1, periodNumbers: [1], rotationCount: 8, rotationTimeSec: 60, currentRotation: 1, qrSecret: secret, startedAt: new Date(startedAt), active: true, records: [], qrCodes: [], ...over });
    const qidAt = ts => encryptQid(generateQrTrackId(secret, Math.floor(Math.max(0, ts - startedAt) / 60000)));
    return { id, sid: encryptSid(id), qidAt };
  }

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();
    cse = await M.Department.create({ name: 'Computer Science', code: 'CSE', threeLetterCode: 'CSE' });
    const make = name => M.Class.create({ name, deptId: cse._id, deptName: cse.name, deptCode: 'CSE', year: 'III', batch: '2024-2028', sem: '5', section: name.slice(-1) });
    [cls, other] = [await make('III CSE A'), await make('III CSE B')];
    const mint = (preset, fullName, extra) => mintAuthSession(preset, { fullName, deptId: cse._id, extra: { mustChangePassword: false }, ...extra });
    priya = await mint('student', 'Priya Devi', { classId: cls._id }); ravi = await mint('student', 'Ravi Kumar', { classId: cls._id });
    stranger = await mint('student', 'Other Class', { classId: other._id });
    teacher = await mint('teacher', 'Arun Prakash'); otherTeacher = await mint('teacher', 'Someone Else');
    for (const s of [priya, ravi, stranger]) phones[s.trackId] = await phone(s);
  });
  beforeEach(async () => { await settings(); await collegeNetwork(['127.0.0.1', '::1', '::ffff:127.0.0.1']); });
  after(async () => { await stopMongo({ drop: true }); });

  it('is on for 15 minutes unless Settings says otherwise', async () => {
    await M.Settings.deleteOne({ key: 'attendance' }); invalidateSettingsCache('attendance');
    assert.deepEqual((await request(app).get('/api/late-mark/policy').set(priya.authHeader)).body.data, { on: true, minutes: 15 });
  });

  it('can be turned off, and the page can ask', async () => {
    await settings({ lateMarks: false });
    const q = await quickPass();
    assert.equal((await request(app).get('/api/late-mark/policy').set(priya.authHeader)).body.data.on, false);
    const r = await hand(priya, packetOf(priya, { code: q.c }, q.at));
    assert.equal(r.status, 403); assert.equal(r.body.code, 'LATE_OFF');
    await settings();
    assert.deepEqual((await request(app).get('/api/late-mark/policy').set(priya.authHeader)).body.data, { on: true, minutes: 15 });
    assert.equal((await request(app).post('/api/late-mark').send({})).status, 401);
  });

  it('stores a right packet as waiting for the teacher, never as present, and logs it', async () => {
    const q = await quickPass();
    const r = await hand(priya, packetOf(priya, { code: q.c }, q.at));
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.status, 'pending');
    const [rec] = (await q.reload()).records;
    assert.equal(rec.status, 'pending'); assert.equal(rec.studentTrackId, priya.trackId);
    assert.equal(new Date(rec.markedAt).getTime(), q.at);
    assert.match(rec.security.riskReasons[0], /No network: arrived \d+ minutes late/);
    assert.equal(rec.security.teacherVerification.required, true);
    assert.ok(rec.late.receivedAt);
    await new Promise(x => setTimeout(x, 200));
    assert.ok(await M.Log.findOne({ subType: 'late-mark' }), 'written to the logs');
    const again = await hand(priya, packetOf(priya, { code: q.c }, q.at));
    assert.equal(again.body.alreadyMarked, true);
    assert.equal((await q.reload()).records.length, 1);
  });

  it('refuses a changed packet, a foreign signature and a phone that is not registered', async () => {
    const q = await quickPass();
    const good = packetOf(priya, { code: q.c }, q.at);
    for (const change of [{ latitude: 11.9 }, { ts: q.at + 1000 }, { student: ravi.trackId }]) {
      const r = await hand(priya, { ...good, ...change });
      assert.equal(r.status, 403, JSON.stringify([change, r.body]));
    }
    const byRavi = phones[ravi.trackId].sign(lateMark.message(good), q.at);
    assert.equal((await hand(priya, { ...good, signature: byRavi.signature })).body.code, 'NOT_REGISTERED');
    assert.equal((await q.reload()).records.length, 0);
  });

  it('refuses a code at the wrong time, an old packet, a phone clock that is ahead and another class', async () => {
    const q = await quickPass();
    const at = async (ts, code = 'WRONG_TIME') => { const r = await hand(priya, packetOf(priya, { code: q.c }, ts)); assert.notEqual(r.status, 200); assert.equal(r.body.code, code); };
    await at(Date.now() - 2 * MIN); await at(Date.now() - 8 * MIN);
    await at(Date.now() - 16 * MIN, 'TOO_LATE'); await at(Date.now() + 3 * MIN);
    assert.equal((await hand(stranger, packetOf(stranger, { code: q.c }, q.at))).body.code, 'BAD_CODE');
    assert.equal((await hand(priya, packetOf(priya, { code: 'ABCDEFGH2345' }, q.at))).body.code, 'BAD_CODE');
  });

  it('refuses a phone that is not on the college network, like a normal mark', async () => {
    const q = await quickPass(); await collegeNetwork(['10.20.0.0/16']);
    assert.equal((await hand(priya, packetOf(priya, { code: q.c }, q.at))).body.code, 'NOT_CAMPUS');
  });

  it('refuses after the teacher saved the period', async () => {
    const q = await quickPass({ isFinalSaved: true });
    const r = await hand(priya, packetOf(priya, { code: q.c }, q.at));
    assert.equal(r.status, 409); assert.equal(r.body.code, 'SAVED');
  });

  it('may be handed over by a classmate or the teacher of the session, and says who did it', async () => {
    const q = await quickPass();
    const p = packetOf(priya, { code: q.c }, q.at);
    for (const who of [stranger, otherTeacher]) assert.equal((await hand(who, p)).body.code, 'NOT_CLASSMATE');
    assert.equal((await hand(ravi, p)).status, 200);
    const [rec] = (await q.reload()).records;
    assert.equal(rec.late.sentByName, 'Ravi Kumar'); assert.equal(rec.studentTrackId, priya.trackId);
    assert.match(rec.security.riskReasons[0], /sent by Ravi Kumar/);
    assert.equal((await hand(teacher, packetOf(ravi, { code: q.c }, q.at))).status, 200);
    assert.equal((await q.reload()).records.length, 2);
  });

  it('checks a scanned QR against the code shown at that time', async () => {
    const s = await scan(); const at = Date.now() - 3 * MIN;
    const right = packetOf(priya, { mode: 'qr', sid: s.sid, qid: s.qidAt(at) }, at);
    const wrong = packetOf(priya, { mode: 'qr', sid: s.sid, qid: s.qidAt(at - 2 * MIN) }, at);
    assert.equal((await hand(priya, wrong)).body.code, 'WRONG_TIME');
    const r = await hand(priya, right);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const row = await M.LiveSessionsAtt.findOne({ sessionTrackId: s.id }).lean();
    assert.equal(row.status, 'pending'); assert.equal(row.late.sentByName, '');
    assert.equal((await M.ScanLiveSession.findOne({ sessionTrackId: s.id }).lean()).records[0].status, 'pending');
    const before = packetOf(ravi, { mode: 'qr', sid: s.sid, qid: s.qidAt(Date.now() - 7 * MIN) }, Date.now() - 7 * MIN);
    assert.equal((await hand(ravi, before)).body.code, 'WRONG_TIME', 'the session had not started');
  });

  it('marks from a QR link in one request, with the values exactly as they are in the link', async () => {
    const s = await scan(); const qid = s.qidAt(Date.now());
    const body = { sessionTrackId: s.sid, qrTrackId: qid, deviceId: phones[priya.trackId].installId, latitude: 11.01, longitude: 77.02, accuracy: 10 };
    const send = proof => request(app).post('/api/qr-attendance/submit').set(priya.authHeader).send({ ...body, deviceProof: proof });
    const r = await send(phones[priya.trackId].sign({ sessionTrackId: s.sid, qrTrackId: qid }));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const row = await M.LiveSessionsAtt.findOne({ sessionTrackId: s.id }).lean();
    assert.equal(row.security.deviceProofOk, true, 'the signature is accepted');
  });

  it('refuses a QR mark from outside the college network, but only when addresses are set', async () => {
    const s = await scan(); const qid = s.qidAt(Date.now());
    const send = () => request(app).post('/api/qr-attendance/submit').set(ravi.authHeader).send({
      sessionTrackId: s.sid, qrTrackId: qid, deviceId: phones[ravi.trackId].installId, latitude: 11.01, longitude: 77.02, accuracy: 10,
      deviceProof: phones[ravi.trackId].sign({ sessionTrackId: s.sid, qrTrackId: qid })
    });
    await collegeNetwork(['10.20.0.0/16']);
    const out = await send();
    assert.equal(out.status, 403); assert.equal(out.body.code, 'NOT_CAMPUS');
    assert.equal(await M.LiveSessionsAtt.countDocuments({ sessionTrackId: s.id, status: 'completed' }), 0);
    await collegeNetwork([]);
    assert.equal((await send()).status, 200);
  });

  it('accepts the signature of a normal Quick Pass mark', async () => {
    await M.QuickPassSession.updateMany({}, { $set: { active: false } });
    const now = Date.now(), c = code();
    const q = await quickPass({ startedAt: new Date(now), codes: [{ code: c, rotation: 1, generatedAt: new Date(now), expiresAt: new Date(now + MIN) }] });
    const proof = phones[priya.trackId].sign({ sessionTrackId: '', code: c });
    const r = await request(app).post('/api/quick-pass/mark').set(priya.authHeader).send({ code: c, deviceId: proof.installId, latitude: 11.01, longitude: 77.02, locationAccuracy: 10, deviceProof: proof });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const [rec] = (await q.reload()).records;
    assert.equal(rec.security.deviceProofOk, true); assert.ok(!rec.late?.receivedAt);
  });

  it('gives the teacher\'s screen the coming QR windows, so it can turn them without network', async () => {
    const s = await scan({ startedAt: new Date() });
    const r = await request(app).get('/api/qr-attendance/qr-data/' + s.id).set(teacher.authHeader);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const d = r.body.data || r.body;
    assert.ok(d.endsInMs > 0 && Array.isArray(d.ahead) && d.ahead.length >= 1, JSON.stringify(d).slice(0, 300));
    assert.ok(d.ahead.every((w, i, a) => w.startsInMs > 0 && (!i || w.startsInMs > a[i - 1].startsInMs)));
    assert.match(d.ahead[0].qrUrl, /\/attendance\?sid=/);
  });
});
