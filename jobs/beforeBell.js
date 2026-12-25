'use strict';

/** Every minute: is a period about to start with something missing? (services/beforeBell.js) */
const { checkUpcoming } = require('../services/beforeBell');
const jobTimer = require('../utils/jobTimer');

let running = false;

async function run(now = new Date()) {
  if (running) return [];
  running = true;
  try {
    return await checkUpcoming(now);
  } catch (err) {
    console.warn('[before the bell] check failed, tries again', err.name);
    return [];
  } finally { running = false; }
}

module.exports = { ...jobTimer(() => run(), 60 * 1000, { needsDb: true }), run };
