'use strict';

require('../_infra/bootstrap');
const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const Shared = require('../../public/js/shared/timetableRulebook.shared');
const ttRulebook = require('../../services/ttRulebook');

describe('Ring 1 · Timetable Rulebook (All 15 Chapters, 149 Rules, Locks & Coupled Groups)', () => {
  afterEach(() => {
    ttRulebook.clearTestRulebookOverrides();
  });

  it('catalog contains exactly 15 chapters, 149 unique rules, locked invariants, and symmetric linked groups', () => {
    assert.equal(Shared.SECTIONS.length, 15, `Expected 15 chapters, got ${Shared.SECTIONS.length}`);
    assert.equal(Shared.RULES.length, 149, `Expected 149 rules, got ${Shared.RULES.length}`);
    assert.equal(new Set(Shared.ALL_RULE_IDS).size, 149, 'All 149 rule IDs must be unique');
    assert.equal(Shared.LOCKED_RULE_IDS.length, 15, `Expected 15 locked rules, got ${Shared.LOCKED_RULE_IDS.length}`);
    assert.equal(
      Shared.TOGGLEABLE_RULE_IDS.length,
      134,
      `Expected 134 toggleable rules, got ${Shared.TOGGLEABLE_RULE_IDS.length}`
    );
    assert.equal(
      Shared.LOCKED_RULE_IDS.length + Shared.TOGGLEABLE_RULE_IDS.length,
      149,
      'Locked + toggleable rules must sum to 149'
    );
    assert.ok(Shared.LINKED_RULE_GROUPS.length >= 13, `Expected >=13 linked groups, got ${Shared.LINKED_RULE_GROUPS.length}`);

    for (const r of Shared.RULES) {
      assert.ok(r.id && r.title && r.section, `Rule missing required metadata: ${JSON.stringify(r)}`);
      assert.ok(Shared.SECTION_MAP[r.section], `Rule ${r.id} references unknown section "${r.section}"`);
    }
  });

  it('locked invariants can NEVER be disabled via normalizeRulesMap, isEnabledInMap, or test overrides', () => {
    const attemptAllOff = {};
    for (const id of Shared.ALL_RULE_IDS) attemptAllOff[id] = false;

    const normalized = Shared.normalizeRulesMap(attemptAllOff);
    assert.equal(normalized.forcedLocked.length, 15, 'All 15 locked rules must be forced back ON');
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
    assert.equal(loaded.lockedIds.length, 15);
    ttRulebook.clearTestRulebookOverrides();
    const restored = await ttRulebook.getRulebookSettings();
    assert.equal(restored.rules[targetId], Boolean(Shared.DEFAULT_RULES_MAP[targetId]));
  });
});
