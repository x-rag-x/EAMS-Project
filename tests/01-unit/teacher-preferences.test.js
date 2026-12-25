'use strict';

require('../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const TTTime = require('../../public/js/shared/ttTime.shared');
const TTRules = require('../../public/js/shared/ttRules.shared');
const Rulebook = require('../../public/js/shared/timetableRulebook.shared');
const AutoGenShared = require('../../public/js/shared/autogen.shared');
const { solve } = require('../../services/autogen/solver');
const { proposeAllocations } = require('../../services/staffAllocator');

const ALL_ON = AutoGenShared.SELECTABLE_CONDITION_IDS.filter(id => id !== 'TIM-9');
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];

function teacher(id, extra = {}) {
  return { id, _id: id, fullName: id, name: id, departmentId: 'D1', designation: 'Assistant Professor', ...extra };
}

function snapshot(teachers, subjects) {
  return {
    deptId: 'D1',
    targetClassIds: ['C1'],
    classes: [{ id: 'C1', name: 'II-CSE-A', departmentId: 'D1', timingSetCode: 'SET_1', roomId: 'R1', hallId: 'R1', strength: 50 }],
    classConfigs: { C1: { className: 'II-CSE-A', timingSetCode: 'SET_1', workingDays: DAYS, maxPeriod: 9, subjects } },
    halls: [{ id: 'R1', hallNo: 'LH1', type: 'Theory', status: 'Available', capacity: 60 }],
    teachers, teacherSeniority: {}, productionSlots: [], draftSlots: [], workloadPolicy: {}
  };
}

const run = (snap, conditions = ALL_ON) => solve({ snapshot: snap, strategy: 'overwrite', staffingMode: 'restaff', conditions, seed: 's1', maxRestarts: 6, timeBudgetMs: 8000 });
const placed = out => out.classResults[0].options[0].grid || out.classResults[0].options[0].slots;
const teachersOf = (out, subjectId) => [...new Set(placed(out).filter(s => s.subjectId === subjectId).map(s => s.teacherId))];

describe('Unavailable slot matching', () => {
  const nine = TTTime.getSlotInterval({ day: 'Tuesday', period: 2 }, 'SET_1');
  const slot = { day: 'Tue', period: 2, setCode: 'SET_1', startMin: nine.startMin, endMin: nine.endMin, hodApproved: true };

  it('short and long day names are the same day', () => {
    assert.ok(TTTime.unavailableHit([slot], { day: 'Tuesday', period: 2, setCode: 'SET_1' }));
    assert.equal(TTTime.unavailableHit([slot], { day: 'Wednesday', period: 2, setCode: 'SET_1' }), null);
  });

  it('a slot marked on one timing set covers the overlapping period of the other', () => {
    const other = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter(p => TTTime.overlaps(nine, TTTime.getSlotInterval({ day: 'Tuesday', period: p }, 'SET_2')));
    assert.ok(other.length >= 1);
    for (const p of other) assert.ok(TTTime.unavailableHit([slot], { day: 'Tuesday', period: p, setCode: 'SET_2' }));
  });

  it('covers the later periods of a double, and approvedOnly skips waiting requests', () => {
    assert.ok(TTTime.unavailableHit([slot], { day: 'Tuesday', period: 1, span: 2, setCode: 'SET_1' }));
    assert.equal(TTTime.unavailableHit([{ ...slot, hodApproved: false }], { day: 'Tuesday', period: 2, setCode: 'SET_1' }, { approvedOnly: true }), null);
  });

  it('an old slot without a clock time still matches by period number', () => {
    assert.ok(TTTime.unavailableHit([{ day: 'Tue', period: 2 }], { day: 'Tuesday', period: 2, setCode: 'SET_2' }));
  });
});

