'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = rel => fs.readFileSync(path.join(__dirname, '../..', rel), 'utf8');

describe('Audit 3.12 · Group E static checks (calendar, working Saturdays, timezone)', () => {
  const dashRoutes = read('routes/dashboard.routes.js');
  const ttRoutes = read('routes/timetable.routes.js');
  const ttDashJs = read('public/js/pages/timetable.dashboard.js');
  const todayPlan = read('services/studentPortal/todayPlan.js');
  const studentJs = read('public/js/pages/student.page.js');
  const calModel = read('models/calendar.model.js');
  const examRoutes = read('routes/exams.routes.js');
  const mxmRo = read('public/js/shared/mxmReadOnly.shared.js');
  const teacherJs = read('public/js/pages/teacher.page.js');
  const teacherSched = read('utils/teacherSchedule.js');

  it('BUG-026: /api/dashboard/attendance-overview reads CalendarDay and returns dayType + holidayReason', () => {
    assert.match(dashRoutes, /BUG-026: Load saved college calendar days/);
    assert.match(dashRoutes, /dayType:\s*meta\.dayType,\s*holidayReason:\s*meta\.holidayReason/);
  });

  it('BUG-028: dashboardCockpit resolves working Saturday weekday and timetable.dashboard avoids false all-clear', () => {
    assert.match(ttRoutes, /resolveSaturdayWeekday\(targetDateStr,\s*calDay\)/);
    assert.match(ttDashJs, /No scheduled session data loaded\./);
  });

  it('BUG-066: student todayPlan uses resolveSaturdayWeekday for working Saturdays', () => {
    assert.match(todayPlan, /resolveSaturdayWeekday\(todayDateStr,\s*calendarDay\)/);
    assert.match(todayPlan, /allSlots\.filter\(s => s\.day === effectiveDay\)/);
  });

  it('BUG-094: student Quick Pass banner shows check-in or blocked reason whenever active', () => {
    assert.match(studentJs, /if \(qp\.active\)/);
    assert.match(studentJs, /qp\.blockedReason/);
    assert.match(studentJs, /alreadyMarked/);
  });

  it('BUG-074: CalendarDay details store deptId/deptCode/examTrackId and consumers honor department scope', () => {
    assert.match(calModel, /deptId\s*:/);
    assert.match(calModel, /deptCode\s*:/);
    assert.match(calModel, /examTrackId\s*:/);
    assert.match(examRoutes, /BUG-074: Store department scope \+ exam timing/);
    assert.match(teacherSched, /BUG-074: Dept-scoped exam\/event entries only block that department/);
    assert.match(todayPlan, /BUG-074: Department-scoped exam\/event entries only apply to that department/);
  });

  it('BUG-065: mxmReadOnly falls back to /student/timetable when month is not published', () => {
    assert.match(mxmRo, /apiGet\('\/student\/timetable'\)/);
    assert.match(mxmRo, /data-ro-weekly-fallback="1"/);
  });

  it('BUG-089: teacher mini calendar sets holidayReason tooltip and clears class dot on holidays', () => {
    assert.match(teacherJs, /\(hasClass && !isHol\) \? 'hc' : ''/);
    assert.match(teacherJs, /holTitle/);
  });

  it('BUG-090: ICS export sets UNTIL end date and EXDATE for holidays', () => {
    assert.match(ttRoutes, /RRULE:FREQ=WEEKLY;BYDAY=\$\{DAY_BYDAY\[ev\.day\] \|\| 'MO'\};UNTIL=\$\{untilStamp\}/);
    assert.match(ttRoutes, /EXDATE:\$\{matchingEx\}/);
  });

  it('BUG-101: teacher.page.js parses period times and current minutes in Asia/Kolkata (+05:30)', () => {
    assert.match(teacherJs, /\+05:30/);
    assert.match(teacherJs, /function nowMinutesIST/);
  });
});
