'use strict';

const M = require('../../../models');
const {
  safeDateStr,
  formatPeriodLabel,
  calcPct,
  formatPct,
  lookupSubjectDoc,
  formatSubjectComponent,
  calcRecoveryClasses,
  getStandingLabel,
  resolveScopedClasses,
  buildClassAttendanceKeys,
  resolveScopedStudents,
  getSubjectAndTeacherMaps,
  getStudentComplianceMaps,
  summarizeStudentAttendance
} = require('./helpers');
const { toNumber } = require('../../../utils/semester');

/**
 * 5. class-daily-register — Daily Attendance Register (Tier 1)
 */
async function buildClassDailyRegister(ctx) {
  const { filters, options, dateRange, req } = ctx;
  const targetDateStr = options.date || filters.date || dateRange?.start || safeDateStr(new Date());
  const toggles = options.toggles || {};

  const { classes } = await resolveScopedClasses(filters, req);
  const cls = classes[0];
  if (!cls) {
    return {
      title: 'Daily Attendance Register',
      headerTier: 1,
      orientation: 'portrait',
      scopeLabel: 'No class matched',
      periodLabel: targetDateStr,
      sheets: [{ name: 'Daily Register', columns: ['#', 'Reg No', 'Student Name'], rows: [], emptyMessage: 'Please select a valid class.' }],
      recordCount: 0
    };
  }

  const [{ students }, { subjectMap, teacherMap }] = await Promise.all([
    resolveScopedStudents({ classId: String(cls._id) }, {}, req),
    getSubjectAndTeacherMaps()
  ]);

  const classKeys = buildClassAttendanceKeys([cls]);
  const dayStart = new Date(`${targetDateStr}T00:00:00.000Z`);
  const dayEnd = new Date(`${targetDateStr}T23:59:59.999Z`);
  const attDoc = await M.ClassAttendance.findOne({
    classId: { $in: classKeys },
    date: { $gte: dayStart, $lte: dayEnd }
  }).lean();

  // BUG-083: Expand every period's `periodNumbers` array so double/lab classes print and count ALL periods
  const expandedPeriods = [];
  for (const p of (attDoc?.periods || [])) {
    const nums = Array.isArray(p.periodNumbers) && p.periodNumbers.length
      ? p.periodNumbers.map(Number).filter(n => Number.isFinite(n) && n > 0)
      : [Number(p.periodNumber) || 1];
    for (const pn of nums) {
      expandedPeriods.push({ ...p, periodNumber: pn });
    }
  }
  const periods = expandedPeriods.sort((a, b) => (a.periodNumber || 0) - (b.periodNumber || 0));
  const periodNums = periods.length ? [...new Set(periods.map((p, i) => p.periodNumber || (i + 1)))].sort((a, b) => a - b) : [1, 2, 3, 4, 5, 6, 7];

  const periodKeyRows = periods.map((p, idx) => {
    const sDoc = lookupSubjectDoc(subjectMap, p.subjectTrackId);
    const tDoc = teacherMap.get(String(p.teacherTrackId || p.markedBy)) || {};
    const pres = (p.records || []).filter(r => r.status === 'P').length;
    const tot = (p.records || []).length;
    return [
      `P${p.periodNumber || idx + 1}`,
      sDoc.shortForm || sDoc.shortName || sDoc.courseCode || p.subjectTrackId || '—',
      sDoc.name || '—',
      tDoc.fullName || p.markedBy || '—',
      p.source?.method || 'Manual',
      `${pres}/${tot}`,
      p.topic || '—'
    ];
  });

  const columns = ['#', 'Register No', 'Student Name', ...periodNums.map(n => `P${n}`), 'Present', 'Day %'];
  const periodPresCounts = periodNums.map(() => 0);

  const rows = [];
  students.forEach((s, idx) => {
    const sKeys = new Set([s._trackKey, String(s._id), s.registerNo].filter(Boolean));
    let pres = 0;
    let held = 0;
    const cells = periodNums.map((pNum, pIdx) => {
      const pObj = periods.find(x => (x.periodNumber || 0) === pNum);
      if (!pObj) return '—';
      const rec = (pObj.records || []).find(r => sKeys.has(String(r.studentTrackId)));
      if (!rec) return '—';
      held++;
      if (rec.status === 'P') {
        pres++;
        periodPresCounts[pIdx]++;
        return rec.reason === 'od' ? 'OD' : 'P';
      }
      if (rec.reason === 'od') return 'OD';
      if (rec.reason === 'leave') return 'L';
      return 'AB';
    });

    if (toggles.absenteesOnly && !cells.includes('AB')) return;
    rows.push([idx + 1, s.registerNo || s._trackKey, s.fullName || '—', ...cells, `${pres}/${held}`, held > 0 ? `${calcPct(pres, held)}%` : '—']);
  });

  const summaryRow = ['', 'STRENGTH', `${students.length} Students`, ...periodPresCounts.map(c => c), '', ''];
  const sheets = [{
    name: 'Daily Register',
    pdfTitle: `Attendance Grid — ${targetDateStr}`,
    columns,
    rows,
    summaryRow,
    attendanceGrid: true,
    gridStartCol: 3,
    freezeCols: 3
  }];

  if (toggles.showPeriodMetadata !== false && periodKeyRows.length) {
    sheets.push({
      name: 'Period Legend',
      pdfTitle: 'Period Schedule & Marking Key',
      columns: ['Period', 'Short', 'Subject Name', 'Faculty', 'Method', 'Present', 'Topic Covered'],
      rows: periodKeyRows
    });
  }

  return {
    title: 'Daily Attendance Register',
    headerTier: 1,
    orientation: periodNums.length > 7 ? 'landscape' : 'portrait',
    scopeLabel: `${cls.name} (${cls.deptCode || cls.deptName || ''})`,
    periodLabel: targetDateStr,
    metaPairs: [
      ['Class', cls.name],
      ['Dept', cls.deptCode || cls.deptName || '—'],
      ['Hall No', cls.hallNo || '—'],
      ['Advisor', cls.advisorTeacherName || '—'],
      ['Date', targetDateStr]
    ],
    kpis: [
      { label: 'Students', value: students.length },
      { label: 'Periods Logged', value: periods.length },
      { label: 'Finalized', value: attDoc?.isFinalized ? 'Yes' : 'Pending' }
    ],
    signatures: ['Class Advisor', 'Head of Department'],
    sheets,
    recordCount: rows.length
  };
}

