'use strict';

const M = require('../../../models');
const {
  safeDateStr,
  parseDateBounds,
  formatPeriodLabel,
  calcPct,
  formatPct,
  lookupSubjectDoc,
  formatSubjectComponent,
  resolveScopedClasses,
  buildClassAttendanceKeys,
  resolveScopedStudents,
  getSubjectAndTeacherMaps,
  inSemester
} = require('./helpers');

/**
 * 10. subject-summary — Subject Attendance Summary (Tier 2)
 */
async function buildSubjectSummary(ctx) {
  const { filters, options, dateRange, req } = ctx;
  const threshold = Number(options.threshold) || 75;
  const componentFilter = String(options.component || 'all').toLowerCase();

  const [{ classes, byKey: classByKey }, { subjects, teacherMap }] = await Promise.all([
    resolveScopedClasses(filters, req),
    getSubjectAndTeacherMaps()
  ]);

  const deptVal = filters.deptId || filters.departmentId;
  let filteredSubjects = subjects.filter(s => {
    if (filters.subjectId && String(s._id) !== String(filters.subjectId) && String(s.trackId) !== String(filters.subjectId)) return false;
    if (deptVal && deptVal !== 'all' && deptVal !== '__all__' && String(s.deptId || '') !== String(deptVal)) return false;
    if (componentFilter !== 'all') {
      const comp = (s.isBlend ? 'blend' : String(s.component || 'theory')).toLowerCase();
      if (!comp.includes(componentFilter)) return false;
    }
    return true;
  });

  const { start, end } = parseDateBounds(dateRange);
  const attQuery = {};
  if (classes.length) attQuery.classId = { $in: buildClassAttendanceKeys(classes) };
  if (start || end) {
    attQuery.date = {};
    if (start) attQuery.date.$gte = start;
    if (end) attQuery.date.$lte = end;
  }

  const [assignments, attDocs] = await Promise.all([
    M.Assignment ? M.Assignment.find({ endedAt: null }).lean().catch(() => []) : [],
    M.ClassAttendance.find(await inSemester(attQuery, filters)).limit(3000).lean()
  ]);

  // Aggregate periods per subjectTrackId / _id
  const statsMap = new Map();
  const keyOf = (s) => String(s.trackId || s._id);
  const idToCanon = new Map();
  const addCanon = (raw, k) => {
    if (!raw) return;
    const str = String(raw).trim();
    if (!str) return;
    idToCanon.set(str, k);
    idToCanon.set(str.toUpperCase(), k);
  };
  filteredSubjects.forEach(s => {
    const k = keyOf(s);
    addCanon(s._id, k);
    addCanon(s.trackId, k);
    addCanon(s.courseCode, k);
    addCanon(s.code, k);
    addCanon(s.subjectCode, k);
    statsMap.set(k, {
      s,
      classes: new Set(),
      faculty: new Set(),
      conducted: 0,
      studentPeriods: 0,
      presentPeriods: 0,
      perStudent: new Map(),
      lastDate: ''
    });
  });

  (assignments || []).forEach(a => {
    const rawS = String(a.subjectId || '').trim();
    const k = idToCanon.get(rawS) || idToCanon.get(rawS.toUpperCase());
    if (!k) return;
    const st = statsMap.get(k);
    const cls = classByKey.get(String(a.classId || ''));
    if (cls) st.classes.add(cls.name);
    const tDoc = teacherMap.get(String(a.teacherId || ''));
    if (tDoc) st.faculty.add(tDoc.fullName || tDoc.displayName);
  });

  attDocs.forEach(doc => {
    const dStr = safeDateStr(doc.date);
    const cls = classByKey.get(String(doc.classId || ''));
    (doc.periods || []).forEach(p => {
      const rawS = String(p.subjectTrackId || '').trim();
      const k = idToCanon.get(rawS) || idToCanon.get(rawS.toUpperCase());
      if (!k) return;
      const st = statsMap.get(k);
      st.conducted++;
      if (cls) st.classes.add(cls.name);
      const tDoc = teacherMap.get(String(p.teacherTrackId || p.markedBy || ''));
      if (tDoc) st.faculty.add(tDoc.fullName || tDoc.displayName);
      if (dStr > st.lastDate) st.lastDate = dStr;
      (p.records || []).forEach(r => {
        st.studentPeriods++;
        const sk = String(r.studentTrackId);
        if (!st.perStudent.has(sk)) st.perStudent.set(sk, { h: 0, p: 0 });
        const ps = st.perStudent.get(sk);
        ps.h++;
        if (r.status === 'P') {
          st.presentPeriods++;
          ps.p++;
        }
      });
    });
  });

  const sortBy = String(options.sortBy || 'course_code').trim();
  const entries = [...statsMap.values()].map(st => {
    const avgPct = calcPct(st.presentPeriods, st.studentPeriods);
    let above = 0;
    let below = 0;
    st.perStudent.forEach(ps => {
      if (calcPct(ps.p, ps.h) >= threshold) above++;
      else below++;
    });
    const comp = formatSubjectComponent(st.s, st.s.courseCode || st.s.subjectCode || '');
    return { st, avgPct, above, below, comp };
  });

  if (sortBy === 'avg_asc') {
    entries.sort((a, b) => a.avgPct - b.avgPct || String(a.st.s.courseCode || '').localeCompare(String(b.st.s.courseCode || '')));
  } else if (sortBy === 'sessions_desc') {
    entries.sort((a, b) => b.st.conducted - a.st.conducted || a.avgPct - b.avgPct);
  } else {
    entries.sort((a, b) => String(a.st.s.courseCode || a.st.s.code || a.st.s.name || '').localeCompare(String(b.st.s.courseCode || b.st.s.code || b.st.s.name || '')));
  }

  const rows = [];
  const breakdownRows = [];
  let idx = 1;
  entries.forEach(({ st, avgPct, above, below, comp }) => {
    rows.push([
      idx++,
      st.s.courseCode || st.s.code || '—',
      st.s.shortForm || st.s.shortName || '—',
      st.s.name || '—',
      st.s.credits ?? '—',
      comp,
      st.s.regulation || '—',
      [...st.classes].join(', ') || '—',
      [...st.faculty].join(', ') || '—',
      st.s.slotsTarget ?? '—',
      st.conducted,
      formatPct(avgPct),
      above,
      below,
      st.lastDate || '—'
    ]);
    [...st.classes].forEach(cName => {
      breakdownRows.push([st.s.courseCode || st.s.code || '—', st.s.name || '—', cName, [...st.faculty].join(', ') || '—', st.conducted, formatPct(avgPct)]);
    });
  });

  const overallAvg = rows.length
    ? Math.round((rows.reduce((a, r) => a + parseFloat(r[11] || 0), 0) / rows.length) * 10) / 10
    : 0;

  return {
    title: 'Subject Attendance Summary',
    headerTier: 2,
    orientation: 'landscape',
    scopeLabel: filters.subjectId ? (filteredSubjects[0]?.name || 'Subject') : 'Scoped Subjects',
    periodLabel: formatPeriodLabel(dateRange),
    kpis: [
      { label: 'Subjects', value: rows.length },
      { label: 'Avg Attendance %', value: `${overallAvg}%` },
      { label: 'Total Sessions', value: rows.reduce((a, r) => a + (Number(r[10]) || 0), 0) }
    ],
    sheets: [
      {
        name: 'Subject Summary',
        columns: ['#', 'Course Code', 'Short', 'Subject Title', 'Credits', 'Component', 'Reg', 'Mapped Classes', 'Faculty', 'Target/Wk', 'Conducted', 'Avg %', `≥${threshold}%`, `<${threshold}%`, 'Last Marked'],
        rows,
        pctCols: [11],
        threshold
      },
      {
        name: 'Class-Subject Map',
        columns: ['Course Code', 'Subject Title', 'Class', 'Faculty', 'Sessions', 'Avg %'],
        rows: breakdownRows,
        pctCols: [5],
        threshold
      }
    ],
    recordCount: rows.length
  };
}

