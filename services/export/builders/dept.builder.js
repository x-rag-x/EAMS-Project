'use strict';

const M = require('../../../models');
const {
  parseDateBounds,
  formatPeriodLabel,
  calcPct,
  getDepartmentMap,
  resolveScopedClasses,
  buildClassAttendanceKeys,
  resolveScopedStudents,
  getSubjectAndTeacherMaps,
  getStudentComplianceMaps,
  summarizeStudentAttendance,
  inSemester
} = require('./helpers');

/**
 * 16. dept-summary — Department Executive Summary (Tier 1)
 */
async function buildDeptSummary(ctx) {
  const { filters, options, dateRange, req } = ctx;
  const threshold = Number(options.threshold) || 75;
  const semFilter = filters.semester || options.semester || '';

  const [deptMaps, { classes }, { students }, { subjects, teachers }] = await Promise.all([
    getDepartmentMap(),
    resolveScopedClasses(filters, req),
    resolveScopedStudents(filters, {}, req),
    getSubjectAndTeacherMaps()
  ]);

  const { attMap, adjMap, odMap, leaveMap } = await getStudentComplianceMaps(students, semFilter);

  const deptVal = filters.deptId || filters.departmentId;
  const scopedDepts = (deptVal && deptVal !== 'all' && deptVal !== '__all__')
    ? deptMaps.list.filter(d => String(d._id) === String(deptVal) || String(d.code) === String(deptVal))
    : deptMaps.list;

  const classRollup = new Map();
  classes.forEach(c => {
    classRollup.set(String(c._id), {
      cls: c,
      count: 0,
      sumPct: 0,
      above90: 0,
      b75: 0,
      b65: 0,
      below65: 0,
      odDays: 0,
      leaveDays: 0
    });
  });

  let male = 0, female = 0, hosteller = 0, dayScholar = 0;
  let b90 = 0, b75 = 0, b65 = 0, bLow = 0, totalPctSum = 0, totalOdDays = 0, totalLeaveDays = 0;

  students.forEach(s => {
    const g = String(s.gender || '').toLowerCase();
    if (g.startsWith('f')) female++;
    else if (g.startsWith('m')) male++;
    if (String(s.residency || '').toLowerCase().includes('hostel')) hosteller++;
    else dayScholar++;

    const summary = summarizeStudentAttendance(s, attMap.get(s._trackKey), adjMap.get(s._trackKey) || 0, semFilter);
    const odDays = (odMap.get(s._trackKey) || []).reduce((a, o) => a + (Number(o.daysCount) || 1), 0);
    const lvDays = (leaveMap.get(s._trackKey) || []).reduce((a, l) => a + (Number(l.daysCount) || 1), 0);
    totalOdDays += odDays;
    totalLeaveDays += lvDays;
    totalPctSum += summary.finalPct;

    if (summary.finalPct >= 90) b90++;
    else if (summary.finalPct >= 75) b75++;
    else if (summary.finalPct >= 65) b65++;
    else bLow++;

    const cAgg = classRollup.get(String(s.classId || ''));
    if (cAgg) {
      cAgg.count++;
      cAgg.sumPct += summary.finalPct;
      cAgg.odDays += odDays;
      cAgg.leaveDays += lvDays;
      if (summary.finalPct >= 90) cAgg.above90++;
      else if (summary.finalPct >= 75) cAgg.b75++;
      else if (summary.finalPct >= 65) cAgg.b65++;
      else cAgg.below65++;
    }
  });

  const deptAvg = students.length ? Math.round((totalPctSum / students.length) * 10) / 10 : 0;
  const scopedDeptIds = new Set(scopedDepts.map(d => String(d._id)));
  const deptTeachers = teachers.filter(t => !scopedDeptIds.size || scopedDeptIds.has(String(t.deptId || '')));
  const deptSubjects = subjects.filter(s => !scopedDeptIds.size || scopedDeptIds.has(String(s.deptId || '')));

  const classList = [...classRollup.values()].map(c => ({
    ...c,
    avg: c.count ? Math.round((c.sumPct / c.count) * 10) / 10 : 0
  })).sort((a, b) => b.avg - a.avg);

  const topClass = classList[0] ? `${classList[0].cls.name} (${classList[0].avg}%)` : '—';
  const lowClass = classList.length ? `${classList[classList.length - 1].cls.name} (${classList[classList.length - 1].avg}%)` : '—';
  const deptTitle = scopedDepts.length === 1 ? `${scopedDepts[0].name} (${scopedDepts[0].code})` : 'All Departments';

  const kpiRows = [
    ['Department', deptTitle],
    ['Head of Department', scopedDepts.length === 1 ? (scopedDepts[0].hodName || '—') : 'Institution-Wide'],
    ['Active Classes', classes.length],
    ['Total Students', `${students.length} (Male: ${male}, Female: ${female})`],
    ['Residency Split', `Hosteller: ${hosteller} · Day Scholar: ${dayScholar}`],
    ['Faculty Strength / Subjects', `${deptTeachers.length} Faculty · ${deptSubjects.length} Subjects`],
    ['Overall Department Attendance %', `${deptAvg}%`],
    ['Standing Distribution', `≥90%: ${b90}  |  75–89%: ${b75}  |  65–74%: ${b65}  |  <65%: ${bLow}`],
    ['Approved OD / Leave Volume', `${totalOdDays} OD Days · ${totalLeaveDays} Leave Days`],
    ['Top Performing Class', topClass],
    ['Lowest Attendance Class', lowClass]
  ];

  const classRows = classList.map((c, idx) => [
    idx + 1,
    c.cls.name,
    c.cls.deptCode || '—',
    `Y${c.cls.year || ''}/S${c.cls.sem || ''}`,
    c.cls.advisorTeacherName || '—',
    c.count,
    `${c.avg}%`,
    c.above90 + c.b75,
    c.b65,
    c.below65,
    c.odDays
  ]);

  return {
    title: 'Department Executive Summary',
    headerTier: 1,
    orientation: 'portrait',
    scopeLabel: deptTitle,
    periodLabel: formatPeriodLabel(dateRange),
    metaPairs: [
      ['Department', deptTitle],
      ['Classes', String(classes.length)],
      ['Students', String(students.length)],
      ['Dept Avg', `${deptAvg}%`]
    ],
    kpis: [
      { label: 'Overall Avg %', value: `${deptAvg}%` },
      { label: 'Students', value: students.length },
      { label: 'Classes', value: classes.length },
      { label: 'Faculty', value: deptTeachers.length },
      { label: `Below ${threshold}%`, value: b65 + bLow }
    ],
    chart: classList.length ? { title: 'Class-Wise Attendance Overview (%)', items: classList.slice(0, 10).map(c => ({ label: c.cls.name, value: c.avg })), max: 100 } : null,
    signatures: ['Head of Department', 'Principal'],
    sheets: [
      { name: 'Executive KPIs', pdfTitle: 'Department Key Performance Indicators', columns: ['Metric', 'Value'], rows: kpiRows, autoFilter: false, colWidths: [32, 54] },
      { name: 'Class Rollup', pdfTitle: 'Class-Wise Performance Snapshot', columns: ['#', 'Class', 'Dept', 'Yr/Sem', 'Advisor', 'Strength', 'Avg %', '≥75%', '65–74%', '<65%', 'OD Days'], rows: classRows, pctCols: [6], threshold }
    ],
    recordCount: Math.max(1, classRows.length)
  };
}

