'use strict';

/**
 * tests/_tool/orchestrator.js
 * Ring DAG scheduler + parallel worker pool + isolated DB worker IDs + live event emitter.
 */

const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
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

function runPlaywrightSuite(testMetas, { signal = null, shard = null, onLog = null } = {}) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const pwCli = require.resolve('@playwright/test/cli');
    const configPath = path.join(ROOT_DIR, 'tests/08-browser-e2e/playwright.config.js');
    const reporterPath = path.join(__dirname, 'pwLiveReporter.js');
    const jsonOutPath = path.join(os.tmpdir(), `muster-pw-${process.pid}-${crypto.randomBytes(4).toString('hex')}.json`);
    const args = [pwCli, 'test', '--config', configPath, `--reporter=${reporterPath}`];
    if (shard) {
      const shardSlug = String(shard).replace(/[^0-9a-z]+/gi, '-').replace(/^-|-$/g, '');
      args.push(`--shard=${shard}`, `--output=${path.join(ROOT_DIR, 'tests/_artifacts', `e2e-results-shard-${shardSlug}`)}`);
    }

    const env = {
      ...process.env,
      NODE_ENV: 'test',
      TZ: 'Asia/Kolkata',
      MUSTER_PW_JSON_OUT: jsonOutPath,
    };
    // Let Playwright use its own bundled Chromium unless PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH is explicitly set

    const child = spawn(process.execPath, args, {
      cwd: ROOT_DIR,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let outBuf = '';
    const onAbort = () => { try { child.kill('SIGTERM'); } catch (_) {} };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (d) => {
      const chunk = d.toString('utf8');
      stdout += chunk;
      if (onLog) {
        outBuf += chunk;
        const lines = outBuf.split(/\r?\n/);
        outBuf = lines.pop();
        for (const line of lines) {
          if (line.trim()) onLog(line);
        }
      }
    });
    child.stderr.on('data', (d) => {
      const chunk = d.toString('utf8');
      stderr += chunk;
      if (onLog && chunk.trim()) onLog(chunk.trimEnd());
    });

    child.on('close', (code) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      if (onLog && outBuf.trim()) onLog(outBuf);
      const durationMs = Date.now() - startedAt;
      let cases = [];
      try {
        if (fs.existsSync(jsonOutPath)) {
          const parsed = JSON.parse(fs.readFileSync(jsonOutPath, 'utf8'));
          if (Array.isArray(parsed.cases)) cases = parsed.cases;
        }
      } catch (_) {
      } finally {
        try { if (fs.existsSync(jsonOutPath)) fs.unlinkSync(jsonOutPath); } catch (_) {}
      }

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
    const shard = options.shard || null;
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
      const pwResults = await runPlaywrightSuite(pwTests, {
        signal,
        shard,
        onLog: (line) => this.emit('test:log', line),
      });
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
