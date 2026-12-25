'use strict';

/** Checks every 15 minutes whether the daily notice summary is due. Logs counts only. */
const { runDigest } = require('../services/notify/digest');
const jobTimer = require('../utils/jobTimer');

async function run(now = new Date()) {
  try {
    const sent = await runDigest(now);
    if (sent) console.log('[notify] daily summaries sent', sent);
    return sent;
  } catch (err) {
    console.warn('[notify] daily summary failed', err.name);
    return 0;
  }
}

module.exports = { ...jobTimer(() => run(), 15 * 60 * 1000), run };
