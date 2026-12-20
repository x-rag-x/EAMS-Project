'use strict';

/**
 * tests/_tool/exporters/html.js
 * Standalone single-file offline HTML audit snapshot (Muster botanical green & register-paper tokens).
 */

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toStandaloneHtml(runResult) {
  const ringsHtml = Object.values(runResult.rings || {})
    .filter((r) => r.files > 0)
    .map((r) => `
      <div class="card">
        <div class="row"><strong>${escHtml(r.label)}</strong><span class="badge ${escHtml(r.status)}">${escHtml(r.status.toUpperCase())}</span></div>
        <div class="meta">${r.passed} passed · ${r.failed} failed · ${r.skipped} skipped · ${(r.durationMs / 1000).toFixed(2)}s</div>
      </div>`)
    .join('');

  const failHtml = (runResult.failures || []).length === 0
    ? '<p class="ok-note">Zero failures recorded in this audit run.</p>'
    : (runResult.failures || []).map((f) => `
      <div class="fail-item">
        <div><strong>${escHtml(f.file)}</strong> — ${escHtml(f.title)}</div>
        <pre>${escHtml(f.error || '')}</pre>
        <code>${escHtml(f.reproCmd)}</code>
      </div>`).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Muster Audit Report — ${escHtml(runResult.runId)}</title>
<style>
  :root { --gD:#1b4332; --gM:#2d6a4f; --gL:#d8f3dc; --gP:#f6f5f0; --ink:#1f2933; --mut:#52606d; --bd:#d5ddd8; --red:#b91c1c; }
  body { margin:0; font-family: system-ui, -apple-system, sans-serif; background: var(--gP); color: var(--ink); padding: 28px 36px; }
  h1 { font-family: Georgia, serif; color: var(--gD); margin: 0 0 6px; }
  .sub { color: var(--mut); font-size: 13px; margin-bottom: 20px; }
  .verdict { display:inline-block; padding: 4px 12px; border-radius: 999px; font-weight: 700; font-size: 12px; letter-spacing: .04em; }
  .verdict.SHIPPABLE { background: var(--gL); color: var(--gD); }
  .verdict.BLOCKED { background: #fee2e2; color: var(--red); }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 14px; margin: 18px 0 26px; }
  .card { background: #fff; border: 1px solid var(--bd); border-radius: 10px; padding: 14px 16px; }
  .row { display:flex; justify-content: space-between; align-items: center; gap: 10px; }
  .meta { color: var(--mut); font-size: 12.5px; margin-top: 8px; }
  .badge { font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 6px; }
  .badge.pass { background: var(--gL); color: var(--gD); }
  .badge.fail { background: #fee2e2; color: var(--red); }
  .fail-item { background: #fff; border-left: 4px solid var(--red); border-radius: 8px; padding: 12px 14px; margin-bottom: 10px; }
  pre { background: #f8faf9; padding: 8px; border-radius: 6px; overflow-x: auto; font-size: 12px; }
  .ok-note { color: var(--gM); font-weight: 600; }
</style>
</head>
<body>
  <h1>Muster Testing &amp; Audit Snapshot</h1>
  <div class="sub">
    <span class="verdict ${escHtml(runResult.verdict)}">${escHtml(runResult.verdict)}</span>
    &nbsp; Run: <strong>${escHtml(runResult.runId)}</strong> · ${escHtml(runResult.timestamp)} · Node ${escHtml(runResult.nodeVersion)} · ${(runResult.durationMs / 1000).toFixed(2)}s
    · Passed: ${runResult.totals.passed} · Failed: ${runResult.totals.failed} · Skipped: ${runResult.totals.skipped}
  </div>
  <div class="grid">${ringsHtml}</div>
  <h2>Failures</h2>
  ${failHtml}
</body>
</html>`;
}

module.exports = { toStandaloneHtml };
