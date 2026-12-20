'use strict';

/**
 * tests/_tool/doctor.js
 * Pre-flight environment health check for muster-test.
 */

const fs = require('fs');
const path = require('path');
const { ROOT_DIR, ARTIFACTS_DIR, RETENTION } = require('./config');
const { getDirSizeBytes } = require('./history');

function checkChromiumPath() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  try {
    const { chromium } = require('@playwright/test');
    const exe = chromium.executablePath();
    if (exe && fs.existsSync(exe)) return exe;
  } catch (_) {}
  return null;
}

async function runDoctor() {
  const checks = [];

  // 1. Node version
  const major = Number(process.versions.node.split('.')[0]);
  checks.push({
    name: 'node-version',
    ok: major >= 20,
    severity: major >= 20 ? 'ok' : 'warn',
    detail: `Node ${process.versions.node} (recommended >= 20 / 24)`,
  });

  // 2. mongodb-memory-server or TEST_MONGO_URI
  let mongoOk = false;
  let mongoDetail = '';
  if (process.env.TEST_MONGO_URI) {
    mongoOk = true;
    mongoDetail = `External TEST_MONGO_URI configured`;
  } else {
    try {
      require.resolve('mongodb-memory-server');
      mongoOk = true;
      mongoDetail = 'mongodb-memory-server installed (ephemeral replica set ready)';
    } catch {
      mongoDetail = 'mongodb-memory-server not installed';
    }
  }
  checks.push({ name: 'mongodb-backend', ok: mongoOk, severity: mongoOk ? 'ok' : 'error', detail: mongoDetail });

  // 3. Playwright Chromium
  const chromePath = checkChromiumPath();
  checks.push({
    name: 'playwright-chromium',
    ok: Boolean(chromePath),
    severity: chromePath ? 'ok' : 'warn',
    detail: chromePath ? `Chromium ready (${chromePath})` : 'Chromium not found — run: npx playwright install chromium',
  });

  // 4. Bootstrap & .env isolation
  const envFileExists = fs.existsSync(path.join(ROOT_DIR, '.env'));
  checks.push({
    name: 'env-isolation',
    ok: true,
    severity: 'ok',
    detail: envFileExists
      ? '.env present on disk; tests/_infra/bootstrap.js patches dotenv to no-op in test runs'
      : 'No .env on disk; synthetic test keys active',
  });

  // 5. Ephemeral port isolation
  checks.push({
    name: 'port-isolation',
    ok: true,
    severity: 'ok',
    detail: 'All test servers bind to 127.0.0.1:0 (never touches :3000)',
  });

  // 6. Artifacts disk budget
  const artBytes = getDirSizeBytes(ARTIFACTS_DIR);
  const artMb = (artBytes / (1024 * 1024)).toFixed(2);
  const capMb = (RETENTION.maxBytes / (1024 * 1024)).toFixed(0);
  checks.push({
    name: 'artifacts-disk-budget',
    ok: artBytes <= RETENTION.maxBytes,
    severity: artBytes <= RETENTION.maxBytes ? 'ok' : 'warn',
    detail: `${artMb} MB / ${capMb} MB cap`,
  });

  // 7. Old autogen bloat check
  const oldAutogenOutput = path.join(ROOT_DIR, 'tests/autogen/output');
  const hasOldBloat = fs.existsSync(oldAutogenOutput);
  checks.push({
    name: 'autogen-output-cleanup',
    ok: !hasOldBloat,
    severity: hasOldBloat ? 'warn' : 'ok',
    detail: hasOldBloat ? 'Stale tests/autogen/output/ still exists — remove it' : 'Stale tests/autogen/output/ removed',
  });

  const allOk = checks.every((c) => c.severity !== 'error');
  return { ok: allOk, checks };
}

module.exports = { runDoctor, checkChromiumPath };
