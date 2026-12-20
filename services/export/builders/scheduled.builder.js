'use strict';

const crypto = require('crypto');
const M = require('../../../models');
const { buildZipBuffer } = require('../../../utils/zipBuilder');
const { renderXlsxBuffer } = require('../renderers/xlsx.renderer');
const { renderPdfBuffer } = require('../renderers/pdf.renderer');
const {
  safeDateStr,
  formatPeriodLabel,
  calcPct,
  calcRecoveryClasses,
  resolveScopedClasses,
  buildClassAttendanceKeys,
  resolveScopedStudents,
  getStudentComplianceMaps,
  summarizeStudentAttendance
} = require('./helpers');
const { buildClassSemester, buildClassDefaulters } = require('./class.builder');
const { buildDeptSummary } = require('./dept.builder');
const { buildTeacherSummary, buildTeacherAttendanceAnalysis } = require('./teacher.builder');

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * 22. scheduled-weekly-attendance — Weekly Attendance Digest (Tier 2)
 */
async function buildScheduledWeeklyAttendance(ctx) {
  const { filters, options, dateRange, req } = ctx;
  const threshold = Number(options.threshold) || 75;
  const endDateStr = options.date || dateRange?.end || safeDateStr(new Date());
  const endDt = new Date(`${endDateStr}T23:59:59.999Z`);
  const startDt = new Date(endDt.getTime() - 6 * 24 * 60 * 60 * 1000);
  startDt.setUTCHours(0, 0, 0, 0);
  const weekLabel = `${safeDateStr(startDt)} to ${safeDateStr(endDt)}`;

  const [{ classes, byKey: classByKey }, { students }] = await Promise.all([
    resolveScopedClasses(filters, req),
    resolveScopedStudents(filters, {}, req)
  ]);

  const classKeys = buildClassAttendanceKeys(classes);
  const [attDocs, { attMap, adjMap }] = await Promise.all([
    M.ClassAttendance.find({
      ...(classKeys.length ? { classId: { $in: classKeys } } : {}),
      date: { $gte: startDt, $lte: endDt }
    }).sort({ date: -1 }).limit(2000).lean(),
    getStudentComplianceMaps(students, filters.semester)
  ]);

  const classAgg = new Map();
  classes.forEach(c => classAgg.set(c.name, { cls: c, sessions: 0, finalized: 0, sp: 0, pres: 0 }));
  const unmarkedRows = [];

  attDocs.forEach(doc => {
    const cls = classByKey.get(String(doc.classId || ''));
    const cName = cls?.name || String(doc.classId || 'Class');
    if (!classAgg.has(cName)) classAgg.set(cName, { cls, sessions: 0, finalized: 0, sp: 0, pres: 0 });
    const ag = classAgg.get(cName);
    (doc.periods || []).forEach(p => {
      ag.sessions++;
      if (doc.isFinalized) ag.finalized++;
      else unmarkedRows.push([safeDateStr(doc.date), cName, `P${p.periodNumber || 1}`, p.subjectTrackId || '—', p.markedBy || '—', 'Not Finalized']);
      (p.records || []).forEach(r => {
        ag.sp++;
        if (r.status === 'P') ag.pres++;
      });
    });
  });

  const kpiRows = [];
  let idx = 1;
  classAgg.forEach((ag, cName) => {
    const avg = calcPct(ag.pres, ag.sp);
    const finPct = ag.sessions > 0 ? calcPct(ag.finalized, ag.sessions) : 0;
    kpiRows.push([idx++, cName, ag.cls?.deptCode || '—', ag.cls?.advisorTeacherName || '—', ag.sessions, `${finPct}%`, `${avg}%`]);
  });

  const atRiskRows = [];
  students.forEach(s => {
    const sum = summarizeStudentAttendance(s, attMap.get(s._trackKey), adjMap.get(s._trackKey) || 0, filters.semester);
    if (sum.finalPct < threshold) {
      atRiskRows.push([
        atRiskRows.length + 1,
        s.registerNo || s._trackKey,
        s.fullName || '—',
        s._className,
        `${sum.finalPct}%`,
        calcRecoveryClasses(sum.held, sum.attended, threshold)
      ]);
    }
  });
  atRiskRows.sort((a, b) => parseFloat(a[4]) - parseFloat(b[4]));

  return {
    title: 'Weekly Attendance Digest',
    headerTier: 2,
    orientation: 'portrait',
    scopeLabel: filters.classId ? (classes[0]?.name || 'Class') : `${classes.length} Classes`,
    periodLabel: weekLabel,
    kpis: [
      { label: 'Week Window', value: weekLabel },
      { label: 'Classes', value: classes.length },
      { label: 'Unfinalized', value: unmarkedRows.length },
      { label: `At-Risk (<${threshold}%)`, value: atRiskRows.length }
    ],
    sheets: [
      { name: 'Weekly KPIs', pdfTitle: 'Class-Wise Weekly Summary', columns: ['#', 'Class', 'Dept', 'Advisor', 'Sessions', 'Finalized %', 'Weekly Avg %'], rows: kpiRows, pctCols: [6], threshold },
      { name: 'Unfinalized Sessions', pdfTitle: 'Unfinalized / Pending Sessions', columns: ['Date', 'Class', 'Period', 'Subject', 'Marked By', 'Status'], rows: unmarkedRows.slice(0, 150), emptyMessage: 'All sessions this week are finalized.' },
      { name: 'At-Risk Students', pdfTitle: `Students Below ${threshold}%`, columns: ['#', 'Register No', 'Student Name', 'Class', 'Current %', 'Recover Classes'], rows: atRiskRows.slice(0, 150), pctCols: [4], threshold }
    ],
    recordCount: Math.max(kpiRows.length, atRiskRows.length)
  };
}

