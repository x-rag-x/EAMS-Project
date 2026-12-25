'use strict';

/**
 * Teacher Portal exports.
 * - Every teacher may export what the Teacher Portal shows, by default (pages.teacher has the "export" action).
 * - The default covers the portal's own data only: reports the server builds itself keep their own rights.
 * - A refused export never restricts the account or ends the session.
 */

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const mongoose = require('mongoose');
const request = require('supertest');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { assertXlsxBuffer, assertPdfBuffer } = require('../../_infra/assertions');
const M = require('../../../models');
const { getCachedArtifactPath } = require('../../../services/exportAuthorizationService');

const HEADERS = ['#', 'Reg No', 'Name'];
const ROWS = [[1, '714025104001', 'Alice'], [2, '714025104002', 'Bob']];

describe('Ring 5 · Exports · Teacher Portal exports are allowed by default and never restrict a user', () => {
  let app;
  let teacher;
  let other;
  const files = [];

  const post = (who, url, body) => request(app).post(url).set(who.authHeader).send(body);
  const binary = (req) => req.buffer(true).parse((res, cb) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });

  async function draft(who, body) {
    const res = await post(who, '/api/export/request', {
      format: 'xlsx',
      sourcePortal: 'teacher',
      sourcePage: '/teacher/students',
      payloadSnapshot: { headers: HEADERS, rows: ROWS, recordCount: ROWS.length },
      ...body
    });
    assert.equal(res.status, 200, `request failed: ${JSON.stringify(res.body)}`);
    return res.body.data;
  }

  const authorize = (who, d, code) => post(who, '/api/export/authorize-download', { trackId: d.trackId, code: code || d.code });
  const download = (who, trackId) => binary(request(app).get(`/api/export/download/${trackId}`).set(who.authHeader));

  async function assertStillSignedIn(who, label) {
    const user = await M.User.findOne({ trackId: who.trackId }).lean();
    assert.equal(user.status, 'active', `${label}: the account must stay active`);
    const session = await M.LoginSession.findOne({ sessionId: who.sessionId }).lean();
    assert.equal(session.active, true, `${label}: the session must stay signed in`);
    const res = await request(app).get('/api/auth/access').set(who.authHeader);
    assert.equal(res.status, 200, `${label}: the next request must work`);
  }

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();
    teacher = await mintAuthSession('teacher');
    other = await mintAuthSession('teacher');
  });

  after(async () => {
    const done = await M.ExportHistory.find({ status: 'completed' }).lean();
    done.map(getCachedArtifactPath).filter(Boolean).concat(files).forEach((f) => { try { fs.unlinkSync(f); } catch (_) {} });
    await stopMongo({ drop: true });
  });

  const TEACHER_PAGE_EXPORTS = [
    ['student-list', 'xlsx'],
    ['class-register-all-classes', 'xlsx'],
    ['attendance-record', 'xlsx'],
    ['defaulters-list', 'xlsx'],
    ['myclasses-students', 'xlsx'],
    ['myclasses-attendance', 'xlsx'],
    ['myclasses-defaulters', 'xlsx'],
    ['workload', 'xlsx'],
    ['attendance-summary', 'pdf'],
    ['teacher-schedule', 'pdf']
  ];

  for (const [reportType, format] of TEACHER_PAGE_EXPORTS) {
    it(`a teacher with no extra page rights can export "${reportType}" from the Teacher Portal`, async () => {
      const d = await draft(teacher, { reportType, format });
      const auth = await authorize(teacher, d);
      assert.equal(auth.status, 200, JSON.stringify(auth.body));
      assert.equal(auth.body.data.allowed, true);
      assert.equal(auth.body.data.returnTo, '/teacher/students', 'the page to go back to');

      const file = await download(teacher, d.trackId);
      assert.equal(file.status, 200);
      if (format === 'pdf') assertPdfBuffer(file.body, reportType);
      else await assertXlsxBuffer(file.body, { minSheets: 1, label: reportType });
    });
  }

  for (const reportType of ['audit-logs', 'grievances-export', 'controller-defaulters', 'student-complete', 'Audit-Logs']) {
    it(`"${reportType}" is refused when a teacher labels it as a Teacher Portal export, without a restriction`, async () => {
      const d = await draft(teacher, { reportType });
      const auth = await authorize(teacher, d);
      assert.equal(auth.status, 403);
      assert.ok(auth.body.error);
      assert.equal(auth.body.details.returnTo, '/teacher/students');
      assert.ok(!auth.body.details.restricted && !auth.body.details.forceLogout);
      await assertStillSignedIn(teacher, reportType);
    });
  }

  it('an Export Center report still needs the "export" page right, without a restriction', async () => {
    const d = await draft(teacher, { reportType: 'student-list', sourcePortal: 'export' });
    assert.equal((await authorize(teacher, d)).status, 403);
    await assertStillSignedIn(teacher, 'export center');
  });

  it('a wrong code, a reused code, an unknown Track ID and another user\'s code are refused, without a restriction', async () => {
    const wrong = await draft(teacher, { reportType: 'student-list' });
    assert.equal((await authorize(teacher, wrong, 'AAAAAAAA')).status, 403);
    assert.equal((await authorize(teacher, { trackId: 'TR-EXP-999999', code: 'AAAAAAAA' })).status, 403);

    const used = await draft(teacher, { reportType: 'student-list' });
    assert.equal((await authorize(teacher, used)).status, 200);
    assert.equal((await authorize(teacher, used)).status, 403);
    assert.equal((await authorize(other, used)).status, 403);
    const record = await M.ExportHistory.findOne({ exportTrackId: used.trackId }).lean();
    assert.equal(record.status, 'completed', 'a refused retry must not relabel a finished export');

    await assertStillSignedIn(teacher, 'code checks');
    await assertStillSignedIn(other, 'another user\'s code');
  });

  it('the download never rebuilds a Teacher Portal export from live collections', async () => {
    const unapproved = await draft(teacher, { reportType: 'myclasses-attendance' });
    assert.equal((await download(teacher, unapproved.trackId)).status, 410);

    const d = await draft(teacher, { reportType: 'teacher-schedule' });
    assert.equal((await authorize(teacher, d)).status, 200);
    fs.unlinkSync(getCachedArtifactPath(await M.ExportHistory.findOne({ exportTrackId: d.trackId }).lean()));
    assert.equal((await download(teacher, d.trackId)).status, 410);
  });

  it('the attendance registry exports for the class advisor and is refused for other teachers', async () => {
    const cls = await M.Class.create({
      name: '25-29 CSE-A', deptId: new mongoose.Types.ObjectId(), deptName: 'CSE', deptCode: 'CSE',
      year: 'II Year', batch: '2025-2029', sem: '3', advisorTeacherId: teacher.user._id
    });
    const body = {
      reportType: 'registry-export',
      payloadSnapshot: undefined,
      filters: { classId: String(cls._id) },
      dateRange: { start: '2026-12-01', end: '2026-12-05' }
    };

    const own = await draft(teacher, body);
    const ok = await authorize(teacher, own);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const file = await download(teacher, own.trackId);
    assert.equal(file.status, 200);
    await assertXlsxBuffer(file.body, { minSheets: 1, label: 'registry-export' });

    const foreign = await draft(other, body);
    assert.equal((await authorize(other, foreign)).status, 403);
    await assertStillSignedIn(other, 'registry');
  });
});
