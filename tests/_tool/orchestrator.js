'use strict';

/**
 * tests/_tool/orchestrator.js
 * Ring DAG scheduler + parallel worker pool + isolated DB worker IDs + live event emitter.
 */

const { spawn } = require('child_process');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const { ROOT_DIR } = require('./config');
const { parseTapOutput, buildRunResult } = require('./collector');
const { checkChromiumPath } = require('./doctor');

function runSingleNodeTest(testMeta, { workerId, coverage = false, seed = null, signal = null } = {}) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const args = ['--test', '--test-reporter=tap'];
    if (coverage) args.push('--experimental-test-coverage');
    args.push(testMeta.file);

    const env = {
      ...process.env,
      NODE_ENV: 'test',
      MUSTER_TEST_WORKER_ID: String(workerId),
      MUSTER_TEST_ISOLATED: '1',
      TZ: 'Asia/Kolkata',
    };
    if (seed !== null && seed !== undefined) env.MUSTER_TEST_SEED = String(seed);

    const child = spawn(process.execPath, args, {
      cwd: ROOT_DIR,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch (_) {}
    }, testMeta.timeoutMs || 180000);
    if (timer.unref) timer.unref();

    const onAbort = () => {
      try { child.kill('SIGTERM'); } catch (_) {}
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      const durationMs = Date.now() - startedAt;
      const cases = parseTapOutput(stdout, testMeta);
      const ok = !timedOut && code === 0;
      if (timedOut) {
        stderr += `\n[orchestrator] Timed out after ${testMeta.timeoutMs}ms`;
      }
      resolve({
        ...testMeta,
        ok,
        exitCode: timedOut ? 124 : (code ?? 1),
        durationMs,
        stdout,
        stderr,
        cases,
      });
    });
  });
}

function runPlaywrightSuite(testMetas, { signal = null } = {}) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const pwCli = require.resolve('@playwright/test/cli');
    const configPath = path.join(ROOT_DIR, 'tests/08-browser-e2e/playwright.config.js');
    const args = [pwCli, 'test', '--config', configPath, '--reporter=json'];

    const env = {
      ...process.env,
      NODE_ENV: 'test',
      TZ: 'Asia/Kolkata',
    };
    // Let Playwright use its own bundled Chromium unless PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH is explicitly set

    const child = spawn(process.execPath, args, {
      cwd: ROOT_DIR,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    const onAbort = () => { try { child.kill('SIGTERM'); } catch (_) {} };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });

    child.on('close', (code) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      const durationMs = Date.now() - startedAt;
      const cases = [];
      try {
        const parsed = JSON.parse(stdout);
        const walkSuite = (suite) => {
          for (const spec of suite.specs || []) {
            for (const t of spec.tests || []) {
              const res = (t.results || [])[t.results.length - 1] || {};
              cases.push({
                testId: `tests/08-browser-e2e/${spec.file || 'e2e'}::${spec.title} [${t.projectName || 'desktop'}]`,
                file: `tests/08-browser-e2e/${spec.file || 'portals-desktop.spec.js'}`,
                ring: 8,
                ringName: 'e2e',
                title: `${spec.title} [${t.projectName || 'desktop'}]`,
                status: res.status === 'passed' ? 'pass' : (res.status === 'skipped' ? 'skip' : 'fail'),
                durationMs: res.duration || 0,
                error: res.error ? (res.error.message || String(res.error)) : null,
              });
            }
          }
          for (const childSuite of suite.suites || []) walkSuite(childSuite);
        };
        for (const s of parsed.suites || []) walkSuite(s);
      } catch (_) {}

      const primaryMeta = testMetas[0] || {
        relPath: 'tests/08-browser-e2e/portals-desktop.spec.js',
        ring: 8,
        ringName: 'e2e',
      };
      resolve([{
        ...primaryMeta,
        ok: code === 0,
        exitCode: code ?? 1,
        durationMs,
        stdout,
        stderr,
        cases,
      }]);
    });
  });
}

class TestOrchestrator extends EventEmitter {
  async execute(tests, options = {}) {
    const startedAt = Date.now();
    const workers = Math.max(1, Number(options.workers) || Math.min(4, Math.max(2, os.cpus().length - 1)));
    const bail = Boolean(options.bail);
    const coverage = Boolean(options.coverage);
    const seed = options.seed ?? null;
    const signal = options.signal || null;

    const nodeTests = tests.filter((t) => t.runner !== 'playwright');
    const pwTests = tests.filter((t) => t.runner === 'playwright');

    // Run non-DB tests in parallel; run DB tests with bounded concurrency (2) to keep MongoMemoryReplSet fast & crisp
    const pureTests = nodeTests.filter((t) => !t.needsDb);
    const dbTests = nodeTests.filter((t) => t.needsDb);

    const fileResults = [];
    let aborted = false;

    const runPool = async (items, poolSize) => {
      let idx = 0;
      const runWorker = async (wIdx) => {
        while (idx < items.length && !aborted && !(signal && signal.aborted)) {
          const item = items[idx++];
          this.emit('test:start', { workerId: wIdx, test: item });
          const res = await runSingleNodeTest(item, { workerId: wIdx, coverage, seed, signal });
          fileResults.push(res);
          this.emit('test:end', { workerId: wIdx, result: res });
          if (bail && !res.ok) aborted = true;
        }
      };
      const count = Math.min(poolSize, items.length);
      await Promise.all(Array.from({ length: count }, (_, i) => runWorker(i + 1)));
    };

    if (pureTests.length > 0) await runPool(pureTests, workers);
    if (dbTests.length > 0 && !aborted) await runPool(dbTests, Math.min(2, workers));
    if (pwTests.length > 0 && !aborted && !(signal && signal.aborted)) {
      this.emit('test:start', { workerId: 1, test: pwTests[0] });
      const pwResults = await runPlaywrightSuite(pwTests, { signal });
      for (const r of pwResults) {
        fileResults.push(r);
        this.emit('test:end', { workerId: 1, result: r });
      }
    }

    const endedAt = Date.now();
    return buildRunResult({
      command: options.command || 'run',
      seed,
      startedAt,
      endedAt,
      fileResults,
      routes: options.routes || null,
      coverage: options.coverageSummary || null,
      perf: options.perf || null,
      securityFindings: options.securityFindings || [],
    });
  }
}

module.exports = { TestOrchestrator };
