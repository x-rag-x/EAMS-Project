'use strict';

/**
 * The semester a batch is in, and the copies of it on classes and academic years. Only the semester switch changes it
 * (services/terms/rollover.js); every other page reads it here, and a request that names another one is refused.
 */
const M = require('../../models');
const { normalizeYearRange, toBatchTrackId } = require('../../utils/yearFormat');
const { toNumber, toRoman, yearOf } = require('../../utils/semester');

const YEARS = ['', 'I', 'II', 'III', 'IV'];
const yearNumber = value => toNumber(String(value ?? '').replace(/\s*year$/i, '').replace(/(\d)(st|nd|rd|th)$/i, '$1')) || null;
const placeOf = semester => ({ year: YEARS[yearOf(semester)], sem: toRoman(semester) });

function useSwitch(batch, semester) {
  const { year, sem } = placeOf(semester);
  return Object.assign(new Error(`Batch ${batch} is in Year ${year}, semester ${sem}. A semester is changed for the whole batch on Manage, Years, and nowhere else.`),
    { status: 409, statusCode: 409, code: 'USE_SEMESTER_SWITCH' });
}

/**
 * The running semester of a batch, 1 to 8, or null for a batch without a term and without a class.
 * Before a batch has terms, its classes decide. Classes that differ have the newest one.
 * @param {string} batch
 * @param {any} [exceptClassId] a class that is being moved into the batch does not count
 */
async function runningSemester(batch, exceptClassId = null) {
  const norm = normalizeYearRange(batch);
  if (!norm) return null;
  const term = await M.Term.findOne({ batch: norm, status: 'active' }).select('semester').lean();
  if (term) return term.semester;
  const short = norm.replace(/-\d\d(\d\d)$/, '-$1');
  const classes = await M.Class.find({ batch: { $in: [norm, short] }, status: { $ne: 'archived' }, ...(exceptClassId ? { _id: { $ne: exceptClassId } } : {}) }).select('sem').lean();
  return Math.max(0, ...classes.map(c => toNumber(c.sem) || 0)) || null;
}

/**
 * Year and semester of a class of this batch, as saved on the class. Throws when the request names another one.
 * The first class of a new batch may name its own.
 */
async function placeInBatch(batch, { year, sem } = {}, exceptClassId = null) {
  const running = await runningSemester(batch, exceptClassId);
  if (!running) return null;
  const askedYear = year ? yearNumber(year) : null;
  const askedSem = sem ? toNumber(sem) : null;
  if ((askedSem && askedSem !== running) || (askedYear && askedYear !== yearOf(running))) throw useSwitch(normalizeYearRange(batch), running);
  return placeOf(running);
}

/** The first semester of an academic year for a batch: 2025-2029 starts Sem III in 2026-2027. */
function firstSemesterIn(batch, academicYear) {
  const years = Number(normalizeYearRange(academicYear).slice(0, 4)) - Number(normalizeYearRange(batch).slice(0, 4));
  return Math.min(7, Math.max(1, years * 2 + 1));
}

/**
 * The batches of an academic year with their year and semester. In the current year they are copies of the running
 * semester: a request may leave them out, and one that differs is refused. Other years are records and move nothing.
 */
async function batchesOfYear(batches, { academicYear, isCurrent, saved = [], refresh = false }) {
  const out = [];
  for (const b of batches) {
    const batch = normalizeYearRange(b.batch);
    const batchTrackId = b.batchTrackId || toBatchTrackId(batch);
    const old = saved.find(s => s.batchTrackId === batchTrackId || normalizeYearRange(s.batch) === batch);
    let place = null;
    if (isCurrent) place = await placeInBatch(batch, refresh ? {} : { year: b.currentYear, sem: b.currentSem });
    if (!place) {
      place = b.currentSem ? { year: b.currentYear || placeOf(toNumber(b.currentSem)).year, sem: b.currentSem }
        : old ? { year: old.currentYear, sem: old.currentSem } : placeOf(firstSemesterIn(batch, academicYear));
    }
    out.push({ ...b, batch, batchTrackId, currentYear: place.year, currentSem: place.sem });
  }
  return out;
}

/**
 * The batches people can choose for new classes and imports: those with a running or booked semester, and those of the
 * current academic year that have no semester dates yet.
 */
async function activeBatches() {
  const [terms, dated, year] = await Promise.all([
    M.Term.distinct('batch', { status: { $in: ['active', 'scheduled'] } }),
    M.Term.distinct('batch', { status: { $ne: 'planned' } }),
    M.Year.findOne({ isCurrent: true }).select('batches.batch').lean()
  ]);
  const undated = ((year && year.batches) || []).map(b => normalizeYearRange(b.batch)).filter(b => !dated.includes(b));
  return [...new Set([...terms, ...undated])].sort();
}

module.exports = { runningSemester, placeInBatch, placeOf, batchesOfYear, activeBatches, firstSemesterIn };
