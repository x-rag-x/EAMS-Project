'use strict';

/**
 * tests/_tool/exporters/terminal.js
 * Clean ANSI terminal reporter for muster-test.
 */

const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
};

function formatSummary(runResult) {
  const lines = [];
  const verdictColor = runResult.verdict === 'SHIPPABLE' ? C.green : C.red;
  lines.push('');
  lines.push(`${C.bold}Muster Testing & Audit Tool (muster-test v2)${C.reset}  ${C.dim}${runResult.runId}${C.reset}`);
  lines.push(`Verdict: ${verdictColor}${C.bold}${runResult.verdict}${C.reset}  |  Duration: ${(runResult.durationMs / 1000).toFixed(2)}s  |  Passed: ${C.green}${runResult.totals.passed}${C.reset}  Failed: ${C.red}${runResult.totals.failed}${C.reset}  Skipped: ${C.yellow}${runResult.totals.skipped}${C.reset}`);
  lines.push('');

  for (const r of Object.values(runResult.rings || {})) {
    if (r.files === 0) continue;
    const badge = r.status === 'pass' ? `${C.green}PASS${C.reset}` : (r.status === 'fail' ? `${C.red}FAIL${C.reset}` : `${C.yellow}${r.status.toUpperCase()}${C.reset}`);
    lines.push(`  [${badge}] ${r.label.padEnd(42)} ${String(r.passed).padStart(3)} pass · ${String(r.failed).padStart(2)} fail · ${(r.durationMs / 1000).toFixed(2)}s`);
  }

  if ((runResult.failures || []).length > 0) {
    lines.push('');
    lines.push(`${C.red}${C.bold}Failures (${runResult.failures.length}):${C.reset}`);
    for (const f of runResult.failures.slice(0, 20)) {
      lines.push(`  ${C.red}x${C.reset} [${f.file}] ${f.title}`);
      if (f.error) lines.push(`    ${C.dim}${f.error.split('\n')[0].slice(0, 140)}${C.reset}`);
      lines.push(`    ${C.cyan}Repro:${C.reset} ${f.reproCmd}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

module.exports = { formatSummary };
