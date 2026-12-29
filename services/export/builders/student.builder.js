'use strict';

const M = require('../../../models');
const {
  safeDateStr,
  parseDateBounds,
  formatPeriodLabel,
  calcPct,
  formatPct,
  formatTitleCase,
  formatResidency,
  formatYearLabel,
  formatSemLabel,
  formatShortDate,
  formatDateListCompact,
  lookupSubjectDoc,
  formatSubjectComponent,
  getStandingLabel,
  resolveScopedStudents,
  buildClassAttendanceKeys,
  getSubjectAndTeacherMaps,
  getStudentComplianceMaps,
  summarizeStudentAttendance,
  inSemester
} = require('./helpers');

/**
 * 1. student-complete — Complete Student Profile & Attendance (Tier 1)
 */
async function buildStudentComplete(ctx) {
  const { filters, options, dateRange, req } = ctx;
  const threshold = Number(options.threshold) || 75;
  const semFilter = filters.semester || options.semester || '';
  const toggles = options.toggles || {};

  const { students } = await resolveScopedStudents(filters, options, req);
  const student = students[0];
  if (!student) {
    return {
      title: 'Complete Student Profile & Attendance',
      headerTier: 1,
      orientation: 'portrait',
      scopeLabel: 'No student matched',
      periodLabel: formatPeriodLabel(dateRange),
      sheets: [{ name: 'Student Profile', columns: ['Field', 'Value'], rows: [], emptyMessage: 'Please select a valid student.' }],
      recordCount: 0
    };
  }

  const [{ subjectMap }, { attMap, adjMap, odMap, leaveMap }] = await Promise.all([
    getSubjectAndTeacherMaps(),
    getStudentComplianceMaps([student], semFilter)
  ]);

  const att = attMap.get(student._trackKey);
  const deltaPct = adjMap.get(student._trackKey) || 0;
  const ods = odMap.get(student._trackKey) || [];
  const leaves = leaveMap.get(student._trackKey) || [];
  const summary = summarizeStudentAttendance(student, att, deltaPct, semFilter);

  const yearLabel = formatYearLabel(student._year);
  const semLabel = formatSemLabel(student._sem);
  const residencyLabel = formatResidency(student.residency);
  const courseTypeRaw = String(student.courseType || '').trim();
  const courseResidency = (courseTypeRaw && courseTypeRaw.toLowerCase() !== 'none')
    ? `${courseTypeRaw} · ${residencyLabel}`
    : residencyLabel;
  const statusLabel = formatTitleCase(student.status, 'Active');
  const trustBandLabel = student.trust ? formatTitleCase(student.trust.band, 'Normal') : 'Normal';
  const trustDisplay = student.trust
    ? `${student.trust.score ?? '—'} (${trustBandLabel})${student.trust.lockedUntil ? ' · Locked' : ''}`
    : '—';
  const deptDisplay = `${student._deptName}${student._deptCode ? ` (${student._deptCode})` : ''}`;
  const batchYearSem = `${student._batch || '—'} / ${yearLabel} / ${semLabel}`;
  const overallStanding = getStandingLabel(summary.finalPct, threshold);
  const overallTone = overallStanding === 'Eligible' ? 'ok' : (overallStanding === 'Condonation' ? 'warn' : 'danger');

  const profileRows = [
    ['Register No', student.registerNo || '—'],
    ['Roll No', student.rollNo || '—'],
    ['Student Track ID', student._trackKey],
    ['Full Name', student.fullName || '—'],
    ['Gender', formatTitleCase(student.gender, '—')],
    ['Department', deptDisplay],
    ['Class / Section', student._className],
    ['Batch / Year / Sem', batchYearSem],
    ['Course / Residency', courseResidency],
    ['Class Advisor', student._advisor],
    ['Class Representative', student.isRep ? 'Yes' : 'No'],
    ['Account Status', statusLabel]
  ];

  const profileGridItems = [
    { label: 'Register No', value: student.registerNo || '—', bold: true },
    { label: 'Student Track ID', value: student._trackKey },
    { label: 'Full Name', value: student.fullName || '—', bold: true },
    { label: 'Roll No', value: student.rollNo || '—' },
    { label: 'Department', value: deptDisplay },
    { label: 'Gender', value: formatTitleCase(student.gender, '—') },
    { label: 'Class / Section', value: student._className },
    { label: 'Batch / Year / Sem', value: batchYearSem },
    { label: 'Course / Residency', value: courseResidency },
    { label: 'Class Advisor', value: student._advisor },
    { label: 'Class Rep', value: student.isRep ? 'Yes' : 'No' },
    { label: 'Account Status', value: statusLabel }
  ];

  if (toggles.includeGuardians !== false) {
    const gs = Array.isArray(student.guardians) ? student.guardians : [];
    if (gs.length) {
      gs.forEach((g, idx) => {
        const gLabel = idx === 0 ? 'Primary Guardian' : `Guardian ${idx + 1}`;
        const gVal = `${g.name || '—'} (${formatTitleCase(g.relation, 'Guardian')})`;
        profileRows.push([gLabel, gVal]);
        profileGridItems.push({ label: gLabel, value: gVal, fullWidth: true });
      });
    } else {
      profileRows.push(['Primary Guardian', 'Not on file']);
      profileGridItems.push({ label: 'Primary Guardian', value: 'Not on file' });
    }
  }

  if (toggles.includeTrust !== false && student.trust) {
    profileRows.push(['Trust Score & Band', trustDisplay]);
    profileGridItems.push({ label: 'Trust Score & Band', value: trustDisplay });
  }

  const subjectRows = summary.bySubject.map((sub, i) => {
    const sDoc = lookupSubjectDoc(subjectMap, sub.subjectTrackId);
    const courseCode = sDoc.courseCode || sDoc.code || sub.subjectTrackId || '—';
    const subjectName = sDoc.name || sDoc.shortForm || sub.subjectTrackId || '—';
    const component = formatSubjectComponent(sDoc, sub.subjectTrackId || courseCode);
    const pctNum = Number(sub.pct) || 0;
    return [
      i + 1,
      courseCode,
      subjectName,
      component,
      sub.sem || student._sem || '—',
      sub.held,
      sub.attended,
      Math.max(0, sub.held - sub.attended),
      formatPct(pctNum),
      getStandingLabel(pctNum, threshold)
    ];
  });

  const odLeaveRows = [
    ...ods.map(o => {
      const ev = o.eventDetails || {};
      const reasonTxt = [ev.name, ev.organizer].filter(Boolean).join(' - ') || ev.subType || o.reason || o.eventName || '—';
      const datesTxt = Array.isArray(o.dates) && o.dates.length
        ? formatDateListCompact(o.dates)
        : (ev.startDate && ev.endDate ? formatDateListCompact([ev.startDate, ev.endDate]) : formatShortDate(o.createdAt));
      return [
        'OD Request',
        o.requestId || o.trackId || '—',
        datesTxt,
        o.daysCount || (o.dates?.length || 1),
        formatTitleCase(o.status, 'Approved'),
        reasonTxt
      ];
    }),
    ...leaves.map(l => {
      const datesTxt = (l.fromDate && l.toDate && l.fromDate !== l.toDate)
        ? `${formatShortDate(l.fromDate)} – ${formatShortDate(l.toDate)}`
        : formatShortDate(l.fromDate || l.toDate);
      return [
        l.category === 'Permission' ? 'Permission' : 'Leave Request',
        l.requestId || '—',
        datesTxt,
        l.daysCount || 1,
        formatTitleCase(l.status, 'Approved'),
        l.reason || l.leaveType || '—'
      ];
    })
  ];

  const subjectCols = ['#', 'Code', 'Subject Name', 'Component', 'Sem', 'Held', 'Attended', 'Absent', 'Attendance %', 'Standing'];
  const subjectSummaryRow = ['', 'TOTAL', `${subjectRows.length} Subjects`, '', '', summary.held, summary.attended, summary.absent, formatPct(summary.finalPct), overallStanding];
  const odCols = ['Type', 'Request ID', 'Dates', 'Days', 'Status', 'Reason / Event'];

  const sheets = [
    {
      name: 'Profile & Summary',
      pdfTitle: 'Student Profile Details',
      columns: ['Field', 'Value'],
      rows: profileRows,
      autoFilter: false,
      colWidths: [26, 52]
    },
    {
      name: 'Subject Breakdown',
      pdfTitle: 'Subject-Wise Attendance Breakdown',
      columns: ['#', 'Course Code', 'Subject Name', 'Component', 'Sem', 'Held', 'Attended', 'Absent', 'Attendance %', 'Standing'],
      rows: subjectRows,
      pctCols: [8],
      threshold,
      summaryRow: subjectSummaryRow
    }
  ];

  const pdfSections = [
    {
      kind: 'kv-grid',
      title: 'Student Profile Details',
      meta: `${student._deptCode || student._deptName} · ${student._className}`,
      items: profileGridItems
    },
    {
      title: 'Subject-Wise Attendance Breakdown',
      meta: `${subjectRows.length} Subjects · Min ${threshold}% Required`,
      columns: subjectCols,
      colWeights: [4, 11, 33, 12, 5, 6, 9, 8.5, 13, 17.5],
      colAligns: ['center', 'left', 'left', 'center', 'center', 'right', 'right', 'right', 'right', 'center'],
      statusCol: 9,
      rows: subjectRows,
      summaryRow: subjectSummaryRow
    }
  ];

  if (toggles.includeOdLeave !== false) {
    sheets.push({
      name: 'OD & Leave Log',
      pdfTitle: 'Approved OD & Leave History',
      columns: odCols,
      rows: odLeaveRows,
      emptyMessage: 'No approved OD or Leave requests recorded.'
    });
    pdfSections.push({
      title: 'Approved OD & Leave History',
      meta: `${odLeaveRows.length} Approved`,
      columns: odCols,
      colWeights: [13, 18, 22, 7, 11, 29],
      colAligns: ['left', 'left', 'left', 'center', 'center', 'left'],
      statusCol: 4,
      rows: odLeaveRows,
      emptyMessage: 'No approved OD or Leave requests recorded.'
    });
  }

  return {
    title: 'Complete Student Profile & Attendance',
    headerTier: 1,
    orientation: 'portrait',
    scopeLabel: `${student.fullName} (${student.registerNo || student._trackKey})`,
    periodLabel: formatPeriodLabel(dateRange),
    metaPairs: [
      ['Student', `${student.fullName} (${student.registerNo || '—'})`],
      ['Class', student._className],
      ['Dept', student._deptCode || student._deptName],
      ['Batch / Sem', `${student._batch || '—'} / ${semLabel}`]
    ],
    kpis: [
      { label: 'Overall %', value: formatPct(summary.finalPct), tone: overallTone },
      { label: 'Periods Held', value: summary.held },
      { label: 'Attended', value: summary.attended },
      { label: 'Adj. %', value: `${summary.deltaPct >= 0 ? '+' : ''}${summary.deltaPct}%` },
      { label: 'Standing', value: overallStanding, tone: overallTone }
    ],
    signatures: ['Class Advisor', 'Head of Department'],
    signatureSubs: [student._advisor && student._advisor !== '—' ? student._advisor : '', ''],
    sheets,
    pdfSections,
    recordCount: Math.max(1, subjectRows.length)
  };
}

