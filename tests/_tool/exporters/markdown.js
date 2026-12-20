'use strict';

/**
 * tests/_tool/exporters/markdown.js & agent-json.js & html.js
 * Portable Markdown summary exporter.
 */

function toMarkdown(runResult) {
  const lines = [
    `# Muster Test Audit Report — \`${runResult.runId}\``,
    '',
    `- **Verdict**: **${runResult.verdict}**`,
    `- **Timestamp**: ${runResult.timestamp}`,
    `- **Node**: ${runResult.nodeVersion}`,
    `- **Duration**: ${(runResult.durationMs / 1000).toFixed(2)}s`,
    `- **Totals**: ${runResult.totals.passed} passed · ${runResult.totals.failed} failed · ${runResult.totals.skipped} skipped`,
    '',
    '| Ring | Status | Passed | Failed | Duration |',
    '| :--- | :---: | :---: | :---: | :---: |',
  ];

  for (const r of Object.values(runResult.rings || {})) {
    if (r.files === 0) continue;
    lines.push(`| ${r.label} | ${r.status.toUpperCase()} | ${r.passed} | ${r.failed} | ${(r.durationMs / 1000).toFixed(2)}s |`);
  }

  if ((runResult.failures || []).length > 0) {
    lines.push('', '## Failures', '');
    for (const f of runResult.failures) {
      lines.push(`- **${f.file}** — ${f.title}: \`${(f.error || '').slice(0, 180)}\` (Repro: \`${f.reproCmd}\`)`);
    }
  }
  return lines.join('\n') + '\n';
}

module.exports = { toMarkdown };
