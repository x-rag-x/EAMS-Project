'use strict';

// The start-up step that merges double registers of one class and day.
// Launch audit 2026-12-24, L2: it loaded every register into the server's memory at each start.

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { mergeDuplicateClassAttendance } = require('../../../utils/attendanceMigration');
const M = require('../../../models');

describe('Start-up check of the registers', () => {
  const at = (iso) => new Date(iso);
  const period = (n, subjectTrackId = 'CS301') => ({ periodNumber: n, periodNumbers: [n], subjectTrackId, teacherTrackId: 'T1', markedBy: 'Anu', markedAt: new Date(), records: [] });
  const doc = (classId, date, periods, createdAt = date) => ({ batch: '2025-2029', year: 2, sem: 3, classId, departmentCode: 'CSE', date: at(date), createdAt: at(createdAt), periods });
  const registers = () => M.ClassAttendance.find().sort({ classId: 1, date: 1 }).lean();
  const uniqueIndex = async () => (await M.ClassAttendance.collection.indexes()).find(i => i.name === 'classId_1_date_1');

  /** The fields and ids of every search the step sends. */
  async function searchesDuring(work) {
    const seen = [];
    const original = M.ClassAttendance.find;
    M.ClassAttendance.find = function (filter, fields, ...rest) { seen.push({ filter: filter || {}, fields }); return original.call(this, filter, fields, ...rest); };
    try { await work(); } finally { M.ClassAttendance.find = original; }
    return seen;
  }

  before(async () => { await startMongo({ replicaSet: false }); await M.ClassAttendance.init(); });
  after(async () => { await stopMongo({ drop: true }); });
  beforeEach(async () => {
    await M.ClassAttendance.collection.deleteMany({});
    await M.ClassAttendance.collection.dropIndex('classId_1_date_1').catch(() => {});
  });

  it('loads no register when there is nothing to repair', async () => {
    await M.ClassAttendance.collection.insertMany([doc('A', '2026-12-21T00:00:00Z', [period(1)]), doc('A', '2026-12-22T00:00:00Z', [period(1)])]);
    await mergeDuplicateClassAttendance(); // first start: creates the index
    assert.equal((await uniqueIndex()).unique, true);
    const searches = await searchesDuring(mergeDuplicateClassAttendance);
    assert.ok(searches.every(s => s.fields && !('periods' in s.fields) && s.fields.classId === 1), JSON.stringify(searches));
    assert.equal((await registers()).length, 2);
  });

  it('merges two registers of one class and day into the older one', async () => {
    await M.ClassAttendance.collection.insertMany([
      doc('A', '2026-12-21T05:30:00Z', [period(2), period(1)], '2026-12-21T08:00:00Z'),
      doc('A', '2026-12-21T00:00:00Z', [period(1)], '2026-12-21T06:00:00Z'),
      doc('B', '2026-12-21T00:00:00Z', [period(4)]),
    ]);
    await mergeDuplicateClassAttendance();
    const all = await registers();
    assert.deepEqual(all.map(r => [r.classId, r.date.toISOString(), r.periods.map(p => p.periodNumber).sort()]),
      [['A', '2026-12-21T00:00:00.000Z', [1, 2]], ['B', '2026-12-21T00:00:00.000Z', [4]]]);
    assert.equal(all[0].createdAt.toISOString(), '2026-12-21T06:00:00.000Z');
    assert.equal((await uniqueIndex()).unique, true);
  });

  it('merges them also when the index was already there', async () => {
    await M.ClassAttendance.collection.createIndex({ classId: 1, date: 1 }, { unique: true, name: 'classId_1_date_1' });
    await M.ClassAttendance.collection.insertMany([doc('A', '2026-12-21T04:00:00Z', [period(1)]), doc('A', '2026-12-21T00:00:00Z', [period(3)], '2026-12-21T09:00:00Z')]);
    await mergeDuplicateClassAttendance();
    const all = await registers();
    assert.deepEqual(all.map(r => r.periods.map(p => p.periodNumber)), [[1, 3]]);
  });

  it('moves a single register to the start of its day', async () => {
    await M.ClassAttendance.collection.insertOne(doc('A', '2026-12-21T04:00:00Z', [period(1)]));
    await mergeDuplicateClassAttendance();
    assert.deepEqual((await registers()).map(r => r.date.toISOString()), ['2026-12-21T00:00:00.000Z']);
  });
});
