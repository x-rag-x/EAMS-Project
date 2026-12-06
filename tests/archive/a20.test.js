/**
 * tests/archive/a20.test.js
 * The /api/archive run and vault routes (A1 routes, A2): step-up, the 15-minute unlock, search,
 * records read by byte range, export, restore of one student, the access log and the integrity job.
 */
'use strict';

process.env.NODE_ENV = 'test';
process.env.DISABLE_RATE_LIMIT_IN_TEST = 'true';

const assert = require('assert');
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const bcrypt = require('@node-rs/bcrypt');
const { suite } = require('../helpers/harness');
const { world } = require('../helpers/archiveWorld');
const { fakeDrive } = require('../helpers/fakeDrive');
const { memoryStore } = require('../helpers/memoryStore');
const logUtil = require('../../utils/logAction');
const logs = [];
logUtil.logAction = async (...args) => { logs.push(args); };
const notices = require('../../services/notify');
let sent = [];
notices.notify = async (type, opts) => { sent.push({ type, opts }); };
const mailer = require('../../utils/mailer');
let mails = [];
mailer.sendGenericMail = async m => { mails.push(m); return { sent: true }; };
const countService = require('../../services/countService');
Object.defineProperty(countService, 'modifyCount', { value: async () => {} });
const M = require('../../models');

process.env.ARCHIVE_MASTER_KEY = crypto.randomBytes(32).toString('base64');
process.env.ARCHIVE_INDEX_KEY = crypto.randomBytes(32).toString('base64');
process.env.GDRIVE_ARCHIVE_FOLDER_ID = 'folder';
process.env.BACKUP_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

const t = suite('Archive routes and vault (A2)');
const SUDO = new mongoose.Types.ObjectId();
const service = require('../../services/archive/service');
let passwordHash;

const app = express();
app.set('query parser', 'simple');
app.use(express.json());
app.use((req, res, next) => {
  req.user = { _id: String(SUDO), trackId: 'T-S', role: 'teacher', name: 'Janani', email: 'janani@college.edu', sessionId: req.headers['x-session'] || 'S1', isSudoAdmin: true };
  req.access = { pages: {} };
  next();
});
app.use('/api/archive', require('../../routes/archive.routes'));
app.use((err, req, res, _next) => { console.error(err); res.status(500).json({ error: 'x' }); });
const api = {
  get: (url, session) => request(app).get('/api/archive' + url).set('x-session', session || 'S1'),
  post: (url, body, session) => request(app).post('/api/archive' + url).set('x-session', session || 'S1').send(body || {}),
  patch: (url, body) => request(app).patch('/api/archive' + url).send(body)
};

async function stepUp(purpose) {
  // Only three codes may be asked for in 15 minutes (a05); a test makes more, so forget the old ones.
  rows('StepUpCode').length = 0;
  await api.post('/step-up/start', { purpose }).expect(200);
  const code = /\b(\d{6})\b/.exec(mails[mails.length - 1].text)[1];
  return (await api.post('/step-up/verify', { purpose, password: 'Correct-Pass1', code }).expect(200)).body.data.stepUpId;
}

let w, drive, store;
async function setup() {
  passwordHash = passwordHash || await bcrypt.hash('Correct-Pass1', 4);
  logs.length = 0; sent = []; mails = [];
  w = world();
  w.tables.Teacher.add({ _id: SUDO, trackId: 'T-S', password: passwordHash });
  w.tables.Settings.add({ key: 'models', value: { modelArchive: true } });
  require('../../utils/settingsCache').invalidateSettingsCache();
  M.Settings.db = { readyState: 1 };
  drive = fakeDrive();
  store = memoryStore(w);
  service.configure({ drive, store, background: false, backoffMs: 0 });
}

const rows = name => w.tables[w.key(name)];

