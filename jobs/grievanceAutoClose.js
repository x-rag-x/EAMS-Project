'use strict';

/** Closes resolved grievances the filer hasn't answered in time (G2.4). Runs hourly. */
const M = require('../models');
const { applyMove } = require('../services/grievances/transitions');
const { config, addEvent } = require('../services/grievances/desk');

let timer = null;

/** Returns how many tickets were closed. */
async function run(now = new Date()) {
  try {
    const { cfg, tz } = await config();
    const due = await M.Grievance.find({ status: 'resolved', 'confirm.autoCloseAt': { $lte: now } }).limit(500).lean();
    let closed = 0;
    for (const ticket of due) {
      const changed = Object.assign({}, ticket);
      applyMove(changed, 'closed', { by: 'system', now, cfg, tz });
      const res = await M.Grievance.updateOne({ _id: ticket._id, status: 'resolved' },
        { $set: { status: 'closed', closedAt: changed.closedAt, confirm: changed.confirm } });
      if (!res.matchedCount) continue;
      await addEvent(null, ticket, 'status', 'resolved', 'closed');
      closed++;
    }
    if (closed) console.log('[grievances] auto-closed', closed);
    return closed;
  } catch (err) {
    console.warn('[grievances] auto-close failed', err.name);
    return 0;
  }
}

function startJob(intervalMs = 60 * 60 * 1000) {
  if (timer) return;
  timer = setInterval(run, intervalMs);
  timer.unref();
}

function stopJob() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { startJob, stopJob, run };
