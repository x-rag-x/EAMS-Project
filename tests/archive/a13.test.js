/**
 * tests/archive/a13.test.js
 * Cards A1.3 and A1.4: the run. Nothing is removed until the uploaded copy has been read back and
 * checked; a stopped run resumes to the same end. Fake Drive, in-memory data.
 */
'use strict';

process.env.NODE_ENV = 'test';

const assert = require('assert');
const crypto = require('crypto');
const mongoose = require('mongoose');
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
const M = require('../../models');

process.env.ARCHIVE_MASTER_KEY = crypto.randomBytes(32).toString('base64');
process.env.ARCHIVE_INDEX_KEY = crypto.randomBytes(32).toString('base64');
process.env.GDRIVE_ARCHIVE_FOLDER_ID = 'folder';
process.env.BACKUP_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

const t = suite('Archive run (A1.3, A1.4)');
const batches = () => require('../../services/archive/batches');
const NOW = new Date('2026-12-01T10:00:00Z');
const BY = { id: String(new mongoose.Types.ObjectId()), name: 'Janani', sessionId: 'S1' };

async function setup() {
  logs.length = 0;
  sent = [];
  const w = world();
  const job = await batches().createJob({ batch: '2022-2026' }, BY, NOW);
  await batches().setOutcomes(job._id, [
    { studentId: String(w.ids.karthik), outcome: 'graduated' }, { studentId: String(w.ids.meena), outcome: 'graduated' }, { studentId: String(w.ids.arun), outcome: 'arrear' }
  ], BY);
  await require('../../services/archive/dryRun').run(job._id, NOW);
  const drive = fakeDrive();
  const store = memoryStore(w);
  const { createRunner } = require('../../services/archive/runner');
  const runner = createRunner({ drive, store, now: () => NOW, backoffMs: 0 });
  return { w, job, drive, store, runner };
}

const rows = (w, name) => w.tables[w.key(name)];
const names = (w, name, field) => rows(w, name).map(r => r[field]).sort();
// Everything the run may touch, as text, to prove nothing moved.
const picture = w => JSON.stringify(['Student', 'User', 'Password', 'StudentAttendance', 'ClassAttendance', 'ClassSession', 'ExamAttendance', 'LeaveRequest', 'TrustEvent', 'LiveSessionsAtt', 'Timetable', 'Notification']
  .map(n => [n, rows(w, n).map(r => String(r._id)).sort()]));
const jobRow = (w, job) => w.tables.ArchiveJob.find(j => String(j._id) === String(job._id));

const FAULTS = [
  ['export', ({ w }) => { M.TrustEvent.find = () => { throw new Error('db gone'); }; void w; }],
  ['upload', ({ drive }) => { drive.fail.upload = true; }],
  ['permissions', ({ drive }) => { drive.fail.assertPrivate = true; }],
  ['download', ({ drive }) => { drive.fail.download = true; }],
  ['corrupted', ({ drive }) => {
    const download = drive.download;
    drive.download = async (id, range) => { const data = await download(id, range); data[data.length - 1] ^= 1; return data; };
  }]
];

for (const [name, inject] of FAULTS) {
  t.test(`A-S4 a failure at ${name} removes nothing`, async () => {
    const ctx = await setup();
    const before = picture(ctx.w);
    inject(ctx);
    await assert.rejects(() => ctx.runner.run(ctx.job._id, BY));
    assert.strictEqual(picture(ctx.w), before);
    assert.ok(!ctx.store.calls.some(c => c.startsWith('remove')));
    assert.strictEqual(jobRow(ctx.w, ctx.job).status, 'failed');
    assert.ok(ctx.w.tables.Class.every(c => !c.archiveLock && c.status !== 'archived'), 'classes are unlocked');
    assert.strictEqual(ctx.w.tables.ArchiveLock.length, 0, 'the server lock is released');
  });
}

