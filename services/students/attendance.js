'use strict';

/**
 * The stored totals of all years that utils/attendanceCalculator writes: the archive and the Export Hub read them.
 * What a page shows as the percentage of a student comes from ./standing.js (this year, with corrections).
 * A student with no class held has none (null), never 100.
 */
const M = require('../../models');
const { standingsOf } = require('./standing');

const BANDS = { lt75: p => p < 75, '75to84': p => p >= 75 && p < 85, gte85: p => p >= 85 };

const sum = (records, key) => (records || []).reduce((n, r) => n + (r[key] || 0), 0);

/** The percentage of one StudentAttendance record, or null when no class has been held. */
function percentageOf(record) {
  if (!record || !sum(record.records, 'classesHeld')) return null;
  return typeof record.overallPercentage === 'number' ? record.overallPercentage : null;
}

/** Map of trackId to percentage; students without attendance are not in it. */
async function percentagesByTrackId(trackIds) {
  if (!trackIds.length) return new Map();
  const rows = await M.StudentAttendance.find({ studentTrackId: { $in: trackIds } }).lean();
  return new Map(rows.map(r => [r.studentTrackId, percentageOf(r)]).filter(([, pct]) => pct !== null));
}

/** Track ids whose percentage falls in the band (`lt75`, `75to84`, `gte85`). */
async function trackIdsInBand(band) {
  const rows = await M.Student.find().select('trackId').lean();
  const standings = await standingsOf(rows);
  return rows.filter(r => { const { pct } = standings.get(String(r._id)); return pct !== null && BANDS[band](pct); }).map(r => r.trackId);
}

module.exports = { percentageOf, percentagesByTrackId, trackIdsInBand };
