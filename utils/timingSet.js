/**
 * utils/timingSet.js
 * Which timing set a class follows (rulebook TIM-1): Years I and IV follow Set 1, Years II and III
 * follow Set 2. One place for the mapping, used by the Class model (new classes), the migration
 * script and anything else that needs to derive the set from a year.
 */

'use strict';

const TTTime = require('../public/js/shared/ttTime.shared');

const SET_1_TOKENS = new Set(['1', '1ST', 'I', 'FIRST', '4', '4TH', 'IV', 'FOURTH']);
const SET_2_TOKENS = new Set(['2', '2ND', 'II', 'SECOND', '3', '3RD', 'III', 'THIRD']);

/**
 * @param {string|number} year  e.g. "II Year", "3rd", "IV", 2
 * @returns {string|null} Configured timing set code (e.g. 'SET_1', 'SET_2') or null when unrecognised
 */
function timingSetCodeForYear(year) {
  if (year === null || year === undefined) return null;
  if (TTTime && typeof TTTime.timingSetForYear === 'function') {
    const resolved = TTTime.timingSetForYear(year);
    if (resolved) return resolved;
  }
  const tokens = String(year).trim().toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  for (const tok of tokens) {
    if (SET_1_TOKENS.has(tok)) return 'SET_1';
    if (SET_2_TOKENS.has(tok)) return 'SET_2';
  }
  return null;
}

module.exports = { timingSetCodeForYear };