/**
 * 11. subject-performance — Subject Performance & Section Comparison (Tier 2)
 */
async function buildSubjectPerformance(ctx) {
  const { filters, options, dateRange, req } = ctx;
  const threshold = Number(options.threshold) || 75;
  const toggles = options.toggles || {};

  const [{ classes, byKey: classByKey }, { subjects, subjectMap, teacherMap }] = await Promise.all([
    resolveScopedClasses(filters, req),
    getSubjectAndTeacherMaps()
  ]);

  const targetSubject = filters.subjectId
    ? (lookupSubjectDoc(subjectMap, filters.subjectId)._id
      ? lookupSubjectDoc(subjectMap, filters.subjectId)
      : subjects.find(s => String(s._id) === String(filters.subjectId)))
    : subjects[0];

  if (!targetSubject) {
    return {
      title: 'Subject Performance & Section Comparison',
      headerTier: 2,
      orientation: 'portrait',
      scopeLabel: 'No subject matched',
      periodLabel: formatPeriodLabel(dateRange),
      sheets: [{ name: 'Section Comparison', columns: ['Class', 'Avg %'], rows: [] }],
      recordCount: 0
    };
  }

  const subjKeys = new Set(
    [String(targetSubject._id), targetSubject.trackId, targetSubject.courseCode, targetSubject.code, targetSubject.subjectCode]
      .filter(Boolean)
      .flatMap(k => {
        const s = String(k).trim();
        return s ? [s, s.toUpperCase()] : [];
      })
  );
  const { start, end } = parseDateBounds(dateRange);
  const attQuery = classes.length ? { classId: { $in: buildClassAttendanceKeys(classes) } } : {};
  if (start || end) {
    attQuery.date = {};
    if (start) attQuery.date.$gte = start;
    if (end) attQuery.date.$lte = end;
  }

  const [attDocs, { students }] = await Promise.all([
    M.ClassAttendance.find(await inSemester(attQuery, filters)).limit(3000).lean(),
    resolveScopedStudents(filters, {}, req)
  ]);

  const studentLookup = new Map();
  students.forEach(s => {
    studentLookup.set(s._trackKey, s);
    studentLookup.set(String(s._id), s);
    if (s.registerNo) studentLookup.set(String(s.registerNo), s);
  });

  const secMap = new Map();
  const studentSubjMap = new Map();

  attDocs.forEach(doc => {
    const cls = classByKey.get(String(doc.classId || ''));
    const clsName = cls?.name || String(doc.classId || 'Class');
    (doc.periods || []).forEach(p => {
      const pKey = String(p.subjectTrackId || '').trim();
      if (!subjKeys.has(pKey) && !subjKeys.has(pKey.toUpperCase())) return;
      if (!secMap.has(clsName)) {
        secMap.set(clsName, {
          className: clsName,
          section: cls?.section || '—',
          faculty: new Set(),
          conducted: 0,
          od: 0,
          leave: 0,
          perStudent: new Map()
        });
      }
      const sec = secMap.get(clsName);
      sec.conducted++;
      const tDoc = teacherMap.get(String(p.teacherTrackId || p.markedBy || ''));
      if (tDoc) sec.faculty.add(tDoc.fullName || tDoc.displayName);

      (p.records || []).forEach(r => {
        const sk = String(r.studentTrackId);
        if (!sec.perStudent.has(sk)) sec.perStudent.set(sk, { h: 0, p: 0 });
        const ps = sec.perStudent.get(sk);
        ps.h++;
        if (r.status === 'P') ps.p++;
        if (r.reason === 'od') sec.od++;
        if (r.reason === 'leave') sec.leave++;

        const globalKey = `${clsName}::${sk}`;
        if (!studentSubjMap.has(globalKey)) studentSubjMap.set(globalKey, { sk, className: clsName, h: 0, p: 0 });
        const gs = studentSubjMap.get(globalKey);
        gs.h++;
        if (r.status === 'P') gs.p++;
      });
    });
  });

  const secRows = [];
  const chartItems = [];
  let sIdx = 1;
  secMap.forEach(sec => {
    let b90 = 0, b75 = 0, b65 = 0, bLow = 0, sumPct = 0;
    sec.perStudent.forEach(ps => {
      const pct = calcPct(ps.p, ps.h);
      sumPct += pct;
      if (pct >= 90) b90++;
      else if (pct >= 75) b75++;
      else if (pct >= 65) b65++;
      else bLow++;
    });
    const avg = sec.perStudent.size ? Math.round((sumPct / sec.perStudent.size) * 10) / 10 : 0;
    chartItems.push({ label: sec.className, value: avg });

    const r = [sIdx++, sec.className, sec.section, [...sec.faculty].join(', ') || '—', sec.perStudent.size, sec.conducted, `${avg}%`];
    if (toggles.includeBands !== false) r.push(b90, b75, b65, bLow);
    r.push(sec.od, sec.leave);
    secRows.push(r);
  });

  const secCols = ['#', 'Class', 'Sec', 'Faculty', 'Students', 'Conducted', 'Avg %'];
  if (toggles.includeBands !== false) secCols.push('≥90%', '75–89%', '65–74%', '<65%');
  secCols.push('OD', 'Leave');

  const rosterRows = [...studentSubjMap.values()]
    .map(x => {
      const st = studentLookup.get(x.sk) || {};
      const pct = calcPct(x.p, x.h);
      return {
        regNo: st.registerNo || x.sk,
        name: st.fullName || '—',
        className: x.className,
        h: x.h,
        p: x.p,
        ab: Math.max(0, x.h - x.p),
        pct
      };
    })
    .sort((a, b) => a.pct - b.pct);

  const sheets = [{
    name: 'Section Comparison',
    pdfTitle: `${targetSubject.courseCode || targetSubject.code || ''} · ${targetSubject.name} — Section Comparison`,
    columns: secCols,
    rows: secRows,
    pctCols: [6],
    threshold
  }];

  if (toggles.includeTopAbsentees !== false) {
    sheets.push({
      name: 'Student Roster',
      pdfTitle: 'Student-Wise Subject Attendance (Lowest First)',
      columns: ['#', 'Register No', 'Student Name', 'Class', 'Held', 'Attended', 'Absent', 'Attendance %'],
      rows: rosterRows.slice(0, 150).map((r, i) => [i + 1, r.regNo, r.name, r.className, r.h, r.p, r.ab, `${r.pct}%`]),
      pctCols: [7],
      threshold
    });
  }

  return {
    title: 'Subject Performance & Section Comparison',
    headerTier: 2,
    orientation: 'landscape',
    scopeLabel: `${targetSubject.courseCode || targetSubject.code || ''} · ${targetSubject.name}`,
    periodLabel: formatPeriodLabel(dateRange),
    kpis: [
      { label: 'Course Code', value: targetSubject.courseCode || targetSubject.code || '—' },
      { label: 'Credits / Type', value: `${targetSubject.credits ?? '—'} · ${formatSubjectComponent(targetSubject, targetSubject.courseCode || targetSubject.subjectCode || '')}` },
      { label: 'Sections', value: secRows.length },
      { label: 'Students Tracked', value: rosterRows.length }
    ],
    chart: chartItems.length ? { title: 'Section-Wise Average Attendance (%)', items: chartItems, max: 100 } : null,
    sheets,
    recordCount: Math.max(secRows.length, rosterRows.length)
  };
}