/**
 * 6. class-monthly-register — Monthly Class Register (Tier 1)
 */
async function buildClassMonthlyRegister(ctx) {
  const { filters, options, dateRange, req } = ctx;
  const monthStr = options.month || filters.month || (dateRange?.start ? String(dateRange.start).slice(0, 7) : safeDateStr(new Date()).slice(0, 7));
  const [yrStr, moStr] = monthStr.split('-');
  const yr = Number(yrStr) || new Date().getFullYear();
  const mo = Number(moStr) || (new Date().getMonth() + 1);
  const start = new Date(Date.UTC(yr, mo - 1, 1, 0, 0, 0));
  const end = new Date(Date.UTC(yr, mo, 0, 23, 59, 59, 999));

  const { classes } = await resolveScopedClasses(filters, req);
  const cls = classes[0];
  if (!cls) {
    return {
      title: 'Monthly Attendance Register',
      headerTier: 1,
      orientation: 'landscape',
      scopeLabel: 'No class matched',
      periodLabel: monthStr,
      sheets: [{ name: 'Monthly Register', columns: ['#', 'Reg No', 'Student Name'], rows: [], emptyMessage: 'Please select a valid class.' }],
      recordCount: 0
    };
  }

  const [{ students }, attDocs] = await Promise.all([
    resolveScopedStudents({ classId: String(cls._id) }, {}, req),
    M.ClassAttendance.find({
      classId: { $in: buildClassAttendanceKeys([cls]) },
      date: { $gte: start, $lte: end }
    }).sort({ date: 1 }).lean()
  ]);

  const { attMap, adjMap } = await getStudentComplianceMaps(students, cls.sem);
  const workingDates = attDocs.map(d => safeDateStr(d.date)).filter(Boolean);
  const docByDate = new Map(attDocs.map(d => [safeDateStr(d.date), d]));
  const toggles = options.toggles || {};

  // Build daily summary columns (DD-MM)
  const dateHeaders = workingDates.map(d => `${d.slice(8, 10)}/${d.slice(5, 7)}`);
  const columns = ['#', 'Register No', 'Student Name', ...dateHeaders, 'Held', 'Present', 'OD', 'Leave', 'Absent', 'Month %'];
  if (toggles.includeSemPct !== false) columns.push('Sem %');

  const dailyTotals = workingDates.map(() => 0);

  const rows = students.map((s, idx) => {
    const sKeys = new Set([s._trackKey, String(s._id), s.registerNo].filter(Boolean));
    let mHeld = 0;
    let mPres = 0;
    let mOd = 0;
    let mLeave = 0;

    const dayCells = workingDates.map((dStr, dIdx) => {
      const doc = docByDate.get(dStr);
      if (!doc || !Array.isArray(doc.periods) || !doc.periods.length) return '—';
      let dH = 0;
      let dP = 0;
      let dOd = 0;
      let dL = 0;
      doc.periods.forEach(p => {
        const rec = (p.records || []).find(r => sKeys.has(String(r.studentTrackId)));
        if (!rec) return;
        dH++;
        if (rec.status === 'P') dP++;
        if (rec.reason === 'od') dOd++;
        if (rec.reason === 'leave') dL++;
      });
      if (dH === 0) return '—';
      mHeld += dH;
      mPres += dP;
      mOd += dOd;
      mLeave += dL;
      if (dP > 0) dailyTotals[dIdx]++;
      if (dP === dH) return dOd > 0 ? 'OD' : 'P';
      if (dP === 0) return dL > 0 ? 'L' : (dOd > 0 ? 'OD' : 'AB');
      return `${dP}/${dH}`;
    });

    const mPct = calcPct(mPres, mHeld);
    const semSum = summarizeStudentAttendance(s, attMap.get(s._trackKey), adjMap.get(s._trackKey) || 0, cls.sem);
    const row = [idx + 1, s.registerNo || s._trackKey, s.fullName || '—', ...dayCells, mHeld, mPres, mOd, mLeave, Math.max(0, mHeld - mPres), `${mPct}%`];
    if (toggles.includeSemPct !== false) row.push(`${semSum.finalPct}%`);
    return row;
  });

  const avgMonth = rows.length
    ? Math.round((rows.reduce((a, r) => a + parseFloat(r[3 + workingDates.length + 5] || 0), 0) / rows.length) * 10) / 10
    : 0;

  const summaryRow = ['', 'W/ ATTENDANCE', `${students.length} Students`, ...dailyTotals, '', '', '', '', '', formatPct(avgMonth)];
  if (toggles.includeSemPct !== false) summaryRow.push('');

  return {
    title: 'Monthly Attendance Register',
    headerTier: 1,
    orientation: 'landscape',
    scopeLabel: `${cls.name} (${cls.deptCode || ''})`,
    periodLabel: monthStr,
    metaPairs: [
      ['Class', cls.name],
      ['Dept', cls.deptCode || cls.deptName || '—'],
      ['Batch / Sem', `${cls.batch || '—'} / Sem ${cls.sem || '—'}`],
      ['Advisor', cls.advisorTeacherName || '—'],
      ['Month', monthStr]
    ],
    kpis: [
      { label: 'Students', value: students.length },
      { label: 'Working Days', value: workingDates.length },
      { label: 'Month Avg %', value: `${avgMonth}%` }
    ],
    signatures: ['Class Advisor', 'Head of Department'],
    closingNotes: [
      { text: 'Legend: P = Present all periods | AB = Absent all periods | OD = On Duty | L = Approved Leave | k/n = Attended k of n periods conducted that day.' },
      { text: 'Summary row ("W/ ATTENDANCE") counts students who attended at least 1 period on that date. Month % reflects attended/held periods.' }
    ],
    sheets: [{
      name: `Register ${monthStr}`,
      columns,
      rows,
      summaryRow,
      pctCols: [3 + workingDates.length + 5, ...(toggles.includeSemPct !== false ? [3 + workingDates.length + 6] : [])],
      attendanceGrid: true,
      gridStartCol: 3,
      freezeCols: 3
    }],
    recordCount: rows.length
  };
}

