'use strict';

const M = require('../../models');
const { getInstitutionMeta, getHeaderTier } = require('./renderers/header.shared');
const { renderXlsxBuffer } = require('./renderers/xlsx.renderer');
const { renderPdfBuffer } = require('./renderers/pdf.renderer');
const {
  resolveScopedClasses,
  resolveScopedStudents,
  parseDateBounds,
  buildClassAttendanceKeys,
  getStudentComplianceMaps,
  summarizeStudentAttendance,
  inSemester
} = require('./builders/helpers');

const studentBuilders = require('./builders/student.builder');
const classBuilders = require('./builders/class.builder');
const subjectBuilders = require('./builders/subject.builder');
const teacherBuilders = require('./builders/teacher.builder');
const deptBuilders = require('./builders/dept.builder');
const bulkBuilders = require('./builders/bulk.builder');
const scheduledBuilders = require('./builders/scheduled.builder');

const BUILDER_REGISTRY = {
  // Student tab (4)
  'student-complete': studentBuilders.buildStudentComplete,
  'student-summary': studentBuilders.buildStudentSummary,
  'student-subject-history': studentBuilders.buildStudentSubjectHistory,
  'student-parent-report': studentBuilders.buildStudentParentReport,
  // Class tab (5)
  'class-daily-register': classBuilders.buildClassDailyRegister,
  'class-monthly-register': classBuilders.buildClassMonthlyRegister,
  'class-semester': classBuilders.buildClassSemester,
  'class-defaulters': classBuilders.buildClassDefaulters,
  'class-perfect-attendance': classBuilders.buildClassPerfectAttendance,
  // Subject tab (3)
  'subject-summary': subjectBuilders.buildSubjectSummary,
  'subject-performance': subjectBuilders.buildSubjectPerformance,
  'subject-trend': subjectBuilders.buildSubjectTrend,
  // Teacher tab (3)
  'teacher-summary': teacherBuilders.buildTeacherSummary,
  'teacher-classes': teacherBuilders.buildTeacherClasses,
  'teacher-attendance-analysis': teacherBuilders.buildTeacherAttendanceAnalysis,
  // Department tab (3)
  'dept-summary': deptBuilders.buildDeptSummary,
  'dept-class-comparison': deptBuilders.buildDeptClassComparison,
  'dept-subject-comparison': deptBuilders.buildDeptSubjectComparison,
  // Bulk Packs tab (3)
  'bulk-parent-pack': bulkBuilders.buildBulkParentPack,
  'bulk-class-pack': bulkBuilders.buildBulkClassPack,
  'bulk-hod-pack': bulkBuilders.buildBulkHodPack,
  // Scheduled tab (3)
  'scheduled-weekly-attendance': scheduledBuilders.buildScheduledWeeklyAttendance,
  'scheduled-monthly-defaulters': scheduledBuilders.buildScheduledMonthlyDefaulters,
  'scheduled-semester-archive': scheduledBuilders.buildScheduledSemesterArchive
};

const PDF_ONLY_REPORTS = new Set([
  'student-complete',
  'student-parent-report',
  'class-perfect-attendance',
  'teacher-attendance-analysis'
]);

const XLSX_ONLY_REPORTS = new Set([
  'class-monthly-register',
  'dept-class-comparison'
]);

function normalizeExportFormat(reportType, rawFormat) {
  const rt = String(reportType || '').trim();
  if (PDF_ONLY_REPORTS.has(rt)) return 'pdf';
  if (XLSX_ONLY_REPORTS.has(rt)) return 'xlsx';
  const rawFmt = String(rawFormat || 'pdf').toLowerCase();
  if (rawFmt === 'excel' || rawFmt === 'xlsx') return 'xlsx';
  if (rawFmt === 'zip') return 'zip';
  return 'pdf';
}

function isV38ReportType(reportType) {
  return Object.prototype.hasOwnProperty.call(BUILDER_REGISTRY, String(reportType || '').trim());
}

/**
 * Builds the complete XLSX, PDF, or ZIP artifact Buffer for any of the 24 v3.8 report types.
 * Every export carries the unique Track ID (TR-EXP-XXXXXX) and Muster logo.
 */
async function buildExportArtifact(draft, req = null) {
  const reportType = String(draft.reportType || '').trim();
  const builder = BUILDER_REGISTRY[reportType];
  if (!builder) return null;

  const format = normalizeExportFormat(reportType, draft.format);
  const trackId = draft.exportTrackId || 'TR-EXP-000000';
  const savedCfg = draft.config || {};
  const filters = savedCfg.filters || {};
  const options = savedCfg.options || {};
  const dateRange = savedCfg.dateRange || {};
  const generatedAt = new Date();
  const generatedBy = draft.userName || req?.user?.fullName || req?.user?.name || 'Muster User';
  const institution = await getInstitutionMeta();

  const ctx = {
    reportType,
    format,
    trackId,
    filters,
    options,
    dateRange,
    institution,
    generatedBy,
    generatedAt,
    req
  };

  const result = await builder(ctx);
  const dateStamp = generatedAt.toISOString().slice(0, 10);

  if (result && result.isDirectArtifact) {
    const ext = result.ext || format;
    return {
      buffer: result.buffer,
      fileName: `Muster_${reportType}_${trackId}_${dateStamp}.${ext}`,
      mimeType: result.mimeType,
      recordCount: Number(result.recordCount) || 0
    };
  }

  const fullSpec = {
    ...result,
    reportType,
    headerTier: result.headerTier || getHeaderTier(reportType),
    trackId,
    institution,
    generatedBy,
    generatedAt
  };

  if (format === 'xlsx') {
    const buffer = await renderXlsxBuffer(fullSpec);
    return {
      buffer,
      fileName: `Muster_${reportType}_${trackId}_${dateStamp}.xlsx`,
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      recordCount: Number(fullSpec.recordCount) || 0
    };
  }

  const buffer = await renderPdfBuffer(fullSpec);
  return {
    buffer,
    fileName: `Muster_${reportType}_${trackId}_${dateStamp}.pdf`,
    mimeType: 'application/pdf',
    recordCount: Number(fullSpec.recordCount) || 0
  };
}

