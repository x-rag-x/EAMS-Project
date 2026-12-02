'use strict';

/**
 * The one attendance number (muster-features Students §4): the stored overall percentage that
 * utils/attendanceCalculator writes and reports read. A student with no class held has none (null),
 * never 100.
 */
const M = require('../../models');

const BANDS = { lt75: { $lt: 75 }, '75to84': { $gte: 75, $lt: 85 }, gte85: { $gte: 85 } };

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
  const rows = await M.StudentAttendance
    .find({ overallPercentage: BANDS[band], 'records.classesHeld': { $gt: 0 } })
    .select('studentTrackId')
    .lean();
  return rows.map(r => r.studentTrackId);
}

module.exports = { percentageOf, percentagesByTrackId, trackIdsInBand, BANDS };
