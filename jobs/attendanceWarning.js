'use strict';

/** Every Monday from 07:30, tells class advisors and students about falling attendance (services/attendanceWarning.js). */
const { warnWeek } = require('../services/attendanceWarning');
const { nowParts } = require('../utils/institutionTime');
const jobTimer = require('../utils/jobTimer');

const FROM = '07:30';
let doneFor = '', running = false;

async function run(now = new Date()) {
  const { dateStr, hhmm } = await nowParts(now);
  const monday = new Date(`${dateStr}T00:00:00Z`).getUTCDay() === 1;
  if (!monday || hhmm < FROM || running || doneFor === dateStr) return null;
  running = true;
  try {
    const told = await warnWeek(dateStr);
    doneFor = dateStr;
    if (told.students || told.classes) console.log('[attendance warning]', `${told.students} students, ${told.classes} classes`);
    return told;
  } catch (err) {
    console.warn('[attendance warning] failed, tries again', err.name);
    return null;
  } finally { running = false; }
}

module.exports = { ...jobTimer(() => run().catch(() => {}), 15 * 60 * 1000, { needsDb: true }), run };
