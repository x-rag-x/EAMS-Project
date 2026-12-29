'use strict';

/**
 * services/batchSemesterSync.js
 * Writes the year, semester and timing set of a batch on its classes. Only the semester switch
 * (services/terms/rollover.js) may call syncClassesForBatch: tests/00-static/semester-writers.test.js.
 */

const M = require('../models');
const { normalizeYearRange } = require('../utils/yearFormat');
const { timingSetCodeForYear } = require('../utils/timingSet');

const YEAR_NUM_FROM_ROMAN = { I: 1, II: 2, III: 3, IV: 4 };
const SEM_NUM_FROM_ROMAN = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8 };
const ROMAN_YEARS = ['', 'I', 'II', 'III', 'IV'];
const ROMAN_SEMS = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];

function toRomanYear(val) {
  if (val === undefined || val === null || val === '') return null;
  if (typeof val === 'number' && Number.isInteger(val)) return ROMAN_YEARS[val] || null;
  const s = String(val).trim().toUpperCase().replace(/\s*YEAR$/i, '').replace(/(?:ST|ND|RD|TH)$/i, '');
  if (/^\d+$/.test(s)) return ROMAN_YEARS[parseInt(s, 10)] || null;
  return YEAR_NUM_FROM_ROMAN[s] ? s : null;
}

function toRomanSem(val) {
  if (val === undefined || val === null || val === '') return null;
  if (typeof val === 'number' && Number.isInteger(val)) return ROMAN_SEMS[val] || null;
  const s = String(val).trim().toUpperCase().replace(/^SEM(?:ESTER)?\s*/i, '').replace(/(?:ST|ND|RD|TH)$/i, '');
  if (/^\d+$/.test(s)) return ROMAN_SEMS[parseInt(s, 10)] || null;
  return SEM_NUM_FROM_ROMAN[s] ? s : null;
}

function batchVariants(batch) {
  const raw = String(batch || '').trim();
  const norm = normalizeYearRange(raw);
  const short = norm.includes('-') && norm.length === 9
    ? norm.replace(/-(\d{4})$/, (_, y) => '-' + y.slice(-2))
    : norm;
  return [...new Set([norm, raw, short].filter(Boolean))];
}

/**
 * Push one batch's (year, sem) to all matching non-archived Class docs.
 * Updates timingSetCode only when a class's year changes or timingSetCode is unset (TIM-1).
 */
async function syncClassesForBatch({ batch, year, sem, excludeClassId = null, session }) {
  const normBatch = normalizeYearRange(batch);
  const normYear = toRomanYear(year);
  const normSem = toRomanSem(sem);
  if (!normBatch || !normYear || !normSem) return { updatedCount: 0 };

  const query = {
    batch: { $in: batchVariants(normBatch) },
    status: { $ne: 'archived' }
  };
  if (excludeClassId) query._id = { $ne: excludeClassId };

  const classes = await M.Class.find(query).select('_id year sem timingSetCode').session(session || null).lean();
  if (!classes.length) return { updatedCount: 0 };

  const targetTimingSet = timingSetCodeForYear(normYear);
  const ops = [];
  for (const cls of classes) {
    const curYear = toRomanYear(cls.year);
    const curSem = toRomanSem(cls.sem);
    const yearChanged = curYear !== normYear;
    const semChanged = curSem !== normSem;
    const needsRawNorm = cls.year !== normYear || cls.sem !== normSem;
    const needsTimingSet = Boolean(targetTimingSet && (yearChanged || !cls.timingSetCode) && cls.timingSetCode !== targetTimingSet);
    if (!yearChanged && !semChanged && !needsRawNorm && !needsTimingSet) continue;

    const $set = { year: normYear, sem: normSem };
    if (needsTimingSet) $set.timingSetCode = targetTimingSet;
    ops.push({ updateOne: { filter: { _id: cls._id }, update: { $set } } });
  }

  if (!ops.length) return { updatedCount: 0 };
  const res = await M.Class.bulkWrite(ops, { ordered: false, session });
  return { updatedCount: res.modifiedCount || ops.length };
}

module.exports = {
  toRomanYear,
  toRomanSem,
  batchVariants,
  syncClassesForBatch
};
