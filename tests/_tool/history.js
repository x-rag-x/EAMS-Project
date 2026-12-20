'use strict';

/**
 * tests/_tool/history.js
 * Artifact run store, JSONL history index, and FIFO 20-run / 50 MB retention manager.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ARTIFACTS_DIR, RUNS_DIR, HISTORY_FILE, BASELINE_FILE, RETENTION } = require('./config');

function ensureArtifactsDirs() {
  fs.mkdirSync(RUNS_DIR, { recursive: true });
}

function generateRunId() {
  const ts = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
  const rand = crypto.randomBytes(2).toString('hex');
  return `run_${ts}_${rand}`;
}

function getDirSizeBytes(dir) {
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) total += getDirSizeBytes(full);
    else {
      try { total += fs.statSync(full).size; } catch (_) {}
    }
  }
  return total;
}

function saveRunArtifacts(runResult) {
  ensureArtifactsDirs();
  const runDir = path.join(RUNS_DIR, runResult.runId);
  fs.mkdirSync(runDir, { recursive: true });

  fs.writeFileSync(path.join(runDir, 'summary.json'), JSON.stringify(runResult, null, 2));
  fs.writeFileSync(path.join(runDir, 'failures.json'), JSON.stringify(runResult.failures || [], null, 2));
  if (runResult.routes) {
    fs.writeFileSync(path.join(runDir, 'routes.json'), JSON.stringify(runResult.routes, null, 2));
  }
  if (runResult.coverage) {
    fs.writeFileSync(path.join(runDir, 'coverage.json'), JSON.stringify(runResult.coverage, null, 2));
  }
  if (runResult.perf) {
    fs.writeFileSync(path.join(runDir, 'perf.json'), JSON.stringify(runResult.perf, null, 2));
  }

  const indexEntry = {
    runId: runResult.runId,
    timestamp: runResult.timestamp,
    command: runResult.command,
    verdict: runResult.verdict,
    durationMs: runResult.durationMs,
    totals: runResult.totals,
    rings: Object.keys(runResult.rings || {}),
  };
  fs.appendFileSync(HISTORY_FILE, JSON.stringify(indexEntry) + '\n');

  enforceRetention({ dryRun: false });
  return runDir;
}

function readHistory() {
  if (!fs.existsSync(HISTORY_FILE)) return [];
  const lines = fs.readFileSync(HISTORY_FILE, 'utf8').split('\n').filter(Boolean);
  const items = [];
  for (const line of lines) {
    try { items.push(JSON.parse(line)); } catch (_) {}
  }
  return items;
}

function loadRun(runId) {
  ensureArtifactsDirs();
  let targetId = runId;
  if (!targetId || targetId === 'latest') {
    const hist = readHistory();
    if (hist.length === 0) return null;
    targetId = hist[hist.length - 1].runId;
  }
  const summaryPath = path.join(RUNS_DIR, targetId, 'summary.json');
  if (!fs.existsSync(summaryPath)) return null;
  return JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
}

function saveBaseline(runResult) {
  ensureArtifactsDirs();
  fs.writeFileSync(BASELINE_FILE, JSON.stringify(runResult, null, 2));
}

function loadBaseline() {
  if (!fs.existsSync(BASELINE_FILE)) return null;
  try { return JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8')); } catch { return null; }
}

function enforceRetention({ dryRun = false, all = false } = {}) {
  ensureArtifactsDirs();
  const runDirs = fs.readdirSync(RUNS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const full = path.join(RUNS_DIR, d.name);
      const stat = fs.statSync(full);
      return { name: d.name, full, mtimeMs: stat.mtimeMs, size: getDirSizeBytes(full) };
    })
    .sort((a, b) => a.mtimeMs - b.mtimeMs); // oldest first

  const removed = [];
  if (all) {
    for (const r of runDirs) {
      removed.push(r);
      if (!dryRun) fs.rmSync(r.full, { recursive: true, force: true });
    }
    if (!dryRun && fs.existsSync(HISTORY_FILE)) fs.writeFileSync(HISTORY_FILE, '');
    return { removed: removed.map((r) => r.name), freedBytes: removed.reduce((s, r) => s + r.size, 0) };
  }

  let totalBytes = runDirs.reduce((s, r) => s + r.size, 0);
  const remaining = [...runDirs];
  while (
    remaining.length > RETENTION.maxRuns ||
    (totalBytes > RETENTION.maxBytes && remaining.length > 1)
  ) {
    const oldest = remaining.shift();
    totalBytes -= oldest.size;
    removed.push(oldest);
    if (!dryRun) fs.rmSync(oldest.full, { recursive: true, force: true });
  }

  return {
    removed: removed.map((r) => r.name),
    freedBytes: removed.reduce((s, r) => s + r.size, 0),
    remainingRuns: remaining.length,
    totalBytes,
  };
}

module.exports = {
  ensureArtifactsDirs,
  generateRunId,
  getDirSizeBytes,
  saveRunArtifacts,
  readHistory,
  loadRun,
  saveBaseline,
  loadBaseline,
  enforceRetention,
};
