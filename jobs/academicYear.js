'use strict';

/** From 00:05 on its date, a planned academic year becomes the current one (services/academicYear.js). */
const { changeOnDate } = require('../services/academicYear');
const { nowParts } = require('../utils/institutionTime');
const jobTimer = require('../utils/jobTimer');

const FROM = '00:05';

async function run(now = new Date()) {
  const { dateStr, hhmm } = await nowParts(now);
  if (hhmm < FROM) return null;
  const year = await changeOnDate(dateStr);
  if (year) console.log('[academic year] now', year.academicYear);
  return year;
}

module.exports = { ...jobTimer(() => run().catch(err => console.warn('[academic year] failed, tries again', err.name)), 5 * 60 * 1000, { needsDb: true, runAtStart: true }), run };
