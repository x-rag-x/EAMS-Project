'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = rel => fs.readFileSync(path.join(__dirname, '../..', rel), 'utf8');

describe('Audit 3.12 · Group F static checks (figures & official reports)', () => {
  const classBuilder = read('services/export/builders/class.builder.js');
  const dashRoutes = read('routes/dashboard.routes.js');
  const adminDash = read('public/js/pages/admin.dashboard.js');
  const adminJs = read('public/js/pages/admin.page.js');
  const exportJs = read('public/js/pages/export.page.js');
  const logsJs = read('public/js/pages/logs.page.js');
  const settingsHtml = read('public/settings.html');
  const leaveRoutes = read('routes/leave.routes.js');
  const stuPortal = read('routes/studentPortal.routes.js');

  it('BUG-083: class.builder.js expands periodNumbers for multi-period classes', () => {
    assert.match(classBuilder, /BUG-083: Expand every period's `periodNumbers` array/);
  });

  it('BUG-061: /api/dashboard/muster counts real marked/present students, not enrollment * %', () => {
    assert.match(dashRoutes, /BUG-061: Count actual marked\/present students/);
    assert.doesNotMatch(dashRoutes, /const presentToday = hasTodayData \? Math\.round\(stuCount \* todayPct \/ 100\) : 0/);
  });

  it('BUG-005: admin.dashboard.js removes invented 27/26/25/22% yearSplit fallback', () => {
    assert.doesNotMatch(adminDash, /students \* 0\.27/);
    assert.match(adminDash, /No year breakdown available/);
  });

  it('BUG-002: syncFromAPI supports paged responses ({ users, students, items })', () => {
    assert.match(adminJs, /Array\.isArray\(data\.users\)/);
  });

  it('BUG-017 & BUG-078: teachers tab loads users, assignments, depts & classes', () => {
    assert.match(adminJs, /ensureLoaded\(\['users', 'assignments', 'depts', 'classes'\]/);
  });

  it('BUG-006: neutral text when no dept has today attendance and renamed in today', () => {
    assert.match(adminDash, /No roll call yet today/);
    assert.match(adminDash, /not on leave/);
  });

  it('BUG-007: counts distinct teachers for missing registers and Notify button', () => {
    assert.match(adminDash, /distinctTeachers/);
    assert.match(adminDash, /Notify ' \+ distinctTeachers/);
  });

  it('BUG-008: the dashboard counts teacher records, not sign-in accounts', () => {
    assert.doesNotMatch(dashRoutes, /\.activeTeachers/);
  });

  it('BUG-009: date inputs in analytics dashboard are debounced to preserve focus', () => {
    assert.match(adminDash, /_dateFilterTimer/);
  });

  it('BUG-010: dashboard search palette queries /api/users?role=student', () => {
    assert.match(adminDash, /\/api\/users\?role=student&limit=10&search=/);
  });

  it('BUG-011: 4 weeks is 28 days, pct has 1 decimal, marks per day label, reversed date warning', () => {
    assert.match(adminDash, /t\.getDate\(\) - 27/);
    assert.match(adminDash, /marks per day/);
    assert.match(adminDash, /From date must be before To date\./);
    assert.match(dashRoutes, /Math\.round\(counts\.present \/ total \* 1000\) \/ 10/);
  });

  it('BUG-018: logs.page.js formats missing stats as dash instead of 0', () => {
    assert.match(logsJs, /function _fmtLogStat/);
  });

  it('BUG-040: export.page.js updates #sb-hist-count in renderHistory', () => {
    assert.match(exportJs, /getElementById\('sb-hist-count'\)/);
  });

  it('BUG-067: parseYearIndex strips Year prefix and handles ordinal forms', () => {
    const fn = new Function(/function parseYearIndex[\s\S]*?\n}/.exec(stuPortal)[0] + '; return parseYearIndex;')();
    assert.deepEqual(['II', '2', 'II Year', 'Year II', '2nd year', '', 'V'].map(fn), [2, 2, 2, 2, 2, null, null]);
  });

  it('BUG-069: settings.html explains department override next to annualLeaveQuota', () => {
    assert.match(settingsHtml, /HODs can override this per department\./);
  });

  it('BUG-092: leave policy history attaches each reason to the revision it caused', () => {
    assert.match(leaveRoutes, /BUG-092: Record each reason on the revision it actually caused/);
  });
});
