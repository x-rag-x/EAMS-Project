/**
 * services/autogen/worker.js
 * Isolated node:worker_threads CPU runner for AutoGen solver.
 * Reads SharedArrayBuffer stop flag cooperatively and posts throttled progress + final options.
 */
'use strict';

const { workerData, parentPort } = require('node:worker_threads');
const solver = require('./solver');

let portStopped = false;
if (parentPort) {
  parentPort.on('message', (msg) => {
    if (msg && msg.type === 'stop') {
      portStopped = true;
    }
  });
}

(function runWorker() {
  try {
    const stopView = workerData && workerData.stopSab ? new Int32Array(workerData.stopSab) : null;
    const shouldStop = () => portStopped || (stopView ? Atomics.load(stopView, 0) !== 0 : false);

    let lastSentAt = 0;
    const result = solver.solve({
      snapshot: workerData.snapshot,
      strategy: workerData.strategy || 'overwrite',
      staffingMode: workerData.staffingMode || 'keep',
      conditions: workerData.conditions || [],
      seed: workerData.seed || 'autogen',
      maxRestarts: workerData.maxRestarts || 12,
      timeBudgetMs: workerData.timeBudgetMs || 60000,
      minDiversityPct: workerData.minDiversityPct ?? 20,
      shouldStop,
      onProgress(info) {
        if (!parentPort) return;
        const now = Date.now();
        if (now - lastSentAt < 250 && info.iteration > 1) return;
        lastSentAt = now;
        parentPort.postMessage({
          type: 'progress',
          iteration: info.iteration,
          maxAttempts: info.maxAttempts || workerData.maxRestarts || 12,
          bestIteration: info.bestIteration || info.iteration || 0,
          bestUnplacedPeriods: info.bestUnplacedPeriods ?? 0,
          phase: info.phase,
          totalPlaced: info.totalPlaced,
          totalTarget: info.totalTarget,
          hardViolations: info.hardViolations,
          prefScore: info.prefScore,
          elapsedMs: info.elapsedMs,
          message: `Attempt ${info.iteration}: ${info.hardViolations} hard rule gaps, score ${info.prefScore}`
        });
      }
    });

    if (parentPort) {
      parentPort.postMessage({ type: 'done', result });
      parentPort.close();
    }
  } catch (err) {
    if (parentPort) {
      parentPort.postMessage({
        type: 'error',
        error: err && err.message ? err.message : String(err)
      });
      parentPort.close();
    }
    process.exitCode = 1;
  }
}());