/**
 * 17. dept-class-comparison — Department Class Comparison & Ranking (Tier 1)
 */
async function buildDeptClassComparison(ctx) {
  const { filters, options, dateRange, req } = ctx;
  const threshold = Number(options.threshold) || 75;
  const sortBy = options.sortBy || 'avg_desc';
  const semFilter = filters.semester || options.semester || '';

  const [{ classes }, { students }] = await Promise.all([
    resolveScopedClasses(filters, req),
    resolveScopedStudents(filters, {}, req)
  ]);
  const { attMap, adjMap, odMap } = await getStudentComplianceMaps(students, semFilter);

  const { start, end } = parseDateBounds(dateRange);
  const attQuery = classes.length ? { classId: { $in: buildClassAttendanceKeys(classes) } } : {};
  if (start || end) {
    attQuery.date = {};
    if (start) attQuery.date.$gte = start;
    if (end) attQuery.date.$lte = end;
  }
  const attDocs = await M.ClassAttendance.find(await inSemester(attQuery, filters)).limit(3000).lean();

  const sessCountByClass = new Map();
  const finCountByClass = new Map();
  attDocs.forEach(d => {
    const k = String(d.classId || '');
    const pCount = (d.periods || []).length;
    sessCountByClass.set(k, (sessCountByClass.get(k) || 0) + pCount);
    if (d.isFinalized) finCountByClass.set(k, (finCountByClass.get(k) || 0) + pCount);
  });

  const stats = classes.map(cls => {
    const clsStudents = students.filter(s => String(s.classId || '') === String(cls._id));
    let sumPct = 0, hi = 0, lo = 100, g75 = 0, b65 = 0, l65 = 0, odDays = 0;
    clsStudents.forEach(s => {
      const summary = summarizeStudentAttendance(s, attMap.get(s._trackKey), adjMap.get(s._trackKey) || 0, semFilter);
      sumPct += summary.finalPct;
      if (summary.finalPct > hi) hi = summary.finalPct;
      if (summary.finalPct < lo) lo = summary.finalPct;
      if (summary.finalPct >= threshold) g75++;
      else if (summary.finalPct >= Math.max(0, threshold - 10)) b65++;
      else l65++;
      odDays += (odMap.get(s._trackKey) || []).reduce((a, o) => a + (Number(o.daysCount) || 1), 0);
    });
    const avg = clsStudents.length ? Math.round((sumPct / clsStudents.length) * 10) / 10 : 0;
    const defCount = b65 + l65;
    const defRate = clsStudents.length ? calcPct(defCount, clsStudents.length) : 0;
    const cKeys = buildClassAttendanceKeys([cls]);
    const sessions = cKeys.reduce((a, k) => a + (sessCountByClass.get(k) || 0), 0);
    const finSess = cKeys.reduce((a, k) => a + (finCountByClass.get(k) || 0), 0);
    const compPct = sessions > 0 ? calcPct(finSess, sessions) : 0;

    return {
      cls, strength: clsStudents.length, sessions, compPct, avg,
      hi: clsStudents.length ? hi : 0,
      lo: clsStudents.length ? lo : 0,
      g75, b65, l65, defCount, defRate, odDays
    };
  });

  if (sortBy === 'defaulters_desc') stats.sort((a, b) => b.defCount - a.defCount);
  else if (sortBy === 'year_section') stats.sort((a, b) => (a.cls.year || 0) - (b.cls.year || 0) || String(a.cls.section || '').localeCompare(String(b.cls.section || '')));
  else stats.sort((a, b) => b.avg - a.avg);

  const rows = stats.map((x, idx) => [
    idx + 1,
    x.cls.name,
    x.cls.deptCode || '—',
    x.cls.year || '—',
    x.cls.sem || '—',
    x.cls.batch || '—',
    x.cls.advisorTeacherName || '—',
    x.strength,
    x.sessions,
    `${x.compPct}%`,
    `${x.avg}%`,
    `${x.hi}%`,
    `${x.lo}%`,
    x.g75,
    x.b65,
    x.l65,
    `${x.defRate}%`,
    x.odDays
  ]);

  const deptMean = stats.length ? Math.round((stats.reduce((a, x) => a + x.avg, 0) / stats.length) * 10) / 10 : 0;

  return {
    title: 'Department Class Comparison & Benchmark',
    headerTier: 1,
    orientation: 'landscape',
    scopeLabel: `${stats.length} Classes Compared`,
    periodLabel: formatPeriodLabel(dateRange),
    metaPairs: [
      ['Classes', String(stats.length)],
      ['Dept Mean %', `${deptMean}%`],
      ['Threshold', `${threshold}%`]
    ],
    kpis: [
      { label: 'Classes', value: stats.length },
      { label: 'Dept Mean %', value: `${deptMean}%` },
      { label: 'Top Class', value: stats[0] ? `${stats[0].cls.name} (${stats[0].avg}%)` : '—' }
    ],
    chart: stats.length ? { title: 'Class Average Attendance Ranking (%)', items: stats.slice(0, 12).map(x => ({ label: x.cls.name, value: x.avg })), max: 100 } : null,
    signatures: ['Head of Department'],
    sheets: [{
      name: 'Class Comparison',
      columns: ['Rank', 'Class', 'Dept', 'Yr', 'Sem', 'Batch', 'Advisor', 'Strength', 'Sessions', 'Finalized %', 'Avg %', 'High %', 'Low %', `≥${threshold}%`, '65–74%', '<65%', 'Defaulter %', 'OD Days'],
      rows,
      pctCols: [10],
      threshold
    }],
    recordCount: rows.length
  };
}

