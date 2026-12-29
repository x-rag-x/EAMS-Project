'use strict';

const mongoose = require('mongoose');
const M = require('../../../models');
const {
  safeDateStr,
  parseDateBounds,
  formatPeriodLabel,
  calcPct,
  lookupSubjectDoc,
  isPrivilegedUser,
  getDepartmentMap,
  resolveScopedClasses,
  buildClassAttendanceKeys,
  getSubjectAndTeacherMaps,
  inSemester
} = require('./helpers');

async function resolveScopedTeachers(filters = {}, options = {}, req = null) {
  const query = { isActive: { $ne: false } };
  const targetTeacher = options.teacherId || filters.teacherId;
  if (targetTeacher && targetTeacher !== 'all') {
    if (mongoose.isValidObjectId(targetTeacher)) {
      query._id = new mongoose.Types.ObjectId(targetTeacher);
    } else {
      query.$or = [{ trackId: targetTeacher }, { employeeNo: targetTeacher }];
    }
  } else {
    const deptVal = filters.deptId || filters.departmentId;
    if (deptVal && deptVal !== 'all' && deptVal !== '__all__' && mongoose.isValidObjectId(deptVal)) {
      query.deptId = new mongoose.Types.ObjectId(deptVal);
    } else if (req && !isPrivilegedUser(req)) {
      const scopeDept = req.access?.pages?.export?.deptId || req.user?.deptId;
      if (scopeDept) query.deptId = scopeDept;
    }
  }

  return M.Teacher.find(query)
    .select('_id trackId employeeNo fullName displayName designation deptId deptCode department email workloadOverride responsibilities specials')
    .sort({ fullName: 1 })
    .lean();
}

/**
 * 13. teacher-summary — Teacher Profile & Workload Summary (Tier 1)
 */
