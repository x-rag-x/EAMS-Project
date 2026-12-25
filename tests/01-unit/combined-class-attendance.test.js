'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const path = require('path');

const TaLogic = require(path.resolve(__dirname, '../../public/js/shared/taLogic.shared.js'));
const Combined = require(path.resolve(__dirname, '../../utils/combinedClasses.js'));
const qpSchema = require(path.resolve(__dirname, '../../validation/quickPass.schema.js'));
const lsSchema = require(path.resolve(__dirname, '../../validation/liveSession.schema.js'));
const rsSchema = require(path.resolve(__dirname, '../../validation/repShare.schema.js'));

const ID_A = '64a000000000000000000001';
const ID_B = '64a000000000000000000002';
const ID_C = '64a000000000000000000003';
const ID_X = '64a000000000000000000099';
const SUB_1 = '64b000000000000000000001';

const mkSlot = (classId, className, period, over = {}) => ({
  day: 'Mon',
  dayFull: 'Monday',
  classId,
  className,
  subject: 'DBMS',
  subjectName: 'DBMS',
  subjectId: SUB_1,
  periodNumber: period,
  periods: [period],
  start: period === 3 ? '10:15' : '11:00',
  end: period === 3 ? '11:00' : '11:45',
  status: 'scheduled',
  role: 'owner',
  type: 'Combined',
  isCombined: true,
  combinedWith: [],
  combinedClassIds: [],
  attendance: { marked: false },
  ...over
});

