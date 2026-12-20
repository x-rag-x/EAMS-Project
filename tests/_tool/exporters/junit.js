'use strict';

/**
 * tests/_tool/exporters/junit.js
 * Standard JUnit XML exporter for CI pipelines.
 */

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toJUnitXml(runResult) {
  const cases = runResult.cases || [];
  const totalTime = ((runResult.durationMs || 0) / 1000).toFixed(3);
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="muster-test" tests="${runResult.totals.total}" failures="${runResult.totals.failed}" skipped="${runResult.totals.skipped}" time="${totalTime}">`,
    `  <testsuite name="${esc(runResult.runId)}" tests="${cases.length}" failures="${runResult.totals.failed}" skipped="${runResult.totals.skipped}" time="${totalTime}">`,
  ];
  for (const c of cases) {
    const t = ((c.durationMs || 0) / 1000).toFixed(3);
    lines.push(`    <testcase classname="${esc(c.file)}" name="${esc(c.title)}" time="${t}">`);
    if (c.status === 'fail') {
      lines.push(`      <failure message="${esc(c.error || 'Assertion failed')}"/>`);
    } else if (c.status === 'skip') {
      lines.push('      <skipped/>');
    }
    lines.push('    </testcase>');
  }
  lines.push('  </testsuite>');
  lines.push('</testsuites>');
  return lines.join('\n') + '\n';
}

module.exports = { toJUnitXml };
