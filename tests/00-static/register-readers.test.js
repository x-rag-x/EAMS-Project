'use strict';

require('../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { walkFiles } = require('../_tool/discovery');

const ROOT = path.resolve(__dirname, '../..');

/**
 * The files that may read ClassAttendance. Each was checked: it reads a day or a range somebody chose, one term, or
 * every register on purpose (backup, archive, clean-up). A new reader that adds up all registers of a student would
 * mix two semesters again. Percentages come from services/students/standing.js and services/terms/results.js.
 */
const READERS = new Set([
  'models/attendance.model.js',
  'routes/attendance.routes.js', 'routes/attendanceRecords.routes.js', 'routes/controller.routes.js', 'routes/dashboard.routes.js', 'routes/export.routes.js',
  'routes/studentPortal.routes.js', 'routes/students.routes.js', 'routes/system.routes.js', 'routes/timetable.routes.js',
  'routes/trust.routes.js', 'routes/undo.routes.js', 'routes/year.routes.js',
  'services/archive/content.js', 'services/archive/dataMap.js', 'services/archive/dryRun.js', 'services/archive/vault.js',
  'services/attendanceInsights.js', 'services/backupRegistry.js', 'services/backupRestoreService.js', 'services/countService.js', 'services/dataHealth.js',
  'services/export/builders/class.builder.js', 'services/export/builders/dept.builder.js', 'services/export/builders/subject.builder.js', 'services/export/builders/teacher.builder.js', 'services/export/index.js',
  'services/export/builders/helpers.js', 'services/export/builders/scheduled.builder.js', 'services/export/builders/student.builder.js',
  'services/export/otherPages.materializer.js', 'services/mxmService.js', 'services/odRetroCreditService.js', 'services/registryBuilder.js',
  'services/studentPortal/attendanceSummary.js', 'services/studentPortal/studentData.js', 'services/students/attendanceLists.js', 'services/students/overview.js',
  'services/students/standing.js', 'services/terms/booking.js', 'services/terms/dates.js', 'services/terms/migrate.js', 'services/terms/redate.js', 'services/terms/results.js', 'services/terms/termOf.js', 'services/terms/undo.js', 'services/trustDailyService.js',
  'utils/attendanceCalculator.js', 'utils/attendanceMigration.js', 'utils/hostelCrossCheck.js', 'utils/participationScore.js',
  'utils/reconcileAttendance.js', 'utils/registerSums.js', 'utils/teacherSchedule.js'
]);

describe('Ring 0 · Who reads the registers', () => {
  it('no new file reads ClassAttendance without being checked for semesters', () => {
    const found = ['routes', 'services', 'middleware', 'models', 'jobs', 'utils', 'config']
      .flatMap(d => walkFiles(path.join(ROOT, d), (_, n) => n.endsWith('.js')))
      .filter(f => /\bClassAttendance\b/.test(fs.readFileSync(f, 'utf8')))
      .map(f => path.relative(ROOT, f).split(path.sep).join('/'));
    assert.deepEqual(found.filter(f => !READERS.has(f)), [], 'Read one term or a chosen range, then add the file to READERS');
    assert.deepEqual([...READERS].filter(f => !found.includes(f)), [], 'These no longer read it: take them off the list');
  });
});