describe('STF-17 strong subjects first', () => {
  const subjects = [{ id: 'S1', code: 'DBMS', name: 'DBMS', type: 'Theory', slotsTarget: 4, slotsMin: 4, slotsMax: 4 }];

  it('STF-17 is a Rule Book switch', () => {
    assert.equal(Rulebook.getRule('STF-17').toggleable, true);
    assert.equal(Rulebook.getRule('STF-18').toggleable, true);
  });

  it('STF-17 picks the teacher who listed the subject, over a more senior one', () => {
    const snap = snapshot([teacher('SENIOR'), teacher('STRONG', { strongSubjects: ['S1'] })], subjects);
    snap.teacherSeniority = { SENIOR: 9e6, STRONG: 1 };
    assert.deepEqual(teachersOf(run(snap), 'S1'), ['STRONG']);
  });

  it('STF-17 off: the normal order decides', () => {
    const snap = snapshot([teacher('SENIOR', { isAdvisorOf: 'C1' }), teacher('STRONG', { strongSubjects: ['S1'] })], subjects);
    assert.deepEqual(teachersOf(run(snap, ALL_ON.filter(id => id !== 'STF-17')), 'S1'), ['SENIOR']);
  });

  it('STF-17 falls back to another teacher when the strong one cannot fit', () => {
    const off = [];
    for (const day of DAYS) {
      for (let p = 1; p <= 9; p++) {
        const iv = TTTime.getSlotInterval({ day, period: p }, 'SET_1');
        off.push({ day: day.slice(0, 3), period: p, setCode: 'SET_1', startMin: iv.startMin, endMin: iv.endMin, hodApproved: true });
      }
    }
    const snap = snapshot([teacher('STRONG', { strongSubjects: ['S1'], unavailableSlots: off }), teacher('OTHER')], subjects);
    const out = run(snap);
    assert.deepEqual(teachersOf(out, 'S1'), ['OTHER']);
    assert.equal(out.unplacedCount, 0);
  });

  it('STF-17 also ranks first in the staff allocator', async () => {
    const out = await proposeAllocations({
      staffingMode: 'restaff', deptId: 'D1', workloadPolicy: null, enabledRules: Rulebook.DEFAULT_RULES_MAP, externalSlots: [],
      classes: [{ id: 'C1', name: 'II-CSE-A', departmentId: 'D1' }],
      subjects: [{ id: 'S1', name: 'DBMS', code: 'DBMS', departmentId: 'D1', slotsTarget: 4 }],
      teachers: [teacher('SENIOR', { joiningDate: '2001-06-01', designation: 'Professor' }), teacher('STRONG', { strongSubjects: ['S1'], joiningDate: '2022-06-01' })]
    });
    assert.equal(String(out.allocations[0].staffId), 'STRONG', JSON.stringify(out.allocations[0]));
    assert.match(out.allocations[0].reason, /STF-17/);
  });
});

describe('STF-18 approved unavailable slots', () => {
  const subjects = [{ id: 'S1', code: 'DBMS', name: 'DBMS', type: 'Theory', slotsTarget: 4, slotsMin: 4, slotsMax: 4 }];
  const mondayOff = approved => [1, 2, 3, 4, 5, 6, 7, 8, 9].map(p => {
    const iv = TTTime.getSlotInterval({ day: 'Monday', period: p }, 'SET_2');
    return { day: 'Mon', period: p, setCode: 'SET_2', startMin: iv.startMin, endMin: iv.endMin, hodApproved: approved };
  });

  it('STF-18 leaves the teacher free on an approved day, in every option', () => {
    const out = run(snapshot([teacher('T1', { unavailableSlots: mondayOff(true) })], subjects));
    for (const option of out.classResults[0].options) {
      const grid = option.grid || option.slots;
      assert.ok(grid.length > 0);
      assert.equal(grid.filter(s => s.day === 'Monday' && s.teacherId === 'T1').length, 0);
    }
  });

  it('STF-18 refuses the slot and asks for a replacement; a waiting request stays the STF-12 warning', () => {
    const ctx = approved => ({
      slots: [{ day: 'Monday', period: 1, span: 1, classId: 'C1', subjectId: 'S1', teacherId: 'T1', timingSetCode: 'SET_1' }],
      classes: [{ id: 'C1', name: 'A', timingSetCode: 'SET_1' }], subjects: [], teachers: [teacher('T1', { unavailableSlots: mondayOff(approved) })]
    });
    const refused = TTRules.evaluate('edit', ctx(true));
    const yes = refused.hardBlocks.find(f => f.id === 'STF-18');
    assert.equal(refused.ok, false);
    assert.equal(yes.details.needsReplacement, true);
    const waiting = TTRules.evaluate('edit', ctx(false)).all;
    assert.ok(waiting.some(f => f.id === 'STF-12'));
    assert.ok(!waiting.some(f => f.id === 'STF-18'));
  });

  it('STF-18 off: the slot is only a normal one', () => {
    const off = { ...Rulebook.DEFAULT_RULES_MAP, 'STF-18': false, 'STF-12': false };
    const ctx = {
      slots: [{ day: 'Monday', period: 1, span: 1, classId: 'C1', subjectId: 'S1', teacherId: 'T1', timingSetCode: 'SET_1' }],
      classes: [{ id: 'C1', timingSetCode: 'SET_1' }], teachers: [teacher('T1', { unavailableSlots: mondayOff(true) })]
    };
    assert.equal(TTRules.evaluate('edit', ctx, { enabledRules: off }).all.filter(f => /STF-1[28]/.test(f.id)).length, 0);
  });
});