async function buildTeacherSummary(ctx) {
  const { filters, options, dateRange, req } = ctx;
  const toggles = options.toggles || {};

  const [teachers, deptMaps, { classes }, assignments, policies, leaveDocs] = await Promise.all([
    resolveScopedTeachers(filters, options, req),
    getDepartmentMap(),
    resolveScopedClasses(filters, req),
    M.Assignment ? M.Assignment.find({ endedAt: null }).lean().catch(() => []) : [],
    M.WorkloadPolicy ? M.WorkloadPolicy.find({}).lean().catch(() => []) : [],
    M.TeacherLeaveRequest ? M.TeacherLeaveRequest.find({ status: { $in: ['Approved', 'approved'] } }).lean().catch(() => []) : []
  ]);

  const { start, end } = parseDateBounds(dateRange);
  const attQuery = {};
  const hasScopeFilter = Boolean(
    (filters.deptId && filters.deptId !== 'all' && filters.deptId !== '__all__') ||
    (filters.departmentId && filters.departmentId !== 'all' && filters.departmentId !== '__all__') ||
    (filters.classId && filters.classId !== 'all') ||
    (req && !isPrivilegedUser(req))
  );
  if (hasScopeFilter && classes.length) {
    attQuery.classId = { $in: buildClassAttendanceKeys(classes) };
  }
  if (start || end) {
    attQuery.date = {};
    if (start) attQuery.date.$gte = start;
    if (end) attQuery.date.$lte = end;
  }
  const attDocs = await M.ClassAttendance.find(await inSemester(attQuery, filters)).limit(3000).lean();

  // Map WorkloadPolicy designation rules
  const policyRuleMap = new Map();
  const policyRows = [];
  (policies || []).forEach(pol => {
    (pol.designationRules || []).forEach(r => {
      const key = String(r.designation || '').trim().toLowerCase();
      if (key) {
        policyRuleMap.set(key, r);
        policyRows.push([r.designation, r.minPerWeek ?? '—', r.maxPerWeek ?? '—', r.maxPerDay ?? '—', r.maxInRow ?? '—']);
      }
    });
  });

  // Advisor lookup by teacherId/trackId
  const advisorMap = new Map();
  classes.forEach(c => {
    const keys = [String(c.advisorTeacherId || ''), String(c.advisorTeacherTrackId || '')].filter(Boolean);
    keys.forEach(k => {
      if (!advisorMap.has(k)) advisorMap.set(k, []);
      advisorMap.get(k).push(c.name);
    });
  });

  // Period stats by teacher key
  const conductedMap = new Map();
  const subTakenMap = new Map();
  const subGivenMap = new Map();
  attDocs.forEach(doc => {
    (doc.periods || []).forEach(p => {
      const actual = String(p.teacherTrackId || p.markedBy || '');
      const sched = String(p.scheduledTeacherTrackId || '');
      if (actual) conductedMap.set(actual, (conductedMap.get(actual) || 0) + 1);
      if (p.source?.via === 'substitution') {
        if (actual) subTakenMap.set(actual, (subTakenMap.get(actual) || 0) + 1);
        if (sched && sched !== actual) subGivenMap.set(sched, (subGivenMap.get(sched) || 0) + 1);
      }
    });
  });

  // Faculty leave count
  const leaveMap = new Map();
  (leaveDocs || []).forEach(l => {
    const k = String(l.teacherId || l.teacherTrackId || '');
    if (!k) return;
    leaveMap.set(k, (leaveMap.get(k) || 0) + (Number(l.daysCount) || 1));
  });

  let withinCount = 0;
  let overloadCount = 0;
  let underloadCount = 0;

  const rows = teachers.map((t, idx) => {
    const tKeys = new Set([String(t._id), t.trackId, t.employeeNo].filter(Boolean));
    const myAsg = (assignments || []).filter(a => tKeys.has(String(a.teacherId || '')));
    const clsSet = new Set(myAsg.map(a => String(a.classId || '')).filter(Boolean));
    const subjSet = new Set(myAsg.map(a => String(a.subjectId || '')).filter(Boolean));
    const theoryWk = myAsg.filter(a => !a.isLab).reduce((s, a) => s + (Number(a.periodsPerWeek) || 0), 0);
    const labWk = myAsg.filter(a => a.isLab).reduce((s, a) => s + (Number(a.periodsPerWeek) || 0), 0);
    const totalWk = theoryWk + labWk;

    const rule = policyRuleMap.get(String(t.designation || '').trim().toLowerCase()) || null;
    const minWk = t.workloadOverride?.minPerWeek ?? rule?.minPerWeek ?? 10;
    const maxWk = t.workloadOverride?.maxPerWeek ?? rule?.maxPerWeek ?? 20;
    let compliance = 'Within Policy';
    if (totalWk > maxWk) { compliance = 'Overload'; overloadCount++; }
    else if (totalWk < minWk) { compliance = 'Underload'; underloadCount++; }
    else { withinCount++; }

    let conducted = 0, subTaken = 0, subGiven = 0, leaveDays = 0;
    tKeys.forEach(k => {
      conducted += conductedMap.get(k) || 0;
      subTaken += subTakenMap.get(k) || 0;
      subGiven += subGivenMap.get(k) || 0;
      leaveDays += leaveMap.get(k) || 0;
    });

    const dDoc = deptMaps.byId.get(String(t.deptId || ''));
    const advising = [...new Set([...(advisorMap.get(String(t._id)) || []), ...(advisorMap.get(String(t.trackId || '')) || [])])].join(', ') || '—';

    const r = [
      idx + 1,
      t.employeeNo || t.trackId || '—',
      t.fullName || t.displayName || '—',
      t.designation || 'Faculty',
      dDoc?.code || t.deptCode || t.department || '—',
      clsSet.size,
      subjSet.size,
      theoryWk,
      labWk,
      totalWk
    ];
    if (toggles.compareWorkloadPolicy !== false) {
      r.push(`${minWk}–${maxWk}`, compliance);
    }
    r.push(conducted);
    if (toggles.includeLeaveAndSubs !== false) {
      r.push(subTaken, subGiven, leaveDays);
    }
    r.push(advising);
    return r;
  });

  const cols = ['#', 'Emp No', 'Faculty Name', 'Designation', 'Dept', 'Classes', 'Subjects', 'Theory/Wk', 'Lab/Wk', 'Total/Wk'];
  if (toggles.compareWorkloadPolicy !== false) cols.push('Policy Range', 'Compliance');
  cols.push('Conducted');
  if (toggles.includeLeaveAndSubs !== false) cols.push('Subs Taken', 'Subs Given', 'Leave Days');
  cols.push('Class Advisor');

  const sheets = [{ name: 'Workload Summary', columns: cols, rows }];
  if (toggles.compareWorkloadPolicy !== false && policyRows.length) {
    sheets.push({
      name: 'Policy Thresholds',
      columns: ['Designation', 'Min/Wk', 'Max/Wk', 'Max/Day', 'Max In Row'],
      rows: policyRows
    });
  }

  return {
    title: 'Faculty Profile & Workload Summary',
    headerTier: 1,
    orientation: 'landscape',
    scopeLabel: teachers.length === 1 ? teachers[0].fullName : `${teachers.length} Faculty Members`,
    periodLabel: formatPeriodLabel(dateRange),
    metaPairs: [
      ['Faculty Count', String(teachers.length)],
      ['Within Policy', String(withinCount)],
      ['Overload / Underload', `${overloadCount} / ${underloadCount}`]
    ],
    kpis: [
      { label: 'Total Faculty', value: teachers.length },
      { label: 'Within Policy', value: withinCount },
      { label: 'Overload', value: overloadCount },
      { label: 'Underload', value: underloadCount }
    ],
    signatures: ['Head of Department', 'Principal'],
    sheets,
    recordCount: rows.length
  };
}