async function archive() {
  await setup();
  const made = (await api.post('/jobs', { batch: '2022-2026', readyReason: 'test' }).expect(201)).body.data;
  await api.patch(`/jobs/${made.id}/students`, { set: [
    { studentId: String(w.ids.karthik), outcome: 'graduated' }, { studentId: String(w.ids.meena), outcome: 'graduated' }, { studentId: String(w.ids.arun), outcome: 'arrear' }
  ] }).expect(200);
  await api.post(`/jobs/${made.id}/review`).expect(200);
  const id = await stepUp('run');
  await api.post(`/jobs/${made.id}/run`, { stepUpId: id, typedBatch: '2022-2026', attest: true }).expect(202);
  const progress = (await api.get(`/jobs/${made.id}/progress`).expect(200)).body.data;
  return { jobId: made.id, archiveId: progress.archiveId, progress };
}

t.test('run needs the step-up, the typed batch and the attestation', async () => {
  await setup();
  const made = (await api.post('/jobs', { batch: '2022-2026', readyReason: 'test' }).expect(201)).body.data;
  await api.post(`/jobs/${made.id}/review`).expect(200);
  await api.post(`/jobs/${made.id}/run`, { stepUpId: 'a'.repeat(24), typedBatch: '2022-2025', attest: true }).expect(400);
  await api.post(`/jobs/${made.id}/run`, { stepUpId: 'a'.repeat(24), typedBatch: '2022-2026', attest: false }).expect(400);
  await api.post(`/jobs/${made.id}/run`, { stepUpId: 'a'.repeat(24), typedBatch: '2022-2026', attest: true }).expect(409);
  assert.strictEqual(rows('Student').length, 4);
  assert.strictEqual(drive.calls.length, 0);
});

t.test('a full run through the routes, then the list and the receipt', async () => {
  const { archiveId, progress } = await archive();
  assert.strictEqual(progress.status, 'done');
  assert.ok(progress.steps.every(s => s.state === 'done'));
  const list = (await api.get('/').expect(200)).body.data;
  assert.strictEqual(list[0].archiveId, archiveId);
  assert.ok(!JSON.stringify(list).includes('wrappedKey') && !JSON.stringify(list).includes('driveFileId'));
  await api.get(`/${archiveId}/receipt.pdf`).expect(200).expect('Content-Type', /pdf/);
});

t.test('the screens get what they show: draft header, receipt lines, attendance in the vault list', async () => {
  const { jobId, archiveId } = await archive();
  const job = (await api.get(`/jobs/${jobId}`).expect(200)).body.data;
  assert.deepStrictEqual(job.depts, ['CSE']);
  assert.ok('endsAt' in job && job.createdBy === 'Janani' && job.updatedAt !== undefined);
  const progress = (await api.get(`/jobs/${jobId}/progress`).expect(200)).body.data;
  assert.deepStrictEqual([progress.batch, progress.startedBy, Boolean(progress.startedAt)], ['2022-2026', 'Janani', true]);
  const item = (await api.get('/').expect(200)).body.data[0];
  const part = w.tables.Archive[0].parts[0];
  assert.deepStrictEqual([item.file.name, item.file.sha256, Boolean(item.file.verifiedAt)], [`${archiveId}.p1.mvault`, part.sha256, true]);
  await api.post('/vault/unlock', { stepUpId: await stepUp('unlock') }).expect(200);
  const people = (await api.get(`/vault/${archiveId}/students`).expect(200)).body.data;
  assert.strictEqual(people.find(p => p.name === 'KARTHIK RAJA M').attendance, 82);
});

t.test('a draft card on the home page says who, when and how many arrears', async () => {
  await setup();
  const made = (await api.post('/jobs', { batch: '2022-2026', readyReason: 'test' }).expect(201)).body.data;
  await api.patch(`/jobs/${made.id}/students`, { set: [{ studentId: String(w.ids.arun), outcome: 'arrear' }] }).expect(200);
  const card = (await api.get('/batches').expect(200)).body.data.find(b => b.batch === '2022-2026');
  assert.deepStrictEqual([card.jobId, card.state, card.arrears, card.draftBy], [made.id, 'draft', 1, 'Janani']);
});

