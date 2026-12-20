'use strict';

/**
 * tests/_tool/config.js
 * Central configuration for Muster Testing & Audit Tool (muster-test).
 */

const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '../..');
const TESTS_DIR = path.join(ROOT_DIR, 'tests');
const ARTIFACTS_DIR = path.join(TESTS_DIR, '_artifacts');
const RUNS_DIR = path.join(ARTIFACTS_DIR, 'runs');
const HISTORY_FILE = path.join(ARTIFACTS_DIR, 'history.jsonl');
const BASELINE_FILE = path.join(ARTIFACTS_DIR, 'baseline.json');

const RINGS = [
  { id: 0, name: 'static',     label: 'Ring 0 · Static, AST & Hygiene',      dir: '00-static',             needsDb: false, runner: 'node',       timeoutMs: 90000  },
  { id: 1, name: 'unit',       label: 'Ring 1 · Pure Unit & Rulebook',       dir: '01-unit',               needsDb: false, runner: 'node',       timeoutMs: 90000  },
  { id: 2, name: 'db',         label: 'Ring 2 · Real MongoDB Replica Set',   dir: '02-db',                 needsDb: true,  runner: 'node',       timeoutMs: 180000 },
  { id: 3, name: 'contracts',  label: 'Ring 3 · 1,000-Route Contract/RBAC',  dir: '03-contracts',          needsDb: true,  runner: 'node',       timeoutMs: 180000 },
  { id: 4, name: 'middleware', label: 'Ring 4 · Middleware & Spies',         dir: '04-middleware',         needsDb: false, runner: 'node',       timeoutMs: 90000  },
  { id: 5, name: 'domains',    label: 'Ring 5 · 13 Domain Workflows',        dir: '05-domains',            needsDb: true,  runner: 'node',       timeoutMs: 240000 },
  { id: 6, name: 'realtime',   label: 'Ring 6 · 4 WebSockets & 20 Jobs',     dir: '06-realtime-and-jobs',  needsDb: true,  runner: 'node',       timeoutMs: 180000 },
  { id: 7, name: 'security',   label: 'Ring 7 · OWASP API Top 10 & Chaos',   dir: '07-security-and-chaos', needsDb: true,  runner: 'node',       timeoutMs: 180000 },
  { id: 8, name: 'e2e',        label: 'Ring 8 · Playwright Desktop E2E',     dir: '08-browser-e2e',        needsDb: true,  runner: 'playwright', timeoutMs: 300000 },
  { id: 9, name: 'perf',       label: 'Ring 9 · Perf, AutoGen & Soak',       dir: '09-perf-and-soak',      needsDb: true,  runner: 'node',       timeoutMs: 240000 },
];

const DESKTOP_VIEWPORTS = [
  { name: 'desktop-primary',  width: 1366, height: 768 },
  { name: 'desktop-standard', width: 1280, height: 720 },
];

const COVERAGE_TARGETS = {
  validation: { lines: 95, branches: 90 },
  middleware: { lines: 95, branches: 90 },
  utils:      { lines: 90, branches: 85 },
  jobs:       { lines: 90, branches: 85 },
  services:   { lines: 85, branches: 75 },
  routes:     { lines: 85, branches: 75 },
  overall:    { lines: 85, branches: 78 },
};

const PERF_BUDGETS = {
  apiHealthP95Ms: 150,
  apiProtectedP95Ms: 350,
  autoGenSmallMs: 4000,
  maxHeapGrowthMb: 120,
  maxListenerDelta: 25,
};

const RETENTION = {
  maxRuns: 20,
  maxBytes: 50 * 1024 * 1024, // 50 MB hard cap
};

const UI_ALLOWLISTED_ACTIONS = {
  fast:      { args: ['run', '--ring', '0,1,4'] },
  static:    { args: ['run', '--ring', '0'] },
  unit:      { args: ['run', '--ring', '1'] },
  db:        { args: ['run', '--ring', '2'] },
  contracts: { args: ['run', '--ring', '3'] },
  domains:   { args: ['run', '--ring', '5'] },
  realtime:  { args: ['run', '--ring', '6'] },
  security:  { args: ['run', '--ring', '7'] },
  e2e:       { args: ['run', '--ring', '8'] },
  perf:      { args: ['run', '--ring', '9'] },
  failed:    { args: ['run', '--failed'] },
  changed:   { args: ['changed'] },
  audit:     { args: ['audit'] },
};

module.exports = {
  ROOT_DIR,
  TESTS_DIR,
  ARTIFACTS_DIR,
  RUNS_DIR,
  HISTORY_FILE,
  BASELINE_FILE,
  RINGS,
  DESKTOP_VIEWPORTS,
  COVERAGE_TARGETS,
  PERF_BUDGETS,
  RETENTION,
  UI_ALLOWLISTED_ACTIONS,
};