/**
 * 7. class-semester — Semester Consolidated Class Report (Tier 1)
 */
async function buildClassSemester(ctx) {
  const { filters, options, dateRange, req } = ctx;
  const threshold = Number(options.threshold) || 75;
  const toggles = options.toggles || {};

  const { classes } = await resolveScopedClasses(filters, req);
  const cls = classes[0];
  if (!cls) {
    return {
      title: 'Semester Consolidated Class Report',
      headerTier: 1,
      orientation: 'landscape',
      scopeLabel: 'No class matched',
      periodLabel: formatPeriodLabel(dateRange),
      sheets: [{ name: 'Semester Matrix', columns: ['#', 'Reg No', 'Student Name'], rows: [] }],
      recordCount: 0
    };
  }

  const semVal = filters.semester || options.semester || cls.sem || '';
  const [{ students }, { subjectMap }] = await Promise.all([
    resolveScopedStudents({ classId: String(cls._id) }, {}, req),
    getSubjectAndTeacherMaps()
  ]);
  const { attMap, adjMap, odMap, leaveMap } = await getStudentComplianceMaps(students, semVal);

  // Collect all unique subjects appearing in StudentAttendance for this class
  const subjectIdsSet = new Set();
  students.forEach(s => {
    const att = attMap.get(s._trackKey);
    (att?.records || []).forEach(r => {
      if (toNumber(semVal) && r.sem && toNumber(r.sem) !== toNumber(semVal)) return;
      if (r.subjectTrackId) subjectIdsSet.add(String(r.subjectTrackId));
    });
  });
  const subjIds = [...subjectIdsSet];
  const subjHeaders = subjIds.map(id => {
    const sDoc = lookupSubjectDoc(subjectMap, id);
    return sDoc.shortForm || sDoc.shortName || sDoc.courseCode || id;
  });

  const columns = ['#', 'Register No', 'Student Name', ...subjHeaders, 'Held', 'Attended', 'OD', 'Leave'];
  if (toggles.includeAdjustments !== false) columns.push('Adj. %');
  columns.push('Overall %');
  const overallColIdx = columns.length - 1;
  if (toggles.includeEligibility !== false) columns.push('Eligibility');

  let eligibleCount = 0;
  let condonCount = 0;
  let detainCount = 0;

  const rows = students.map((s, idx) => {
    const delta = toggles.includeAdjustments !== false ? (adjMap.get(s._trackKey) || 0) : 0;
    const summary = summarizeStudentAttendance(s, attMap.get(s._trackKey), delta, semVal);
    const subLookup = new Map(summary.bySubject.map(x => [String(x.subjectTrackId), x]));
    const odDays = (odMap.get(s._trackKey) || []).reduce((a, o) => a + (Number(o.daysCount) || 1), 0);
    const leaveDays = (leaveMap.get(s._trackKey) || []).reduce((a, l) => a + (Number(l.daysCount) || 1), 0);

    const standing = getStandingLabel(summary.finalPct, threshold);
    if (standing === 'Eligible') eligibleCount++;
    else if (standing === 'Condonation') condonCount++;
    else detainCount++;

    const subjCells = subjIds.map(id => {
      const rec = subLookup.get(id);
      return rec ? `${rec.pct}%` : '—';
    });

    const row = [idx + 1, s.registerNo || s._trackKey, s.fullName || '—', ...subjCells, summary.held, summary.attended, odDays, leaveDays];
    if (toggles.includeAdjustments !== false) row.push(delta ? `${delta > 0 ? '+' : ''}${delta}%` : '0%');
    row.push(`${summary.finalPct}%`);
    if (toggles.includeEligibility !== false) row.push(standing);
    return row;
  });

  const legendRows = subjIds.map((id, i) => {
    const sDoc = lookupSubjectDoc(subjectMap, id);
    return [i + 1, sDoc.shortForm || sDoc.shortName || id, sDoc.courseCode || sDoc.code || '—', sDoc.name || '—', formatSubjectComponent(sDoc, id), sDoc.credits ?? '—'];
  });

  const avgPct = rows.length
    ? Math.round((rows.reduce((a, r) => a + parseFloat(r[overallColIdx] || 0), 0) / rows.length) * 10) / 10
    : 0;

  return {
    title: 'Semester Consolidated Class Report',
    headerTier: 1,
    orientation: 'landscape',
    scopeLabel: `${cls.name} · Semester ${semVal || 'All'}`,
    periodLabel: formatPeriodLabel(dateRange, `Semester ${semVal || 'Current'}`),
    metaPairs: [
      ['Class', cls.name],
      ['Dept', cls.deptCode || cls.deptName || '—'],
      ['Batch / Sem', `${cls.batch || '—'} / Sem ${semVal || '—'}`],
      ['Advisor', cls.advisorTeacherName || '—'],
      ['Threshold', `${threshold}%`]
    ],
    kpis: [
      { label: 'Students', value: students.length },
      { label: 'Class Avg %', value: `${avgPct}%` },
      { label: 'Eligible', value: eligibleCount },
      { label: 'Condonation', value: condonCount },
      { label: 'Detained', value: detainCount }
    ],
    signatures: ['Class Advisor', 'Head of Department', 'Principal'],
    sheets: [
      {
        name: 'Master Matrix',
        pdfTitle: 'Semester Subject-Wise Attendance Matrix',
        columns,
        rows,
        pctCols: [overallColIdx],
        threshold,
        freezeCols: 3
      },
      {
        name: 'Subject Legend',
        pdfTitle: 'Subject Code Reference',
        columns: ['#', 'Short Name', 'Course Code', 'Subject Title', 'Component', 'Credits'],
        rows: legendRows
      }
    ],
    recordCount: rows.length
  };
}

