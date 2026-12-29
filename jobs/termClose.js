'use strict';

/**
 * Closes a semester when its 15 correction days are over: the numbers of every student are saved for good. Registers are
 * refused from that day on already (services/terms/termOf.js), so nothing depends on the minute this runs.
 */
const M = require('../models');
const { todayIST } = require('../utils/institutionTime');
const { toRoman } = require('../utils/semester');
const { logAction } = require('../utils/logAction');
const { isHeld } = require('../services/terms/lock');
const { writeResults } = require('../services/terms/results');
const jobTimer = require('../utils/jobTimer');

/** @returns {Promise<string[]>} the terms that were closed now */
async function run(now = new Date()) {
  if (await isHeld()) return []; // a switch is at work, perhaps on this batch
  const closed = [];
  const due = await M.Term.find({ status: 'correcting', correctionClosesOn: { $gt: '', $lt: todayIST(now) } }).lean();
  for (const term of due) {
    // First the numbers, then the status: a server that stops in between does the rest the next time
    const { results } = await writeResults(term, { final: true, everyone: true });
    const res = await M.Term.updateOne({ _id: term._id, status: 'correcting' }, {
      $set: { status: 'closed' },
      $push: { history: { at: new Date(), by: 'System', change: 'closed', from: '', to: term.correctionClosesOn } }
    });
    if (!res.modifiedCount) continue;
    closed.push(term.trackId);
    await logAction('system', 'Semester switch', 'system', 'Semester Closed', `Batch ${term.batch}, Sem ${toRoman(term.semester)}: the numbers of ${results} students are final`, 'year', 'info', '', '',
      { module: 'manage', subType: 'action', termId: term.trackId });
  }
  return closed;
}

const failed = err => console.warn('[semester close] failed, tries again', err.name);
module.exports = { ...jobTimer(() => run().catch(failed), 60 * 60 * 1000, { needsDb: true, runAtStart: true }), run };
