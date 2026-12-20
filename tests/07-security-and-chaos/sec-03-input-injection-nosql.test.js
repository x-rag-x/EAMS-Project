'use strict';

/**
 * Ring 7 · Security Suite 03 · Injection, NoSQL Hardening, Prototype Pollution, Search ReDoS & Field Primitives
 * Ports legacy IV0-T1 (input-guard), IV0-T2 (exploit-regressions), IV0-T3 (search-escape),
 * IV1-T2 (fields), and IV3-T6 (sanitizeFilter + mongoose.trusted).
 */

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const request = require('supertest');
const { startMongo, stopMongo } = require('../_infra/mongo');
const { getApp } = require('../_infra/app');
const { mintAuthSession } = require('../_infra/auth');
const { buildSearch, escapeRegex } = require('../../utils/search');
const f = require('../../validation/fields');

const ROOT = path.resolve(__dirname, '../..');

describe('Ring 7 · SEC-03 · Input Guard, Exploit Regressions, NoSQL, ReDoS & Field Primitives', () => {
  let app;
  let admin;
  let student;
  let teacher;

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();
    admin = await mintAuthSession('admin');
    student = await mintAuthSession('student');
    teacher = await mintAuthSession('teacher');
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('IV0-T1: global inputGuard rejects $, prototype keys, depth > 8, dotted keys, and query $ operators', async () => {
    assert.equal((await request(app).post('/api/assignments/bulk').send({ $ne: null })).status, 400);
    assert.equal((await request(app).post('/api/assignments/bulk').send({ a: { b: { $gt: 10 } } })).status, 400);
    assert.equal((await request(app).post('/api/assignments/bulk').send({ assignments: [{ $ne: 'x' }] })).status, 400);
    assert.equal((await request(app).post('/api/assignments/bulk').send({ 'meta.source': 'client' })).status, 400);

    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const payload = JSON.parse(`{"${key}": {"polluted": true}}`);
      const res = await request(app).post('/api/assignments/bulk').send(payload);
      assert.equal(res.status, 400, `Expected 400 for key ${key}`);
      assert.equal(res.body.error, 'INPUT_REJECTED');
    }

    let deep = { val: 'too-deep' };
    for (let i = 8; i >= 1; i--) deep = { [`d${i}`]: deep };
    const rDeep = await request(app).post('/api/assignments/bulk').send(deep);
    assert.equal(rDeep.status, 400);
    assert.equal(rDeep.body.error, 'INPUT_REJECTED');

    const rQuery = await request(app).get('/healthz?$gt=1');
    assert.equal(rQuery.status, 400);
    assert.equal(rQuery.body.error, 'INPUT_REJECTED');
  });

  it('IV0-T2: exploited handlers reject operator objects, SQLi strings, bad dates, invalid enums & oversized arrays', async () => {
    const r1 = await request(app)
      .post('/api/assignments/bulk')
      .set(admin.authHeader)
      .send({ classId: 'cls1; DROP TABLE', assignments: [{ classId: 'cls1', subjectId: 'sub1', teacherId: 't1', hallNo: '101' }] });
    assert.equal(r1.status, 400);

    const r2 = await request(app)
      .post('/api/hostel/checkin')
      .set(student.authHeader)
      .send({ token: 'a'.repeat(129), deviceId: 'dev_123' });
    assert.ok([400, 403].includes(r2.status), `Expected 400/403 for oversized hostel token (got ${r2.status})`);

    const r3 = await request(app)
      .post('/api/hostel/checkin')
      .set(student.authHeader)
      .send({ token: 'rc1.12345.sig', deviceId: 'd'.repeat(129) });
    assert.ok([400, 403].includes(r3.status), `Expected 400/403 for oversized hostel deviceId (got ${r3.status})`);

    const r4 = await request(app)
      .post('/api/exam-attendance')
      .set(teacher.authHeader)
      .send({ examTrackId: 'EXAM-001', hallNo: '101', date: 'not-a-date', records: [] });
    assert.equal(r4.status, 400);

    const r5 = await request(app)
      .post('/api/exam-attendance')
      .set(teacher.authHeader)
      .send({ examTrackId: 'EXAM-001', hallNo: '101', date: '2026-11-22', records: [{ studentTrackId: 'ST-1', status: 'HACK' }] });
    assert.equal(r5.status, 400);

    const bigRecords = Array.from({ length: 501 }, (_, i) => ({ studentTrackId: `ST-${i}`, status: 'P' }));
    const r6 = await request(app)
      .post('/api/exam-attendance')
      .set(teacher.authHeader)
      .send({ examTrackId: 'EXAM-001', hallNo: '101', date: '2026-11-22', records: bigRecords });
    assert.equal(r6.status, 400);
  });

  it('IV0-T3: search escaping prevents regex injection and ReDoS, enforcing 2..64 char bounds', () => {
    assert.equal(escapeRegex('.*'), '\\.\\*');
    const clauses = buildSearch(['name', 'title'], '.*[a-z]+(test)?');
    assert.equal(clauses[0].name.$regex, '\\.\\*\\[a-z\\]\\+\\(test\\)\\?');

    const evil = ('(a+)+$'.repeat(10) + 'aaaa').slice(0, 64);
    const t0 = performance.now();
    const out = buildSearch(['field'], evil);
    const ms = performance.now() - t0;
    assert.ok(ms < 100, `buildSearch ReDoS check took ${ms.toFixed(1)}ms`);
    assert.equal(new RegExp(out[0].field.$regex).test('a'.repeat(50) + '!'), false);

    assert.throws(() => buildSearch(['name'], 'a'.repeat(65)), (err) => err.status === 400);
    assert.throws(() => buildSearch(['name'], 'a'), (err) => err.status === 400);
    assert.equal(buildSearch(['name'], '   '), null);
  });

  it('IV1-T2: shared validation/fields.js primitives enforce exact safe bounds', () => {
    assert.equal(f.objectId.safeParse('507f1f77bcf86cd799439011').success, true);
    assert.equal(f.objectId.safeParse('zzzzzzzzzzzzzzzzzzzzzzzz').success, false);
    assert.equal(f.ref.safeParse('../etc/passwd').success, false);
    assert.equal(f.ref.safeParse({ $ne: null }).success, false);
    assert.equal(f.name.safeParse('  Alex Mercer  ').data, 'Alex Mercer');
    assert.equal(f.name.safeParse('   ').success, false);
    assert.equal(f.email.safeParse('  User@College.EDU ').data, 'user@college.edu');
    assert.equal(f.email.safeParse('not-an-email').success, false);
    assert.equal(f.phone.safeParse('+91 98765-43210').data, '9876543210');
    assert.equal(f.phone.safeParse('12345').success, false);
    assert.equal(f.dateYmd.safeParse('2026-02-30').success, false);
    assert.equal(f.timeHm.safeParse('24:00').success, false);
    assert.equal(f.academicYear.safeParse('2025-2026').success, true);
    assert.equal(f.academicYear.safeParse('2025-2029').success, false);
    assert.equal(f.batch.safeParse('2025-2029').success, true);
  });

  it('IV3-T6: Mongoose sanitizeFilter neutralizes raw operator objects while preserving mongoose.trusted()', () => {
    const sanitized = mongoose.sanitizeFilter({
      username: { $ne: null },
      role: mongoose.trusted({ $in: ['teacher'] }),
    });
    assert.deepStrictEqual(sanitized.username, { $eq: { $ne: null } });
    assert.deepStrictEqual(sanitized.role.$in, ['teacher']);

    const checks = [
      { file: 'routes/auth.routes.js', minSanitize: 8 },
      { file: 'routes/device.routes.js', minSanitize: 5 },
      { file: 'routes/liveSession.routes.js', minSanitize: 3 },
      { file: 'routes/quickPass.routes.js', minSanitize: 2 },
      { file: 'routes/qrAttendance.routes.js', minSanitize: 4 },
      { file: 'routes/hostel.routes.js', minSanitize: 2 },
    ];
    for (const c of checks) {
      const src = fs.readFileSync(path.join(ROOT, c.file), 'utf8');
      const count = (src.match(/sanitizeFilter:\s*true/g) || []).length;
      assert.ok(count >= c.minSanitize, `${c.file} expected >=${c.minSanitize} sanitizeFilter:true, found ${count}`);
    }
  });
});
