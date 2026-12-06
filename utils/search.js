'use strict';

/**
 * utils/search.js (EAMS Input Validation Plan, IV0-T3)
 *
 * Canonical search builder for regex-based searches.
 * Escapes regex special characters to prevent catastrophic backtracking (ReDoS)
 * and unintended pattern matching. Enforces min 2 and max 64 character limits.
 */

const { escapeRegex } = require('./sanitizeQuery');

/**
 * Builds an $or search clause for MongoDB regex matching across specified fields.
 * Validates search term length (min 2, max 64 characters) and escapes regex characters.
 *
 * @param {string[]} fields - Field names to search across
 * @param {string} term - User search input
 * @returns {Array<Object>|null} Array of { [field]: { $regex: escaped, $options: 'i' } } or null if term empty
 */
function buildSearch(fields, term) {
  if (term === null || term === undefined || term === '') {
    return null;
  }
  if (typeof term !== 'string') {
    const err = new Error('Search term must be a string');
    err.status = 400;
    throw err;
  }

  const trimmed = term.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length < 2) {
    const err = new Error('Search term must be at least 2 characters');
    err.status = 400;
    throw err;
  }
  if (trimmed.length > 64) {
    const err = new Error('Search term must be at most 64 characters');
    err.status = 400;
    throw err;
  }

  const escaped = escapeRegex(trimmed);
  return fields.map(field => ({
    [field]: { $regex: escaped, $options: 'i' }
  }));
}

module.exports = {
  buildSearch,
  escapeRegex
};