/**
 * 14. teacher-classes — Teacher Class & Subject Allocation (Tier 2)
 */
async function buildTeacherClasses(ctx) {
  const { filters, options, dateRange, req } = ctx;
  const toggles = options.toggles || {};

  const [teachers, { byKey: classByKey }, { subjectMap }, assignments] = await Promise.all([
    resolveScopedTeachers(filters, options, req),
    resolveScopedClasses(filters, req),
    getSubjectAndTeacherMaps(),
    M.Assignment ? M.Assignment.find({ endedAt: null }).lean().catch(() => []) : []
  ]);

  const { start, end } = parseDateBounds(dateRange);
  const sessQuery = {};
  if (start || end) {
    sessQuery.date = {};
    if (start) sessQuery.date.$gte = start;
    if (end) sessQuery.date.$lte = end;
  }

  const [attDocs, classSessions] = await Promise.all([
    M.ClassAttendance.find(await inSemester(sessQuery, filters)).limit(3000).lean(),
    M.ClassSession ? M.ClassSession.find(sessQuery).limit(3000).lean().catch(() => []) : []
  ]);

  // Index marked sessions & avg attendance by (teacherKey|classId|subjectKey)
  const markedStats = new Map();
  attDocs.forEach(doc => {
    const dStr = safeDateStr(doc.date);
    (doc.periods || []).forEach(p => {
      const tk = String(p.teacherTrackId || p.markedBy || '');
      const ck = String(doc.classId || '');
      const sk = String(p.subjectTrackId || '').trim().toUpperCase();
      const k = `${tk}|${ck}|${sk}`;
      if (!markedStats.has(k)) markedStats.set(k, { marked: 0, sp: 0, pres: 0, lastDate: '' });
      const m = markedStats.get(k);
      m.marked++;
      if (dStr > m.lastDate) m.lastDate = dStr;
      (p.records || []).forEach(r => {
        m.sp++;
        if (r.status === 'P') m.pres++;
      });
    });
  });

  const schedStats = new Map();
  (classSessions || []).forEach(cs => {
    const tk = String(cs.scheduledTeacher || cs.actualTeacher || '');
    const ck = String(cs.classId || '');
    const sk = String(cs.subjectId || '').trim().toUpperCase();
    const k = `${tk}|${ck}|${sk}`;
    schedStats.set(k, (schedStats.get(k) || 0) + 1);
  });

  const rows = [];
  let idx = 1;
  teachers.forEach(t => {
    const tKeys = [String(t._id), t.trackId, t.employeeNo].filter(Boolean);
    const tKeySet = new Set(tKeys);
    const myAsg = (assignments || []).filter(a => tKeySet.has(String(a.teacherId || '')));

    myAsg.forEach(a => {
      const cls = classByKey.get(String(a.classId || '')) || {};
      const subj = lookupSubjectDoc(subjectMap, a.subjectId);
      const cKeys = [String(a.classId || ''), cls.trackId, cls.name].filter(Boolean);
      const sKeys = [...new Set([String(a.subjectId || ''), subj.trackId, subj.courseCode, subj.code, subj.subjectCode].filter(Boolean).map(x => String(x).trim().toUpperCase()))];

      let marked = 0, sp = 0, pres = 0, lastDate = '', scheduled = 0;
      tKeys.forEach(tk => {
        cKeys.forEach(ck => {
          sKeys.forEach(sk => {
            const m = markedStats.get(`${tk}|${ck}|${sk}`);
            if (m) {
              marked += m.marked;
              sp += m.sp;
              pres += m.pres;
              if (m.lastDate > lastDate) lastDate = m.lastDate;
            }
            scheduled += schedStats.get(`${tk}|${ck}|${sk}`) || 0;
          });
        });
      });

      const effSched = Math.max(scheduled, marked);
      const compliancePct = effSched > 0 ? `${calcPct(marked, effSched)}%` : '—';
      const avgAtt = calcPct(pres, sp);

      const r = [
        idx++,
        t.fullName || t.displayName || '—',
        t.employeeNo || '—',
        t.designation || 'Faculty',
        cls.name || String(a.classId || '—'),
        cls.year ? `Y${cls.year}/S${cls.sem || ''}` : '—',
        cls.section || '—'
      ];
      if (toggles.includeRooms !== false) r.push(cls.hallNo || '—');
      r.push(
        subj.courseCode || subj.code || '—',
        subj.name || subj.shortForm || '—',
        a.isLab ? 'Lab' : 'Theory',
        a.periodsPerWeek || 0,
        effSched,
        marked,
        Math.max(0, effSched - marked)
      );
      if (toggles.includeCompliance !== false) r.push(compliancePct);
      r.push(`${avgAtt}%`, lastDate || '—');
      rows.push(r);
    });
  });

  const cols = ['#', 'Faculty Name', 'Emp No', 'Designation', 'Class', 'Yr/Sem', 'Sec'];
  if (toggles.includeRooms !== false) cols.push('Hall No');
  cols.push('Code', 'Subject', 'Type', 'Wkly', 'Scheduled', 'Marked', 'Pending');
  if (toggles.includeCompliance !== false) cols.push('Compliance %');
  cols.push('Avg Att %', 'Last Marked');

  return {
    title: 'Teacher Class & Subject Allocation',
    headerTier: 2,
    orientation: 'landscape',
    scopeLabel: teachers.length === 1 ? teachers[0].fullName : `${teachers.length} Faculty`,
    periodLabel: formatPeriodLabel(dateRange),
    kpis: [
      { label: 'Faculty', value: teachers.length },
      { label: 'Allocations', value: rows.length }
    ],
    sheets: [{ name: 'Allocations', columns: cols, rows, pctCols: [cols.length - 2] }],
    recordCount: rows.length
  };
}

