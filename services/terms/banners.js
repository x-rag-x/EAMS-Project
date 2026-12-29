'use strict';

/** The line on every page in the week before a batch changes semester. */
const M = require('../../models');
const { toRoman, yearOf } = require('../../utils/semester');
const { todayIST } = require('../../utils/institutionTime');
const { addDays } = require('./dates');

const DAYS = 7;
const written = day => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const clock = date => new Date(date).toLocaleString('en-GB', { day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });

/** @returns {Promise<Array<{id: string, message: string, endsAt: Date, updatedAt: Date}>>} booked switches of the next 7 days */
async function comingSwitches(today = todayIST()) {
  const rows = await M.TermRollover.find({ status: 'scheduled', effectiveDate: { $gt: today, $lte: addDays(today, DAYS) } }).select('trackId batch semester effectiveDate windowTrackId updatedAt').sort({ semester: -1 }).lean();
  if (!rows.length) return [];
  const windows = await M.SystemMaintenanceWindow.find({ trackId: { $in: rows.map(r => r.windowTrackId) } }).select('trackId startTime').lean();
  return rows.map(r => {
    const win = windows.find(w => w.trackId === r.windowTrackId);
    const year = r.semester > 1 ? `${toRoman(yearOf(r.semester - 1))} year` : `Batch ${r.batch}`;
    return {
      id: `term-coming:${r.trackId}:${r.effectiveDate}`, endsAt: new Date(`${r.effectiveDate}T00:00:00+05:30`), updatedAt: r.updatedAt,
      message: `${year} moves to Sem ${toRoman(r.semester)} on ${written(r.effectiveDate)}.${win ? ` Muster is closed from ${clock(win.startTime)} until the change is done.` : ''}`
    };
  });
}

module.exports = { comingSwitches };
