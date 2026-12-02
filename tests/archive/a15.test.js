/**
 * tests/archive/a15.test.js
 * Cards A1.5 to A1.7 and A-S9: undo and its 7 days, the receipt, the 3-month grievance job and the
 * write lock on classes being archived. Fake Drive, in-memory data.
 */
'use strict';

process.env.NODE_ENV = 'test';

const assert = require('assert');
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { suite } = require('../helpers/harness');
const { world, oid } = require('../helpers/archiveWorld');
const { fakeDrive } = require('../helpers/fakeDrive');
const { memoryStore } = require('../helpers/memoryStore');
const logUtil = require('../../utils/logAction');
const logs = [];
logUtil.logAction = async (...args) => { logs.push(args); };
const notices = require('../../services/notify');
let sent = [];
notices.notify = async (type, opts) => { sent.push({ type, opts }); };

process.env.ARCHIVE_MASTER_KEY = crypto.randomBytes(32).toString('base64');
process.env.ARCHIVE_INDEX_KEY = crypto.randomBytes(32).toString('base64');
process.env.GDRIVE_ARCHIVE_FOLDER_ID = 'folder';
process.env.BACKUP_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

const t = suite('Archive undo, receipt, grievance job and write lock (A1.5-A1.7)');
const NOW = new Date('2026-12-01T10:00:00Z');
const later = days => new Date(NOW.getTime() + days * 86400000);
const BY = { id: String(new mongoose.Types.ObjectId()), name: 'Janani', sessionId: 'S1' };

async function prepared() {
  logs.length = 0;
  sent = [];
  const w = world();
  const batches = require('../../services/archive/batches');
  const job = await batches.createJob({ batch: '2022-2026' }, BY, NOW);
  await batches.setOutcomes(job._id, [
    { studentId: String(w.ids.karthik), outcome: 'graduated' }, { studentId: String(w.ids.meena), outcome: 'graduated' }, { studentId: String(w.ids.arun), outcome: 'arrear' }
  ], BY);
  await require('../../services/archive/dryRun').run(job._id, NOW);
  const drive = fakeDrive();
  const store = memoryStore(w);
  const picture = () => ['Student', 'User', 'Password', 'StudentAttendance', 'ClassAttendance', 'ClassSession', 'ExamAttendance', 'LeaveRequest', 'TrustEvent', 'LiveSessionsAtt', 'Timetable', 'Notification']
    .map(n => [n, w.tables[w.key(n)].map(r => { const copy = Object.assign({}, r); delete copy.frozenAt; delete copy.arrearOf; return JSON.stringify(copy, Object.keys(copy).sort()); }).sort()]);
  const runner = require('../../services/archive/runner').createRunner({ drive, store, now: () => NOW, backoffMs: 0 });
  return { w, job, drive, store, picture, runner };
}
async function archived() {
  const { w, job, drive, store, picture, runner } = await prepared();
  const before = picture();
  await runner.run(job._id, BY);
  const archiveId = w.tables.Archive[0].archiveId;
  return { w, job, drive, store, archiveId, before, picture };
}
const undoer = ctx => require('../../services/archive/undo').createUndo({ drive: ctx.drive, store: ctx.store, now: () => later(3) });
const refused = code => err => err.code === code;

t.test('A1.5 undo within 7 days puts every record back as it was', async () => {
  const ctx = await archived();
  await undoer(ctx).undo(ctx.archiveId, BY);
  assert.deepStrictEqual(ctx.picture(), ctx.before);
  const { w } = ctx;
  assert.ok(w.tables.Class.every(c => c.status === 'active' && !c.archiveId));
  const arrear = w.tables[w.key('Student')].find(s => s.trackId === 'TR-ARU');
  assert.deepStrictEqual([arrear.arrearOf, arrear.trust.score], ['', 80]);
  assert.strictEqual(w.tables.Archive[0].status, 'undone');
  assert.strictEqual(w.tables.ArchiveIndex.length, 0);
  assert.ok([...ctx.drive.files.values()].every(f => f.trashed), 'drive copies are trashed');
  await assert.rejects(() => undoer(ctx).undo(ctx.archiveId, BY), refused('NOT_UNDOABLE'));
});

t.test('A1.5 after 7 days there is no undo, and the safety snapshot is deleted', async () => {
  const ctx = await archived();
  const late = require('../../services/archive/undo').createUndo({ drive: ctx.drive, store: ctx.store, now: () => later(8) });
  await assert.rejects(() => late.undo(ctx.archiveId, BY), refused('UNDO_CLOSED'));
  const { cleanup } = require('../../jobs/archiveCleanup');
  assert.strictEqual(await cleanup({ drive: ctx.drive, now: later(3) }), 0);
  assert.strictEqual(await cleanup({ drive: ctx.drive, now: later(8) }), 1);
  const snapshot = [...ctx.drive.files.values()].find(f => f.name.endsWith('.snapshot'));
  const vault = [...ctx.drive.files.values()].find(f => f.name.endsWith('.mvault'));
  assert.deepStrictEqual([Boolean(snapshot.trashed), Boolean(vault.trashed)], [true, false]);
  assert.strictEqual(await cleanup({ drive: ctx.drive, now: later(9) }), 0);
});

t.test('A1.6 the receipt is a PDF with ids and counts, and no student', async () => {
  const ctx = await archived();
  const { receiptLines, receiptPdf } = require('../../services/archive/receipt');
  const archive = ctx.w.tables.Archive[0];
  const text = receiptLines(archive).map(l => l.join(' ')).join('\n');
  for (const wanted of [ctx.archiveId, '2022-2026', archive.parts[0].sha256, 'Janani']) assert.ok(text.includes(wanted), wanted);
  for (const secret of ['KARTHIK', '714022104001', 'MEENA', archive.parts[0].wrappedKey]) assert.ok(!text.includes(secret));
  const pdf = await receiptPdf(archive);
  assert.strictEqual(pdf.subarray(0, 5).toString(), '%PDF-');
});

