/**
 * tests/archive/a11.test.js
 * Cards A1.1 and A1.2: batches, readiness, drafts, outcomes and the dry run. No database.
 */
'use strict';

process.env.NODE_ENV = 'test';

const assert = require('assert');
const { suite } = require('../helpers/harness');
const { world, oid } = require('../helpers/archiveWorld');
const logUtil = require('../../utils/logAction');
logUtil.logAction = async () => {};

const t = suite('Archive batches and dry run (A1.1, A1.2)');
const batches = () => require('../../services/archive/batches');
const dryRun = () => require('../../services/archive/dryRun');
const BY = { name: 'Janani', id: 'u1' };
const NOW = new Date('2026-12-01');
const refused = (status, code) => err => err.status === status && err.code === code;

t.test('A1.1 a batch is ready once its final semester has ended', async () => {
  world();
  const list = await batches().list(NOW);
  const by = Object.fromEntries(list.map(b => [b.batch, b]));
  assert.deepStrictEqual([by['2022-2026'].state, by['2022-2026'].classes, by['2022-2026'].students], ['ready', 2, 3]);
  assert.strictEqual(by['2024-2028'].state, 'not_yet');
  assert.strictEqual((await batches().list(new Date('2026-03-01'))).find(b => b.batch === '2022-2026').state, 'not_yet');
});

t.test('A1.1 a batch that is not ready needs a reason, which is recorded', async () => {
  world();
  await assert.rejects(() => batches().createJob({ batch: '2024-2028' }, BY, NOW), refused(409, 'NOT_READY'));
  const job = await batches().createJob({ batch: '2024-2028', readyReason: 'Course discontinued' }, BY, NOW);
  assert.strictEqual(job.readyByHand.reason, 'Course discontinued');
  assert.strictEqual(job.readyByHand.by, 'Janani');
  await assert.rejects(() => batches().createJob({ batch: '1999-2003' }, BY, NOW), refused(404, 'NOT_FOUND'));
});

t.test('A1.1 one draft per batch, and ids from another batch are refused', async () => {
  const w = world();
  const first = await batches().createJob({ batch: '2022-2026' }, BY, NOW);
  const again = await batches().createJob({ batch: '2022-2026' }, BY, NOW);
  assert.strictEqual(String(first._id), String(again._id));
  await assert.rejects(() => batches().setOutcomes(first._id, [{ studentId: String(w.ids.current), outcome: 'graduated' }], BY), refused(400, 'NOT_IN_BATCH'));
  await assert.rejects(() => batches().setOutcomes(first._id, [{ studentId: String(oid()), outcome: 'graduated' }], BY), refused(400, 'NOT_IN_BATCH'));
  await batches().setOutcomes(first._id, [{ studentId: String(w.ids.karthik), outcome: 'graduated' }], BY);
  await batches().setOutcomes(first._id, [{ studentId: String(w.ids.karthik), outcome: 'arrear' }, { studentId: String(w.ids.meena), outcome: 'graduated' }], BY);
  const view = await batches().view(first._id);
  assert.deepStrictEqual(view.students.map(s => [s.name, s.outcome]).sort(), [['ARUN P', null], ['KARTHIK RAJA M', 'arrear'], ['MEENA S', 'graduated']]);
  assert.deepStrictEqual(view.classes.map(c => [c.name, c.arrears]).sort(), [['IV CSE-A', 1], ['IV CSE-B', 0]]);
});

t.test('A1.1 arrear list import answers counts only', async () => {
  world();
  const job = await batches().createJob({ batch: '2022-2026' }, BY, NOW);
  const out = await batches().importArrears(job._id, ['714022104002', ' 714022104003 ', '714024104009', 'nonsense'], BY);
  assert.deepStrictEqual(out, { matched: 2, notFound: 2 });
  assert.ok(!JSON.stringify(out).includes('714'));
});

async function reviewed() {
  const w = world();
  const job = await batches().createJob({ batch: '2022-2026' }, BY, NOW);
  await batches().setOutcomes(job._id, [
    { studentId: String(w.ids.karthik), outcome: 'graduated' }, { studentId: String(w.ids.meena), outcome: 'graduated' }, { studentId: String(w.ids.arun), outcome: 'arrear' }
  ], BY);
  return { w, job };
}

t.test('A1.2 the dry run counts what would move and writes nothing but its own result', async () => {
  const { w, job } = await reviewed();
  const snapshot = () => JSON.stringify(Object.entries(w.tables).filter(([k]) => k !== 'ArchiveJob'));
  const before = snapshot();
  const out = await dryRun().run(job._id, NOW);
  assert.strictEqual(snapshot(), before);
  assert.strictEqual(out.counts.Student, 2, 'graduates only');
  assert.strictEqual(out.counts.StudentAttendance, 2);
  assert.strictEqual(out.counts.TrustEvent, 3, 'graduates and arrears');
  assert.strictEqual(out.counts.LiveSessionsAtt, 3);
  assert.strictEqual(out.counts.ClassAttendance, 1, 'only the batch’s classes');
  assert.strictEqual(out.counts.ClassSession, 2);
  assert.strictEqual(out.counts.Timetable, 1);
  assert.strictEqual(out.counts.ExamAttendance, 1, 'rows taken out of one shared sheet');
  assert.strictEqual(out.graduates, 2);
  assert.strictEqual(out.arrears, 1);
  assert.deepStrictEqual(out.warnings.map(x => [x.code, x.count]).sort(), [['PENDING_LEAVES', 1], ['UNMARKED_SESSIONS', 1]]);
  assert.strictEqual(out.ready, true);
});

t.test('A1.2 students with no outcome stop the batch from being ready', async () => {
  world();
  const job = await batches().createJob({ batch: '2022-2026' }, BY, NOW);
  const out = await dryRun().run(job._id, NOW);
  assert.strictEqual(out.ready, false);
  assert.strictEqual(out.warnings.find(x => x.code === 'NO_OUTCOME').count, 3);
});

t.run().then(() => process.exit(process.exitCode || 0));
