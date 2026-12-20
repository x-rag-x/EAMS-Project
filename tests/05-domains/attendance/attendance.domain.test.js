'use strict';

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { freezeIST } = require('../../_infra/clock');
const { createFakeGeocoder } = require('../../_infra/fakes/fakeGeocoder');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { createDepartment, createClass } = require('../../_infra/factories');
const { EXTRA_SECONDS, checkExtraPass } = require('../../../utils/extraPass');
const { encryptQrPayload, decryptQrPayload, generateQrTrackId } = require('../../../utils/qrCrypto');
const repShareSvc = require('../../../services/repShare');
const M = require('../../../models');

describe('Ring 5 · Domain 02 · Attendance, Extra Pass, Rep Share v2, QR Crypto & Geofence', () => {
  let clock;
  let app;
  let teacher;

  before(async () => {
    clock = freezeIST('2026-11-25T11:20:00+05:30');
    await startMongo({ replicaSet: true });
    app = getApp();
    teacher = await mintAuthSession('teacher');
  });

  after(async () => {
    if (clock) clock.restore();
    await stopMongo({ drop: true });
  });

  it('extraPass enforces 20/30/45s allowlist, post-rotation gate, once-per-session & final-save lock', () => {
    const now = Date.now();
    const base = {
      seconds: 30,
      extraPassUsed: false,
      isFinalSaved: false,
      currentRotation: 2,
      rotationCount: 2,
      rotationsFinishedAt: now - 5000,
      now,
    };

    assert.deepEqual(Array.from(EXTRA_SECONDS), [20, 30, 45]);
    for (const s of [20, 30, 45]) assert.equal(checkExtraPass({ ...base, seconds: s }).ok, true);
    for (const s of [0, 10, 25, 60, -30, 'abc', null, 30.5]) {
      const v = checkExtraPass({ ...base, seconds: s });
      assert.equal(v.ok, false);
      assert.equal(v.status, 400);
    }
    assert.equal(checkExtraPass({ ...base, rotationsFinishedAt: now + 20000 }).code, 'rotations_running');
    assert.equal(checkExtraPass({ ...base, currentRotation: 1 }).code, 'rotations_running');
    assert.equal(checkExtraPass({ ...base, rotationsFinishedAt: null }).code, 'rotations_running');
    assert.equal(checkExtraPass({ ...base, rotationsFinishedAt: now }).ok, true);
    assert.equal(checkExtraPass({ ...base, extraPassUsed: true }).code, 'already_used');
    assert.equal(checkExtraPass({ ...base, isFinalSaved: true }).code, 'already_saved');
  });

  it('qrCrypto encrypts/decrypts AES-256-GCM QR payloads, rejects tampering & derives deterministic window track IDs', () => {
    const payload = JSON.stringify({ s: 'LS-100', w: 5, ts: Date.now() });
    const enc = encryptQrPayload(payload);
    assert.equal(enc.split('.').length, 3, 'QR ciphertext must use iv.tag.data format');
    assert.equal(decryptQrPayload(enc), payload);

    const last = enc.slice(-1) === '0' ? '1' : '0';
    assert.equal(decryptQrPayload(enc.slice(0, -1) + last), '', 'Tampered QR payload must fail decryption');
    assert.equal(generateQrTrackId('secret-abc', 3), generateQrTrackId('secret-abc', 3));
    assert.notEqual(generateQrTrackId('secret-abc', 3), generateQrTrackId('secret-abc', 4));
  });

  it('repShare resolves real class reps and enforces substitute rules on real MongoDB', async () => {
    await clearDatabase();
    const dept = await createDepartment({ code: 'CSE', name: 'Computer Science' });
    const cls = await createClass(dept, { name: 'II-CSE-REP' });
    const rep1 = await mintAuthSession('student', { deptId: dept._id, classId: cls._id, extra: { isRep: true } });
    const peer = await mintAuthSession('student', { deptId: dept._id, classId: cls._id, extra: { isRep: false } });
    const otherCls = await createClass(dept, { name: 'II-CSE-OTHER' });
    const outsider = await mintAuthSession('student', { deptId: dept._id, classId: otherCls._id, extra: { isRep: false } });

    const reps = await repShareSvc.getClassReps(M, cls);
    assert.ok(reps.some((r) => String(r._id) === String(rep1.user._id)), 'Primary rep must be resolved');

    const okSub = await repShareSvc.validateSubstitute(M, { applicant: rep1.user, substituteRepId: peer.user._id, dates: ['2026-11-26'] });
    assert.equal(okSub.ok, true);

    const selfSub = await repShareSvc.validateSubstitute(M, { applicant: rep1.user, substituteRepId: rep1.user._id, dates: ['2026-11-26'] });
    assert.equal(selfSub.ok, false);
    assert.equal(selfSub.status, 400);

    const crossClass = await repShareSvc.validateSubstitute(M, { applicant: rep1.user, substituteRepId: outsider.user._id, dates: ['2026-11-26'] });
    assert.equal(crossClass.ok, false);
    assert.equal(crossClass.status, 400);

    const nonRep = await repShareSvc.validateSubstitute(M, { applicant: peer.user, substituteRepId: rep1.user._id, dates: ['2026-11-26'] });
    assert.equal(nonRep.ok, false);
    assert.equal(nonRep.status, 403);
  });

  it('campus geofence helper distinguishes inside vs outside coordinates accurately', () => {
    const geo = createFakeGeocoder();
    assert.ok(geo.distanceMeters(geo.insidePoint(20)) < 50);
    assert.ok(geo.distanceMeters(geo.outsidePoint(1500)) > 1000);
  });

  it('QR attendance / live-session endpoints enforce auth and never 500 on invalid payloads', async () => {
    const unauth = await request(app).post('/api/qr-attendance/scan').send({ token: 'bogus' });
    assert.ok([400, 401, 403, 404].includes(unauth.status));

    const authed = await request(app)
      .post('/api/live-session/start')
      .set(teacher.authHeader)
      .send({});
    assert.notEqual(authed.status, 500);
  });
});
