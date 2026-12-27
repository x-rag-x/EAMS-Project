#!/usr/bin/env node
'use strict';

/**
 * tests/_tool/cli.js
 * Unified Muster Testing & Audit Tool (muster-test) CLI.
 * Exit codes: 0 = pass, 1 = test failure, 2 = gate blocked, 3 = infra error.
 */

const fs = require('fs');
const path = require('path');
const { ROOT_DIR, RUNS_DIR } = require('./config');
const { discoverTests, discoverCodebaseInventory } = require('./discovery');
const { getGitChangedFiles, computeImpactedTests } = require('./impact');
const { runDoctor } = require('./doctor');
const { TestOrchestrator } = require('./orchestrator');
const { saveRunArtifacts, loadRun, saveBaseline, enforceRetention } = require('./history');
const { diffRuns, analyzeFlakes } = require('./diff');
const { formatSummary } = require('./exporters/terminal');
const { toStandaloneHtml } = require('./exporters/html');
const { toJUnitXml } = require('./exporters/junit');
const { toSarif } = require('./exporters/sarif');
const { toMarkdown } = require('./exporters/markdown');
const { toAgentJson } = require('./exporters/agent-json');
const { startUiServer } = require('./ui-server/server');

function parseArgs(argv) {
  const command = argv[0] || 'run';
  const flags = {};
  const positionals = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positionals.push(a);
    }
  }
  return { command, flags, positionals };
}

function parseRings(ringFlag) {
  if (!ringFlag) return null;
  return String(ringFlag)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (/^\d+$/.test(s) ? Number(s) : s));
}

async function cmdRun(flags, positionals, { commandName = 'run', defaultRings = null } = {}) {
  const rings = parseRings(flags.ring) || defaultRings;
  let tests = discoverTests({
    rings,
    domain: flags.domain || null,
    files: positionals.length > 0 ? positionals : null,
  });

  if (flags.failed) {
    const latest = loadRun('latest');
    const failedFiles = new Set((latest?.failures || []).map((f) => f.file));
    tests = tests.filter((t) => failedFiles.has(t.relPath));
  }

  if (tests.length === 0) {
    console.log('[muster-test] No matching test files found.');
    return 0;
  }

  let done = 0;
  const nonPw = tests.filter((t) => t.runner !== 'playwright').length;
  const total = nonPw + (tests.length > nonPw ? 1 : 0);
  const orch = new TestOrchestrator();
  orch.on('test:log', (line) => console.log(line));
  orch.on('test:end', ({ workerId, result }) => {
    done += 1;
    const mark = result.ok ? '\x1b[32mPASS\x1b[0m' : '\x1b[31mFAIL\x1b[0m';
    console.log(`  [${done}/${total}] W${workerId} ${mark} R${result.ring} ${result.relPath} (${(result.durationMs / 1000).toFixed(2)}s)`);
  });

  const result = await orch.execute(tests, {
    command: commandName,
    workers: flags.workers ? Number(flags.workers) : undefined,
    bail: Boolean(flags.bail),
    coverage: Boolean(flags.coverage),
    seed: flags.seed ? Number(flags.seed) : null,
    shard: flags.shard || null,
  });

  const runDir = saveRunArtifacts(result);
  if (flags['save-baseline']) saveBaseline(result);

  // Also emit junit, sarif, html, markdown, agent-json on audit runs
  if (commandName === 'audit') {
    fs.writeFileSync(path.join(runDir, 'junit.xml'), toJUnitXml(result));
    fs.writeFileSync(path.join(runDir, 'security.sarif'), toSarif(result));
    fs.writeFileSync(path.join(runDir, 'report.html'), toStandaloneHtml(result));
    fs.writeFileSync(path.join(runDir, 'report.md'), toMarkdown(result));
    fs.writeFileSync(path.join(runDir, 'agent.json'), toAgentJson(result));
  }

  console.log(formatSummary(result));
  return result.totals.failed > 0 ? 1 : 0;
}