t.test('a run that stopped after the classes were marked can still be found and finished', async () => {
  await setup();
  const made = (await api.post('/jobs', { batch: '2022-2026', readyReason: 'test' }).expect(201)).body.data;
  await api.patch(`/jobs/${made.id}/students`, { set: [
    { studentId: String(w.ids.karthik), outcome: 'graduated' }, { studentId: String(w.ids.meena), outcome: 'graduated' }, { studentId: String(w.ids.arun), outcome: 'arrear' }
  ] }).expect(200);
  await api.post(`/jobs/${made.id}/review`).expect(200);
  // what a server restart leaves behind: classes marked, job still 'running', nothing working on it
  rows('Class').filter(c => c.batch === '2022-2026').forEach(c => { c.status = 'archived'; });
  Object.assign(rows('ArchiveJob')[0], { status: 'running', state: { stage: 'removed' } });
  const card = (await api.get('/batches').expect(200)).body.data.find(b => b.batch === '2022-2026');
  assert.ok(card, 'the batch is still listed');
  assert.deepStrictEqual([card.jobId, card.jobStatus], [made.id, 'running']);
  const progress = (await api.get(`/jobs/${made.id}/progress`).expect(200)).body.data;
  assert.strictEqual(progress.stalled, true);
});

t.test('A-S6 the vault is shut until unlocked, for this sign-in only, for 15 minutes', async () => {
  const { archiveId } = await archive();
  const url = `/vault/${archiveId}/students`;
  await api.get(url).expect(423);
  await api.post('/vault/unlock', { stepUpId: 'a'.repeat(24) }).expect(403);
  const opened = (await api.post('/vault/unlock', { stepUpId: await stepUp('unlock') }).expect(200)).body.data;
  assert.ok(new Date(opened.expiresAt) - Date.now() <= 15 * 60000);
  const res = await api.get(url).expect(200);
  assert.strictEqual(res.headers['cache-control'], 'no-store');
  assert.deepStrictEqual(res.body.data.map(s => s.name).sort(), ['ARUN P', 'KARTHIK RAJA M', 'MEENA S']);
  await api.get(url, 'S2').expect(423);
  rows('VaultSession')[0].expiresAt = new Date(Date.now() - 1000);
  await api.get(url).expect(423);
  await api.post('/vault/unlock', { stepUpId: await stepUp('unlock') }).expect(200);
  await api.post('/vault/lock').expect(200);
  await api.get(url).expect(423);
});

async function unlocked() {
  const ctx = await archive();
  await api.post('/vault/unlock', { stepUpId: await stepUp('unlock') }).expect(200);
  return ctx;
}

t.test('A-S7 search finds by name words or register number, never a short number', async () => {
  await unlocked();
  const find = async q => (await api.get('/vault/search?q=' + encodeURIComponent(q)).expect(200)).body.data.map(r => r.name);
  assert.deepStrictEqual(await find('karthik raja'), ['KARTHIK RAJA M']);
  assert.deepStrictEqual(await find('714022104002'), ['MEENA S']);
  assert.strictEqual((await find('714022')).length, 2);
  assert.deepStrictEqual(await find('nobody here'), []);
  await api.get('/vault/search?q=71402').expect(400);
});

t.test('one record is read by byte range, with attendance and leave, and the open is logged', async () => {
  const { archiveId } = await unlocked();
  const part = w.tables.Archive[0].parts[0];
  const size = drive.files.get(part.driveFileId).data.length;
  let bytes = 0;
  const download = drive.download;
  drive.download = async (id, range) => { const data = await download(id, range); bytes += data.length; assert.ok(range, 'a whole part was downloaded'); return data; };
  const data = (await api.get(`/vault/${archiveId}/students/${w.ids.karthik}`).expect(200)).body.data;
  drive.download = download;
  assert.ok(bytes < size, `${bytes} of ${size}`);
  assert.strictEqual(data.student.name, 'KARTHIK RAJA M');
  assert.strictEqual(data.records.StudentAttendance.length, 1);
  assert.strictEqual(data.records.LeaveRequest.length, 1);
  assert.ok(!JSON.stringify(data).includes('HASH-'));
  await api.get(`/vault/${archiveId}/students/${w.ids.current}`).expect(404);
  await api.get(`/vault/${archiveId}/students/${w.ids.karthik}/export.pdf`).expect(200).expect('Content-Type', /pdf/);
  const log = (await api.get(`/vault/${archiveId}/access-log`).expect(200)).body.data;
  assert.ok(log.some(e => e.action === 'open_student') && log.some(e => e.action === 'export_pdf'));
  assert.ok(!JSON.stringify(log).includes('KARTHIK'));
  const classes = (await api.get(`/vault/${archiveId}/classes`).expect(200)).body.data;
  const klass = (await api.get(`/vault/${archiveId}/classes/${classes.find(c => c.name === 'IV CSE-A').ref}`).expect(200)).body.data;
  assert.strictEqual(klass.records.Timetable.length, 1);
});