/**
 * 12. subject-trend — Subject Attendance Trend (Tier 2)
 */
async function buildSubjectTrend(ctx) {
  const { filters, options, dateRange, req } = ctx;
  const grouping = options.grouping || 'weekly'; // daily | weekly | monthly
  const toggles = options.toggles || {};

  const [{ classes }, { subjects, subjectMap }] = await Promise.all([
    resolveScopedClasses(filters, req),
    getSubjectAndTeacherMaps()
  ]);

  const targetSubject = filters.subjectId
    ? (lookupSubjectDoc(subjectMap, filters.subjectId)._id
      ? lookupSubjectDoc(subjectMap, filters.subjectId)
      : subjects.find(s => String(s._id) === String(filters.subjectId)))
    : subjects[0];

  if (!targetSubject) {
    return {
      title: 'Subject Attendance Trend',
      headerTier: 2,
      orientation: 'landscape',
      scopeLabel: 'No subject matched',
      periodLabel: formatPeriodLabel(dateRange),
      sheets: [{ name: 'Trend', columns: ['Period', 'Avg %'], rows: [] }],
      recordCount: 0
    };
  }

  const subjKeys = new Set(
    [String(targetSubject._id), targetSubject.trackId, targetSubject.courseCode, targetSubject.code, targetSubject.subjectCode]
      .filter(Boolean)
      .flatMap(k => {
        const s = String(k).trim();
        return s ? [s, s.toUpperCase()] : [];
      })
  );
  const { start, end } = parseDateBounds(dateRange);
  const attQuery = classes.length ? { classId: { $in: buildClassAttendanceKeys(classes) } } : {};
  if (start || end) {
    attQuery.date = {};
    if (start) attQuery.date.$gte = start;
    if (end) attQuery.date.$lte = end;
  }

  const attDocs = await M.ClassAttendance.find(await inSemester(attQuery, filters)).sort({ date: 1 }).limit(3000).lean();

  const bucketKey = (dStr) => {
    if (!dStr) return 'Unknown';
    if (grouping === 'daily') return dStr;
    if (grouping === 'monthly') return dStr.slice(0, 7);
    // ISO week start (Monday)
    const dt = new Date(`${dStr}T00:00:00.000Z`);
    const day = dt.getUTCDay() || 7;
    dt.setUTCDate(dt.getUTCDate() - day + 1);
    return `Wk ${dt.toISOString().slice(0, 10)}`;
  };

  const buckets = new Map();
  const rawSessions = [];

  attDocs.forEach(doc => {
    const dStr = safeDateStr(doc.date);
    const bk = bucketKey(dStr);
    (doc.periods || []).forEach(p => {
      const pKey = String(p.subjectTrackId || '').trim();
      if (!subjKeys.has(pKey) && !subjKeys.has(pKey.toUpperCase())) return;
      if (!buckets.has(bk)) {
        buckets.set(bk, { label: bk, sessions: 0, subs: 0, totalSP: 0, presentSP: 0, odLeave: 0, topics: new Set() });
      }
      const b = buckets.get(bk);
      b.sessions++;
      const isSub = p.source?.via === 'substitution';
      if (isSub) b.subs++;
      if (p.topic) b.topics.add(String(p.topic).trim());

      const recs = p.records || [];
      const pres = recs.filter(r => r.status === 'P').length;
      const odL = recs.filter(r => r.reason === 'od' || r.reason === 'leave').length;
      b.totalSP += recs.length;
      b.presentSP += pres;
      b.odLeave += odL;

      const pLabel = Array.isArray(p.periodNumbers) && p.periodNumbers.length
        ? `P${p.periodNumbers.join(',P')}`
        : `P${p.periodNumber || 1}`;
      rawSessions.push([dStr, pLabel, isSub ? 'Substitution' : 'Direct', recs.length, pres, Math.max(0, recs.length - pres), formatPct(calcPct(pres, recs.length)), p.topic || '—']);
    });
  });

  const sortedBuckets = [...buckets.values()];
  let prevPct = null;
  const chartItems = [];
  const rows = sortedBuckets.map((b, idx) => {
    const pct = calcPct(b.presentSP, b.totalSP);
    const delta = prevPct === null ? '—' : `${pct - prevPct >= 0 ? '+' : ''}${Math.round((pct - prevPct) * 10) / 10}%`;
    prevPct = pct;
    chartItems.push({ label: b.label, value: pct });

    const r = [idx + 1, b.label, b.sessions];
    if (toggles.flagSubstitutions !== false) r.push(b.subs);
    r.push(b.totalSP, b.presentSP, Math.max(0, b.totalSP - b.presentSP), b.odLeave, `${pct}%`, delta);
    if (toggles.includeTopics !== false) r.push([...b.topics].slice(0, 3).join('; ') || '—');
    return r;
  });

  const cols = ['#', 'Bucket', 'Sessions'];
  if (toggles.flagSubstitutions !== false) cols.push('Substituted');
  cols.push('Student-Periods', 'Present', 'Absent', 'OD/Leave', 'Attendance %', 'Change %');
  if (toggles.includeTopics !== false) cols.push('Topics Covered');

  const pctIdx = toggles.flagSubstitutions !== false ? 8 : 7;

  return {
    title: `Subject Attendance Trend (${grouping.charAt(0).toUpperCase() + grouping.slice(1)})`,
    headerTier: 2,
    orientation: 'landscape',
    scopeLabel: `${targetSubject.courseCode || targetSubject.code || ''} · ${targetSubject.name}`,
    periodLabel: formatPeriodLabel(dateRange),
    kpis: [
      { label: 'Grouping', value: grouping.toUpperCase() },
      { label: 'Buckets', value: rows.length },
      { label: 'Total Sessions', value: rawSessions.length }
    ],
    chart: chartItems.length ? { title: 'Attendance Trend Over Time (%)', items: chartItems, max: 100 } : null,
    sheets: [
      { name: 'Trend Summary', columns: cols, rows, pctCols: [pctIdx] },
      { name: 'Session Log', columns: ['Date', 'Period', 'Via', 'Total', 'Present', 'Absent', 'Attendance %', 'Topic'], rows: rawSessions, pctCols: [6] }
    ],
    recordCount: rows.length
  };
}

module.exports = {
  buildSubjectSummary,
  buildSubjectPerformance,
  buildSubjectTrend
};
