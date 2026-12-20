'use strict';

require('../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { discoverTests } = require('../_tool/discovery');

const FORBIDDEN_PATTERNS = [
  { name: 'direct config/db import', re: /require\(\s*['"][^'"]*config\/db['"]\s*\)/ },
  { name: 'direct dotenv import',    re: /require\(\s*['"]dotenv['"]\s*\)/ },
  { name: 'hardcoded localhost:3000', re: /https?:\/\/(?:localhost|127\.0\.0\.1):3000\b/ },
  { name: 'require.cache monkey-patch', re: /require\.cache\s*\[/ },
  { name: 'ALLOW_TEST_USER_HEADER=true shortcut', re: /ALLOW_TEST_USER_HEADER\s*=\s*['"]true['"]/ },
];

describe('Ring 0 · Test Suite Hygiene Linter', () => {
  it('all v2 Ring 0..9 test files satisfy strict hermetic hygiene rules', () => {
    const tests = discoverTests();
    assert.ok(tests.length >= 5, 'Expected v2 test files to be discovered');

    const violations = [];
    for (const t of tests) {
      // Skip self (this linter file contains the regex definitions)
      if (t.relPath.endsWith('test-hygiene.test.js')) continue;
      const src = fs.readFileSync(t.file, 'utf8');
      for (const rule of FORBIDDEN_PATTERNS) {
        if (rule.re.test(src)) {
          violations.push(`${t.relPath}: violates "${rule.name}"`);
        }
      }
    }
    assert.equal(violations.length, 0, `Test hygiene violations:\n${violations.join('\n')}`);
  });
});
