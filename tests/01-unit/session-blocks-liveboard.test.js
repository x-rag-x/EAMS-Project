'use strict';

require('../_infra/bootstrap');
const { describe, it, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../../models');
const { groupSessionBlocks, blockPeriodLabel, isLabSession } = require('../../utils/sessionBlocks');
const { getLiveBoardSnapshot } = require('../../utils/liveBoard');
const { onStartClass, onAttendanceSaved } = require('../../utils/sessionHooks');
const { evaluateAlertRules } = require('../../utils/alertRules');
const settingsCache = require('../../utils/settingsCache');
const geofence = require('../../utils/geofence');
const eventBus = require('../../utils/eventBus');

function makeRow(over) {
  return {
    _id: over._id || `sess_${over.classId}_${over.periodNumber}`,
    date: over.date || '2026-12-31',
    classId: over.classId || 'cls-e',
    className: over.className || '25-29 CSE-E',
    deptCode: over.deptCode || 'CSE',
    year: 1,
    section: 'E',
    periodNumber: over.periodNumber,
    span: over.span || 1,
    start: over.start,
    end: over.end,
    slotType: over.slotType || 'theory',
    subjectId: over.subjectId || 'sub-eng',
    subjectName: over.subjectName || 'ENG',
    room: over.room || 'LH-40',
    scheduledTeacher: over.scheduledTeacher || { trackId: 'T-10', name: 'Sasikala E' },
    actualTeacher: over.actualTeacher || { trackId: 'T-10', name: 'Sasikala E' },
    source: 'timetable',
    status: 'scheduled',
    attendance: over.attendance || {},
    startClass: over.startClass || {},
    flags: over.flags || [],
    save: async function () { this._saved = true; return this; }
  };
}

function mockFind(rows) {
  mock.method(M.ClassSession, 'find', () => {
    const chain = {
      sort: () => chain,
      select: () => chain,
      lean: async () => rows,
      then: (resolve, reject) => Promise.resolve(rows).then(resolve, reject)
    };
    return chain;
  });
}

describe('Session blocks: doubles and labs', () => {
  afterEach(() => mock.restoreAll());

  it('groups doubles and labs into logical blocks and splits back-to-back labs of the same subject', () => {
    const rows = [
      makeRow({ classId: 'cls-e', periodNumber: 1, span: 2, start: '08:30', end: '09:15', subjectName: 'ENG' }),
      makeRow({ classId: 'cls-e', periodNumber: 2, span: 2, start: '09:15', end: '10:00', subjectName: 'ENG' }),
      makeRow({ classId: 'cls-c', periodNumber: 2, span: 3, start: '09:15', end: '10:00', slotType: 'lab', subjectName: 'DSA-L', subjectId: 'sub-lab', room: 'LAB-4' }),
      makeRow({ classId: 'cls-c', periodNumber: 3, span: 3, start: '10:15', end: '11:00', slotType: 'lab', subjectName: 'DSA-L', subjectId: 'sub-lab', room: 'LAB-4' }),
      makeRow({ classId: 'cls-c', periodNumber: 4, span: 3, start: '11:00', end: '11:45', slotType: 'lab', subjectName: 'DSA-L', subjectId: 'sub-lab', room: 'LAB-4' }),
      // Two back-to-back 2-period labs of same subject/teacher stay 2 blocks
      makeRow({ classId: 'cls-d', periodNumber: 5, span: 2, start: '11:45', end: '12:30', slotType: 'lab', subjectName: 'CN LAB', subjectId: 'sub-cn' }),
      makeRow({ classId: 'cls-d', periodNumber: 6, span: 2, start: '13:15', end: '14:00', slotType: 'lab', subjectName: 'CN LAB', subjectId: 'sub-cn' }),
      makeRow({ classId: 'cls-d', periodNumber: 7, span: 2, start: '14:00', end: '14:45', slotType: 'lab', subjectName: 'CN LAB', subjectId: 'sub-cn' }),
      makeRow({ classId: 'cls-d', periodNumber: 8, span: 2, start: '15:00', end: '15:45', slotType: 'lab', subjectName: 'CN LAB', subjectId: 'sub-cn' }),
      // Single period stays separate
      makeRow({ classId: 'cls-a', periodNumber: 1, span: 1, start: '08:30', end: '09:15', subjectName: 'OS', subjectId: 'sub-os' }),
      makeRow({ classId: 'cls-a', periodNumber: 2, span: 1, start: '09:15', end: '10:00', subjectName: 'OS', subjectId: 'sub-os' })
    ];

    const blocks = groupSessionBlocks(rows);
    assert.equal(blocks.length, 6);

    const eng = blocks.find(b => b.primary.classId === 'cls-e');
    assert.deepEqual(eng.periodNumbers, [1, 2]);
    assert.equal(eng.start, '08:30');
    assert.equal(eng.end, '10:00');
    assert.equal(eng.isLab, false);
    assert.equal(blockPeriodLabel(eng.rows), 'P1–P2');

    const dsa = blocks.find(b => b.primary.classId === 'cls-c');
    assert.deepEqual(dsa.periodNumbers, [2, 3, 4]);
    assert.equal(dsa.start, '09:15');
    assert.equal(dsa.end, '11:45');
    assert.equal(dsa.isLab, true);
    assert.equal(blockPeriodLabel(dsa.rows), 'P2–P4');

    const cnBlocks = blocks.filter(b => b.primary.classId === 'cls-d');
    assert.equal(cnBlocks.length, 2);
    assert.deepEqual(cnBlocks[0].periodNumbers, [5, 6]);
    assert.deepEqual(cnBlocks[1].periodNumbers, [7, 8]);
    assert.equal(isLabSession(makeRow({ periodNumber: 1, subjectName: 'DSA-L', slotType: 'theory' })), true);
  });

  it('liveBoard counts KPIs once per block, derives late time from block start, and exposes block metadata', async () => {
    const rows = [
      // Double P1-P2 (08:30-10:00) unmarked at 09:38 -> 1 running, 1 overdue, 58m late (from 08:30!)
      makeRow({ classId: 'cls-e', periodNumber: 1, span: 2, start: '08:30', end: '09:15', subjectName: 'ENG' }),
      makeRow({ classId: 'cls-e', periodNumber: 2, span: 2, start: '09:15', end: '10:00', subjectName: 'ENG' }),
      // Lab P2-P4 (09:15-11:45) unmarked at 09:38 -> 1 running, 1 overdue, 13m late (all 3 tiles marked current!)
      makeRow({ classId: 'cls-c', periodNumber: 2, span: 3, start: '09:15', end: '10:00', slotType: 'lab', subjectName: 'DSA-L', subjectId: 'sub-lab', room: 'LAB-4' }),
      makeRow({ classId: 'cls-c', periodNumber: 3, span: 3, start: '10:15', end: '11:00', slotType: 'lab', subjectName: 'DSA-L', subjectId: 'sub-lab', room: 'LAB-4' }),
      makeRow({ classId: 'cls-c', periodNumber: 4, span: 3, start: '11:00', end: '11:45', slotType: 'lab', subjectName: 'DSA-L', subjectId: 'sub-lab', room: 'LAB-4' }),
      // Double P1-P2 where only P1 has saved attendance -> counts ONCE in presentPct and marked on time!
      makeRow({
        classId: 'cls-b', periodNumber: 1, span: 2, start: '08:30', end: '09:15', subjectName: 'PHY-L', subjectId: 'sub-phy', slotType: 'lab',
        attendance: { savedAt: new Date('2026-12-31T03:05:00.000Z'), onTime: true, present: 40, total: 50 }
      }),
      makeRow({
        classId: 'cls-b', periodNumber: 2, span: 2, start: '09:15', end: '10:00', subjectName: 'PHY-L', subjectId: 'sub-phy', slotType: 'lab',
        attendance: {}
      })
    ];

    mockFind(rows);
    mock.method(settingsCache, 'getSettings', async () => ({ controller: { attendanceDeadlineMin: 10 } }));

    const snap = await getLiveBoardSnapshot({ asRole: 'hod', deptCodes: ['CSE'], dateStr: '2026-12-31', atTime: '09:38' });

    assert.equal(snap.kpis.totalSessions, 3);
    assert.equal(snap.kpis.totalPeriods, 7);
    assert.equal(snap.kpis.running, 3);
    assert.equal(snap.kpis.overdue, 2);
    assert.equal(snap.kpis.onTime, 1);
    assert.equal(snap.kpis.presentPct, 80);

    const engTiles = snap.tiles.filter(t => t.classId === 'cls-e');
    assert.equal(engTiles.length, 2);
    for (const t of engTiles) {
      assert.equal(t.derived.state, 'overdue');
      assert.equal(t.derived.minutesLate, 58);
      assert.equal(t.isCurrentPeriod, true);
      assert.equal(t.block.fromPeriod, 1);
      assert.equal(t.block.toPeriod, 2);
      assert.equal(t.block.start, '08:30');
      assert.equal(t.block.end, '10:00');
    }

    const dsaTiles = snap.tiles.filter(t => t.classId === 'cls-c');
    assert.equal(dsaTiles.length, 3);
    for (const t of dsaTiles) {
      assert.equal(t.isCurrentPeriod, true);
      assert.equal(t.block.fromPeriod, 2);
      assert.equal(t.block.toPeriod, 4);
      assert.equal(t.block.isLab, true);
    }

    const phyP2 = snap.tiles.find(t => t.classId === 'cls-b' && t.periodNumber === 2);
    assert.equal(phyP2.derived.state, 'marked_on_time');
  });

  it('onStartClass checks teacher trackId (not [object Object]) and propagates across the whole block', async () => {
    const p1 = makeRow({ _id: 'p1', classId: 'cls-e', periodNumber: 1, span: 2, start: '08:30', end: '09:15' });
    const p2 = makeRow({ _id: 'p2', classId: 'cls-e', periodNumber: 2, span: 2, start: '09:15', end: '10:00' });
    mock.method(M.ClassSession, 'findById', async () => p1);
    mockFind([p1, p2]);
    mock.method(geofence, 'verifyCampusGeofence', async () => ({ status: 'ok' }));
    mock.method(settingsCache, 'getSettings', async () => ({ controller: { attendanceDeadlineMin: 10 } }));
    mock.method(eventBus, 'broadcastSSE', () => {});

    const res = await onStartClass({ sessionId: 'p1', teacherTrackId: 'T-10', isAdmin: false });
    assert.equal(res.geoResult.status, 'denied');
    assert.ok(p1.startClass.at instanceof Date);
    assert.ok(p2.startClass.at instanceof Date);
    assert.equal(p1._saved, true);
    assert.equal(p2._saved, true);
  });

  it('onAttendanceSaved updates every period in a double/lab block and preserves existing savedAt', async () => {
    const oldSaved = new Date('2026-12-31T03:05:00.000Z');
    const p1 = makeRow({
      _id: 'p1', classId: 'cls-e', periodNumber: 1, span: 2, start: '08:30', end: '09:15',
      attendance: { savedAt: oldSaved, savedBy: 'T-10', minutesAfterStart: 5, onTime: true, present: 40, absent: 5, total: 45 }
    });
    const p2 = makeRow({ _id: 'p2', classId: 'cls-e', periodNumber: 2, span: 2, start: '09:15', end: '10:00' });
    mock.method(M.ClassSession, 'findById', async () => p1);
    mockFind([p1, p2]);
    mock.method(settingsCache, 'getSettings', async () => ({ controller: { attendanceDeadlineMin: 10 } }));
    mock.method(eventBus, 'broadcastSSE', () => {});

    await onAttendanceSaved({
      sessionId: 'p1', classId: 'cls-e', date: '2026-12-31',
      periodNumber: 1, periodNumbers: [1, 2], savedBy: 'T-10',
      counts: { present: 42, absent: 3, total: 45 }
    });

    assert.equal(new Date(p1.attendance.savedAt).toISOString(), oldSaved.toISOString());
    assert.equal(p1.attendance.onTime, true);
    assert.ok(p2.attendance.savedAt instanceof Date);
    assert.equal(p2.attendance.present, 42);
    assert.equal(p2._saved, true);
  });

  it('evaluateAlertRules fires a single A1 overdue alert for a double slot measured from block start', async () => {
    const rows = [
      makeRow({ classId: 'cls-e', periodNumber: 1, span: 2, start: '08:30', end: '09:15', subjectName: 'ENG' }),
      makeRow({ classId: 'cls-e', periodNumber: 2, span: 2, start: '09:15', end: '10:00', subjectName: 'ENG' })
    ];
    mock.method(settingsCache, 'getSettings', async () => ({ controller: { attendanceDeadlineMin: 10 } }));
    mock.method(eventBus, 'broadcastSSE', () => {});

    const alerts = await evaluateAlertRules('2026-12-31', '09:38', rows);
    const a1 = alerts.filter(a => a.ruleId === 'A1');
    assert.equal(a1.length, 1);
    assert.match(a1[0].title, /P1–P2/);
    assert.equal(a1[0].context.minutesLate, 58);
  });
});