/**
 * 15. teacher-attendance-analysis — Teacher Attendance Marking Compliance Audit (Tier 2)
 */
async function buildTeacherAttendanceAnalysis(ctx) {
  const { filters, options, dateRange, req } = ctx;
  const methodFilter = String(options.markingMethod || 'all').toLowerCase();
  const toggles = options.toggles || {};

  const [teachers, deptMaps] = await Promise.all([
    resolveScopedTeachers(filters, options, req),
    getDepartmentMap()
  ]);

  const { start, end } = parseDateBounds(dateRange);
  const attQuery = {};
  if (start || end) {
    attQuery.date = {};
    if (start) attQuery.date.$gte = start;
    if (end) attQuery.date.$lte = end;
  }

  const [attDocs, classSessions] = await Promise.all([
    M.ClassAttendance.find(await inSemester(attQuery, filters)).limit(3500).lean(),
    M.ClassSession ? M.ClassSession.find(attQuery).limit(3500).lean().catch(() => []) : []
  ]);

  const teacherStats = new Map();
  const keyToTeacherId = new Map();
  teachers.forEach(t => {
    const id = String(t._id);
    keyToTeacherId.set(id, id);
    if (t.trackId) keyToTeacherId.set(String(t.trackId), id);
    if (t.employeeNo) keyToTeacherId.set(String(t.employeeNo), id);
    teacherStats.set(id, {
      t,
      scheduled: 0,
      marked: 0,
      finalized: 0,
      qr: 0,
      quickpass: 0,
      manual: 0,
      rep: 0,
      adminEdit: 0,
      direct: 0,
      sub: 0,
      drift: 0,
      sp: 0,
      pres: 0
    });
  });

  const flaggedRows = [];

  (classSessions || []).forEach(cs => {
    const tid = keyToTeacherId.get(String(cs.actualTeacher || cs.scheduledTeacher || ''));
    if (!tid) return;
    const st = teacherStats.get(tid);
    st.scheduled++;
    if (cs.timetableDrift) st.drift++;
    if (cs.status && cs.status !== 'completed' && cs.status !== 'marked') {
      flaggedRows.push([safeDateStr(cs.date), st.t.fullName, cs.className || cs.classId || '—', `P${cs.periodNumber || 1}`, cs.subjectName || '—', cs.status, cs.timetableDrift ? 'Drift' : 'Unmarked']);
    }
  });

  attDocs.forEach(doc => {
    const dStr = safeDateStr(doc.date);
    (doc.periods || []).forEach(p => {
      const tid = keyToTeacherId.get(String(p.teacherTrackId || p.markedBy || ''));
      if (!tid) return;
      const method = String(p.source?.method || 'Manual');
      if (methodFilter !== 'all' && !method.toLowerCase().includes(methodFilter)) return;

      const st = teacherStats.get(tid);
      st.marked++;
      if (doc.isFinalized) st.finalized++;
      const mLow = method.toLowerCase();
      if (mLow.includes('qr')) st.qr++;
      else if (mLow.includes('quick')) st.quickpass++;
      else if (mLow.includes('rep')) st.rep++;
      else if (mLow.includes('admin')) st.adminEdit++;
      else st.manual++;

      if (p.source?.via === 'substitution') st.sub++;
      else st.direct++;

      (p.records || []).forEach(r => {
        st.sp++;
        if (r.status === 'P') st.pres++;
      });

      if (!doc.isFinalized && toggles.includeUnfinalized !== false) {
        flaggedRows.push([dStr, st.t.fullName, doc.classId || '—', `P${p.periodNumber || 1}`, p.subjectTrackId || '—', method, 'Not Finalized']);
      }
    });
  });

  const rows = [];
  const chartItems = [];
  let idx = 1;
  teacherStats.forEach(st => {
    const dDoc = deptMaps.byId.get(String(st.t.deptId || ''));
    const effSched = Math.max(st.scheduled, st.marked);
    const finPct = st.marked > 0 ? calcPct(st.finalized, st.marked) : 0;
    const avgAtt = calcPct(st.pres, st.sp);
    if (st.marked > 0) chartItems.push({ label: st.t.fullName, value: finPct });

    const r = [
      idx++,
      st.t.employeeNo || '—',
      st.t.fullName || '—',
      dDoc?.code || st.t.deptCode || '—',
      effSched,
      st.marked,
      `${finPct}%`,
      st.qr,
      st.quickpass,
      st.manual,
      st.rep,
      st.adminEdit
    ];
    if (toggles.includeSubstitutionAudit !== false) r.push(st.direct, st.sub, st.drift);
    r.push(`${avgAtt}%`);
    rows.push(r);
  });

  const cols = ['#', 'Emp No', 'Faculty Name', 'Dept', 'Scheduled', 'Marked', 'Finalized %', 'Live QR', 'QuickPass', 'Manual', 'Rep Share', 'Admin Edit'];
  if (toggles.includeSubstitutionAudit !== false) cols.push('Direct', 'Sub', 'Drift');
  cols.push('Avg Att %');

  const sheets = [{ name: 'Faculty Audit', columns: cols, rows, pctCols: [6, cols.length - 1] }];
  if (toggles.includeUnfinalized !== false) {
    sheets.push({
      name: 'Flagged Sessions',
      columns: ['Date', 'Faculty', 'Class', 'Period', 'Subject', 'Method/Status', 'Flag'],
      rows: flaggedRows.slice(0, 200),
      emptyMessage: 'No unfinalized or flagged sessions found.'
    });
  }

  return {
    title: 'Faculty Attendance Marking Compliance Audit',
    headerTier: 2,
    orientation: 'landscape',
    scopeLabel: teachers.length === 1 ? teachers[0].fullName : `${teachers.length} Faculty`,
    periodLabel: formatPeriodLabel(dateRange),
    kpis: [
      { label: 'Faculty Audited', value: rows.length },
      { label: 'Sessions Marked', value: rows.reduce((a, r) => a + (Number(r[5]) || 0), 0) },
      { label: 'Flagged Sessions', value: flaggedRows.length }
    ],
    chart: chartItems.length ? { title: 'Finalization Compliance (%)', items: chartItems.slice(0, 10), max: 100 } : null,
    sheets,
    recordCount: rows.length
  };
}

module.exports = {
  buildTeacherSummary,
  buildTeacherClasses,
  buildTeacherAttendanceAnalysis
};
