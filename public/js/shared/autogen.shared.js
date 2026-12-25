/**
 * public/js/shared/autogen.shared.js
 * Canonical UMD constants for Muster AutoGen (shared across models, validation, services, and UI).
 */
(function (root, factory) {
  'use strict';
  let RulebookShared = null;
  if (typeof module === 'object' && module.exports) {
    try { RulebookShared = require('./timetableRulebook.shared'); } catch (_) { RulebookShared = null; }
  } else if (root && root.MusterTimetableRulebook) {
    RulebookShared = root.MusterTimetableRulebook;
  }
  const api = factory(RulebookShared);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.AutoGenShared = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (RulebookShared) {
  'use strict';

  const AUTOGEN_STEPS = Object.freeze(['scope', 'strategy', 'test', 'autogen', 'pick']);

  // D3 / GEN-5 mandatory rules (shown checked + locked in UI, always enforced server-side)
  const LOCKED_CONDITION_IDS = Object.freeze(
    (RulebookShared && Array.isArray(RulebookShared.AUTOGEN_LOCKED_RULE_IDS))
      ? [...RulebookShared.AUTOGEN_LOCKED_RULE_IDS]
      : ['TIM-3', 'STF-2', 'STF-5', 'STF-8', 'HALL-2']
  );

  // User-selectable conditions in Step 3 (periods, staffing preferences/limits, halls, cross-workspace)
  const SELECTABLE_CONDITION_IDS = Object.freeze([
    'PER-1',
    'PER-2',
    'PER-3',
    'PER-4',
    'PER-5',
    'PER-7',
    'PER-9',
    'PER-13',
    'PER-16',
    'PER-17',
    'TIM-5',
    'TIM-9',
    'STF-3',
    'STF-6',
    'STF-10',
    'STF-11',
    'STF-12',
    'STF-14',
    'STF-15',
    'STF-16',
    'STF-17',
    'STF-18',
    'HALL-1',
    'HALL-3',
    'HALL-4',
    'HALL-5',
    'HALL-6',
    'HALL-7',
    'ENV-10'
  ]);

  // Core solver structural invariants always enforced (clock overlap, pin immutability, combined sync)
  const CORE_INVARIANT_CONDITION_IDS = Object.freeze(
    (RulebookShared && Array.isArray(RulebookShared.AUTOGEN_CORE_RULE_IDS))
      ? [...RulebookShared.AUTOGEN_CORE_RULE_IDS]
      : [
          'STF-4', 'PER-6', 'PER-8', 'PER-10', 'PER-11', 'PER-12', 'PER-14', 'PER-15',
          'STF-1', 'STF-7', 'STF-9', 'STF-13', 'TIM-4', 'TIM-7', 'SAT-4', 'ROLE-4'
        ]
  );

  const ALL_RUN_CONDITION_IDS = Object.freeze([
    ...LOCKED_CONDITION_IDS,
    ...SELECTABLE_CONDITION_IDS
  ]);

  const TIME_BUDGETS = Object.freeze(['auto', '1m', '3m', '5m']);

  const TIME_BUDGET_MS_MAP = Object.freeze({
    auto: 0,
    '1m': 60000,
    '3m': 180000,
    '5m': 300000
  });

  function normalizeConditions(input) {
    const selectableSet = new Set(SELECTABLE_CONDITION_IDS);
    const out = [...LOCKED_CONDITION_IDS];
    const seen = new Set(out);
    if (Array.isArray(input)) {
      for (const raw of input) {
        const id = String(raw || '').trim().toUpperCase();
        if (!seen.has(id) && selectableSet.has(id)) {
          seen.add(id);
          out.push(id);
        }
      }
    }
    return out;
  }

  return {
    AUTOGEN_STEPS,
    LOCKED_CONDITION_IDS,
    SELECTABLE_CONDITION_IDS,
    CORE_INVARIANT_CONDITION_IDS,
    ALL_RUN_CONDITION_IDS,
    TIME_BUDGETS,
    TIME_BUDGET_MS_MAP,
    normalizeConditions
  };
}));