describe('Combined class merging in TaLogic', () => {
  it('merges partner classes into one block when mergeCombined is true, while default keeps them separate', () => {
    const slots = [
      mkSlot(ID_A, 'CSE-A', 3, { combinedWith: ['CSE-B'], combinedClassIds: [ID_B] }),
      mkSlot(ID_B, 'CSE-B', 3, { combinedWith: ['CSE-A'], combinedClassIds: [ID_A] })
    ];

    const separate = TaLogic.mergeBlocks(slots);
    assert.equal(separate.length, 2);

    const merged = TaLogic.mergeBlocks(slots, { mergeCombined: true });
    assert.equal(merged.length, 1);
    assert.equal(merged[0].isCombined, true);
    assert.equal(merged[0].className, 'CSE-A + CSE-B');
    assert.deepEqual(merged[0].classIds, [ID_A, ID_B]);
    assert.equal(merged[0].combinedClasses.length, 2);
  });

  it('merges consecutive combined periods of three classes via transitive links and puts primary class first', () => {
    const slots = [
      mkSlot(ID_C, 'CSE-C', 3, { combinedWith: ['CSE-B'], combinedClassIds: [ID_B], primaryClassId: ID_B, primaryClassName: 'CSE-B' }),
      mkSlot(ID_C, 'CSE-C', 4, { combinedWith: ['CSE-B'], combinedClassIds: [ID_B], primaryClassId: ID_B, primaryClassName: 'CSE-B' }),
      mkSlot(ID_B, 'CSE-B', 3, { combinedWith: ['CSE-A', 'CSE-C'], combinedClassIds: [ID_A, ID_C], primaryClassId: ID_B, primaryClassName: 'CSE-B' }),
      mkSlot(ID_B, 'CSE-B', 4, { combinedWith: ['CSE-A', 'CSE-C'], combinedClassIds: [ID_A, ID_C], primaryClassId: ID_B, primaryClassName: 'CSE-B' }),
      mkSlot(ID_A, 'CSE-A', 3, { combinedWith: ['CSE-B'], combinedClassIds: [ID_B], primaryClassId: ID_B, primaryClassName: 'CSE-B' }),
      mkSlot(ID_A, 'CSE-A', 4, { combinedWith: ['CSE-B'], combinedClassIds: [ID_B], primaryClassId: ID_B, primaryClassName: 'CSE-B' })
    ];

    const merged = TaLogic.mergeBlocks(slots, { mergeCombined: true });
    assert.equal(merged.length, 1);
    assert.equal(merged[0].classId, ID_B);
    assert.equal(merged[0].className, 'CSE-B + CSE-A + CSE-C');
    assert.deepEqual(merged[0].periodNumbers, [3, 4]);
    assert.equal(merged[0].label, 'P3–P4');
  });

  it('keeps distinct combined groups at the same period separate', () => {
    const slots = [
      mkSlot(ID_A, 'CSE-A', 3, { combinedGroupId: 'G1', combinedWith: ['CSE-B'] }),
      mkSlot(ID_B, 'CSE-B', 3, { combinedGroupId: 'G2', combinedWith: ['CSE-C'] })
    ];
    const merged = TaLogic.mergeBlocks(slots, { mergeCombined: true });
    assert.equal(merged.length, 2);
  });

  it('keeps cancelled class separate from scheduled partner class', () => {
    const slots = [
      mkSlot(ID_A, 'CSE-A', 3, { combinedWith: ['CSE-B'], combinedClassIds: [ID_B], status: 'scheduled' }),
      mkSlot(ID_B, 'CSE-B', 3, { combinedWith: ['CSE-A'], combinedClassIds: [ID_A], status: 'cancelled' })
    ];
    const merged = TaLogic.mergeBlocks(slots, { mergeCombined: true });
    assert.equal(merged.length, 2);
  });

  it('reports partial saved state cleanly and marks ok/lk only when all combined classes are saved', () => {
    const nowMs = new Date('2026-12-25T05:00:00Z').getTime();
    const tOld = new Date(nowMs - 25 * 3600000).toISOString();
    const tNew = new Date(nowMs - 1 * 3600000).toISOString();
    const ctx = { today: '2026-12-25', date: '2026-12-25', nowMin: 10 * 60 + 30, nowMs, policy: { lockHours: 24, backdateDays: 3, editAllowed: true } };

    const partialBlock = TaLogic.mergeBlocks([
      mkSlot(ID_A, 'CSE-A', 3, { combinedWith: ['CSE-B'], combinedClassIds: [ID_B], attendance: { marked: true, present: 55, total: 60, markedAt: tNew } }),
      mkSlot(ID_B, 'CSE-B', 3, { combinedWith: ['CSE-A'], combinedClassIds: [ID_A], attendance: { marked: false } })
    ], { mergeCombined: true })[0];

    const ps = TaLogic.blockState(partialBlock, ctx);
    assert.equal(ps.kind, 'now');
    assert.equal(ps.selectable, true);
    assert.match(ps.note, /1 of 2 saved/);

    const mixedLockBlock = TaLogic.mergeBlocks([
      mkSlot(ID_A, 'CSE-A', 3, { combinedWith: ['CSE-B'], combinedClassIds: [ID_B], attendance: { marked: true, present: 55, total: 60, markedAt: tOld } }),
      mkSlot(ID_B, 'CSE-B', 3, { combinedWith: ['CSE-A'], combinedClassIds: [ID_A], attendance: { marked: true, present: 57, total: 60, markedAt: tNew } })
    ], { mergeCombined: true })[0];
    const ms = TaLogic.blockState(mixedLockBlock, ctx);
    assert.equal(ms.kind, 'ok');
    assert.match(ms.note, /112 of 120 present/);

    const allLockedBlock = TaLogic.mergeBlocks([
      mkSlot(ID_A, 'CSE-A', 3, { combinedWith: ['CSE-B'], combinedClassIds: [ID_B], attendance: { marked: true, present: 55, total: 60, markedAt: tOld } }),
      mkSlot(ID_B, 'CSE-B', 3, { combinedWith: ['CSE-A'], combinedClassIds: [ID_A], attendance: { marked: true, present: 57, total: 60, markedAt: tOld } })
    ], { mergeCombined: true })[0];
    assert.equal(TaLogic.blockState(allLockedBlock, ctx).kind, 'lk');
  });

  it('preserves classId/className in buildRows and supports per-class filterRows and splitRowsByClass', () => {
    const roster = [
      { _id: '1', trackId: 'S1', registerNo: '001', fullName: 'Alice', _classId: ID_A, _className: 'CSE-A' },
      { _id: '2', trackId: 'S2', registerNo: '002', fullName: 'Bob', _classId: ID_B, _className: 'CSE-B' },
      { _id: '3', trackId: 'S3', registerNo: '003', fullName: 'Carol', _classId: ID_A, _className: 'CSE-A' }
    ];
    const rows = TaLogic.buildRows(roster, { defaultStatus: 'present' });
    assert.equal(rows[0].classId, ID_A);
    assert.equal(rows[1].className, 'CSE-B');
    assert.equal(TaLogic.filterRows(rows, '', 'all', ID_A).length, 2);
    assert.equal(TaLogic.filterRows(rows, '', 'all', ID_B).length, 1);
    const split = TaLogic.splitRowsByClass(rows);
    assert.equal(split[ID_A].length, 2);
    assert.equal(split[ID_B].length, 1);
    assert.deepEqual(TaLogic.toRecords(split[ID_B]).map(r => r.studentTrackId), ['S2']);
  });
});

