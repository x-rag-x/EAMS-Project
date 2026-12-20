#!/usr/bin/env node
'use strict';

/**
 * scripts/apply-test-overhaul-cleanup.js
 * Optional safe cleanup helper to run on local workspace after extracting the drop-in zip:
 * 1. Removes stale 21.15 MB tests/autogen/output/ directory (Decision #4)
 * 2. Moves legacy root test files/folders into tests/_legacy/ (Strangler-Fig Decision #1)
 *
 * Usage:
 *   node scripts/apply-test-overhaul-cleanup.js --dry-run
 *   node scripts/apply-test-overhaul-cleanup.js --apply
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TESTS_DIR = path.join(ROOT, 'tests');
const LEGACY_DIR = path.join(TESTS_DIR, '_legacy');

const KEEP_IN_TESTS = new Set([
  '_tool',
  '_infra',
  '_fixtures',
  '_artifacts',
  '_legacy',
  '00-static',
  '01-unit',
  '02-db',
  '03-contracts',
  '04-middleware',
  '05-domains',
  '06-realtime-and-jobs',
  '07-security-and-chaos',
  '08-browser-e2e',
  '09-perf-and-soak',
  '.gitignore',
]);

const apply = process.argv.includes('--apply');

console.log(`[cleanup] Mode: ${apply ? 'APPLY' : 'DRY-RUN (pass --apply to execute)'}`);

// 1. Delete stale tests/autogen/output/
const autogenOut = path.join(TESTS_DIR, 'autogen', 'output');
if (fs.existsSync(autogenOut)) {
  console.log(`  [DELETE] tests/autogen/output/ (21.15 MB stale dump)`);
  if (apply) fs.rmSync(autogenOut, { recursive: true, force: true });
}

// 2. Quarantine legacy items to tests/_legacy/
if (apply) fs.mkdirSync(LEGACY_DIR, { recursive: true });
let moved = 0;
for (const entry of fs.readdirSync(TESTS_DIR)) {
  if (KEEP_IN_TESTS.has(entry)) continue;
  const src = path.join(TESTS_DIR, entry);
  const dst = path.join(LEGACY_DIR, entry);
  console.log(`  [QUARANTINE] tests/${entry} -> tests/_legacy/${entry}`);
  if (apply) {
    if (fs.existsSync(dst)) fs.rmSync(dst, { recursive: true, force: true });
    fs.renameSync(src, dst);
  }
  moved++;
}

console.log(`[cleanup] Done. ${moved} legacy entries ${apply ? 'moved to tests/_legacy/' : 'would be moved to tests/_legacy/'}.`);