/**
 * 8. class-defaulters — Low Attendance Defaulters List (Tier 1)
 */
async function buildClassDefaulters(ctx) {
  const { filters, options, dateRange, req } = ctx;
  const threshold = Number(options.threshold) || 75;
  const severity = options.severity || 'all';
  const semFilter = filters.semester || options.semester || '';
  const toggles = options.toggles || {};

  const [{ students }, { subjectMap }] = await Promise.all([
    resolveScopedStudents(filters, options, req),
    getSubjectAndTeacherMaps()
  ]);
  const { attMap, adjMap, odMap, leaveMap } = await getStudentComplianceMaps(students, semFilter);

  const defaulters = [];
  const classRollup = new Map();

  students.forEach(s => {
    const delta = adjMap.get(s._trackKey) || 0;
    const summary = summarizeStudentAttendance(s, attMap.get(s._trackKey), delta, semFilter);
    if (summary.noClasses || summary.finalPct >= threshold) return;

    const isCritical = summary.finalPct < Math.max(0, threshold - 10);
    if (severity === 'critical' && !isCritical) return;
    if (severity === 'condonation' && isCritical) return;

    const odLeave = (odMap.get(s._trackKey) || []).length + (leaveMap.get(s._trackKey) || []).length;
    const shortagePct = Math.round((threshold - summary.finalPct) * 10) / 10;
    const recovery = calcRecoveryClasses(summary.held, summary.attended, threshold);

    const worstSubs = summary.bySubject
      .slice()
      .sort((a, b) => a.pct - b.pct)
      .slice(0, 2)
      .map(sub => {
        const sDoc = lookupSubjectDoc(subjectMap, sub.subjectTrackId);
        return `${sDoc.shortForm || sDoc.courseCode || sub.subjectTrackId}: ${formatPct(sub.pct)}`;
      })
      .join(', ') || '—';

    defaulters.push({
      s, summary, odLeave, shortagePct, recovery, worstSubs,
      tier: isCritical ? 'Critical' : 'Condonation'
    });

    const ck = s._className;
    if (!classRollup.has(ck)) classRollup.set(ck, { className: ck, dept: s._deptCode || s._deptName, total: 0, condonation: 0, critical: 0 });
    const cAgg = classRollup.get(ck);
    cAgg.total++;
    if (isCritical) cAgg.critical++;
    else cAgg.condonation++;
  });

  defaulters.sort((a, b) => a.summary.finalPct - b.summary.finalPct);

  const columns = ['#', 'Register No', 'Student Name', 'Class', 'Sem', 'Held', 'Attended', 'OD/L', 'Adj. %', 'Current %', 'Shortage %'];
  const pctColIdx = 9;
  if (toggles.includeRecovery !== false) columns.push('Classes to Recover');
  if (toggles.includeWorstSubjects !== false) columns.push('Lowest Subjects');
  if (toggles.includeGuardian !== false) columns.push('Guardian Name');
  columns.push('Severity');

  const rows = defaulters.map((d, idx) => {
    const r = [
      idx + 1,
      d.s.registerNo || d.s._trackKey,
      d.s.fullName || '—',
      d.s._className,
      d.s._sem || '—',
      d.summary.held,
      d.summary.attended,
      d.odLeave,
      d.summary.deltaPct ? `${d.summary.deltaPct > 0 ? '+' : ''}${d.summary.deltaPct}%` : '0%',
      `${d.summary.finalPct}%`,
      `-${d.shortagePct}%`
    ];
    if (toggles.includeRecovery !== false) r.push(d.recovery);
    if (toggles.includeWorstSubjects !== false) r.push(d.worstSubs);
    if (toggles.includeGuardian !== false) r.push(d.s._guardian.name);
    r.push(d.tier);
    return r;
  });

  const rollupRows = [...classRollup.values()].map((c, idx) => [idx + 1, c.className, c.dept, c.total, c.condonation, c.critical]);

  return {
    title: `Attendance Shortage & Defaulters List (< ${threshold}%)`,
    headerTier: 1,
    orientation: 'landscape',
    scopeLabel: filters.classId ? (students[0]?._className || 'Selected Class') : (students[0]?._deptName || 'Scoped Classes'),
    periodLabel: formatPeriodLabel(dateRange),
    metaPairs: [
      ['Threshold', `< ${threshold}%`],
      ['Severity', severity === 'all' ? 'All Below Threshold' : severity],
      ['Defaulters', `${defaulters.length} / ${students.length}`]
    ],
    kpis: [
      { label: 'Total Defaulters', value: defaulters.length },
      { label: 'Critical', value: defaulters.filter(d => d.tier === 'Critical').length },
      { label: 'Condonation', value: defaulters.filter(d => d.tier === 'Condonation').length },
      { label: 'Threshold', value: `${threshold}%` }
    ],
    signatures: ['Class Advisor', 'Head of Department'],
    sheets: [
      {
        name: 'Defaulters List',
        pdfTitle: `Students Below ${threshold}% Attendance`,
        columns,
        rows,
        pctCols: [pctColIdx],
        threshold,
        emptyMessage: `No students fell below ${threshold}% attendance for the selected scope.`
      },
      {
        name: 'Class-Wise Count',
        pdfTitle: 'Class-Wise Defaulter Breakdown',
        columns: ['#', 'Class', 'Department', 'Total Defaulters', 'Condonation', 'Critical'],
        rows: rollupRows
      }
    ],
    recordCount: rows.length
  };
}

