'use strict';

const mongoose = require('mongoose');

/**
 * startJob and stopJob for a task that repeats. A second start does nothing, and the timer never keeps the process alive.
 * needsDb: skip the run while the database is not connected. runAtStart: also run once right away.
 * The task is told which run it is: 'Initial Run' or 'Periodic'.
 */
module.exports = function jobTimer(task, everyMs, { needsDb = false, runAtStart = false } = {}) {
  let timer = null;
  const run = phase => { if (!needsDb || (mongoose.connection && mongoose.connection.readyState === 1)) task(phase); };
  return {
    startJob(intervalMs = everyMs) {
      if (timer) return;
      if (runAtStart) run('Initial Run');
      timer = setInterval(() => run('Periodic'), intervalMs);
      if (timer.unref) timer.unref();
    },
    stopJob() {
      if (timer) clearInterval(timer);
      timer = null;
    }
  };
};