t.test('A-S9 the same batch cannot be run twice at once', async () => {
  const ctx = await prepared();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let waiting;
  const reached = new Promise(resolve => { waiting = resolve; });
  const upload = ctx.drive.upload;
  ctx.drive.upload = async (...args) => { waiting(); await gate; return upload(...args); };
  const first = ctx.runner.run(ctx.job._id, BY);
  await reached;
  // A second run that is not refused would wait on the gate for ever, so give it a time limit.
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('the second run was not refused')), 2000); });
  await assert.rejects(() => Promise.race([ctx.runner.run(ctx.job._id, BY), limit]), refused('BUSY'));
  clearTimeout(timer);
  assert.strictEqual(ctx.w.tables.ArchiveLock.length, 1, 'the running one keeps its lock');
  release();
  await first;
  assert.strictEqual(ctx.w.tables.ArchiveJob[0].status, 'done');
});

t.test('A1.5 an archive whose file went bad can still be undone', async () => {
  const ctx = await archived();
  ctx.w.tables.Archive[0].status = 'integrity_failed';
  await undoer(ctx).undo(ctx.archiveId, BY);
  assert.deepStrictEqual(ctx.picture(), ctx.before);
});

function grievanceWorld() {
  logs.length = 0;
  const w = world();
  const add = (n, extra) => w.add('Grievance', [Object.assign({ _id: oid(), ticketNo: 'GRV-000' + n, subject: 'Subject ' + n, teacherName: 'Divya Teacher', category: 'admin' }, extra)]);
  const at = s => new Date(s + 'T10:00:00+05:30');
  add(1, { status: 'closed', resolvedAt: at('2026-09-01') });
  add(2, { status: 'resolved', resolvedAt: at('2026-09-02') });
  add(3, { status: 'declined', cancelledAt: at('2026-08-20'), decline: { at: at('2026-08-20') } });
  add(4, { status: 'progress', resolvedAt: null });
  for (const g of w.tables.Grievance) w.tables.GrievanceMessage.add({ grievanceId: g._id, kind: 'reply', body: 'message of ' + g.ticketNo });
  const drive = fakeDrive();
  const store = memoryStore(w);
  const run = require('../../services/archive/grievances').createGrievanceArchive({ drive, store, now: () => at('2026-12-01') });
  return { w, drive, store, run };
}

t.test('A1.7 finished grievances move three months on, solved or declined; younger and open ones stay', async () => {
  const { w, drive, run } = grievanceWorld();
  const result = await run.run();
  assert.strictEqual(result.moved, 2);
  assert.deepStrictEqual(w.tables.Grievance.map(g => g.ticketNo).sort(), ['GRV-0002', 'GRV-0004']);
  assert.strictEqual(w.tables.GrievanceMessage.length, 2);
  const archive = w.tables.Archive[0];
  assert.deepStrictEqual([archive.kind, archive.status, /^MSTR-GRV-\d{4}$/.test(archive.archiveId)], ['grievance', 'active', true]);
  for (const file of drive.files.values()) assert.ok(!file.data.includes(Buffer.from('message of')) && !file.data.includes(Buffer.from('Divya')));
  assert.ok(w.tables.ArchiveIndex.length === 2 && !JSON.stringify(w.tables.ArchiveIndex).toLowerCase().includes('divya'));
  assert.strictEqual((await run.run()).moved, 0, 'a second run finds nothing');
});

t.test('A1.7 a failed verify removes nothing, and without keys the job does nothing', async () => {
  const broken = grievanceWorld();
  broken.drive.fail.download = true;
  await assert.rejects(() => broken.run.run());
  assert.strictEqual(broken.w.tables.Grievance.length, 4);
  assert.strictEqual(broken.w.tables.GrievanceMessage.length, 4);
  assert.ok([...broken.drive.files.values()].every(f => f.trashed));
  assert.strictEqual(broken.w.tables.ArchiveLock.length, 0);

  const off = grievanceWorld();
  const key = process.env.ARCHIVE_MASTER_KEY;
  delete process.env.ARCHIVE_MASTER_KEY;
  const result = await off.run.run();
  process.env.ARCHIVE_MASTER_KEY = key;
  assert.deepStrictEqual([result.moved, result.skipped], [0, 'not_configured']);
  assert.strictEqual(off.w.tables.Grievance.length, 4);
});

t.test('A-S9 writes to a class being archived answer 409', async () => {
  const w = world();
  w.tables.Class.find(c => String(c._id) === String(w.ids.clsA)).archiveLock = 'job1';
  const { classArchiveGuard } = require('../../middleware/classArchiveGuard');
  require('../../models').Class.db = { readyState: 1 };
  const app = express();
  app.use(express.json());
  app.use(classArchiveGuard);
  app.use((req, res) => res.json({ ok: true }));
  await request(app).post('/attendance').send({ classId: String(w.ids.clsA) }).expect(409);
  await request(app).put(`/timetable?classId=${w.ids.clsA}`).send({}).expect(409);
  await request(app).post('/attendance').send({ classId: 'CL-IV CSE-A' }).expect(409);
  await request(app).post('/attendance').send({ classId: String(w.ids.clsNew) }).expect(200);
  await request(app).get(`/attendance?classId=${w.ids.clsA}`).expect(200);
});

t.run().then(() => process.exit(process.exitCode || 0));