describe('utils/combinedClasses', () => {
  it('deduplicates class ids and builds filters covering both primary and combinedClassIds', () => {
    const session = { classId: new mongoose.Types.ObjectId(ID_A), combinedClassIds: [ID_A, new mongoose.Types.ObjectId(ID_B)] };
    assert.deepEqual(Combined.sessionClassIdStrings(session), [ID_A, ID_B]);
    assert.equal(Combined.sessionCoversClass(session, ID_A), true);
    assert.equal(Combined.sessionCoversClass(session, ID_B), true);
    assert.equal(Combined.sessionCoversClass(session, ID_X), false);

    const filter = Combined.buildSessionClassFilter(ID_B);
    assert.ok(Array.isArray(filter.$or));
    assert.equal(filter.$or.length, 2);
    assert.equal(String(filter.$or[0].classId), ID_B);
    assert.equal(String(filter.$or[1].combinedClassIds), ID_B);
  });

  it('tracks per-class finalization cleanly before setting isFinalSaved', () => {
    const comb = { classId: ID_A, combinedClassIds: [ID_A, ID_B], savedClassIds: [] };
    assert.equal(Combined.areAllSessionClassesSaved(comb), false);
    assert.equal(Combined.areAllSessionClassesSaved(comb, [ID_A]), false);
    assert.equal(Combined.areAllSessionClassesSaved(comb, [ID_A, ID_B]), true);

    const single = { classId: ID_A, combinedClassIds: [], savedClassIds: [ID_A] };
    assert.equal(Combined.areAllSessionClassesSaved(single), true);
  });

  it('matches student fallback class name across combined classes', async () => {
    const fakeM = {
      Class: {
        find: () => ({
          select: () => ({
            lean: async () => [
              { _id: ID_A, name: '25-29 CSE-A', trackId: 'CLS-A' },
              { _id: ID_B, name: '25-29 CSE-B', trackId: 'CLS-B' }
            ]
          })
        })
      }
    };
    const session = { classId: ID_A, combinedClassIds: [ID_A, ID_B] };
    assert.equal(await Combined.sessionCoversStudentClass(fakeM, session, { class: '25-29 CSE-B' }), true);
    assert.equal(await Combined.sessionCoversStudentClass(fakeM, session, { class: '25-29 CSE-Z' }), false);
    assert.equal(await Combined.sessionCoversStudentClass(fakeM, session, { classId: ID_B }), true);
    assert.equal(await Combined.sessionCoversStudentClass(fakeM, session, { classId: ID_X }), false);
  });
});

describe('Combined class validation schemas', () => {
  it('accepts classIds and classSubjects on Quick Pass and Live Session start, rejects unknown keys', () => {
    const payload = {
      classId: ID_A,
      classIds: [ID_A, ID_B],
      classSubjects: [{ classId: ID_A, subjectId: SUB_1 }, { classId: ID_B, subjectId: SUB_1 }],
      subjectId: SUB_1,
      date: '2026-12-25',
      periodNumbers: [3, 4]
    };
    assert.equal(qpSchema['POST /start'].body.safeParse(payload).success, true);
    assert.equal(lsSchema['POST /start'].body.safeParse({ ...payload, attendanceMode: 'qr' }).success, true);
    assert.equal(qpSchema['POST /start'].body.safeParse({ ...payload, badKey: true }).success, false);
    assert.equal(rsSchema['POST /request'].body.safeParse({
      classId: ID_A,
      subjectId: SUB_1,
      date: '2026-12-25',
      periodNumbers: [3, 4],
      combinedGroupId: 'CG_TEST_1'
    }).success, true);
  });
});