async function main() {
  const { command, flags, positionals } = parseArgs(process.argv.slice(2));

  if (command === 'doctor') {
    const report = await runDoctor();
    console.log('\nMuster Test Doctor:');
    for (const c of report.checks) {
      const tag = c.ok ? '\x1b[32m[OK]\x1b[0m' : (c.severity === 'error' ? '\x1b[31m[ERR]\x1b[0m' : '\x1b[33m[WARN]\x1b[0m');
      console.log(`  ${tag} ${c.name.padEnd(24)} ${c.detail}`);
    }
    console.log('');
    process.exit(report.ok ? 0 : 3);
  }

  if (command === 'discover') {
    const inv = discoverCodebaseInventory({ includeRoutes: true });
    if (flags.json) {
      console.log(JSON.stringify(inv, null, 2));
    } else {
      console.log('\nMuster Codebase & Test Discovery:');
      for (const [k, v] of Object.entries(inv.counts)) {
        console.log(`  ${k.padEnd(18)} ${v}`);
      }
      if (inv.drift.length > 0) {
        console.log('\nDrift Alerts:');
        for (const d of inv.drift) console.log(`  - [${d.kind}] ${d.message}`);
      }
      console.log('');
    }
    process.exit(flags.strict && inv.drift.length > 0 ? 2 : 0);
  }

  if (command === 'changed') {
    const changed = getGitChangedFiles(flags.since || 'HEAD');
    const { impacted, reason } = computeImpactedTests(changed, { includeContracts: Boolean(flags['include-contracts']) });
    console.log(`[muster-test] Changed files: ${changed.length} (${reason}) -> running ${impacted.length} impacted test files.`);
    const code = await cmdRun(flags, impacted.map((t) => t.relPath), { commandName: 'changed' });
    process.exit(code);
  }

  if (command === 'watch') {
    console.log('[muster-test] Watch mode active (Ctrl+C to stop). Monitoring routes/, services/, utils/, validation/, middleware/, tests/...');
    const dirs = ['routes', 'services', 'utils', 'validation', 'middleware', 'models'];
    let timer = null;
    for (const d of dirs) {
      const full = path.join(ROOT_DIR, d);
      if (!fs.existsSync(full)) continue;
      fs.watch(full, { recursive: false }, (_, filename) => {
        if (!filename || !filename.endsWith('.js')) return;
        clearTimeout(timer);
        timer = setTimeout(async () => {
          const rel = `${d}/${filename}`;
          const { impacted } = computeImpactedTests([rel]);
          console.log(`\n[watch] ${rel} changed -> running ${impacted.length} test files...`);
          await cmdRun({ ring: '0,1,4' }, impacted.map((t) => t.relPath), { commandName: 'watch' });
        }, 300);
      });
    }
    return;
  }

  if (command === 'audit') {
    const rings = flags['skip-e2e'] ? [0, 1, 2, 3, 4, 5, 6, 7, 9] : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    const code = await cmdRun(flags, positionals, { commandName: 'audit', defaultRings: rings });
    process.exit(code);
  }

  if (command === 'diff') {
    const runA = loadRun(positionals[0]);
    const runB = loadRun(positionals[1] || 'latest');
    if (!runA || !runB) {
      console.error('[muster-test] Provide two valid run IDs (or <runA> latest).');
      process.exit(3);
    }
    const d = diffRuns(runA, runB);
    console.log(JSON.stringify(d, null, 2));
    process.exit(flags['fail-on-regression'] && d.hasRegression ? 2 : 0);
  }

  if (command === 'flake') {
    const runsCount = Math.max(2, Number(flags.runs) || 3);
    const tests = discoverTests({ rings: parseRings(flags.ring), files: positionals.length > 0 ? positionals : null });
    const orch = new TestOrchestrator();
    const results = [];
    for (let i = 0; i < runsCount; i++) {
      const shuffled = [...tests].sort(() => Math.random() - 0.5);
      console.log(`[muster-test] Flake pass ${i + 1}/${runsCount}...`);
      results.push(await orch.execute(shuffled, { command: 'flake', seed: i + 1 }));
    }
    const report = analyzeFlakes(results);
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.flaky.length > 0 ? 1 : 0);
  }

  if (command === 'export') {
    const run = loadRun(flags.run || 'latest');
    if (!run) {
      console.error('[muster-test] No recorded run found to export.');
      process.exit(3);
    }
    const fmt = String(flags.format || 'html').toLowerCase();
    const outDir = path.join(RUNS_DIR, run.runId);
    fs.mkdirSync(outDir, { recursive: true });
    const formats = {
      html:       { ext: 'report.html',    content: toStandaloneHtml(run) },
      junit:      { ext: 'junit.xml',      content: toJUnitXml(run) },
      sarif:      { ext: 'security.sarif', content: toSarif(run) },
      md:         { ext: 'report.md',      content: toMarkdown(run) },
      'agent-json': { ext: 'agent.json',   content: toAgentJson(run) },
      json:       { ext: 'summary.json',   content: JSON.stringify(run, null, 2) },
    };
    const spec = formats[fmt];
    if (!spec) {
      console.error(`[muster-test] Unsupported export format: ${fmt}`);
      process.exit(3);
    }
    const outPath = path.join(outDir, spec.ext);
    fs.writeFileSync(outPath, spec.content);
    console.log(`[muster-test] Exported ${fmt} -> ${path.relative(ROOT_DIR, outPath)}`);
    process.exit(0);
  }

  if (command === 'clean') {
    const res = enforceRetention({ dryRun: Boolean(flags['dry-run']), all: Boolean(flags.all) });
    console.log(`[muster-test] Clean complete: removed ${res.removed.length} run(s), freed ${(res.freedBytes / (1024 * 1024)).toFixed(2)} MB.`);
    process.exit(0);
  }

  if (command === 'ui') {
    const srv = await startUiServer({ port: Number(flags.port) || 0 });
    console.log(`\nMuster Testing Control Dashboard ready:\n  ${srv.url}\n(Localhost-only · CSPRNG token protected · Ctrl+C to stop)\n`);
    return;
  }

  // Default: run
  const code = await cmdRun(flags, positionals, { commandName: 'run' });
  process.exit(code);
}

main().catch((err) => {
  console.error('[muster-test] Fatal infrastructure error:', err);
  process.exit(3);
});