/**
 * 2. student-summary — Student Attendance Summary (Tier 2)
 */
async function buildStudentSummary(ctx) {
  const { filters, options, dateRange, req } = ctx;
  const threshold = Number(options.threshold) || 75;
  const semFilter = filters.semester || options.semester || '';
  const extraCols = Array.isArray(options.columns) ? options.columns : [];
  const sortBy = options.sortBy || 'registerNo';

  const { students } = await resolveScopedStudents(filters, options, req);
  const { attMap, adjMap, odMap, leaveMap } = await getStudentComplianceMaps(students, semFilter);

  const enriched = students.map(s => {
    const summary = summarizeStudentAttendance(s, attMap.get(s._trackKey), adjMap.get(s._trackKey) || 0, semFilter);
    const odDays = (odMap.get(s._trackKey) || []).reduce((a, o) => a + (Number(o.daysCount) || 1), 0);
    const leaveDays = (leaveMap.get(s._trackKey) || []).reduce((a, l) => a + (Number(l.daysCount) || 1), 0);
    return { s, summary, odDays, leaveDays };
  });

  if (sortBy === 'pct_asc') enriched.sort((a, b) => a.summary.finalPct - b.summary.finalPct);
  else if (sortBy === 'pct_desc') enriched.sort((a, b) => b.summary.finalPct - a.summary.finalPct);
  else enriched.sort((a, b) => String(a.s.registerNo || '').localeCompare(String(b.s.registerNo || '')));

  const columns = ['#', 'Register No', 'Roll No', 'Student Name', 'Class', 'Sem', 'Held', 'Present', 'Absent', 'OD Days', 'Leave Days', 'Adj. %', 'Final %', 'Standing'];
  const pctColIdx = 12;
  if (extraCols.includes('residency')) columns.push('Residency');
  if (extraCols.includes('gender')) columns.push('Gender');
  if (extraCols.includes('trustBand')) columns.push('Trust Band');

  const rows = enriched.map(({ s, summary, odDays, leaveDays }, idx) => {
    const r = [
      idx + 1,
      s.registerNo || s._trackKey,
      s.rollNo || '—',
      s.fullName || '—',
      s._className,
      s._sem || '—',
      summary.held,
      summary.attended,
      summary.absent,
      odDays,
      leaveDays,
      summary.deltaPct ? `${summary.deltaPct > 0 ? '+' : ''}${summary.deltaPct}%` : '0%',
      formatPct(summary.finalPct),
      getStandingLabel(summary.finalPct, threshold)
    ];
    if (extraCols.includes('residency')) r.push(formatResidency(s.residency));
    if (extraCols.includes('gender')) r.push(formatTitleCase(s.gender));
    if (extraCols.includes('trustBand')) r.push(formatTitleCase(s.trust?.band, 'Normal'));
    return r;
  });

  const avgPct = enriched.length
    ? Math.round((enriched.reduce((a, x) => a + x.summary.finalPct, 0) / enriched.length) * 10) / 10
    : 0;
  const eligible = enriched.filter(x => x.summary.finalPct >= threshold).length;
  const shortage = enriched.length - eligible;

  return {
    title: 'Student Attendance Summary',
    headerTier: 2,
    orientation: 'landscape',
    scopeLabel: filters.classId ? (students[0]?._className || 'Selected Class') : (filters.departmentId || filters.deptId ? (students[0]?._deptName || 'Department') : 'All Scoped Students'),
    periodLabel: formatPeriodLabel(dateRange),
    kpis: [
      { label: 'Total Students', value: enriched.length },
      { label: 'Average %', value: `${avgPct}%` },
      { label: `Eligible (≥${threshold}%)`, value: eligible },
      { label: `Shortage (<${threshold}%)`, value: shortage }
    ],
    sheets: [{
      name: 'Attendance Summary',
      columns,
      rows,
      pctCols: [pctColIdx],
      threshold,
      freezeCols: 4,
      summaryRow: ['', 'SUMMARY', '', `${enriched.length} Students`, '', '', '', '', '', '', '', '', `${avgPct}%`, `${eligible} Eligible / ${shortage} Shortage`]
    }],
    recordCount: rows.length
  };
}

