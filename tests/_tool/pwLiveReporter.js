'use strict';

/**
 * tests/_tool/pwLiveReporter.js
 * Streams concise per-test live progress for Ring 8 (Playwright) and writes
 * structured JSON cases to process.env.MUSTER_PW_JSON_OUT for muster-test artifacts.
 */

const fs = require('fs');
const path = require('path');

function stripAnsi(s) {
  return String(s || '').replace(/\x1b\[[0-9;]*m/g, '');
}

class MusterLiveReporter {
  constructor() {
    this.total = 0;
    this.started = 0;
    this.done = 0;
    this.cases = [];
    this.rootDir = process.cwd();
  }

  _meta(test) {
    const absFile = (test.location && test.location.file) || '';
    const relFile = absFile
      ? path.relative(this.rootDir, absFile).replace(/\\/g, '/')
      : 'tests/08-browser-e2e/portals-desktop.spec.js';
    const projObj = test.parent && typeof test.parent.project === 'function' ? test.parent.project() : null;
    const projectName = (projObj && projObj.name) || 'desktop';
    const shortProj = projectName.includes('1366x768')
      ? '1366x768'
      : (projectName.includes('1280x720') ? '1280x720' : projectName);
    return { relFile, shortFile: path.basename(relFile), projectName, shortProj };
  }

  onBegin(config, suite) {
    this.rootDir = config.rootDir ? path.resolve(config.rootDir, '../..') : process.cwd();
    this.total = suite.allTests().length;
    const shardInfo = config.shard ? ` [shard ${config.shard.current}/${config.shard.total}]` : '';
    console.log(`[R8] Running ${this.total} Playwright test(s)${shardInfo} (${config.workers} worker(s))...`);
  }

  onTestBegin(test) {
    this.started += 1;
    const { shortFile, shortProj } = this._meta(test);
    console.log(`  [${this.started}/${this.total}] RUN  R8 ${shortFile} :: ${test.title} [${shortProj}]`);
  }

  onTestEnd(test, result) {
    this.done += 1;
    const { relFile, shortFile, projectName, shortProj } = this._meta(test);
    const status = result.status === 'passed' ? 'pass' : (result.status === 'skipped' ? 'skip' : 'fail');
    const mark = status === 'pass'
      ? '\x1b[32mPASS\x1b[0m'
      : (status === 'skip' ? '\x1b[33mSKIP\x1b[0m' : '\x1b[31mFAIL\x1b[0m');
    const durSec = ((result.duration || 0) / 1000).toFixed(2);
    console.log(`  [${this.done}/${this.total}] ${mark} R8 ${shortFile} :: ${test.title} [${shortProj}] (${durSec}s)`);
    if (status === 'fail' && result.error) {
      const lines = stripAnsi(result.error.message || String(result.error))
        .split(/\r?\n/)
        .filter((l) => l.trim())
        .slice(0, 12);
      for (const l of lines) {
        console.log(`         -> ${l.slice(0, 200)}`);
      }
    }
    this.cases.push({
      testId: `${relFile}::${test.title} [${projectName}]`,
      file: relFile,
      ring: 8,
      ringName: 'e2e',
      title: `${test.title} [${projectName}]`,
      status,
      durationMs: result.duration || 0,
      error: result.error ? (result.error.message || String(result.error)) : null,
    });
  }

  onEnd() {
    const outPath = process.env.MUSTER_PW_JSON_OUT;
    if (outPath) {
      fs.writeFileSync(outPath, JSON.stringify({ cases: this.cases }), 'utf8');
    }
  }
}

module.exports = MusterLiveReporter;
