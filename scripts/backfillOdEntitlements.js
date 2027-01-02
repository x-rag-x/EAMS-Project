'use strict';

/**
 * scripts/backfillOdEntitlements.js
 *
 * Dry run by default. Pass --apply to create missing AttendanceEntitlement rows
 * for approved OD dates >= today (IST). Always lists past registers where a student
 * with an approved OD is marked AB, and NEVER modifies those past registers.
 */

const M = require('../models');
const { getTodayIST } = require('../middleware/scope');
const { periodsOf } = require('../services/odEntitlements');

function utcDayRange(dateStr) {
  return {
    $gte: new Date(`${dateStr}T00:00:00.000Z`),
    $lte: new Date(`${dateStr}T23:59:59.999Z`)
  };
}

async function runBackfill({ apply = false, today = null } = {}) {
  const todayIST = today || getTodayIST();
  const approvedOds = await M.ODRequest.find({
    status: { $in: ['approved', 'completed'] },
    coverage: { $ne: 'none' }
  }).lean();

  let wouldCreate = 0;
  let created = 0;
  const pastAbsentRegisters = [];
  const ops = [];

  for (const od of approvedOds) {
    const dates = [...new Set((od.dates || []).map(String).filter(Boolean))];
    if (!dates.length) continue;
    const odPeriods = await periodsOf(od);
    const classId = String(od.classId);
    const label = String((od.eventDetails && od.eventDetails.name) || 'OD').slice(0, 120);

    const existing = await M.AttendanceEntitlement.find({
      studentTrackId: od.studentTrackId,
      sourceId: od.requestId,
      date: { $in: dates }
    }).select('date status').lean();
    const existingDates = new Set(existing.map(e => String(e.date)));

    for (const dateStr of dates) {
      if (dateStr >= todayIST) {
        if (!existingDates.has(dateStr)) {
          wouldCreate++;
          if (apply) {
            ops.push({
              updateOne: {
                filter: { studentTrackId: od.studentTrackId, sourceId: od.requestId, date: dateStr },
                update: {
                  $set: {
                    studentTrackId: od.studentTrackId,
                    classId,
                    date: dateStr,
                    periodNumbers: odPeriods,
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
            });
          }
        }
      } else {
        // Past date: report only, never modify registers
        const reg = await M.ClassAttendance.findOne({ classId, date: utcDayRange(dateStr) }).lean();
        if (!reg || !Array.isArray(reg.periods)) continue;
        for (const period of reg.periods) {
          const blockPeriods = Array.isArray(period.periodNumbers) && period.periodNumbers.length > 0
            ? period.periodNumbers.map(Number)
            : [Number(period.periodNumber)].filter(Number.isFinite);
          if (odPeriods.length > 0 && !blockPeriods.some(p => odPeriods.includes(p))) continue;
          const rec = (period.records || []).find(r => r.studentTrackId === od.studentTrackId);
          if (rec && rec.status === 'AB') {
            pastAbsentRegisters.push({
              odRequestId: od.requestId,
              studentTrackId: od.studentTrackId,
              classId,
              date: dateStr,
              periods: blockPeriods
            });
          }
        }
      }
    }
  }

  if (apply && ops.length > 0) {
    await M.AttendanceEntitlement.bulkWrite(ops);
    created = ops.length;
  }

  return { apply, today: todayIST, scannedOds: approvedOds.length, wouldCreate, created, pastAbsentRegisters };
}

if (require.main === module) {
  (async () => {
    const apply = process.argv.includes('--apply');
    const connectDB = require('../config/db');
    await connectDB();
    try {
      const result = await runBackfill({ apply });
      console.log(JSON.stringify(result, null, 2));
    } finally {
      const mongoose = require('mongoose');
      await mongoose.disconnect();
    }
  })().catch(err => {
    console.error('[backfillOdEntitlements] Error:', err);
    process.exit(1);
  });
}

module.exports = { runBackfill };