/**
 * 3. student-subject-history — Student Subject-Wise Period Audit (Tier 2)
 */
async function buildStudentSubjectHistory(ctx) {
  const { filters, options, dateRange, req } = ctx;
  const toggles = options.toggles || {};
  const statusFilter = options.attendanceStatus || 'all';

  const { students } = await resolveScopedStudents(filters, options, req);
  const student = students[0];
  if (!student) {
    return {
      title: 'Student Subject-Wise Attendance History',
      headerTier: 2,
      orientation: 'landscape',
      scopeLabel: 'No student matched',
      periodLabel: formatPeriodLabel(dateRange),
      sheets: [{ name: 'Period History', columns: ['Date', 'Period', 'Subject', 'Status'], rows: [] }],
      recordCount: 0
    };
  }

  const { subjectMap, teacherMap } = await getSubjectAndTeacherMaps();
  const { start, end } = parseDateBounds(dateRange);
  const classKeys = student._class ? buildClassAttendanceKeys([student._class]) : [String(student.classId || '')];

  const attQuery = { classId: { $in: classKeys.filter(Boolean) } };
  if (start || end) {
    attQuery.date = {};
    if (start) attQuery.date.$gte = start;
    if (end) attQuery.date.$lte = end;
  }

  const sessions = await M.ClassAttendance.find(await inSemester(attQuery, filters)).sort({ date: -1 }).limit(1500).lean();
  const studentKeys = new Set([student._trackKey, String(student._id), student.registerNo].filter(Boolean));
  const subjFilter = String(filters.subjectId || '').trim();

  const detailRows = [];
  const rollupMap = new Map();

  sessions.forEach(doc => {
    const dStr = safeDateStr(doc.date);
    const dayName = doc.date ? new Date(doc.date).toLocaleDateString('en-US', { weekday: 'short' }) : '';
    (doc.periods || []).forEach(p => {
      const rec = (p.records || []).find(r => studentKeys.has(String(r.studentTrackId)));
      if (!rec) return;

      const sDoc = lookupSubjectDoc(subjectMap, p.subjectTrackId);
      if (subjFilter && String(sDoc._id || '') !== subjFilter && String(p.subjectTrackId || '') !== subjFilter) return;

      const isOdOrLeave = Boolean(rec.reason === 'od' || rec.reason === 'leave' || rec.source?.type);
      if (statusFilter === 'absent' && rec.status !== 'AB') return;
      if (statusFilter === 'od_leave' && !isOdOrLeave) return;

      const tDoc = teacherMap.get(String(p.teacherTrackId || p.markedBy)) || {};
      const schedDoc = p.scheduledTeacherTrackId ? (teacherMap.get(String(p.scheduledTeacherTrackId)) || {}) : null;
      const isSub = p.source?.via === 'substitution' || (schedDoc && schedDoc.trackId && schedDoc.trackId !== tDoc.trackId);

      const subjCode = sDoc.courseCode || sDoc.code || p.subjectTrackId || '—';
      const subjName = sDoc.name || sDoc.shortForm || p.subjectTrackId || '—';

      const rKey = subjCode;
      if (!rollupMap.has(rKey)) rollupMap.set(rKey, { code: subjCode, name: subjName, held: 0, present: 0, absent: 0, od: 0, leave: 0 });
      const agg = rollupMap.get(rKey);
      agg.held++;
      if (rec.status === 'P') agg.present++;
      else agg.absent++;
      if (rec.reason === 'od') agg.od++;
      if (rec.reason === 'leave') agg.leave++;

      const row = [
        dStr,
        dayName,
        Array.isArray(p.periodNumbers) && p.periodNumbers.length ? `P${p.periodNumbers.join(',P')}` : `P${p.periodNumber || 1}`,
        subjCode,
        subjName,
        tDoc.fullName || p.markedBy || '—',
        isSub ? `Sub (${schedDoc?.fullName || 'Scheduled'})` : 'Direct',
        rec.status === 'P' ? 'Present' : 'Absent',
        rec.reason ? String(rec.reason).toUpperCase() : '—',
        rec.source?.type || '—'
      ];
      if (toggles.showMethodAndTopic !== false) {
        row.push(p.source?.method || 'Manual');
        row.push(p.topic || '—');
        row.push(rec.locked ? 'Locked' : 'Open');
      }
      detailRows.push(row);
    });
  });

  const detailCols = ['Date', 'Day', 'Period', 'Code', 'Subject', 'Faculty', 'Via', 'Status', 'Reason', 'Source'];
  if (toggles.showMethodAndTopic !== false) detailCols.push('Method', 'Topic Covered', 'Lock');

  const rollupRows = [...rollupMap.values()].map((x, idx) => [
    idx + 1, x.code, x.name, x.held, x.present, x.absent, x.od, x.leave, formatPct(calcPct(x.present, x.held))
  ]);

  return {
    title: 'Student Subject-Wise Attendance History',
    headerTier: 2,
    orientation: 'landscape',
    scopeLabel: `${student.fullName} (${student.registerNo || student._trackKey}) · ${student._className}`,
    periodLabel: formatPeriodLabel(dateRange),
    kpis: [
      { label: 'Sessions Logged', value: detailRows.length },
      { label: 'Subjects', value: rollupRows.length },
      { label: 'Class', value: student._className }
    ],
    sheets: [
      { name: 'Period Audit Log', pdfTitle: 'Chronological Period Log', columns: detailCols, rows: detailRows },
      { name: 'Subject Rollup', pdfTitle: 'Subject Rollup', columns: ['#', 'Code', 'Subject', 'Held', 'Present', 'Absent', 'OD', 'Leave', 'Attendance %'], rows: rollupRows, pctCols: [8] }
    ],
    recordCount: detailRows.length
  };
}