t.test('restoring one graduate needs a step-up; they sign in only after a password reset', async () => {
  const { archiveId } = await unlocked();
  const url = `/vault/${archiveId}/students/${w.ids.karthik}/restore`;
  await api.post(url, { stepUpId: 'a'.repeat(24) }).expect(403);
  await api.post(url, { stepUpId: await stepUp('restore') }).expect(200);
  const back = rows('Student').find(s => s.trackId === 'TR-KAR');
  assert.ok(back && back.mustChangePassword === true);
  assert.notStrictEqual(back.password, 'HASH-TR-KAR');
  assert.strictEqual(rows('User').filter(u => u.trackId === 'TR-KAR').length, 1);
  assert.strictEqual(rows('StudentAttendance').filter(a => a.studentTrackId === 'TR-KAR').length, 1);
  assert.ok(rows('ExamAttendance')[0].records.some(r => r.studentTrackId === 'TR-KAR'));
  assert.ok(rows('StudentAttendance').find(a => a.studentTrackId === 'TR-KAR').frozenAt, 'the registers stay in the vault, so the totals must not be recounted');
  await api.post(url, { stepUpId: await stepUp('restore') }).expect(409);
});

t.test('A2.5 the nightly check removes added sharing, notices a changed file and tells the Sudo Admins', async () => {
  const { archiveId } = await archive();
  const { check } = require('../../jobs/archiveIntegrity');
  assert.strictEqual((await check({ drive })).problems, 0);
  const part = w.tables.Archive[0].parts[0];
  drive.files.get(part.driveFileId).permissions.push({ id: 'x', type: 'anyone', role: 'reader' });
  sent = [];
  assert.strictEqual((await check({ drive })).problems, 1);
  assert.strictEqual(drive.files.get(part.driveFileId).permissions.length, 0);
  assert.ok(sent.some(n => n.type === 'sys.alert'));
  drive.files.get(part.driveFileId).data[100] ^= 1;
  await check({ drive });
  assert.strictEqual(w.tables.Archive[0].status, 'integrity_failed');
  assert.strictEqual(w.tables.Archive[0].integrity.ok, false);
  void archiveId;
});

t.test('A2.5 the full read takes the archives in turn, and a failed one stays failed until it reads back', async () => {
  await archive();
  const { check } = require('../../jobs/archiveIntegrity');
  const first = w.tables.Archive[0];
  w.tables.Archive.add(Object.assign({}, first, { _id: new mongoose.Types.ObjectId(), archiveId: 'MSTR-ARC-9999', integrity: undefined }));
  const copy = w.tables.Archive[1];
  await check({ drive, now: new Date('2026-12-02T02:00:00Z') });
  await check({ drive, now: new Date('2026-12-03T02:00:00Z') });
  assert.ok(first.integrity.deepAt && copy.integrity.deepAt, 'each had its turn');
  first.status = 'integrity_failed';
  const download = drive.download;
  drive.download = async () => { throw new Error('unreachable'); };
  await check({ drive, now: new Date('2026-12-04T02:00:00Z') });
  assert.strictEqual(first.status, 'integrity_failed');
  drive.download = download;
  await check({ drive, now: new Date('2026-12-05T02:00:00Z') });
  assert.strictEqual(first.status, 'active');
});

t.test('undo through the routes needs its own step-up', async () => {
  const { archiveId } = await archive();
  await api.post(`/${archiveId}/undo`, { stepUpId: 'a'.repeat(24) }).expect(403);
  await api.post(`/${archiveId}/undo`, { stepUpId: await stepUp('undo') }).expect(200);
  assert.strictEqual(rows('Student').length, 4);
});

t.run().then(() => process.exit(process.exitCode || 0));
