'use strict';

/**
 * tests/_tool/diff.js
 * Compares two recorded runs (newly failing, newly fixed, duration delta)
 * and analyzes repeated runs for flaky tests.
 */

function diffRuns(runA, runB) {
  const mapA = new Map((runA.cases || []).map((c) => [c.testId, c]));
  const mapB = new Map((runB.cases || []).map((c) => [c.testId, c]));

  const newlyFailing = [];
  const newlyFixed = [];
  const stillFailing = [];
  const added = [];
  const removed = [];

  for (const [id, b] of mapB.entries()) {
    const a = mapA.get(id);
    if (!a) {
      added.push(id);
      if (b.status === 'fail') newlyFailing.push({ testId: id, error: b.error });
    } else if (a.status !== 'fail' && b.status === 'fail') {
      newlyFailing.push({ testId: id, error: b.error });
    } else if (a.status === 'fail' && b.status === 'pass') {
      newlyFixed.push(id);
    } else if (a.status === 'fail' && b.status === 'fail') {
      stillFailing.push(id);
    }
  }
  for (const id of mapA.keys()) {
    if (!mapB.has(id)) removed.push(id);
  }

  return {
    runA: runA.runId,
    runB: runB.runId,
    durationDeltaMs: (runB.durationMs || 0) - (runA.durationMs || 0),
    passedDelta: (runB.totals?.passed || 0) - (runA.totals?.passed || 0),
    failedDelta: (runB.totals?.failed || 0) - (runA.totals?.failed || 0),
    newlyFailing,
    newlyFixed,
    stillFailing,
    addedCount: added.length,
    removedCount: removed.length,
    hasRegression: newlyFailing.length > 0,
  };
}

function analyzeFlakes(runResults) {
  const statusByTest = new Map();
  for (const run of runResults) {
    for (const c of run.cases || []) {
      if (!statusByTest.has(c.testId)) statusByTest.set(c.testId, new Set());
      statusByTest.get(c.testId).add(c.status);
    }
  }
  const flaky = [];
  for (const [testId, statuses] of statusByTest.entries()) {
    if (statuses.has('pass') && statuses.has('fail')) {
      flaky.push({ testId, observed: [...statuses] });
    }
  }
  return { runs: runResults.length, flaky };
}

module.exports = { diffRuns, analyzeFlakes };
