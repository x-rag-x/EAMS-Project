'use strict';

/** Starts the daily grievance move (services/archive/grievances.js). */
const { createGrievanceArchive } = require('../services/archive/grievances');
const { createDrive } = require('../services/archive/drive');
const { getSettings } = require('../utils/settingsCache');

let timer = null;
let inFlight = false;

async function run() {
  if (inFlight) return { moved: 0, skipped: 'busy' };
  inFlight = true;
  try {
    // Part of the Archive module: off means nothing moves.
    const settings = await getSettings(['models']);
    if (!settings.models || settings.models.modelArchive !== true) return { moved: 0, skipped: 'off' };
    return await createGrievanceArchive({ drive: createDrive() }).run();
  } catch (err) {
    console.warn('[archive] daily grievance move failed', err && err.name ? err.name : err);
    return { moved: 0, skipped: 'failed' };
  } finally {
    inFlight = false;
  }
}

function startJob(intervalMs = 24 * 60 * 60 * 1000) {
  if (timer) return;
  timer = setInterval(() => {
    run().catch(err => console.warn('[archive] grievance job error', err && err.message ? err.message : err));
  }, intervalMs);
  timer.unref();
}

function stopJob() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { run, startJob, stopJob };
