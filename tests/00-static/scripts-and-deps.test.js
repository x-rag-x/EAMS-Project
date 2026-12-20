'use strict';

require('../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');

describe('Ring 0 · Scripts, Dependencies & Static Checks', () => {
  it('package.json maintains required test & security dependency invariants (Decision #3)', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.equal(pkg.dependencies.bcryptjs, undefined, 'bcryptjs must remain removed');
    assert.equal(pkg.dependencies.mongodb, undefined, 'raw mongodb driver must remain removed');
    assert.ok(pkg.dependencies['@node-rs/bcrypt'], '@node-rs/bcrypt must be present');
    assert.ok(pkg.dependencies.mongoose, 'mongoose must be present');
    assert.ok(pkg.devDependencies['@playwright/test'], '@playwright/test must be present per Locked Decision #3');
    assert.ok(pkg.devDependencies['mongodb-memory-server'], 'mongodb-memory-server must be present per Locked Decision #2');
  });

  it('all npm scripts pointing to local files resolve to existing files', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    for (const [name, cmd] of Object.entries(pkg.scripts)) {
      const m = cmd.match(/^node\s+(?:--\S+\s+)*([^\s-][^\s]*)/);
      if (m) {
        const target = path.join(ROOT, m[1]);
        assert.ok(fs.existsSync(target), `npm script "${name}" points to missing file: ${m[1]}`);
      }
    }
  });

  for (const scriptRel of [
    'scripts/check-sidebar.js',
    'scripts/check-routes.js',
    'scripts/check-storage-patterns.js',
  ]) {
    it(`repo static gate passes: ${scriptRel}`, () => {
      const abs = path.join(ROOT, scriptRel);
      assert.ok(fs.existsSync(abs), `Missing gate script ${scriptRel}`);
      execFileSync(process.execPath, [abs], {
        cwd: ROOT,
        env: { ...process.env, NODE_ENV: 'test' },
        stdio: 'pipe',
        timeout: 30000,
      });
    });
  }

  it('scripts/check-xss-patterns.js reports zero new violations beyond baseline', () => {
    const abs = path.join(ROOT, 'scripts/check-xss-patterns.js');
    const res = spawnSync(process.execPath, [abs], {
      cwd: ROOT,
      env: { ...process.env, NODE_ENV: 'test' },
      encoding: 'utf8',
      timeout: 30000,
    });
    const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
    const violationLines = combined
      .split(/\r?\n/)
      .filter((l) => l.includes('[XSS Violation]'))
      .filter((l) => !l.includes('timetableExport.shared.js:1486') && !l.includes('timetableExport.shared.js:1965'));
    assert.equal(violationLines.length, 0, `New XSS violations found:\n${violationLines.join('\n')}`);
  });
});