/**
 * Helper to build a single student's Parent Official Report spec (reused by Card #4 and Card #19 Bulk Pack).
 */
function buildSingleParentReportSpec(student, summary, subjectMap, meta) {
  const threshold = Number(meta.threshold) || 75;
  const reportingPeriod = meta.reportingPeriod || meta.periodLabel || 'Current Semester';
  const toggles = meta.toggles || {};

  const rows = summary.bySubject.map((sub, i) => {
    const sDoc = lookupSubjectDoc(subjectMap, sub.subjectTrackId);
    return [
      i + 1,
      sDoc.courseCode || sDoc.code || sub.subjectTrackId || '—',
      sDoc.name || sDoc.shortForm || sub.subjectTrackId || '—',
      sub.held,
      sub.attended,
      Math.max(0, sub.held - sub.attended),
      formatPct(sub.pct),
      `${threshold}%`,
      sub.pct >= threshold ? 'Satisfactory' : 'Shortage'
    ];
  });

  const shortageWarning = summary.finalPct < threshold
    ? `IMPORTANT NOTICE: Your ward's overall attendance (${summary.finalPct}%) is currently below the mandatory ${threshold}% requirement. Kindly ensure regular attendance to avoid exam condonation or detention.`
    : `Your ward's overall attendance (${summary.finalPct}%) satisfies the minimum ${threshold}% institutional requirement. We appreciate your continued support.`;

  const letterLines = [
    { text: `To: ${student._guardian.name} (${student._guardian.relation})`, bold: true, size: 9 },
    { text: `Dear Parent / Guardian,`, size: 9, gap: 4 },
    { text: `Please find below the official attendance record of your ward ${student.fullName} (Register No: ${student.registerNo || '—'}, Class: ${student._className}, Department: ${student._deptName}) for ${reportingPeriod}.`, size: 8.8, gap: 6 },
    { text: shortageWarning, bold: summary.finalPct < threshold, size: 8.8, gap: 6 }
  ];

  const closingNotes = [];
  if (toggles.includeRemarks !== false) {
    closingNotes.push({ text: 'Class Advisor Remarks: ______________________________________________________________________________', bold: true });
    closingNotes.push({ text: `Class Advisor: ${student._advisor}` });
  }
  if (toggles.includeAckSlip !== false) {
    closingNotes.push({ text: 'PARENT ACKNOWLEDGEMENT SLIP (Please sign and return through your ward)', bold: true });
    closingNotes.push({ text: `I acknowledge receipt of the attendance report for ${student.fullName} (${student.registerNo || '—'}) showing ${summary.finalPct}% overall attendance.` });
    closingNotes.push({ text: 'Parent / Guardian Signature: ________________________     Date: _______________' });
  }

  return {
    reportType: 'student-parent-report',
    title: 'Parent Official Attendance Report',
    headerTier: 1,
    orientation: 'portrait',
    institution: meta.institution,
    trackId: meta.trackId,
    generatedBy: meta.generatedBy,
    generatedAt: meta.generatedAt,
    scopeLabel: `${student.fullName} (${student.registerNo || '—'})`,
    periodLabel: reportingPeriod,
    metaPairs: [
      ['Student', `${student.fullName} (${student.registerNo || '—'})`],
      ['Class', student._className],
      ['Dept', student._deptCode || student._deptName],
      ['Period', reportingPeriod]
    ],
    letterLines,
    kpis: [
      { label: 'Overall Attendance', value: `${summary.finalPct}%` },
      { label: 'Required Minimum', value: `${threshold}%` },
      { label: 'Classes Held', value: summary.held },
      { label: 'Classes Attended', value: summary.attended },
      { label: 'Status', value: getStandingLabel(summary.finalPct, threshold) }
    ],
    sheets: [{
      name: 'Parent Report',
      columns: ['#', 'Course Code', 'Subject Name', 'Conducted', 'Attended', 'Absent', 'Attendance %', 'Required %', 'Status'],
      rows,
      pctCols: [6],
      threshold,
      summaryRow: ['', 'OVERALL', `${rows.length} Subjects`, summary.held, summary.attended, summary.absent, `${summary.finalPct}%`, `${threshold}%`, getStandingLabel(summary.finalPct, threshold)]
    }],
    closingNotes,
    signatures: ['Class Advisor', 'Head of Department', 'Parent / Guardian'],
    recordCount: Math.max(1, rows.length)
  };
}

