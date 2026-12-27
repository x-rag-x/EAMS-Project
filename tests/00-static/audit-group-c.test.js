'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = rel => fs.readFileSync(path.join(__dirname, '../..', rel), 'utf8');

describe('Audit 3.12 · Group C static checks (leave & class cover)', () => {
  const leaveRoutes = read('routes/leave.routes.js');
  const subRoutes = read('routes/substitution.routes.js');
  const teacherSchedule = read('utils/teacherSchedule.js');
  const teacherPage = read('public/js/pages/teacher.page.js');
  const controllerPage = read('public/js/pages/controller.page.js');
  const notifyActions = read('services/notify/actions.js');
  const notifyPage = read('public/js/core/notifications.page.js');
  const settingsRoutes = read('routes/settings.routes.js');
  const controllerRoutes = read('routes/controller.routes.js');
  const teacherMatch = read('utils/teacherMatch.js');

  it('BUG-048: teacherMatch compares both trackId and _id; leave & substitution routes use it', () => {
    assert.match(teacherMatch, /function teacherMatchesSet/);
    assert.match(teacherMatch, /function addTeacherKeys/);
    assert.match(leaveRoutes, /teacherMatchesSet\(busyTeacherKeys,\s*t\)/);
    assert.match(leaveRoutes, /getTeacherWorkload\(dailyWorkload,\s*t\)/);
    assert.match(subRoutes, /Schedule clash:/);
  });

  it('BUG-049: teacher.page.js and leave.routes.js expand multi-period blocks into one entry per period', () => {
    assert.match(teacherPage, /var expandedSubs = \[\]/);
    assert.match(teacherPage, /periodNumber:\s*pStart \+ offset/);
    assert.match(leaveRoutes, /expandPeriodNumbers\(s\.periodNumber,\s*s\.span,\s*s\.periods\)/);
  });

  it('BUG-052: controller inbox builds per-period coverage and displays uncovered banner', () => {
    assert.match(controllerRoutes, /uncoveredCount/);
    assert.match(controllerRoutes, /status:\s*matchSub \? \(matchSub\.status \|\| 'pending'\) : 'none'/);
    assert.match(controllerPage, /without confirmed cover:/);
    assert.match(controllerPage, /No cover/);
  });

  it('BUG-054: confirmSubstitutes defaults to acceptedOnly=true and principal-approve notifies only confirmed subs', () => {
    assert.match(leaveRoutes, /acceptedOnly\s*=\s*true/);
    assert.match(leaveRoutes, /sub\.substituteTeacherTrackId && sub\.status === 'confirmed'/);
    assert.match(teacherPage, /st === 'rejected' \|\| st === 'declined' \? 'Declined'/);
  });

  it('BUG-055: teacherSchedule builds substitute duties per period and includes accepted substitutions', () => {
    assert.match(teacherSchedule, /acceptedLeaveSubs/);
    assert.match(teacherSchedule, /const span = 1;\s*\r?\n\s*const periods = \[ov\.period\]/);
    assert.match(teacherPage, /cover ' \+ \(subDutyCount === 1 \? 'duty' : 'duties'\)/);
  });

  it('BUG-051: notify open link passes request ID and controller inbox selects that request', () => {
    assert.match(notifyActions, /\?request=\$\{encodeURIComponent\(String\(subjectId\)\)\}/);
    assert.match(notifyActions, /subjectId:\s*event\.subject && event\.subject\.id/);
    assert.match(controllerPage, /_pendingInboxRequestFromUrl/);
  });

  it('BUG-053: declining a substitution notifies the department HOD with reason', () => {
    assert.match(subRoutes, /audience\.hodOf\(leaveReq\.deptId\)/);
    assert.match(subRoutes, /declined cover for/);
  });

  it('BUG-056: requireSubstitution is exposed to teacher portal and enforced consistently', () => {
    assert.match(settingsRoutes, /requireSubstitution:\s*tea\.requireSubstitution !== false/);
    assert.match(teacherPage, /teachersPolicy\.requireSubstitution === false/);
    assert.match(leaveRoutes, /Missing cover for:/);
  });

  it('BUG-046: leave modal populates tl-bal-cl/ml/el/periods from /api/leave/balance', () => {
    assert.match(teacherPage, /getElementById\('tl-bal-cl'\)/);
    assert.match(teacherPage, /getElementById\('tl-bal-ml'\)/);
    assert.match(teacherPage, /getElementById\('tl-bal-el'\)/);
    assert.match(teacherPage, /getElementById\('tl-bal-periods'\)/);
  });

  it('BUG-057: working leave day helper excludes Sundays and holidays', () => {
    assert.match(teacherMatch, /countWorkingLeaveDays/);
    assert.match(leaveRoutes, /await countWorkingLeaveDays\(/);
  });

  it('BUG-050: bell socket dispatches muster:inbox-update and controller inbox listens', () => {
    assert.match(notifyPage, /new CustomEvent\('muster:inbox-update'/);
    assert.match(controllerPage, /addEventListener\('muster:inbox-update'/);
  });

  it('BUG-047: lab badge checks slot.isLab only, not span > 1', () => {
    assert.doesNotMatch(teacherPage, /var labBadge = \(slot\.isLab \|\| span > 1\)/);
    assert.match(teacherPage, /var labBadge = slot\.isLab\b/);
  });
});