t.test('a retry after a failed upload finishes the run, and the bad file is not left behind', async () => {
  const ctx = await setup();
  const download = ctx.drive.download;
  ctx.drive.download = async (id, range) => { const data = await download(id, range); data[data.length - 1] ^= 1; return data; };
  await assert.rejects(() => ctx.runner.run(ctx.job._id, BY));
  ctx.drive.download = download;
  const trashedAfterFail = [...ctx.drive.files.values()].filter(f => f.trashed).length;
  assert.ok(trashedAfterFail >= 1);
  await ctx.runner.run(ctx.job._id, BY);
  assert.strictEqual(jobRow(ctx.w, ctx.job).status, 'done');
});

t.test('an upload that fails twice succeeds on the third try', async () => {
  const ctx = await setup();
  ctx.drive.fail.upload = 2;
  await ctx.runner.run(ctx.job._id, BY);
  assert.strictEqual(jobRow(ctx.w, ctx.job).status, 'done');
});

t.test('after the run the graduates are gone, arrears keep exams and totals, classes are flagged', async () => {
  const { w, job, runner } = await setup();
  await runner.run(job._id, BY);

  assert.deepStrictEqual(names(w, 'Student', 'trackId'), ['TR-ARU', 'TR-CUR']);
  assert.deepStrictEqual(names(w, 'User', 'trackId'), ['TR-ARU', 'TR-CUR']);
  assert.deepStrictEqual(names(w, 'Password', 'trackId'), ['TR-ARU', 'TR-CUR']);
  assert.deepStrictEqual(names(w, 'StudentAttendance', 'studentTrackId'), ['TR-ARU', 'TR-CUR']);
  assert.deepStrictEqual(names(w, 'TrustEvent', 'studentTrackId'), ['TR-CUR'], 'graduates and arrears');
  assert.deepStrictEqual(names(w, 'LiveSessionsAtt', 'studentTrackId'), ['TR-CUR']);
  assert.deepStrictEqual(names(w, 'LeaveRequest', 'studentTrackId'), ['TR-ARU', 'TR-CUR']);
  assert.strictEqual(rows(w, 'Notification').length, 2);
  assert.strictEqual(rows(w, 'ClassAttendance').length, 1);
  assert.strictEqual(rows(w, 'ClassSession').length, 1);
  assert.strictEqual(rows(w, 'Timetable').length, 1);
  assert.deepStrictEqual(rows(w, 'ExamAttendance')[0].records.map(r => r.studentTrackId), ['TR-ARU', 'TR-CUR']);

  const arrear = rows(w, 'Student').find(s => s.trackId === 'TR-ARU');
  assert.strictEqual(arrear.arrearOf, '2022-2026');
  assert.strictEqual(arrear.trust, undefined);
  assert.ok(rows(w, 'StudentAttendance').find(a => a.studentTrackId === 'TR-ARU').frozenAt);
  assert.strictEqual(rows(w, 'StudentAttendance').find(a => a.studentTrackId === 'TR-ARU').overallPercentage, 82);

  const classes = Object.fromEntries(w.tables.Class.map(c => [c.name, [c.status, c.archiveLock || null]]));
  assert.deepStrictEqual(classes, { 'IV CSE-A': ['archived', null], 'IV CSE-B': ['archived', null], 'II CSE-A': ['active', null] });

  const archive = w.tables.Archive[0];
  assert.match(archive.archiveId, /^MSTR-ARC-\d{4}$/);
  assert.deepStrictEqual([archive.status, archive.graduatesCount, archive.arrearsKept, archive.classesCount], ['active', 2, 1, 2]);
  assert.strictEqual(Math.round((new Date(archive.undoUntil) - NOW) / 86400000), 7);
  assert.strictEqual(jobRow(w, job).status, 'done');
  assert.ok(sent.some(n => n.type === 'sys.archive_done'));
  assert.ok(logs.some(l => /ledger/i.test(l.join(' '))), 'ledger removal is logged');
});

