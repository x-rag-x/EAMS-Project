'use strict';

/**
 * tests/_tool/collector.js
 * Aggregates node:test TAP output, Playwright results, and V8 coverage
 * into the canonical Muster Testing Tool run result schema.
 */

const { generateRunId } = require('./history');
const { RINGS } = require('./config');

function parseTapOutput(tapText, testMeta) {
  const cases = [];
  const lines = String(tapText || '').split(/\r?\n/);
  let current = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(/^\s*(ok|not ok)\s+(\d+)\s*-\s*(.+)$/);
    if (m) {
      const ok = m[1] === 'ok';
      const rawTitle = m[3].trim();
      const isSkip = /#\s*SKIP\b/i.test(rawTitle);
      const isTodo = /#\s*TODO\b/i.test(rawTitle);
      const title = rawTitle.replace(/\s*#\s*(SKIP|TODO).*$/i, '').trim();
      current = {
        testId: `${testMeta.relPath}::${title}`,
        file: testMeta.relPath,
        ring: testMeta.ring,
        ringName: testMeta.ringName,
        title,
        status: isSkip ? 'skip' : isTodo ? 'skip' : (ok ? 'pass' : 'fail'),
        durationMs: 0,
        error: null,
      };
      cases.push(current);
      continue;
    }
    if (current) {
      const dur = line.match(/duration_ms:\s*([\d.]+)/);
      if (dur) current.durationMs = Math.round(Number(dur[1]));
      const errMatch = line.match(/^\s*(?:error|message|actual|expected):\s*(.+)$/);
      if (errMatch && current.status === 'fail') {
        current.error = current.error ? `${current.error} | ${errMatch[1]}` : errMatch[1];
      }
    }
  }
  return cases;
}

function buildRunResult({
  runId = generateRunId(),
  command = 'run',
  seed = null,
  startedAt = Date.now(),
  endedAt = Date.now(),
  fileResults = [],
  coverage = null,
  routes = null,
  perf = null,
  securityFindings = [],
}) {
  const rings = {};
  for (const r of RINGS) {
    rings[r.id] = {
      id: r.id,
      name: r.name,
      label: r.label,
      files: 0,
      passed: 0,
      failed: 0,
      skipped: 0,
      flaky: 0,
      durationMs: 0,
      status: 'not-run',
    };
  }

  const failures = [];
  const allCases = [];
  let totalPassed = 0;
  let totalFailed = 0;
  let totalSkipped = 0;
  let totalFlaky = 0;

  for (const fr of fileResults) {
    const r = rings[fr.ring];
    if (r) {
      r.files += 1;
      r.durationMs += fr.durationMs || 0;
    }

    const cases = fr.cases && fr.cases.length > 0
      ? fr.cases
      : [{
          testId: fr.relPath,
          file: fr.relPath,
          ring: fr.ring,
          ringName: fr.ringName,
          title: fr.relPath,
          status: fr.ok ? 'pass' : 'fail',
          durationMs: fr.durationMs || 0,
          error: fr.ok ? null : (fr.stderr || fr.stdout || `Exit code ${fr.exitCode}`).slice(0, 500),
        }];

    for (const c of cases) {
      allCases.push(c);
      if (c.status === 'pass') {
        totalPassed += 1;
        if (r) r.passed += 1;
      } else if (c.status === 'skip') {
        totalSkipped += 1;
        if (r) r.skipped += 1;
      } else if (c.status === 'flaky') {
        totalFlaky += 1;
        if (r) r.flaky += 1;
      } else {
        totalFailed += 1;
        if (r) r.failed += 1;
        failures.push({
          testId: c.testId,
          ring: fr.ring,
          file: fr.relPath,
          title: c.title,
          category: fr.ringName,
          error: c.error || (fr.stderr || '').slice(0, 400),
          seed,
          reproCmd: `node tests/_tool/cli.js run ${fr.relPath}`,
        });
      }
    }

    // If file exited non-zero even though TAP lines passed (e.g. uncaught exception)
    if (!fr.ok && !cases.some((c) => c.status === 'fail')) {
      totalFailed += 1;
      if (r) r.failed += 1;
      failures.push({
        testId: `${fr.relPath}::process-exit`,
        ring: fr.ring,
        file: fr.relPath,
        title: `Process exited with code ${fr.exitCode}`,
        category: fr.ringName,
        error: (fr.stderr || fr.stdout || '').slice(0, 500),
        seed,
        reproCmd: `node tests/_tool/cli.js run ${fr.relPath}`,
      });
    }
  }

  for (const r of Object.values(rings)) {
    if (r.files === 0) r.status = 'not-run';
    else if (r.failed > 0) r.status = 'fail';
    else if (r.flaky > 0) r.status = 'flaky';
    else r.status = 'pass';
  }

  const verdict = totalFailed === 0 ? 'SHIPPABLE' : 'BLOCKED';

  return {
    schemaVersion: '2.0',
    runId,
    timestamp: new Date(startedAt).toISOString(),
    nodeVersion: process.version,
    command,
    seed,
    verdict,
    durationMs: Math.max(0, endedAt - startedAt),
    totals: {
      files: fileResults.length,
      total: totalPassed + totalFailed + totalSkipped + totalFlaky,
      passed: totalPassed,
      failed: totalFailed,
      skipped: totalSkipped,
      flaky: totalFlaky,
    },
    rings,
    files: fileResults.map((f) => ({
      relPath: f.relPath,
      ring: f.ring,
      ringName: f.ringName,
      ok: f.ok,
      exitCode: f.exitCode,
      durationMs: f.durationMs,
      caseCount: (f.cases || []).length,
    })),
    cases: allCases,
    failures,
    securityFindings,
    coverage,
    routes,
    perf,
  };
}

module.exports = {
  parseTapOutput,
  buildRunResult,
};