/**
 * 4. student-parent-report — Parent Official Attendance Report (Tier 1)
 */
async function buildStudentParentReport(ctx) {
  const { filters, options, dateRange, req } = ctx;
  const semFilter = filters.semester || options.semester || '';
  const { students } = await resolveScopedStudents(filters, options, req);
  const student = students[0];
  if (!student) {
    return {
      title: 'Parent Official Attendance Report',
      headerTier: 1,
      orientation: 'portrait',
      scopeLabel: 'No student matched',
      periodLabel: formatPeriodLabel(dateRange),
      sheets: [{ name: 'Parent Report', columns: ['Subject', 'Attendance %'], rows: [], emptyMessage: 'Please select a valid student.' }],
      recordCount: 0
    };
  }

  const [{ subjectMap }, { attMap, adjMap }] = await Promise.all([
    getSubjectAndTeacherMaps(),
    getStudentComplianceMaps([student], semFilter)
  ]);

  const summary = summarizeStudentAttendance(student, attMap.get(student._trackKey), adjMap.get(student._trackKey) || 0, semFilter);
  return buildSingleParentReportSpec(student, summary, subjectMap, {
    ...ctx,
    threshold: Number(options.threshold) || 75,
    reportingPeriod: options.reportingPeriod || formatPeriodLabel(dateRange),
    toggles: options.toggles || {}
  });
}

module.exports = {
  buildStudentComplete,
  buildStudentSummary,
  buildStudentSubjectHistory,
  buildStudentParentReport,
  buildSingleParentReportSpec
};