/**
 * 23. scheduled-monthly-defaulters — Monthly Defaulters Dispatch (Tier 1)
 */
async function buildScheduledMonthlyDefaulters(ctx) {
  const { filters, options, dateRange, req } = ctx;
  const threshold = Number(options.threshold) || 75;
  const monthStr = options.month || filters.month || (dateRange?.start ? String(dateRange.start).slice(0, 7) : safeDateStr(new Date()).slice(0, 7));
  const toggles = options.toggles || {};

  const { students } = await resolveScopedStudents(filters, {}, req);
  const { attMap, adjMap } = await getStudentComplianceMaps(students, filters.semester);

  const rows = [];
  students.forEach(s => {
    const sum = summarizeStudentAttendance(s, attMap.get(s._trackKey), adjMap.get(s._trackKey) || 0, filters.semester);
    if (sum.finalPct >= threshold) return;
    const shortage = Math.round((threshold - sum.finalPct) * 10) / 10;
    const recovery = calcRecoveryClasses(sum.held, sum.attended, threshold);
    const escalation = sum.finalPct < Math.max(0, threshold - 15)
      ? 'HOD Meet Required'
      : (sum.finalPct < Math.max(0, threshold - 7) ? 'Parent Call' : 'Advisor Warning');

    const r = [
      0,
      s.registerNo || s._trackKey,
      s.fullName || '—',
      s._className,
      s._advisor,
      sum.held,
      sum.attended,
      `${sum.finalPct}%`,
      `-${shortage}%`,
      recovery,
      escalation
    ];
    if (toggles.includeGuardian !== false) r.push(s._guardian.name);
    rows.push(r);
  });

  rows.sort((a, b) => parseFloat(a[7]) - parseFloat(b[7]));
  rows.forEach((r, idx) => { r[0] = idx + 1; });

  const cols = ['#', 'Register No', 'Student Name', 'Class', 'Advisor', 'Held', 'Attended', 'Cumul %', 'Shortage %', 'Recover', 'Escalation Tier'];
  if (toggles.includeGuardian !== false) cols.push('Guardian Name');

  return {
    title: `Monthly Defaulters Notice (${monthStr})`,
    headerTier: 1,
    orientation: 'landscape',
    scopeLabel: `${rows.length} Defaulters (< ${threshold}%)`,
    periodLabel: monthStr,
    metaPairs: [
      ['Month', monthStr],
      ['Threshold', `< ${threshold}%`],
      ['Total Flagged', String(rows.length)]
    ],
    kpis: [
      { label: 'Total Flagged', value: rows.length },
      { label: 'HOD Meet', value: rows.filter(r => r[10] === 'HOD Meet Required').length },
      { label: 'Parent Call', value: rows.filter(r => r[10] === 'Parent Call').length },
      { label: 'Warning', value: rows.filter(r => r[10] === 'Advisor Warning').length }
    ],
    signatures: ['Class Advisor', 'Head of Department'],
    sheets: [{
      name: `Defaulters ${monthStr}`,
      columns: cols,
      rows,
      pctCols: [7],
      threshold,
      emptyMessage: `No students fell below ${threshold}% for ${monthStr}.`
    }],
    recordCount: rows.length
  };
}

/**
 * 24. scheduled-semester-archive — Semester End Archive (Tier 1, ZIP with Archive_Certificate.pdf + SHA-256 manifest, or XLSX)
 */
