'use strict';

/**
 * tests/_tool/exporters/agent-json.js
 * Compact AI-agent digest JSON for fast failure triage and single-command repro.
 */

function toAgentJson(runResult) {
  return JSON.stringify({
    runId: runResult.runId,
    verdict: runResult.verdict,
    durationMs: runResult.durationMs,
    totals: runResult.totals,
    failures: (runResult.failures || []).map((f) => ({
      testId: f.testId,
      ring: f.ring,
      file: f.file,
      title: f.title,
      category: f.category,
      error: f.error,
      seed: f.seed,
      reproCmd: f.reproCmd,
    })),
  }, null, 2);
}

module.exports = { toAgentJson };
