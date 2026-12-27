'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('BUG-044: empty class workspace without slot count is labelled "No timetable", not "Production"', () => {
  const src = read('public/js/pages/timetable.page.js');
  assert.ok(src.includes('<span class="tt-hub-badge">No timetable</span>'));
  assert.ok(!src.includes(": '<span class=\"tt-hub-badge is-ok\">Production</span>'"));
});

test('BUG-043: /admin/class/<code> handles link.kind === "class" and opens class modal', () => {
  const src = read('public/js/pages/admin.routes.js');
  assert.ok(src.includes("else if (link && link.kind === 'class')"));
  assert.ok(src.includes("window.openClassModal(link.ref, 'overview')"));
  assert.ok(src.includes('That department or class is not available.'));
});

test('BUG-062: sessionHooks preserves original savedAt, minutesAfterStart, and onTime on edits', () => {
  const model = read('models/classSession.model.js');
  const hooks = read('utils/sessionHooks.js');
  assert.ok(model.includes('lastEditedAt:'));
  assert.ok(hooks.includes('prevAtt ? prevAtt.savedAt : now'));
  assert.ok(hooks.includes('prevAtt && typeof prevAtt.onTime === \'boolean\''));
});

test('BUG-088: controller timetable-overview filters pending commits by status pending_approval', () => {
  const src = read('routes/controller.routes.js');
  const idx = src.indexOf("router.get('/timetable-overview'");
  assert.ok(idx > 0);
  const block = src.slice(idx, idx + 1800);
  assert.ok(block.includes('controllerDesk.pendingCommits('));
  assert.ok(block.includes("status: { $nin: ['withdrawn', 'rejected'] }"));
  assert.ok(!block.includes('committedAt: null'));
});

test('BUG-021: bulk overview and import window share unassigned section count', () => {
  const winRoute = read('routes/bulk/window.routes.js');
  const sudoRoute = read('routes/bulk/sudo.routes.js');
  const homeJs = read('public/js/pages/bulk/bulk.home.js');
  const winJs = read('public/js/pages/bulk/bulk.window.js');
  assert.ok(winRoute.includes('async function countUnassignedSections'));
  assert.ok(winRoute.includes('unassignedCount'));
  assert.ok(sudoRoute.includes('sectionsUnassigned'));
  assert.ok(homeJs.includes('k.sectionsUnassigned'));
  assert.ok(winJs.includes('S.win.unassignedCount'));
});

test('BUG-031: controller workload uses deptId and canonical workloadByTeacher across portals', () => {
  const route = read('routes/controller.routes.js');
  const ctrlJs = read('public/js/pages/controller.page.js');
  const wlShared = read('public/js/shared/workload.shared.js');
  assert.ok(route.includes('if (deptId) tchQuery.deptId = deptId;'));
  assert.ok(!route.includes('tchQuery.departmentId = deptId'));
  assert.ok(route.includes('workloadByTeacher'));
  assert.ok(ctrlJs.includes('_ctrlWlState.workloadByTeacher'));
  assert.ok(wlShared.includes('WorkloadShared.state.workloadByTeacher'));
  assert.ok(wlShared.includes('Below minimum'));
});

test('BUG-023: restore list excludes failed/no-file backups and Data & Safety stays honest', () => {
  const restore = read('services/restoreSession.js');
  const dsJs = read('public/js/pages/control.dataSafety.js');
  const sysRoute = read('routes/system.routes.js');
  assert.ok(restore.includes('M.BackupRecord.find(STORED)'));
  assert.ok(dsJs.includes("'Backup overdue'"));
  assert.ok(sysRoute.includes('Dev mode: runs only if online at exact minute'));
});

test('BUG-042: Settings links Drive backup schedule to Control and Control warns when mail is off', () => {
  const settings = read('public/settings.html');
  const control = read('public/control.html');
  const dsJs = read('public/js/pages/control.dataSafety.js');
  const sysRoute = read('routes/system.routes.js');
  assert.ok(!settings.includes('drive-schedule') && !settings.includes('drive-retention'));
  assert.ok(settings.includes('href="/control/data-safety/backups"'));
  assert.ok(control.includes('id="ds-sched-mail-warn"'));
  assert.ok(control.includes('id="ds-sched-dev-warn"'));
  assert.ok(dsJs.includes("cfg.emailReport !== false && cfg.mailEnabled === false"));
  assert.ok(sysRoute.includes('mailEnabled, driveUpload, isDev'));
});