async function buildScheduledSemesterArchive(ctx) {
  const { filters, options, format, trackId, institution, generatedBy, generatedAt, req } = ctx;
  const semVal = filters.semester || options.semester || 'Current';
  const acadYear = filters.academicYear || options.academicYear || new Date().getFullYear();
  const modules = Array.isArray(options.packModules) && options.packModules.length
    ? options.packModules
    : ['semester-matrices', 'eligibility-list', 'dept-summary', 'faculty-workload', 'marking-audit'];

  const { classes } = await resolveScopedClasses(filters, req);

  const builtModules = [];
  if (modules.includes('dept-summary')) {
    builtModules.push({ stem: '01_Department_Executive_Summary', spec: { ...(await buildDeptSummary(ctx)), institution, trackId, generatedBy, generatedAt } });
  }
  if (modules.includes('eligibility-list')) {
    builtModules.push({ stem: '02_Exam_Eligibility_Defaulters', spec: { ...(await buildClassDefaulters(ctx)), institution, trackId, generatedBy, generatedAt } });
  }
  if (modules.includes('faculty-workload')) {
    builtModules.push({ stem: '03_Faculty_Workload_Summary', spec: { ...(await buildTeacherSummary(ctx)), institution, trackId, generatedBy, generatedAt } });
  }
  if (modules.includes('marking-audit')) {
    builtModules.push({ stem: '04_Faculty_Marking_Compliance', spec: { ...(await buildTeacherAttendanceAnalysis(ctx)), institution, trackId, generatedBy, generatedAt } });
  }
  if (modules.includes('semester-matrices')) {
    for (const cls of classes.slice(0, 25)) {
      const subSpec = await buildClassSemester({ ...ctx, filters: { ...filters, classId: String(cls._id) } });
      builtModules.push({
        stem: `matrices/${String(cls.name || cls._id).replace(/[^A-Za-z0-9._-]+/g, '_')}_Semester_Matrix`,
        spec: { ...subSpec, institution, trackId, generatedBy, generatedAt }
      });
    }
  }

  const totalRecords = builtModules.reduce((a, b) => a + (Number(b.spec.recordCount) || 0), 0);

  if (format === 'xlsx' || format === 'excel') {
    const sheets = [];
    builtModules.forEach((m, i) => {
      const firstSh = m.spec.sheets && m.spec.sheets[0];
      if (firstSh) sheets.push({ ...firstSh, name: `${i + 1}_${firstSh.name}`.slice(0, 31) });
    });
    const xBuf = await renderXlsxBuffer({
      reportType: 'scheduled-semester-archive',
      title: `Semester End Archive (AY ${acadYear} · Sem ${semVal})`,
      headerTier: 1,
      orientation: 'landscape',
      institution, trackId, generatedBy, generatedAt,
      scopeLabel: `AY ${acadYear} · Sem ${semVal}`,
      periodLabel: `Semester ${semVal}`,
      signatures: ['Class Advisor', 'Head of Department', 'Principal'],
      sheets
    });
    return { isDirectArtifact: true, buffer: xBuf, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx', recordCount: totalRecords };
  }

  // Default ZIP with PDFs + XLSX + Archive_Certificate.pdf + manifest.json (SHA-256 verified)
  const zipEntries = [];
  const manifestFiles = [];

  for (const m of builtModules) {
    const [pb, xb] = await Promise.all([renderPdfBuffer(m.spec), renderXlsxBuffer(m.spec)]);
    zipEntries.push({ name: `${m.stem}.pdf`, data: pb });
    zipEntries.push({ name: `${m.stem}.xlsx`, data: xb });
    manifestFiles.push({ file: `${m.stem}.pdf`, bytes: pb.length, sha256: sha256(pb) });
    manifestFiles.push({ file: `${m.stem}.xlsx`, bytes: xb.length, sha256: sha256(xb) });
  }

  const certSpec = {
    reportType: 'scheduled-semester-archive',
    title: 'Semester Archive Verification Certificate',
    headerTier: 1,
    orientation: 'portrait',
    institution, trackId, generatedBy, generatedAt,
    scopeLabel: `Academic Year ${acadYear} · Semester ${semVal}`,
    periodLabel: `Semester ${semVal} Archive`,
    metaPairs: [
      ['Academic Year', String(acadYear)],
      ['Semester', String(semVal)],
      ['Files Archived', String(manifestFiles.length)],
      ['Master Track ID', trackId]
    ],
    letterLines: [
      { text: 'OFFICIAL ARCHIVAL INTEGRITY STATEMENT', bold: true, size: 10 },
      { text: `This archive package was generated by Muster Academic Management under unique Track ID ${trackId}. Every included PDF and Excel ledger below is cryptographically hashed (SHA-256) for accreditation and audit verification.`, size: 8.8, gap: 6 }
    ],
    sheets: [{
      name: 'Archive Manifest',
      columns: ['#', 'Archived File Path', 'Size (Bytes)', 'SHA-256 Digest (Prefix)'],
      rows: manifestFiles.map((f, i) => [i + 1, f.file, f.bytes, f.sha256.slice(0, 24) + '…'])
    }],
    signatures: ['Class Advisor', 'Head of Department', 'Principal']
  };
  const certPdf = await renderPdfBuffer(certSpec);
  zipEntries.unshift({ name: '00_Archive_Certificate.pdf', data: certPdf });

  zipEntries.push({
    name: 'manifest.json',
    data: JSON.stringify({
      trackId,
      reportType: 'scheduled-semester-archive',
      academicYear: acadYear,
      semester: semVal,
      generatedAt: (generatedAt || new Date()).toISOString(),
      generatedBy,
      fileCount: manifestFiles.length + 1,
      files: [{ file: '00_Archive_Certificate.pdf', bytes: certPdf.length, sha256: sha256(certPdf) }, ...manifestFiles]
    }, null, 2)
  });

  return {
    isDirectArtifact: true,
    buffer: buildZipBuffer(zipEntries),
    mimeType: 'application/zip',
    ext: 'zip',
    recordCount: Math.max(totalRecords, manifestFiles.length)
  };
}

module.exports = {
  buildScheduledWeeklyAttendance,
  buildScheduledMonthlyDefaulters,
  buildScheduledSemesterArchive
};