t.test('arrear totals survive a recalculation', async () => {
  const { w, job, runner } = await setup();
  await runner.run(job._id, BY);
  const { computeStudentAttendance } = require('../../utils/attendanceCalculator');
  const out = await computeStudentAttendance('TR-ARU');
  assert.strictEqual(out.overallPercentage, 82);
  assert.strictEqual(rows(w, 'StudentAttendance').find(a => a.studentTrackId === 'TR-ARU').overallPercentage, 82);
});

t.test('nothing readable reaches Drive or the logs', async () => {
  const { job, drive, runner } = await setup();
  await runner.run(job._id, BY);
  for (const file of drive.files.values()) {
    for (const secret of ['KARTHIK', '714022104001', 'TR-KAR', 'HASH-']) assert.ok(!file.data.includes(Buffer.from(secret)), `${secret} readable in ${file.name}`);
    assert.ok(/^MSTR-ARC-\d{4}\.(p\d+\.mvault|snapshot)$/.test(file.name), file.name);
  }
  const text = JSON.stringify([logs, sent.map(n => n.opts.params)]);
  for (const secret of ['KARTHIK', '714022104001', 'TR-KAR']) assert.ok(!text.includes(secret), `${secret} in logs or notices`);
});

t.test('the vault holds the records without password hashes, and the index only keyed tokens', async () => {
  const { w, job, drive, runner } = await setup();
  await runner.run(job._id, BY);
  const C = require('../../services/archive/crypto');
  const part = w.tables.Archive[0].parts[0];
  const vault = C.openVault(drive.files.get(part.driveFileId).data, part.wrappedKey, C.loadKeys());
  const all = vault.header.chunks.map(c => vault.chunk(c.name));
  const { gunzipSync } = require('zlib');
  const text = all.map(b => gunzipSync(b).toString()).join('\n');
  assert.ok(text.includes('KARTHIK RAJA M') && text.includes('714022104002'));
  assert.ok(!text.includes('HASH-'), 'password hashes are never archived');
  const index = JSON.stringify(w.tables.ArchiveIndex);
  assert.ok(!index.toLowerCase().includes('karthik') && !index.includes('714022104001'));
  assert.strictEqual(w.tables.ArchiveIndex.filter(i => i.kind === 'student').length, 2);
});

t.test('a crash during removal resumes to the same end state', async () => {
  const whole = await setup();
  await whole.runner.run(whole.job._id, BY);
  const expected = ['Student', 'User', 'TrustEvent', 'ClassSession', 'LeaveRequest'].map(n => rows(whole.w, n).length);

  const ctx = await setup();
  ctx.store.fail.remove = 4;
  await assert.rejects(() => ctx.runner.run(ctx.job._id, BY));
  assert.strictEqual(jobRow(ctx.w, ctx.job).state.stage, 'verified');
  assert.ok(ctx.w.tables.Class.some(c => c.archiveLock), 'the batch stays locked while half removed');
  await ctx.runner.run(ctx.job._id, BY);
  assert.deepStrictEqual(['Student', 'User', 'TrustEvent', 'ClassSession', 'LeaveRequest'].map(n => rows(ctx.w, n).length), expected);
  assert.strictEqual(jobRow(ctx.w, ctx.job).status, 'done');
  assert.strictEqual(ctx.w.tables.Archive.length, 1);
});

t.test('A-S9 one run at a time, and only for a batch whose students all have an outcome', async () => {
  const ctx = await setup();
  ctx.w.tables.ArchiveLock.add({ _id: 'run', jobId: 'another', expiresAt: new Date(NOW.getTime() + 60000) });
  await assert.rejects(() => ctx.runner.run(ctx.job._id, BY), e => e.code === 'BUSY');
  const other = await setup();
  await M.ArchiveJob.updateOne({ _id: other.job._id }, { $set: { outcomes: [] } });
  await assert.rejects(() => other.runner.run(other.job._id, BY), e => e.code === 'NOT_READY');
});

t.run().then(() => process.exit(process.exitCode || 0));
