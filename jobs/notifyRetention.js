'use strict';

/** Runs the notice cleanup once a day (N5.2). Logs counts only. */
const { purge } = require('../services/notify/retention');

let timer = null;

async function run() {
  try {
    const counts = await purge();
    const total = counts.read + counts.archived + counts.unread + counts.events;
    if (total) console.log('[notify] cleanup removed', JSON.stringify(counts));
  } catch (err) {
    console.warn('[notify] cleanup failed', err.name);
  }
}

function startJob(intervalMs = 24 * 60 * 60 * 1000) {
  if (timer) return;
  timer = setInterval(run, intervalMs);
  timer.unref();
}

function stopJob() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { startJob, stopJob, run };
