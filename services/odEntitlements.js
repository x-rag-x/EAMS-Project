'use strict';

const M = require('../models');
const { forenoonPeriods } = require('../utils/staffLeave');

const MAX_PERIOD = 9;

/**
 * Pure helper: expand OD coverage + saved period list into explicit period numbers.
 * Empty array means full day (all periods).
 */
function periodsForCoverage(coverage, periods = [], fn = 4) {
  const cov = String(coverage || 'full_day').toLowerCase();
  if (cov === 'none') return [];
  if (cov === 'fn') {
    const end = Math.max(1, Number(fn) || 4);
    return Array.from({ length: end }, (_, i) => i + 1);
  }
  if (cov === 'an') {
    const start = Math.max(1, Number(fn) || 4) + 1;
    if (start > MAX_PERIOD) return [];
    return Array.from({ length: MAX_PERIOD - start + 1 }, (_, i) => start + i);
  }
  if (cov === 'periods') {
    return [...new Set((Array.isArray(periods) ? periods : []).map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= MAX_PERIOD))].sort((a, b) => a - b);
  }
  return []; // full_day
}

/**
 * Returns the explicit period numbers covered by an OD request.
 * full_day -> []; fn -> 1..forenoonPeriods(); an -> (fn+1)..9; periods -> saved list.
 */
async function periodsOf(od) {
  if (!od) return [];
  const cov = String(od.coverage || 'full_day').toLowerCase();
  if (cov === 'fn' || cov === 'an') {
    const fn = await forenoonPeriods();
    return periodsForCoverage(cov, od.periods, fn);
  }
  return periodsForCoverage(cov, od.periods, 4);
}

/**
 * Upserts one active locked AttendanceEntitlement per date of an approved OD.
 * Skips coverage === 'none' and empty date lists.
 */
async function grantOd(od) {
  if (!od || od.coverage === 'none') return { upserted: 0, periodNumbers: [] };
  const dates = Array.isArray(od.dates) ? [...new Set(od.dates.map(String).filter(Boolean))] : [];
  if (!dates.length) return { upserted: 0, periodNumbers: [] };

  const periodNumbers = await periodsOf(od);
  const label = String((od.eventDetails && od.eventDetails.name) || 'OD').slice(0, 120);
  const classId = String(od.classId);

  const ops = dates.map(date => ({
    updateOne: {
      filter: {
        studentTrackId: od.studentTrackId,
        sourceId: od.requestId,
        date
      },
      update: {
        $set: {
          studentTrackId: od.studentTrackId,
          classId,
          date,
          periodNumbers,
          countsAs: 'present',
          reason: 'od',
          locked: true,
          pending: false,
          sourceType: 'OD_REQUEST',
          sourceId: od.requestId,
          label,
          status: 'active'
        }
      },
      upsert: true
    }
  }));

  await M.AttendanceEntitlement.bulkWrite(ops);
  return { upserted: ops.length, periodNumbers };
}

/**
 * Cancels entitlements for the given dates (or shrinks periodNumbers when only some periods are rejected).
 */
async function revokeOd(od, dates = null, periods = null) {
  if (!od) return { cancelled: 0, updated: 0 };
  const targetDates = Array.isArray(dates) && dates.length > 0
    ? [...new Set(dates.map(String).filter(Boolean))]
    : [...new Set((od.dates || []).map(String).filter(Boolean))];
  if (!targetDates.length) return { cancelled: 0, updated: 0 };

  const removePeriods = Array.isArray(periods) && periods.length > 0
    ? new Set(periods.map(Number).filter(Number.isFinite))
    : null;

  if (!removePeriods) {
    const res = await M.AttendanceEntitlement.updateMany(
      { studentTrackId: od.studentTrackId, sourceId: od.requestId, date: { $in: targetDates }, status: 'active' },
      { $set: { status: 'cancelled' } }
    );
    return { cancelled: res.modifiedCount || 0, updated: 0 };
  }

  const ents = await M.AttendanceEntitlement.find({
    studentTrackId: od.studentTrackId,
    sourceId: od.requestId,
    date: { $in: targetDates },
    status: 'active'
  });

  let cancelled = 0;
  let updated = 0;
  for (const ent of ents) {
    const current = Array.isArray(ent.periodNumbers) && ent.periodNumbers.length > 0
      ? ent.periodNumbers.map(Number)
      : Array.from({ length: MAX_PERIOD }, (_, i) => i + 1);
    const remaining = current.filter(p => !removePeriods.has(p));
    if (remaining.length === 0) {
      ent.status = 'cancelled';
      cancelled++;
    } else {
      ent.periodNumbers = remaining;
      updated++;
    }
    await ent.save();
  }
  return { cancelled, updated };
}

module.exports = {
  MAX_PERIOD,
  periodsForCoverage,
  periodsOf,
  grantOd,
  revokeOd
};