/**
 * 9. class-perfect-attendance — Perfect Attendance & Top Performers (Tier 1)
 */
async function buildClassPerfectAttendance(ctx) {
  const { filters, options, dateRange, req } = ctx;
  const minPct = Number(options.threshold) || 100;
  const semFilter = filters.semester || options.semester || '';
  const toggles = options.toggles || {};

  const { students } = await resolveScopedStudents(filters, options, req);
  const { attMap, adjMap, odMap } = await getStudentComplianceMaps(students, semFilter);

  const qualifiers = [];
  students.forEach(s => {
    const summary = summarizeStudentAttendance(s, attMap.get(s._trackKey), adjMap.get(s._trackKey) || 0, semFilter);
    if (summary.held <= 0) return;
    const odCount = (odMap.get(s._trackKey) || []).reduce((a, o) => a + (Number(o.daysCount) || 1), 0);
    const effectivePct = toggles.countOdAsPresent === false
      ? summary.basePct
      : summary.finalPct;
    if (effectivePct < minPct) return;

    const distinction = (summary.absent === 0 && odCount === 0)
      ? '100% Pure Physical'
      : (effectivePct >= 100 ? '100% With Approved OD' : `${minPct}%+ Honor Roll`);

    qualifiers.push({ s, summary, odCount, effectivePct, distinction });
  });

  qualifiers.sort((a, b) => b.effectivePct - a.effectivePct || b.summary.held - a.summary.held);

  const columns = ['Rank', 'Register No', 'Student Name', 'Class', 'Batch', 'Sem', 'Held', 'Present', 'OD Days', 'Absent', 'Attendance %', 'Distinction Tier', 'Advisor'];
  const rows = qualifiers.map((q, idx) => [
    idx + 1,
    q.s.registerNo || q.s._trackKey,
    q.s.fullName || '—',
    q.s._className,
    q.s._batch || '—',
    q.s._sem || '—',
    q.summary.held,
    q.summary.attended,
    q.odCount,
    q.summary.absent,
    `${q.effectivePct}%`,
    q.distinction,
    q.s._advisor
  ]);

  return {
    title: `Perfect Attendance & Honor Roll (≥ ${minPct}%)`,
    headerTier: 1,
    orientation: 'landscape',
    scopeLabel: filters.classId ? (students[0]?._className || 'Selected Class') : 'Scoped Classes',
    periodLabel: formatPeriodLabel(dateRange),
    metaPairs: [
      ['Cutoff', `≥ ${minPct}%`],
      ['OD Counted', toggles.countOdAsPresent === false ? 'No (Physical Only)' : 'Yes'],
      ['Honorees', String(qualifiers.length)]
    ],
    kpis: [
      { label: 'Total Honorees', value: qualifiers.length },
      { label: '100% Pure', value: qualifiers.filter(q => q.distinction === '100% Pure Physical').length },
      { label: 'Cutoff %', value: `≥ ${minPct}%` }
    ],
    signatures: ['Class Advisor', 'Head of Department', 'Principal'],
    sheets: [{
      name: 'Honor Roll',
      columns,
      rows,
      pctCols: [10],
      threshold: minPct,
      emptyMessage: `No students met the ≥ ${minPct}% attendance cutoff in this scope.`
    }],
    recordCount: rows.length
  };
}

module.exports = {
  buildClassDailyRegister,
  buildClassMonthlyRegister,
  buildClassSemester,
  buildClassDefaulters,
  buildClassPerfectAttendance
};