/**
 * Estimates record counts and output size for POST /api/export/preview using real v3.8 models.
 */
async function estimateExportPreview(reportType, config = {}, req = null) {
  const filters = config.filters || {};
  const options = config.options || {};
  const dateRange = config.dateRange || {};
  const rt = String(reportType || '').trim();
  let count = 0;

  if (rt === 'student-complete' || rt === 'student-parent-report') {
    count = (options.studentId || filters.studentId) ? 1 : 0;
  } else if (rt === 'student-subject-history') {
    const { classes } = await resolveScopedClasses(filters, req);
    const { start, end } = parseDateBounds(dateRange);
    const q = {};
    if (classes.length) q.classId = { $in: buildClassAttendanceKeys(classes) };
    if (start || end) {
      q.date = {};
      if (start) q.date.$gte = start;
      if (end) q.date.$lte = end;
    }
    count = await M.ClassAttendance.countDocuments(await inSemester(q, filters));
  } else if (rt === 'class-defaulters' || rt === 'scheduled-monthly-defaulters') {
    const threshold = Number(options.threshold) || 75;
    const severity = options.severity || 'all';
    const semFilter = filters.semester || options.semester || '';
    const { students } = await resolveScopedStudents(filters, options, req);
    const { attMap, adjMap } = await getStudentComplianceMaps(students, semFilter);
    count = students.filter(s => {
      const sum = summarizeStudentAttendance(s, attMap.get(s._trackKey), adjMap.get(s._trackKey) || 0, semFilter);
      if (sum.noClasses || sum.finalPct >= threshold) return false;
      const isCrit = sum.finalPct < Math.max(0, threshold - 10);
      if (severity === 'critical' && !isCrit) return false;
      if (severity === 'condonation' && isCrit) return false;
      return true;
    }).length;
  } else if (rt === 'class-perfect-attendance') {
    const minPct = Number(options.threshold) || 100;
    const semFilter = filters.semester || options.semester || '';
    const toggles = options.toggles || {};
    const { students } = await resolveScopedStudents(filters, options, req);
    const { attMap, adjMap } = await getStudentComplianceMaps(students, semFilter);
    count = students.filter(s => {
      const sum = summarizeStudentAttendance(s, attMap.get(s._trackKey), adjMap.get(s._trackKey) || 0, semFilter);
      if (sum.held <= 0) return false;
      const effPct = toggles.countOdAsPresent === false ? sum.basePct : sum.finalPct;
      return effPct >= minPct;
    }).length;
  } else if (rt.startsWith('student-') || rt === 'bulk-parent-pack') {
    const { students } = await resolveScopedStudents(filters, options, req);
    count = students.length;
  } else if (rt.startsWith('class-') || rt === 'dept-class-comparison' || rt === 'bulk-class-pack') {
    const { classes } = await resolveScopedClasses(filters, req);
    if (rt === 'class-daily-register' || rt === 'class-monthly-register' || rt === 'class-semester') {
      const { students } = await resolveScopedStudents(filters, options, req);
      count = students.length;
    } else {
      count = classes.length;
    }
  } else if (rt === 'subject-performance' || rt === 'subject-trend') {
    const { classes } = await resolveScopedClasses(filters, req);
    const { start, end } = parseDateBounds(dateRange);
    const q = {};
    if (classes.length) q.classId = { $in: buildClassAttendanceKeys(classes) };
    if (start || end) {
      q.date = {};
      if (start) q.date.$gte = start;
      if (end) q.date.$lte = end;
    }
    count = await M.ClassAttendance.countDocuments(await inSemester(q, filters));
  } else if (rt.startsWith('subject-') || rt === 'dept-subject-comparison') {
    const q = {};
    const d = filters.deptId || filters.departmentId;
    if (d && d !== 'all' && d !== '__all__') q.deptId = d;
    if (filters.subjectId) q._id = filters.subjectId;
    count = await M.Subject.countDocuments(q);
  } else if (rt.startsWith('teacher-')) {
    const q = { isActive: { $ne: false } };
    const d = filters.deptId || filters.departmentId;
    if (d && d !== 'all' && d !== '__all__') q.deptId = d;
    if (options.teacherId || filters.teacherId) q._id = options.teacherId || filters.teacherId;
    count = await M.Teacher.countDocuments(q);
  } else {
    const { classes } = await resolveScopedClasses(filters, req);
    count = Math.max(1, classes.length);
  }

  const minKb = Math.max(18, Math.ceil(count * 0.45));
  const maxKb = Math.max(42, Math.ceil(count * 1.4));
  return {
    reportType: rt,
    headerTier: getHeaderTier(rt),
    estimatedRecords: count,
    estimatedSize: `${minKb} KB – ${maxKb} KB`,
    dateRange,
    filters
  };
}

module.exports = {
  BUILDER_REGISTRY,
  PDF_ONLY_REPORTS,
  XLSX_ONLY_REPORTS,
  normalizeExportFormat,
  isV38ReportType,
  buildExportArtifact,
  estimateExportPreview
};
