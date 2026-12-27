'use strict';

require('../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const M = require('../../models');
const deviceSchema = require('../../validation/device.schema');
const trustSchema = require('../../validation/trust.schema');
const { DEFAULT_SETTINGS_MAP } = require('../../config/defaultSettings');
const { validateSettingDomain } = require('../../config/settingsSchema');
const StudentDay = require('../../public/js/shared/studentDay.shared');
const { checkCvcClasses } = require('../../scripts/check-css-classes');

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Audit 3.12 · Group A Regression Checks', () => {
  it('BUG-105: controller and teacher inbox key handlers ignore focused buttons, links, and menus', () => {
    const ctrl = read('public/js/pages/controller.page.js');
    assert.match(ctrl, /tag === 'button' \|\| tag === 'a'/);
    assert.match(ctrl, /closest\('button, a\[href\], \[role="button"\], \[role="link"\], \[role="menuitem"\]/);

    const teacher = read('public/js/pages/teacher.page.js');
    assert.match(teacher, /bindKeyboardTriage[\s\S]{0,600}tag === 'button' \|\| tag === 'a'/);
    assert.match(teacher, /bindKeyboardTriage[\s\S]{0,800}closest\('button, a\[href\], \[role="button"\], \[role="link"\], \[role="menuitem"\]/);
  });

  it('BUG-103: timetableCvc.css defines rules for all conflictCenter.module.js page classes', () => {
    const result = checkCvcClasses();
    assert.ok(result.usedCount >= 70, `Expected >=70 tt-cvc-* classes, found ${result.usedCount}`);
    assert.deepEqual(result.missing, []);
  });

  it('BUG-104: GroupODInvite status enum includes finalizing and teacher UI surfaces server error', () => {
    const statuses = M.GroupODInvite.schema.path('status').enumValues;
    assert.ok(statuses.includes('finalizing'), `Expected finalizing in ${statuses.join(', ')}`);
    const teacher = read('public/js/pages/teacher.page.js');
    assert.match(teacher, /function finalizeGroupODDraft\(inviteId\)[\s\S]{0,900}err && err\.message/);
  });

  it('BUG-106 & BUG-034: roster student lookup shares class resolver and empty dayPct is null with dash UI', () => {
    const routes = read('routes/attendanceRecords.routes.js');
    assert.match(routes, /function findRosterClass\(qClassId\)/);
    assert.match(routes, /router\.get\('\/roster\/student'[\s\S]{0,900}findRosterClass\(qClassId\)/);
    assert.match(routes, /recordedCount > 0 \? Math\.round\(\(presentCount \/ recordedCount\) \* 100\) : null/);

    const rosterJs = read('public/js/pages/control.roster.js');
    assert.match(rosterJs, /st\.dayPct === null \|\| st\.dayPct === undefined/);
  });

  it('BUG-081: device window schema accepts both YYYY-MM-DD and datetime-local values', () => {
    const schema = deviceSchema['POST /windows'].body;
    const withTime = schema.safeParse({
      scope: 'department',
      deptId: '507f1f77bcf86cd799439011',
      from: '2026-12-26T09:00',
      to: '2026-12-28T17:30',
      note: 'QA'
    });
    assert.equal(withTime.success, true, JSON.stringify(withTime.error?.issues));

    const dateOnly = schema.safeParse({
      scope: 'department',
      deptId: '507f1f77bcf86cd799439011',
      from: '2026-12-26',
      to: '2026-12-28'
    });
    assert.equal(dateOnly.success, true, JSON.stringify(dateOnly.error?.issues));

    const bad = schema.safeParse({
      scope: 'department',
      deptId: '507f1f77bcf86cd799439011',
      from: '26/12/2026',
      to: '2026-12-28'
    });
    assert.equal(bad.success, false);
  });

  it('BUG-071: Academic Config saturdayMode options match schema/default and save sends changed fields', () => {
    const html = read('public/settings.html');
    const selectMatch = html.match(/id="acad-saturday-mode"[\s\S]*?<\/select>/);
    assert.ok(selectMatch, 'Missing #acad-saturday-mode select');
    const optionValues = [...selectMatch[0].matchAll(/value="([^"]+)"/g)].map(m => m[1]);
    assert.ok(optionValues.includes(DEFAULT_SETTINGS_MAP.academic.value.saturdayMode));
    for (const val of optionValues) {
      const check = validateSettingDomain('academic', { saturdayMode: val });
      assert.equal(check.ok, true, `saturdayMode="${val}" rejected by schema`);
    }
    const settingsJs = read('public/js/pages/settings.page.js');
    assert.match(settingsJs, /function getChangedCardFields\(cardKey, payload\)/);
  });

  it('BUG-087: student self-absence presets match StudentDay.SELF_ABSENT_REASONS and lock date to today', () => {
    const html = read('public/student.html');
    const selectMatch = html.match(/id="sa-reason-preset"[\s\S]*?<\/select>/);
    assert.ok(selectMatch, 'Missing #sa-reason-preset select');
    const optionValues = [...selectMatch[0].matchAll(/value="([^"]+)"/g)].map(m => m[1]);
    assert.deepEqual(optionValues, StudentDay.SELF_ABSENT_REASONS);

    const studentJs = read('public/js/pages/student.page.js');
    assert.match(studentJs, /dateInput\.max = todayStr;/);
    assert.match(studentJs, /Self-absence can only be marked for today\./);
  });

  it('BUG-075: PUT /api/exams/:id handles status=cancelled and releases calendar marks', () => {
    const exams = read('routes/exams.routes.js');
    assert.match(exams, /if \(exam\.status === 'cancelled'\) \{[\s\S]{0,200}releaseHallShifts/);
    assert.match(exams, /updateData\.status = status;/);
  });

  it('BUG-032: trust students schema and route support server total, stats, and paging', () => {
    const q = trustSchema['GET /students'].query;
    assert.equal(q.safeParse({ page: '2', limit: '100' }).success, true);
    const trustRoute = read('routes/trust.routes.js');
    assert.match(trustRoute, /M\.Student\.countDocuments\(query\)/);
    assert.match(trustRoute, /stats,\s*\r?\n\s*students:/);
    const trustUi = read('public/js/pages/admin.trust.js');
    assert.match(trustUi, /function renderTrustStudentsPager/);
  });

  it('BUG-012: admin.page.js addLog clones entry before DB.insert mutates it with _id', () => {
    const adminJs = read('public/js/pages/admin.page.js');
    assert.match(adminJs, /var payload = Object\.assign\(\{\}, entry\);\s*\r?\n\s*DB\.insert\('logs', entry\);[\s\S]{0,400}JSON\.stringify\(payload\)/);
  });

  it('BUG-072: guard.js mounts broadcast banner after Home header', () => {
    const guard = read('public/js/core/guard.js');
    assert.match(guard, /header\.hb-wrap\.hb-head/);
    assert.match(guard, /\.hb-shell/);
  });

  it('BUG-045 & BUG-107: closed modals use visibility:hidden and modal.js guards focus return & Tab escape', () => {
    const baseCss = read('public/css/base.css');
    const popupCss = read('public/css/popup.css');
    assert.match(baseCss, /\.modal-bg\s*\{[^}]*visibility:\s*hidden/);
    assert.match(baseCss, /\.modal-bg\.open\s*\{[^}]*visibility:\s*visible/);
    assert.match(popupCss, /\[data-pop\]:not\(#_#_\)[\s\S]{0,260}visibility:\s*hidden/);
    assert.match(popupCss, /\[data-pop\]\.open:not\(#_#_\)[\s\S]{0,120}visibility:\s*visible/);

    const modalJs = read('public/js/core/modal.js');
    assert.match(modalJs, /function _restoreFocusAfterClose/);
    assert.match(modalJs, /!insideTop \|\| active === firstEl/);
    assert.match(modalJs, /!insideTop \|\| active === lastEl/);
  });

  it('BUG-003: disabledTip observes shown control attribute/removal mutations and hides', () => {
    const tip = read('public/js/shared/disabledTip.shared.js');
    assert.match(tip, /function watchAnchor\(el\)/);
    assert.match(tip, /attributeFilter: \['disabled', 'aria-disabled', 'class', 'style', 'data-disabled-reason', 'hidden'\]/);
  });

  it('BUG-108: sticky roster/registry identity columns have fixed widths matching left offsets', () => {
    const css = read('public/css/control.attendance.css');
    assert.match(css, /\.att-col-sticky-1\s*\{[^}]*width:\s*36px;[^}]*min-width:\s*36px;[^}]*max-width:\s*36px;/);
    assert.match(css, /\.att-col-sticky-2\s*\{[^}]*left:\s*36px;[^}]*width:\s*105px;[^}]*min-width:\s*105px;[^}]*max-width:\s*105px;/);
    assert.match(css, /\.att-col-sticky-3\s*\{[^}]*left:\s*141px;/);
  });
});