/**
 * 18. dept-subject-comparison — Department Subject Comparison (Tier 2)
 */
async function buildDeptSubjectComparison(ctx) {
  const { filters, options, dateRange, req } = ctx;
  const threshold = Number(options.threshold) || 75;
  const componentFilter = String(options.component || 'all').toLowerCase();
  const sortBy = options.sortBy || 'avg_asc';

  const [{ classes }, { subjects }] = await Promise.all([
    resolveScopedClasses(filters, req),
    getSubjectAndTeacherMaps()
  ]);

  const deptVal = filters.deptId || filters.departmentId;
  const filteredSubjects = subjects.filter(s => {
    if (deptVal && deptVal !== 'all' && deptVal !== '__all__' && String(s.deptId || '') !== String(deptVal)) return false;
    if (componentFilter !== 'all') {
      const comp = (s.isBlend ? 'blend' : String(s.component || 'theory')).toLowerCase();
      if (!comp.includes(componentFilter)) return false;
    }
    return true;
  });

  const { start, end } = parseDateBounds(dateRange);
  const attQuery = classes.length ? { classId: { $in: buildClassAttendanceKeys(classes) } } : {};
  if (start || end) {
    attQuery.date = {};
    if (start) attQuery.date.$gte = start;
    if (end) attQuery.date.$lte = end;
  }

  const [attDocs, assignments] = await Promise.all([
    M.ClassAttendance.find(await inSemester(attQuery, filters)).limit(3000).lean(),
    M.Assignment ? M.Assignment.find({ endedAt: null }).lean().catch(() => []) : []
  ]);

  const idToSubj = new Map();
  const aggMap = new Map();
  filteredSubjects.forEach(s => {
    const k = String(s._id);
    idToSubj.set(k, k);
    if (s.trackId) idToSubj.set(String(s.trackId), k);
    if (s.courseCode) idToSubj.set(String(s.courseCode), k);
    aggMap.set(k, { s, classes: new Set(), faculty: new Set(), sessions: 0, sp: 0, pres: 0, perStudent: new Map() });
  });

  (assignments || []).forEach(a => {
    const k = idToSubj.get(String(a.subjectId || ''));
    if (!k) return;
    const ag = aggMap.get(k);
    if (a.classId) ag.classes.add(String(a.classId));
    if (a.teacherId) ag.faculty.add(String(a.teacherId));
  });

  attDocs.forEach(doc => {
    (doc.periods || []).forEach(p => {
      const k = idToSubj.get(String(p.subjectTrackId || ''));
      if (!k) return;
      const ag = aggMap.get(k);
      ag.sessions++;
      if (doc.classId) ag.classes.add(String(doc.classId));
      if (p.teacherTrackId) ag.faculty.add(String(p.teacherTrackId));
      (p.records || []).forEach(r => {
        ag.sp++;
        const sk = String(r.studentTrackId);
        if (!ag.perStudent.has(sk)) ag.perStudent.set(sk, { h: 0, p: 0 });
        const ps = ag.perStudent.get(sk);
        ps.h++;
        if (r.status === 'P') { ag.pres++; ps.p++; }
      });
    });
  });

  const list = [...aggMap.values()].map(ag => {
    const avg = calcPct(ag.pres, ag.sp);
    let defCount = 0;
    ag.perStudent.forEach(ps => {
      if (calcPct(ps.p, ps.h) < threshold) defCount++;
    });
    const defRate = ag.perStudent.size ? calcPct(defCount, ag.perStudent.size) : 0;
    const comp = ag.s.isBlend ? 'Blend' : (ag.s.component || 'Theory');
    return { ...ag, avg, defCount, defRate, comp };
  });

  if (sortBy === 'course_code') list.sort((a, b) => String(a.s.courseCode || '').localeCompare(String(b.s.courseCode || '')));
  else if (sortBy === 'sessions_desc') list.sort((a, b) => b.sessions - a.sessions);
  else list.sort((a, b) => a.avg - b.avg);

  const rows = list.map((x, idx) => [
    idx + 1,
    x.s.courseCode || x.s.code || '—',
    x.s.name || '—',
    x.s.shortForm || x.s.shortName || '—',
    x.s.credits ?? '—',
    x.comp,
    x.s.regulation || '—',
    x.classes.size,
    x.faculty.size,
    x.s.slotsTarget ?? '—',
    x.sessions,
    `${x.avg}%`,
    x.defCount,
    `${x.defRate}%`,
    x.avg >= threshold ? 'On Track' : 'Attention Needed'
  ]);

  const byComp = ['Theory', 'Lab', 'Blend'].map(cType => {
    const grp = list.filter(x => x.comp.toLowerCase().includes(cType.toLowerCase()));
    const avgC = grp.length ? Math.round((grp.reduce((a, x) => a + x.avg, 0) / grp.length) * 10) / 10 : 0;
    return [cType, grp.length, grp.reduce((a, x) => a + x.sessions, 0), `${avgC}%`, grp.reduce((a, x) => a + x.defCount, 0)];
  });

  return {
    title: 'Department Subject Comparison',
    headerTier: 2,
    orientation: 'landscape',
    scopeLabel: `${list.length} Subjects Benchmarked`,
    periodLabel: formatPeriodLabel(dateRange),
    kpis: [
      { label: 'Subjects', value: list.length },
      { label: 'Attention Needed', value: list.filter(x => x.avg < threshold).length },
      { label: 'On Track', value: list.filter(x => x.avg >= threshold).length }
    ],
    sheets: [
      {
        name: 'All Subjects',
        columns: ['#', 'Code', 'Subject Name', 'Short', 'Cr', 'Type', 'Reg', 'Classes', 'Faculty', 'Target/Wk', 'Conducted', 'Avg %', 'Defaulters', 'Defaulter %', 'Status'],
        rows,
        pctCols: [11],
        threshold
      },
      {
        name: 'Theory vs Lab',
        columns: ['Component', 'Subject Count', 'Total Sessions', 'Avg Attendance %', 'Total Defaulters'],
        rows: byComp,
        pctCols: [3],
        threshold
      }
    ],
    recordCount: rows.length
  };
}

module.exports = {
  buildDeptSummary,
  buildDeptClassComparison,
  buildDeptSubjectComparison
};
