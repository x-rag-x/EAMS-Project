/**
 * tests/helpers/harness.js
 * Tiny test harness shared by tests/timetable/*.test.js (same style as tests/ttBlocks.test.js,
 * no framework). Each file calls `suite(title)`, registers tests with `t.test(name, fn)` and ends
 * with `t.run()`, which prints results and sets a non-zero exit code on any failure.
 *
 * Rule tests are named `<RULE-ID> <what is checked>` so a missing rule is easy to grep for.
 */
'use strict';

function suite(title) {
  const cases = [];
  return {
    test(name, fn) { cases.push({ name, fn }); },
    async run() {
      let passed = 0;
      let failed = 0;
      console.log(`--- ${title} ---`);
      for (const c of cases) {
        try {
          await c.fn();
          console.log(`  [PASS] ${c.name}`);
          passed++;
        } catch (err) {
          const msg = String((err && err.message) || err).split('\n').join('\n         ');
          console.log(`  [FAIL] ${c.name}\n         ${msg}`);
          failed++;
        }
      }
      console.log(`${title}: ${passed} passed, ${failed} failed`);
      if (failed > 0) process.exitCode = 1;
    }
  };
}

module.exports = { suite };
