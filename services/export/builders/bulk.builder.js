'use strict';

const crypto = require('crypto');
const { buildZipBuffer } = require('../../../utils/zipBuilder');
const { renderXlsxBuffer } = require('../renderers/xlsx.renderer');
const { renderPdfBuffer } = require('../renderers/pdf.renderer');
const {
  formatPeriodLabel,
  resolveScopedClasses,
  resolveScopedStudents,
  getSubjectAndTeacherMaps,
  getStudentComplianceMaps,
  summarizeStudentAttendance
} = require('./helpers');
const { buildSingleParentReportSpec } = require('./student.builder');
const { buildClassMonthlyRegister, buildClassSemester, buildClassDefaulters } = require('./class.builder');
const { buildDeptSummary, buildDeptClassComparison, buildDeptSubjectComparison } = require('./dept.builder');
const { buildTeacherSummary, buildTeacherAttendanceAnalysis } = require('./teacher.builder');

function safeSlug(s) {
  return String(s || 'item').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'item';
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * 19. bulk-parent-pack — Bulk Parent Reports Pack (Tier 1, ZIP or Combined PDF)
 */
async function buildBulkParentPack(ctx) {
  const { filters, options, dateRange, req, format, trackId, institution, generatedBy, generatedAt } = ctx;
  const threshold = Number(options.threshold) || 75;
  const defaultersOnly = options.studentScope === 'defaulters';
  const semFilter = filters.semester || options.semester || '';

  const [{ students }, { subjectMap }] = await Promise.all([
    resolveScopedStudents(filters, {}, req),
    getSubjectAndTeacherMaps()
  ]);
  const { attMap, adjMap } = await getStudentComplianceMaps(students, semFilter);

  const items = [];
  students.forEach(s => {
    const summary = summarizeStudentAttendance(s, attMap.get(s._trackKey), adjMap.get(s._trackKey) || 0, semFilter);
    if (defaultersOnly && (summary.noClasses || summary.finalPct >= threshold)) return;
    items.push({ s, summary });
  });

  const parentSpecs = items.map(({ s, summary }) => buildSingleParentReportSpec(s, summary, subjectMap, {
    institution,
    trackId,
    generatedBy,
    generatedAt,
    threshold,
    reportingPeriod: options.reportingPeriod || formatPeriodLabel(dateRange),
    toggles: options.toggles || {}
  }));

  if (!parentSpecs.length) {
    const emptySpec = {
      reportType: 'bulk-parent-pack',
      title: 'Bulk Parent Attendance Reports Pack',
      headerTier: 1,
      orientation: 'portrait',
      institution, trackId, generatedBy, generatedAt,
      scopeLabel: defaultersOnly ? `Defaulters (<${threshold}%)` : 'All Students',
      periodLabel: formatPeriodLabel(dateRange),
      sheets: [{ name: 'Summary', columns: ['Status'], rows: [['No students matched the selected filter.']] }]
    };
    const pdfBuf = await renderPdfBuffer(emptySpec);
    return {
      isDirectArtifact: true,
      buffer: format === 'zip' ? buildZipBuffer([{ name: 'README.txt', data: `No students matched (${trackId}).\n` }]) : pdfBuf,
      mimeType: format === 'zip' ? 'application/zip' : 'application/pdf',
      ext: format === 'zip' ? 'zip' : 'pdf',
      recordCount: 0
    };
  }

  // Combined Multi-Page PDF mode
  if (format === 'pdf' || options.packagingMode === 'combined_pdf') {
    const pdfBuf = await renderPdfBuffer(parentSpecs);
    return {
      isDirectArtifact: true,
      buffer: pdfBuf,
      mimeType: 'application/pdf',
      ext: 'pdf',
      recordCount: parentSpecs.length
    };
  }

  // Default: ZIP of individual student PDFs + 00_Summary_Index.xlsx + manifest.json
  const zipEntries = [];
  const indexRows = [];
  const manifestFiles = [];

  for (let i = 0; i < items.length; i++) {
    const { s, summary } = items[i];
    const fname = `${safeSlug(s.registerNo || s._trackKey)}_${safeSlug(s.fullName)}.pdf`;
    const pdfBuf = await renderPdfBuffer(parentSpecs[i]);
    zipEntries.push({ name: `parent_reports/${fname}`, data: pdfBuf });
    manifestFiles.push({ file: `parent_reports/${fname}`, bytes: pdfBuf.length, sha256: sha256(pdfBuf) });
    indexRows.push([i + 1, s.registerNo || s._trackKey, s.fullName || '—', s._className, s._guardian.name, `${summary.finalPct}%`, fname]);
  }

  const indexSpec = {
    reportType: 'bulk-parent-pack',
    title: 'Bulk Parent Reports Dispatch Index',
    headerTier: 1,
    orientation: 'landscape',
    institution, trackId, generatedBy, generatedAt,
    scopeLabel: `${items.length} Parent Reports`,
    periodLabel: formatPeriodLabel(dateRange),
    sheets: [{
      name: 'Dispatch Index',
      columns: ['#', 'Register No', 'Student Name', 'Class', 'Guardian', 'Overall %', 'PDF File'],
      rows: indexRows,
      pctCols: [5],
      threshold
    }]
  };
  const indexXlsx = await renderXlsxBuffer(indexSpec);
  zipEntries.unshift({ name: '00_Summary_Index.xlsx', data: indexXlsx });
  manifestFiles.unshift({ file: '00_Summary_Index.xlsx', bytes: indexXlsx.length, sha256: sha256(indexXlsx) });

  const manifest = {
    trackId,
    reportType: 'bulk-parent-pack',
    generatedAt: (generatedAt || new Date()).toISOString(),
    generatedBy,
    studentCount: items.length,
    defaultersOnly,
    threshold,
    files: manifestFiles
  };
  zipEntries.push({ name: 'manifest.json', data: JSON.stringify(manifest, null, 2) });

  return {
    isDirectArtifact: true,
    buffer: buildZipBuffer(zipEntries),
    mimeType: 'application/zip',
    ext: 'zip',
    recordCount: items.length
  };
}

/**
 * 20. bulk-class-pack — Bulk Class Registers Pack (Tier 1, ZIP or Multi-Tab XLSX)
 */
async function buildBulkClassPack(ctx) {
  const { filters, options, dateRange, req, format, trackId, institution, generatedBy, generatedAt } = ctx;
  const packModules = Array.isArray(options.packModules) && options.packModules.length
    ? options.packModules
    : ['monthly', 'semester', 'defaulters'];
  const innerFormat = options.innerFormat || 'xlsx'; // xlsx | pdf | both

  const { classes } = await resolveScopedClasses(filters, req);
  if (!classes.length) {
    return {
      isDirectArtifact: true,
      buffer: buildZipBuffer([{ name: 'README.txt', data: `No classes matched (${trackId}).\n` }]),
      mimeType: 'application/zip',
      ext: 'zip',
      recordCount: 0
    };
  }

  // Single multi-tab XLSX option — include every checked module with unique <=31-char sheet names
  if (format === 'xlsx' || format === 'excel') {
    const combinedSheets = [];
    const usedNames = new Set();
    const makeSheetName = (base, suffix) => {
      const cleanBase = String(base || 'Class').replace(/[\\/?*[\]:]/g, ' ').trim();
      const sfx = suffix ? ` ${suffix}` : '';
      let name = `${cleanBase.slice(0, Math.max(1, 31 - sfx.length))}${sfx}`;
      let n = 2;
      while (usedNames.has(name.toLowerCase())) {
        const tag = ` (${n++})`;
        name = `${cleanBase.slice(0, Math.max(1, 31 - sfx.length - tag.length))}${sfx}${tag}`;
      }
      usedNames.add(name.toLowerCase());
      return name;
    };
    const moduleDefs = [
      { key: 'monthly', suffix: 'Mo', fn: buildClassMonthlyRegister },
      { key: 'semester', suffix: 'Sem', fn: buildClassSemester },
      { key: 'defaulters', suffix: 'Def', fn: buildClassDefaulters }
    ].filter(m => packModules.includes(m.key));
    const singleMod = moduleDefs.length === 1;
    for (const cls of classes) {
      const subCtx = { ...ctx, filters: { ...filters, classId: String(cls._id) } };
      for (const mod of moduleDefs) {
        const spec = await mod.fn(subCtx);
        if (spec.sheets && spec.sheets[0]) {
          combinedSheets.push({
            ...spec.sheets[0],
            name: makeSheetName(cls.name, singleMod ? '' : mod.suffix),
            title: `${cls.name} — ${spec.title}`
          });
        }
      }
    }
    const buf = await renderXlsxBuffer({
      reportType: 'bulk-class-pack',
      title: 'Bulk Class Registers Workbook',
      headerTier: 1,
      orientation: 'landscape',
      institution, trackId, generatedBy, generatedAt,
      scopeLabel: `${classes.length} Classes`,
      periodLabel: formatPeriodLabel(dateRange),
      sheets: combinedSheets
    });
    return {
      isDirectArtifact: true,
      buffer: buf,
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ext: 'xlsx',
      recordCount: classes.length
    };
  }

  // Default ZIP organized by class folder
  const zipEntries = [];
  const indexRows = [];
  const manifestFiles = [];

  for (let i = 0; i < classes.length; i++) {
    const cls = classes[i];
    const folder = safeSlug(cls.name);
    const subCtx = { ...ctx, filters: { ...filters, classId: String(cls._id) } };
    const createdFiles = [];

    const addModule = async (modKey, label, builderFn) => {
      const spec = await builderFn(subCtx);
      const fullSpec = { ...spec, reportType: `class-${modKey}`, institution, trackId, generatedBy, generatedAt };
      if (innerFormat === 'xlsx' || innerFormat === 'both') {
        const xb = await renderXlsxBuffer(fullSpec);
        const fpath = `${folder}/${label}.xlsx`;
        zipEntries.push({ name: fpath, data: xb });
        manifestFiles.push({ file: fpath, bytes: xb.length, sha256: sha256(xb) });
        createdFiles.push(`${label}.xlsx`);
      }
      if (innerFormat === 'pdf' || innerFormat === 'both') {
        const pb = await renderPdfBuffer(fullSpec);
        const fpath = `${folder}/${label}.pdf`;
        zipEntries.push({ name: fpath, data: pb });
        manifestFiles.push({ file: fpath, bytes: pb.length, sha256: sha256(pb) });
        createdFiles.push(`${label}.pdf`);
      }
    };

    if (packModules.includes('monthly')) await addModule('monthly-register', 'Monthly_Register', buildClassMonthlyRegister);
    if (packModules.includes('semester')) await addModule('semester', 'Semester_Consolidated', buildClassSemester);
    if (packModules.includes('defaulters')) await addModule('defaulters', 'Defaulters_List', buildClassDefaulters);

    indexRows.push([i + 1, cls.name, cls.deptCode || '—', cls.year || '—', cls.sem || '—', cls.advisorTeacherName || '—', createdFiles.join(', ')]);
  }

  const indexXlsx = await renderXlsxBuffer({
    reportType: 'bulk-class-pack',
    title: 'Department Class Pack Index',
    headerTier: 1,
    orientation: 'landscape',
    institution, trackId, generatedBy, generatedAt,
    scopeLabel: `${classes.length} Classes`,
    periodLabel: formatPeriodLabel(dateRange),
    sheets: [{ name: 'Class Pack Index', columns: ['#', 'Class', 'Dept', 'Year', 'Sem', 'Advisor', 'Generated Files'], rows: indexRows }]
  });
  zipEntries.unshift({ name: '00_Department_Index.xlsx', data: indexXlsx });
  manifestFiles.unshift({ file: '00_Department_Index.xlsx', bytes: indexXlsx.length, sha256: sha256(indexXlsx) });

  zipEntries.push({
    name: 'manifest.json',
    data: JSON.stringify({ trackId, reportType: 'bulk-class-pack', generatedAt: (generatedAt || new Date()).toISOString(), generatedBy, classCount: classes.length, packModules, files: manifestFiles }, null, 2)
  });

  return {
    isDirectArtifact: true,
    buffer: buildZipBuffer(zipEntries),
    mimeType: 'application/zip',
    ext: 'zip',
    recordCount: classes.length
  };
}

/**
 * 21. bulk-hod-pack — HOD / Executive Review Pack (Tier 1, ZIP / Consolidated PDF / Consolidated XLSX)
 */
async function buildBulkHodPack(ctx) {
  const { options, format, trackId, institution, generatedBy, generatedAt, dateRange } = ctx;
  const modules = Array.isArray(options.packModules) && options.packModules.length
    ? options.packModules
    : ['dept-summary', 'class-comparison', 'subject-comparison', 'defaulters', 'teacher-workload'];

  const built = [];
  const runMod = async (key, fileStem, fn) => {
    if (!modules.includes(key)) return;
    const spec = await fn(ctx);
    built.push({ key, fileStem, spec: { ...spec, institution, trackId, generatedBy, generatedAt } });
  };

  await runMod('dept-summary', '01_Department_Executive_Summary', buildDeptSummary);
  await runMod('class-comparison', '02_Class_Comparison', buildDeptClassComparison);
  await runMod('subject-comparison', '03_Subject_Comparison', buildDeptSubjectComparison);
  await runMod('defaulters', '04_Consolidated_Defaulters', buildClassDefaulters);
  await runMod('teacher-workload', '05_Faculty_Workload_Summary', buildTeacherSummary);
  await runMod('teacher-audit', '06_Faculty_Marking_Audit', buildTeacherAttendanceAnalysis);

  const totalRecords = built.reduce((a, b) => a + (Number(b.spec.recordCount) || 0), 0);

  if (format === 'pdf') {
    const pdfBuf = await renderPdfBuffer(built.map(b => b.spec));
    return { isDirectArtifact: true, buffer: pdfBuf, mimeType: 'application/pdf', ext: 'pdf', recordCount: totalRecords };
  }

  if (format === 'xlsx' || format === 'excel') {
    const allSheets = [];
    built.forEach(b => {
      (b.spec.sheets || []).forEach(sh => {
        allSheets.push({ ...sh, name: `${b.fileStem.slice(0, 2)} ${sh.name}`.slice(0, 31) });
      });
    });
    const xBuf = await renderXlsxBuffer({
      reportType: 'bulk-hod-pack',
      title: 'HOD Department Executive Pack',
      headerTier: 1,
      orientation: 'landscape',
      institution, trackId, generatedBy, generatedAt,
      scopeLabel: `${built.length} Governance Modules`,
      periodLabel: formatPeriodLabel(dateRange),
      sheets: allSheets
    });
    return { isDirectArtifact: true, buffer: xBuf, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx', recordCount: totalRecords };
  }

  // Default ZIP with both PDF + XLSX per module + manifest.json
  const zipEntries = [];
  const manifestFiles = [];
  for (const b of built) {
    const [pb, xb] = await Promise.all([renderPdfBuffer(b.spec), renderXlsxBuffer(b.spec)]);
    zipEntries.push({ name: `pdf/${b.fileStem}.pdf`, data: pb });
    zipEntries.push({ name: `excel/${b.fileStem}.xlsx`, data: xb });
    manifestFiles.push({ file: `pdf/${b.fileStem}.pdf`, bytes: pb.length, sha256: sha256(pb) });
    manifestFiles.push({ file: `excel/${b.fileStem}.xlsx`, bytes: xb.length, sha256: sha256(xb) });
  }
  zipEntries.push({
    name: 'manifest.json',
    data: JSON.stringify({ trackId, reportType: 'bulk-hod-pack', generatedAt: (generatedAt || new Date()).toISOString(), generatedBy, modules, files: manifestFiles }, null, 2)
  });

  return {
    isDirectArtifact: true,
    buffer: buildZipBuffer(zipEntries),
    mimeType: 'application/zip',
    ext: 'zip',
    recordCount: totalRecords
  };
}

module.exports = {
  buildBulkParentPack,
  buildBulkClassPack,
  buildBulkHodPack
};
