'use strict';

require('../_infra/bootstrap');
const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const Shared = require('../../public/js/shared/timetableRulebook.shared');
const ttRulebook = require('../../services/ttRulebook');

describe('Ring 1 · Timetable Rulebook (All 15 Chapters, 138 Rules, Locks & Coupled Groups)', () => {
  afterEach(() => {
    ttRulebook.clearTestRulebookOverrides();
  });

  it('catalog contains exactly 15 chapters, 138 unique rules, locked invariants, and symmetric linked groups', () => {
    assert.equal(Shared.SECTIONS.length, 15, `Expected 15 chapters, got ${Shared.SECTIONS.length}`);
    assert.equal(Shared.RULES.length, 138, `Expected 138 rules, got ${Shared.RULES.length}`);
    assert.equal(new Set(Shared.ALL_RULE_IDS).size, 138, 'All 138 rule IDs must be unique');
    assert.equal(Shared.LOCKED_RULE_IDS.length, 64, `Expected 64 locked rules, got ${Shared.LOCKED_RULE_IDS.length}`);
    assert.equal(
      Shared.TOGGLEABLE_RULE_IDS.length,
      74,
      `Expected 74 toggleable rules, got ${Shared.TOGGLEABLE_RULE_IDS.length}`
    );
    assert.equal(
      Shared.LOCKED_RULE_IDS.length + Shared.TOGGLEABLE_RULE_IDS.length,
      138,
      'Locked + toggleable rules must sum to 138'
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
});
