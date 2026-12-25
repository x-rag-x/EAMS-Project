'use strict';

require('../_infra/bootstrap');
const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const Shared = require('../../public/js/shared/timetableRulebook.shared');
const ttRulebook = require('../../services/ttRulebook');

describe('Ring 1 · Timetable Rulebook (All 15 Chapters, 141 Rules, Locks & Coupled Groups)', () => {
  afterEach(() => {
    ttRulebook.clearTestRulebookOverrides();
  });

  it('catalog contains exactly 15 chapters, 141 unique rules, locked invariants, and symmetric linked groups', () => {
    assert.equal(Shared.SECTIONS.length, 15, `Expected 15 chapters, got ${Shared.SECTIONS.length}`);
    assert.equal(Shared.RULES.length, 141, `Expected 141 rules, got ${Shared.RULES.length}`);
    assert.equal(new Set(Shared.ALL_RULE_IDS).size, 141, 'All 141 rule IDs must be unique');
    assert.equal(Shared.LOCKED_RULE_IDS.length, 64, `Expected 64 locked rules, got ${Shared.LOCKED_RULE_IDS.length}`);
    assert.equal(
      Shared.TOGGLEABLE_RULE_IDS.length,
      77,
      `Expected 77 toggleable rules, got ${Shared.TOGGLEABLE_RULE_IDS.length}`
    );
    assert.equal(
      Shared.LOCKED_RULE_IDS.length + Shared.TOGGLEABLE_RULE_IDS.length,
      141,
      'Locked + toggleable rules must sum to 141'
    );
    assert.equal(Shared.LINKED_RULE_GROUPS.length, 3, `Expected 3 toggleable linked groups, got ${Shared.LINKED_RULE_GROUPS.length}`);

    for (const r of Shared.RULES) {
      assert.ok(r.id && r.title && r.section, `Rule missing required metadata: ${JSON.stringify(r)}`);
      assert.ok(Shared.SECTION_MAP[r.section], `Rule ${r.id} references unknown section "${r.section}"`);
    }
  });

  it('locked invariants can NEVER be disabled via normalizeRulesMap, isEnabledInMap, or test overrides', () => {
    const attemptAllOff = {};
    for (const id of Shared.ALL_RULE_IDS) attemptAllOff[id] = false;

    const normalized = Shared.normalizeRulesMap(attemptAllOff);
    assert.equal(normalized.forcedLocked.length, 64, 'All 64 locked rules must be forced back ON');
    for (const lockedId of Shared.LOCKED_RULE_IDS) {
      assert.equal(normalized.rules[lockedId], true, `Locked rule ${lockedId} must remain true`);
      assert.equal(ttRulebook.isEnabledInMap(attemptAllOff, lockedId), true, `isEnabledInMap(${lockedId}) must ignore false`);
    }

    ttRulebook.setTestRulebookOverrides(attemptAllOff);
    for (const lockedId of Shared.LOCKED_RULE_IDS) {
      assert.equal(ttRulebook.isEnabledInMap(null, lockedId), true, `Locked rule ${lockedId} must ignore test override`);
    }
  });

  it('symmetric coupled groups cascade OFF to every toggleable partner when any member is disabled', () => {
    for (const grp of Shared.LINKED_RULE_GROUPS) {
      const toggleables = grp.rules.filter((id) => Shared.RULE_MAP[id] && !Shared.RULE_MAP[id].locked);
      if (toggleables.length < 2) continue;

      const driver = toggleables[0];
      const input = { ...Shared.DEFAULT_RULES_MAP, [driver]: false };
      const res = Shared.normalizeRulesMap(input);

      for (const partner of toggleables) {
        assert.equal(
          res.rules[partner],
          false,
          `Group ${grp.id}: turning off ${driver} must cascade OFF to partner ${partner}`
        );
      }
      // Locked members inside a group must stay ON
      for (const locked of grp.rules.filter((id) => Shared.RULE_MAP[id] && Shared.RULE_MAP[id].locked)) {
        assert.equal(res.rules[locked], true, `Group ${grp.id}: locked rule ${locked} must remain ON`);
      }
    }
  });

  it('diffRules reports exact transitions and ttRulebook.getRulebookSettings reflects isolated overrides', async () => {
    const targetId = Shared.TOGGLEABLE_RULE_IDS.find((id) => !Shared.RULE_TO_GROUP[id]) || Shared.TOGGLEABLE_RULE_IDS[0];
    const before = { ...Shared.DEFAULT_RULES_MAP };
    const after = { ...Shared.DEFAULT_RULES_MAP, [targetId]: !before[targetId] };
    const diff = Shared.diffRules(before, after);
    assert.ok(diff.some((d) => d.id === targetId && d.from === before[targetId] && d.to === after[targetId]));

    ttRulebook.setTestRulebookOverrides({ [targetId]: false });
    const loaded = await ttRulebook.getRulebookSettings();
    assert.equal(loaded.rules[targetId], false);
    assert.equal(loaded.lockedIds.length, 64);
    ttRulebook.clearTestRulebookOverrides();
    const restored = await ttRulebook.getRulebookSettings();
    assert.equal(restored.rules[targetId], Boolean(Shared.DEFAULT_RULES_MAP[targetId]));
  });

  it('Stage 1 safety: normalizeRulesMap forces all 8 integrity rules + PUB-3/PUB-10 true and STF-4 still hard-blocks even when saved map has PUB-3: false', () => {
    const integrityAndPub3 = ['STF-4', 'HALL-2', 'ROLE-4', 'HALL-1', 'PER-6', 'PUB-9', 'PUB-2', 'PUB-8', 'PUB-3', 'PUB-10'];
    const allOff = Object.fromEntries(integrityAndPub3.map((id) => [id, false]));
    const norm = Shared.normalizeRulesMap(allOff);
    for (const id of integrityAndPub3) {
      assert.equal(norm.rules[id], true, `Integrity/PUB-3/PUB-10 rule ${id} must be forced true`);
      assert.ok(norm.forcedLocked.includes(id), `Integrity/PUB-3/PUB-10 rule ${id} must appear in forcedLocked`);
      assert.equal(ttRulebook.isEnabledInMap(allOff, id), true, `isEnabledInMap(${id}) must remain true even when saved false`);
    }

    const { groupFindingsIntoNineChecks } = require('../../services/submitChecks');
    const checks = groupFindingsIntoNineChecks(
      [{ id: 'STF-4', level: 'Hard', when: 'submit', message: 'Teacher clash on Mon P3' }],
      { ok: true },
      { 'PUB-3': false, 'STF-4': false }
    );
    const teacherClashCheck = checks.find((c) => c.id === 'teacherClash');
    assert.ok(teacherClashCheck, 'teacherClash check must exist');
    assert.equal(teacherClashCheck.ok, false, 'Teacher clash must still fail submit even if PUB-3 is false in saved map');
    assert.equal(teacherClashCheck.findings[0].level, 'Hard', 'STF-4 must remain Hard and never downgrade to Warning');
  });

  it('Stage 4 parity: timetable-rulebook.updated.md and timetableRulebook.shared.js contain the exact same rule IDs', (t) => {
    const fs = require('node:fs');
    const path = require('node:path');
    const bookPath = path.resolve(__dirname, '../../docs/timetable-rulebook.updated.md');
    if (!fs.existsSync(bookPath)) {
      t.skip('docs/timetable-rulebook.updated.md is gitignored and absent in CI checkouts');
      return;
    }
    const mdText = fs.readFileSync(bookPath, 'utf8');
    const bookIds = new Set();
    const rowRe = /^\|\s*([A-Z]+-\d+)\s*\|/gm;
    let m;
    while ((m = rowRe.exec(mdText)) !== null) {
      if (!m[1].startsWith('FEAT-')) bookIds.add(m[1]);
    }
    const catalogIds = new Set(Shared.ALL_RULE_IDS);
    const inBookOnly = [...bookIds].filter((id) => !catalogIds.has(id));
    const inCatalogOnly = [...catalogIds].filter((id) => !bookIds.has(id));
    assert.deepEqual(inBookOnly, [], `Rules in rulebook markdown but missing from catalog: ${inBookOnly.join(', ')}`);
    assert.deepEqual(inCatalogOnly, [], `Rules in catalog but missing from rulebook markdown: ${inCatalogOnly.join(', ')}`);
  });

  it('PER-17 balances SET_2 labs ~50/50 before and after lunch, flags imbalance, and falls back when clashes block afternoon', () => {
    const TTRules = require('../../public/js/shared/ttRules.shared');
    const solver = require('../../services/autogen/solver');

    const baseCtx = {
      classes: [{ id: 'c1', _id: 'c1', name: '25-29 CSE-A', timingSetCode: 'SET_2' }],
      subjects: [],
      halls: [{ id: 'lab1', _id: 'lab1', hallNo: 'LAB 1', type: 'Lab', status: 'Available' }],
      teachers: [],
      slots: [
        { classId: 'c1', day: 'Monday', period: 1, span: 3, kind: 'lab', isLab: true, type: 'Lab', hallId: 'lab1', subjectId: 's1' },
        { classId: 'c1', day: 'Tuesday', period: 1, span: 3, kind: 'lab', isLab: true, type: 'Lab', hallId: 'lab1', subjectId: 's2' },
        { classId: 'c1', day: 'Wednesday', period: 1, span: 3, kind: 'lab', isLab: true, type: 'Lab', hallId: 'lab1', subjectId: 's3' },
        { classId: 'c1', day: 'Thursday', period: 1, span: 3, kind: 'lab', isLab: true, type: 'Lab', hallId: 'lab1', subjectId: 's4' }
      ]
    };
    const unbalanced = TTRules.evaluate('both', baseCtx, { enabledRules: { 'PER-17': true } });
    assert.ok(unbalanced.preferences.some(f => f.id === 'PER-17'), 'Expected PER-17 Preference finding for 4/0 split');

    const disabled = TTRules.evaluate('both', baseCtx, { enabledRules: { 'PER-17': false } });
    assert.ok(!disabled.preferences.some(f => f.id === 'PER-17'), 'Expected PER-17 silenced when disabled in Rule Book');

    const balancedSlots = baseCtx.slots.map((s, idx) => idx >= 2 ? { ...s, period: 7 } : s);
    const balanced = TTRules.evaluate('both', { ...baseCtx, slots: balancedSlots }, { enabledRules: { 'PER-17': true } });
    assert.ok(!balanced.preferences.some(f => f.id === 'PER-17'), 'Expected zero PER-17 findings for 2/2 split');

    // Solver test on SET_2 (4 morning windows vs 1 afternoon window) with 4 labs
    const makeSnapshot = (blockedAfternoon = false) => ({
      targetClassIds: ['c1'],
      classes: [{ id: 'c1', _id: 'c1', name: '25-29 CSE-A', timingSetCode: 'SET_2', roomId: 'lh1' }],
      halls: [
        { id: 'lh1', _id: 'lh1', hallNo: 'LH-1', type: 'Classroom', status: 'Available' },
        { id: 'lab1', _id: 'lab1', hallNo: 'LAB 1', type: 'Lab', isLab: true, status: 'Available' }
      ],
      teachers: [
        { id: 't1', _id: 't1', fullName: 'T1', designation: 'Assistant Professor' },
        { id: 't2', _id: 't2', fullName: 'T2', designation: 'Assistant Professor' },
        { id: 't3', _id: 't3', fullName: 'T3', designation: 'Assistant Professor' },
        { id: 't4', _id: 't4', fullName: 'T4', designation: 'Assistant Professor' }
      ],
      staffLinks: [
        { classId: 'c1', subjectId: 'l1', part: 'lab', teacherId: 't1' },
        { classId: 'c1', subjectId: 'l2', part: 'lab', teacherId: 't2' },
        { classId: 'c1', subjectId: 'l3', part: 'lab', teacherId: 't3' },
        { classId: 'c1', subjectId: 'l4', part: 'lab', teacherId: 't4' }
      ],
      productionSlots: blockedAfternoon
        ? ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].map(d => ({
            classId: 'other', day: d, period: 7, span: 3, kind: 'lab', isLab: true, hallId: 'lab1', roomId: 'lab1', timingSetCode: 'SET_2'
          }))
        : [],
      draftSlots: [],
      combinedGroups: [],
      workloadPolicy: {},
      classConfigs: {
        c1: {
          className: '25-29 CSE-A',
          timingSetCode: 'SET_2',
          workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
          maxPeriod: 9,
          subjects: [
            { id: 'l1', code: 'L1', name: 'Lab 1', type: 'Lab', slotsMin: 3, slotsTarget: 3, slotsMax: 3 },
            { id: 'l2', code: 'L2', name: 'Lab 2', type: 'Lab', slotsMin: 3, slotsTarget: 3, slotsMax: 3 },
            { id: 'l3', code: 'L3', name: 'Lab 3', type: 'Lab', slotsMin: 3, slotsTarget: 3, slotsMax: 3 },
            { id: 'l4', code: 'L4', name: 'Lab 4', type: 'Lab', slotsMin: 3, slotsTarget: 3, slotsMax: 3 }
          ],
          draftGrid: []
        }
      },
      enabledRules: { 'PER-17': true }
    });

    const resBalanced = solver.solve({
      snapshot: makeSnapshot(false),
      conditions: ['PER-3', 'PER-4', 'PER-5', 'PER-17', 'HALL-3', 'HALL-5'],
      seed: 'per17-balance-seed',
      maxRestarts: 4
    });
    const grid1 = resBalanced.classResults[0].options[0].grid;
    const morn1 = grid1.filter(s => s.isLab && Number(s.period) + Number(s.span || 3) - 1 <= 6).length;
    const aft1 = grid1.filter(s => s.isLab && Number(s.period) > 6).length;
    assert.equal(grid1.filter(s => s.isLab).length, 4, 'All 4 labs must be placed');
    assert.ok(Math.abs(morn1 - aft1) <= 1 && aft1 >= 1, `Expected balanced morning/afternoon split on SET_2, got ${morn1}/${aft1}`);

    const resFallback = solver.solve({
      snapshot: makeSnapshot(true),
      conditions: ['PER-3', 'PER-4', 'PER-5', 'PER-17', 'HALL-3', 'HALL-5'],
      seed: 'per17-fallback-seed',
      maxRestarts: 2
    });
    const optFb = resFallback.classResults[0].options[0];
    assert.equal(optFb.unplacedCount, 0, 'When afternoon lab hall is blocked, PER-17 must fall back without leaving labs unplaced');
    assert.equal(optFb.grid.filter(s => s.isLab).length, 4, 'All 4 labs must still be placed in morning fallback windows');
  });

  it('HALL-4 checks enrolled strength + 15 margin, prefers separate block/Hall, and PER-2 allows 2 doubles for hard/important/combined', () => {
    const TTRules = require('../../public/js/shared/ttRules.shared');
    const solver = require('../../services/autogen/solver');

    // HALL-4 tolerance (+15) check in TTRules
    const h4Ctx = (cap) => ({
      classes: [
        { id: 'c1', _id: 'c1', name: 'CSE-A', strength: 55, timingSetCode: 'SET_1' },
        { id: 'c2', _id: 'c2', name: 'CSE-B', strength: 55, timingSetCode: 'SET_1' }
      ],
      subjects: [{ id: 's1', _id: 's1', code: 'ENG', name: 'English', type: 'Theory', category: 'easy', slotsMin: 2, slotsTarget: 2, slotsMax: 4 }],
      halls: [{ id: 'hBig', _id: 'hBig', hallNo: 'AUD-1', category: 'Hall', type: 'Seminar', capacity: cap, status: 'Available' }],
      teachers: [{ id: 't1', _id: 't1', fullName: 'T1' }],
      slots: [
        { classId: 'c1', day: 'Monday', period: 1, span: 1, subjectId: 's1', teacherId: 't1', hallId: 'hBig', combinedGroupId: 'g1', combinedWith: ['c2'] },
        { classId: 'c2', day: 'Monday', period: 1, span: 1, subjectId: 's1', teacherId: 't1', hallId: 'hBig', combinedGroupId: 'g1', combinedWith: ['c1'] }
      ]
    });
    assert.ok(!TTRules.evaluate('edit', h4Ctx(100)).hardBlocks.some(f => f.id === 'HALL-4'), '110 students must fit 100-seat hall (+15 tolerance)');
    assert.ok(TTRules.evaluate('edit', h4Ctx(90)).hardBlocks.some(f => f.id === 'HALL-4'), '110 students must fail 90-seat hall (+15 tolerance exceeded)');

    // PER-2: 2 doubles allowed for hard/important/combined; easy still capped at 1
    const p2Ctx = (category, combined = false) => ({
      classes: [{ id: 'c1', _id: 'c1', name: 'CSE-A', timingSetCode: 'SET_1' }],
      subjects: [{ id: 's1', _id: 's1', code: 'DSA', name: 'DSA', type: 'Theory', category, slotsMin: 4, slotsTarget: 4, slotsMax: 6 }],
      halls: [{ id: 'h1', _id: 'h1', hallNo: 'LH-1', type: 'Theory', capacity: 120, status: 'Available' }],
      teachers: [{ id: 't1', _id: 't1', fullName: 'T1' }],
      slots: [
        { classId: 'c1', day: 'Monday', period: 1, span: 2, kind: 'double', subjectId: 's1', teacherId: 't1', hallId: 'h1', ...(combined ? { combinedGroupId: 'g1', combinedWith: ['c2'] } : {}) },
        { classId: 'c1', day: 'Wednesday', period: 1, span: 2, kind: 'double', subjectId: 's1', teacherId: 't1', hallId: 'h1', ...(combined ? { combinedGroupId: 'g1', combinedWith: ['c2'] } : {}) }
      ]
    });
    assert.ok(!TTRules.evaluate('edit', p2Ctx('hard')).hardBlocks.some(f => f.id === 'PER-2'), 'hard subject may have 2 doubles/week');
    assert.ok(!TTRules.evaluate('edit', p2Ctx('important')).hardBlocks.some(f => f.id === 'PER-2'), 'important subject may have 2 doubles/week');
    assert.ok(!TTRules.evaluate('edit', p2Ctx('easy', true)).hardBlocks.some(f => f.id === 'PER-2'), 'combined subject may have 2 doubles/week');
    assert.ok(TTRules.evaluate('edit', p2Ctx('easy')).hardBlocks.some(f => f.id === 'PER-2'), 'easy non-combined subject must fail at 2 doubles/week');

    // Solver test: hard 5p -> 2 doubles; easy 5p -> 1 double; combined prefers separate Seminar Hall
    const snap = {
      targetClassIds: ['c1', 'c2'],
      classes: [
        { id: 'c1', _id: 'c1', name: 'CSE-A', strength: 55, timingSetCode: 'SET_1', roomId: 'lh1' },
        { id: 'c2', _id: 'c2', name: 'CSE-B', strength: 55, timingSetCode: 'SET_1', roomId: 'lh2' }
      ],
      halls: [
        { id: 'lh1', _id: 'lh1', hallNo: 'LH-1', category: 'Room', type: 'Classroom', rawType: 'Theory', buildingId: 'bMain', capacity: 120, status: 'Available' },
        { id: 'lh2', _id: 'lh2', hallNo: 'LH-2', category: 'Room', type: 'Classroom', rawType: 'Theory', buildingId: 'bMain', capacity: 60, status: 'Available' },
        { id: 'sem1', _id: 'sem1', hallNo: 'SEM-1', category: 'Hall', type: 'Seminar', rawType: 'Seminar', buildingId: 'bAnnex', capacity: 100, status: 'Available' }
      ],
      teachers: [
        { id: 't1', _id: 't1', fullName: 'T1', designation: 'Assistant Professor' },
        { id: 't2', _id: 't2', fullName: 'T2', designation: 'Assistant Professor' },
        { id: 't3', _id: 't3', fullName: 'T3', designation: 'Assistant Professor' }
      ],
      staffLinks: [
        { classId: 'c1', subjectId: 'hard1', part: 'theory', teacherId: 't1' },
        { classId: 'c1', subjectId: 'easy1', part: 'theory', teacherId: 't2' },
        { classId: 'c1', subjectId: 'comb1', part: 'theory', teacherId: 't3' },
        { classId: 'c2', subjectId: 'comb1', part: 'theory', teacherId: 't3' }
      ],
      combinedGroups: [{ subjectId: 'comb1', classIds: ['c1', 'c2'] }],
      productionSlots: [],
      draftSlots: [],
      workloadPolicy: {},
      classConfigs: {
        c1: {
          className: 'CSE-A', timingSetCode: 'SET_1', workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'], maxPeriod: 9,
          subjects: [
            { id: 'hard1', code: 'HRD', name: 'Hard Subj', type: 'Theory', category: 'hard', slotsMin: 5, slotsTarget: 5, slotsMax: 6 },
            { id: 'easy1', code: 'ESY', name: 'Easy Subj', type: 'Theory', category: 'easy', slotsMin: 5, slotsTarget: 5, slotsMax: 6 },
            { id: 'comb1', code: 'CMB', name: 'Combined Subj', type: 'Theory', category: 'easy', slotsMin: 4, slotsTarget: 4, slotsMax: 4 }
          ],
          draftGrid: []
        },
        c2: {
          className: 'CSE-B', timingSetCode: 'SET_1', workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'], maxPeriod: 9,
          subjects: [
            { id: 'comb1', code: 'CMB', name: 'Combined Subj', type: 'Theory', category: 'easy', slotsMin: 4, slotsTarget: 4, slotsMax: 4 }
          ],
          draftGrid: []
        }
      },
      enabledRules: { 'PER-2': true, 'HALL-4': true, 'HALL-6': true }
    };
    const res = solver.solve({ snapshot: snap, conditions: ['PER-1', 'PER-2', 'PER-7', 'PER-9', 'PER-16', 'HALL-4', 'HALL-6'], seed: 'comb-per2-seed', maxRestarts: 2 });
    const g1 = res.classResults.find(r => r.classId === 'c1').options[0].grid;
    assert.equal(g1.filter(s => s.subjectId === 'hard1' && s.kind === 'double').length, 2, 'hard 5p subject should get 2 doubles');
    assert.equal(g1.filter(s => s.subjectId === 'easy1' && s.kind === 'double').length, 1, 'easy 5p subject should get 1 double');
    const combSlots = g1.filter(s => s.subjectId === 'comb1');
    assert.equal(combSlots.filter(s => s.kind === 'double').length, 2, 'combined 4p subject should get 2 doubles');
    assert.ok(combSlots.every(s => s.room === 'SEM-1'), 'combined class should prefer separate-block Hall/Seminar SEM-1 over classroom LH-1');

    // Too-small rooms block combining (fallback to separate schedules, no broken combined slot)
    const smallSnap = structuredClone(snap);
    smallSnap.halls = smallSnap.halls.map(h => ({ ...h, capacity: 60 }));
    const resSmall = solver.solve({ snapshot: smallSnap, conditions: ['PER-1', 'PER-2', 'PER-7', 'PER-9', 'HALL-4', 'HALL-6'], seed: 'comb-small-seed', maxRestarts: 2 });
    const gs1 = resSmall.classResults.find(r => r.classId === 'c1').options[0].grid;
    assert.ok(!gs1.some(s => s.subjectId === 'comb1' && s.combinedGroupId), 'must not combine when no room fits combined strength + 15');
  });
});
