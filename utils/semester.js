'use strict';

/**
 * The only converter of semester numbers. Reads IV, 4 and "Sem IV"; anything else is null, never a guess.
 */
const { normalizeYearRange } = require('./yearFormat');

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];

/** 1 to 8, or null. */
function toNumber(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const text = String(value).trim().toUpperCase().replace(/^SEM(?:ESTER)?[\s.:-]*/, '');
  const n = /^\d$/.test(text) ? Number(text) : ROMAN.indexOf(text) + 1;
  return n >= 1 && n <= 8 ? n : null;
}

/** I to VIII, or null. */
const toRoman = value => ROMAN[toNumber(value) - 1] || null;

/** The year of study, 1 to 4, or null. */
function yearOf(semester) {
  const n = toNumber(semester);
  return n && Math.ceil(n / 2);
}

/** The academic year in which a batch has this semester: 2025-2029 and IV give 2026-2027. Null when either is unreadable. */
function academicYearOf(batch, semester) {
  const m = /^(\d{4})-\d{4}$/.exec(normalizeYearRange(batch) || '');
  const year = yearOf(semester);
  if (!m || !year) return null;
  const first = Number(m[1]) + year - 1;
  return `${first}-${first + 1}`;
}

module.exports = { toNumber, toRoman, yearOf, academicYearOf };
