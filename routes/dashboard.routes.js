const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const mongoose = require('mongoose');
const M = require('../models');
const countService = require('../services/countService');
const { authMiddleware, requirePage } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/dashboard.schema');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const { normalizeYearRange } = require('../utils/yearFormat');
const { todayInInstitutionTz, todayIST } = require('../utils/institutionTime');
const { getSetting } = require('../utils/settingsCache');
const { sendNotice } = require('../services/notify/legacy');
const notify = require('../services/notify');
const { logAction } = require('../utils/logAction');
const { clientLogLimiter } = require('../utils/rateLimiters');

// The signed-in admin's own inbox: how many notices wait for their answer, and how many they have.
const myInbox = req => ({ recipientId: req.user._id, recipientModel: 'Teacher' });
const waitingForMe = async req => (await notify.summary(myInbox(req))).needsYou;

router.get('/summary', authMiddleware, requirePage('admin', 'view', { tab: 'dash' }), validate(S['GET /summary']), asyncHandler(async (req, res) => {
  const [aggregated, pendingNotifs] = await Promise.all([
    countService.getCounts(),
    waitingForMe(req),
  ]);
  res.json({
    students: Number(aggregated?.students) || 0,
    depts: Number(aggregated?.departments) || 0,
    teachers: Number(aggregated?.activeTeachers !== undefined ? aggregated.activeTeachers : aggregated?.teachers) || 0,
    classes: Number(aggregated?.classes) || 0,
    pendingNotifs: Number(pendingNotifs) || 0,
  });
}));

router.get('/counts', authMiddleware, requirePage('admin', 'view', { tab: 'dash' }), validate(S['GET /counts']), asyncHandler(async (req, res) => {
  const [aggregated, assignments, notifications, pendingNotifs] = await Promise.all([
    countService.getCounts(),
    typeof M.Assignment.estimatedDocumentCount === 'function'
      ? M.Assignment.estimatedDocumentCount().catch(() => 0)
      : Promise.resolve(0),
    M.Inbox.countDocuments(Object.assign({ state: { $ne: 'archived' } }, myInbox(req))),
    waitingForMe(req),
  ]);

  const depts = Number(aggregated?.departments) || 0;
  const classes = Number(aggregated?.classes) || 0;
  const subjects = Number(aggregated?.subjects) || 0;
  const students = Number(aggregated?.students) || 0;
  // BUG-008: Use activeTeachers consistently across /counts and /muster so badges and cards agree
  const teachers = Number(aggregated?.activeTeachers !== undefined ? aggregated.activeTeachers : aggregated?.teachers) || 0;
  const attendanceRecords = Number(aggregated?.attendanceRecords) || 0;
  const users = (students + teachers);

  res.json({
    depts,
    classes,
    subjects,
    students,
    users,
    teachers,
    assignments: Number(assignments) || 0,
    logs: 0,
    notifications: Number(notifications) || 0,
    pendingNotifs: Number(pendingNotifs) || 0,
    attendanceRecords,
  });
}));


// GET /api/dashboard/attendance-overview — Aggregated attendance chart data
// Query: ?deptId=&classId=&batch=&academicYear=&from=&to=&date=&reportType=overall|specific
router.get('/attendance-overview', authMiddleware, requirePage('admin', 'view', { tab: 'dash' }), validate(S['GET /attendance-overview']), asyncHandler(async (req, res) => {
  let deptId = sanitizeToString(req.query.deptId);
  const classId = sanitizeToString(req.query.classId);
  if (req.scope && req.scope.deptId && !req.user?.isSudoAdmin) {
    if (deptId && String(deptId) !== String(req.scope.deptId)) {
      return res.status(403).json({ error: 'Access denied: department outside your scope' });
    }
    deptId = String(req.scope.deptId);
    if (classId && mongoose.isValidObjectId(classId)) {
      const clsChk = await M.Class.findById(classId).select('deptId').lean();
      if (!clsChk || String(clsChk.deptId) !== String(req.scope.deptId)) {
        return res.status(403).json({ error: 'Access denied: class outside your scope' });
      }
    }
  }
  const subjectId = sanitizeToString(req.query.subjectId);
  const batch = sanitizeToString(req.query.batch);
  const academicYear = sanitizeToString(req.query.academicYear);
  const from = sanitizeToString(req.query.from);
  const to = sanitizeToString(req.query.to);
  const date = sanitizeToString(req.query.date);
  const reportType = sanitizeToString(req.query.reportType);
  let classIds = [];
  if (classId) {
    classIds = [classId];
  } else {
    const normBatch = batch ? normalizeYearRange(batch) : '';
    const normAcademicYear = academicYear ? normalizeYearRange(academicYear) : '';
    const classQuery = {};
    if (deptId) classQuery.deptId = deptId;
    if (normBatch) {
      classQuery.batch = { $in: [normBatch, batch] };
    } else if (normAcademicYear) {
      const yearDoc = await M.Year.findOne({ $or: [{ academicYear: normAcademicYear }, { academicYear }] }).lean();
      if (yearDoc && Array.isArray(yearDoc.batches) && yearDoc.batches.length) {
        classQuery.batch = { $in: yearDoc.batches.map(b => b.batch) };
      }
    }
    if (deptId || normBatch || normAcademicYear) {
      const classes = await M.Class.find(classQuery).lean();
      classIds = classes.map(function (c) { return c.classTrackId || String(c._id); });
    }
  }
  const filter = {};
  if (classIds.length) filter.classId = { $in: classIds };
  if (batch) filter.batch = { $in: [normalizeYearRange(batch), batch] };
  if (reportType === 'specific' && date) {
    const d = new Date(date + 'T00:00:00.000Z');
    filter.date = { $gte: d, $lte: new Date(d.getTime() + 86400000) };
  } else if (from && to) {
    filter.date = {
      $gte: new Date(from + 'T00:00:00.000Z'),
      $lte: new Date(to + 'T23:59:59.999Z')
    };
  }
  const docs = await M.ClassAttendance.find(filter).sort({ date: 1 }).lean();
  let subjectTokens = null;
  if (subjectId && subjectId !== 'all') {
    const subjDoc = mongoose.isValidObjectId(subjectId)
      ? await M.Subject.findById(subjectId).lean()
      : await M.Subject.findOne({ $or: [{ trackId: subjectId }, { code: subjectId.toUpperCase() }, { shortForm: subjectId.toUpperCase() }, { name: subjectId }] }).lean();
    subjectTokens = new Set(
      [subjectId, subjDoc?.trackId, subjDoc?._id && String(subjDoc._id), subjDoc?.code, subjDoc?.shortForm, subjDoc?.name]
        .filter(Boolean)
        .map(v => String(v).trim().toLowerCase())
    );
  }
  const matchesSubject = (subVal) => !subjectTokens || subjectTokens.has(String(subVal || '').trim().toLowerCase());

  if (reportType === 'specific' && date) {
    const bySubject = {};
    const byDept = {};
    const classDocsAll = await M.Class.find().select('_id classTrackId deptId').lean();
    const deptDocsAll = await M.Department.find().select('_id code name').lean();
    const deptById = new Map(deptDocsAll.map(d => [String(d._id), d]));
    const classDeptMap = new Map();
    classDocsAll.forEach(c => {
      const dObj = deptById.get(String(c.deptId));
      if (dObj) {
        classDeptMap.set(String(c._id), dObj);
        if (c.classTrackId) classDeptMap.set(String(c.classTrackId), dObj);
      }
    });

    for (const doc of docs) {
      const deptObj = classDeptMap.get(String(doc.classId)) || deptDocsAll.find(d => d.code === doc.departmentCode);
      const deptKey = deptObj ? (deptObj.code || deptObj.name) : (doc.departmentCode || 'Other');
      for (const period of doc.periods || []) {
        const sub = period.subjectTrackId;
        if (!sub || !matchesSubject(sub)) continue;
        if (!bySubject[sub]) bySubject[sub] = { present: 0, absent: 0 };
        if (!byDept[deptKey]) byDept[deptKey] = { present: 0, absent: 0, full: deptObj ? deptObj.name : deptKey };
        for (const rec of period.records || []) {
          const key = rec.status === 'P' ? 'present' : 'absent';
          bySubject[sub][key]++;
          byDept[deptKey][key]++;
        }
      }
    }
    const mapItems = (bucket) => Object.entries(bucket).map(function (entry) {
      const name = entry[0], counts = entry[1];
      const total = counts.present + counts.absent;
      const pct = total ? Math.round(counts.present / total * 1000) / 10 : 0;
      return {
        label: name.slice(0, 6), full: counts.full || name,
        present: counts.present, absent: counts.absent,
        total: total, pct: pct,
        type: pct >= 75 ? 'high' : pct >= 50 ? 'mid' : 'low'
      };
    });
    const chartItems = mapItems(bySubject);
    const deptItems = mapItems(byDept);
    const tp = chartItems.reduce(function (s, i) { return s + i.present; }, 0);
    const ta = chartItems.reduce(function (s, i) { return s + i.absent; }, 0);
    const op = (tp + ta) ? Math.round(tp / (tp + ta) * 1000) / 10 : 0;
    return res.json({ chartItems: chartItems, deptItems: deptItems, summary: { present: tp, absent: ta, pct: op + '%' } });
  }
  const byDate = {};
  for (const doc of docs) {
    const dateStr = doc.date ? (typeof doc.date === 'string' ? doc.date.split('T')[0] : todayIST(doc.date)) : '';
    if (!byDate[dateStr]) byDate[dateStr] = { present: 0, absent: 0 };
    for (const period of doc.periods || []) {
      if (!matchesSubject(period.subjectTrackId)) continue;
      for (const rec of period.records || []) {
        byDate[dateStr][rec.status === 'P' ? 'present' : 'absent']++;
      }
    }
  }
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const todayISO = await todayInInstitutionTz();
  const chartItems = [];
  let cursor = new Date(from || Date.now());
  let endDate = new Date(to || Date.now());
  // BUG-026: Load saved college calendar days so holidays & working Saturdays match Manage > Overview
  const calQueryRange = (from && to)
    ? { date: { $gte: new Date(from + 'T00:00:00.000Z'), $lte: new Date(to + 'T23:59:59.999Z') } }
    : (Object.keys(byDate).length ? { date: { $in: Object.keys(byDate).map(iso => new Date(iso + 'T00:00:00.000Z')) } } : null);
  const calDaysList = calQueryRange && M.CalendarDay ? await M.CalendarDay.find(calQueryRange).lean().catch(() => []) : [];
  const calByIso = new Map();
  calDaysList.forEach(cd => {
    const key = new Date(cd.date).toISOString().slice(0, 10);
    calByIso.set(key, cd);
  });
  const resolveDayMeta = (iso, dow, total) => {
    const cd = calByIso.get(iso);
    const details = (cd && Array.isArray(cd.details)) ? cd.details : [];
    const globalOff = details.find(d => !d.deptId && !d.deptCode && ['holiday', 'leave', 'vacation'].includes(d.dayType));
    const globalWorking = details.find(d => !d.deptId && !d.deptCode && d.dayType === 'working');
    const globalExam = details.find(d => !d.deptId && !d.deptCode && d.dayType === 'exam');
    if (globalOff) {
      return { dayType: globalOff.dayType, holidayReason: globalOff.comments || globalOff.dayType, isOff: true };
    }
    if (dow === 0) return { dayType: 'weekend', holidayReason: 'Sunday', isOff: true };
    if (dow === 6) {
      if (globalWorking || total > 0) return { dayType: 'working', holidayReason: '', isOff: false };
      return { dayType: 'weekend', holidayReason: 'Weekend', isOff: true };
    }
    if (globalExam) return { dayType: 'exam', holidayReason: globalExam.comments || 'Exam', isOff: false };
    return { dayType: 'working', holidayReason: '', isOff: false };
  };
  if (!from || !to) {
    Object.keys(byDate).sort().forEach(function (iso) {
      const counts = byDate[iso];
      const total = counts.present + counts.absent;
      const pct = total ? Math.round(counts.present / total * 1000) / 10 : 0;
      const meta = resolveDayMeta(iso, new Date(iso + 'T00:00:00.000Z').getUTCDay(), total);
      chartItems.push({
        label: dayNames[new Date(iso + 'T00:00:00.000Z').getUTCDay()], date: iso,
        present: counts.present, absent: counts.absent, total: total, pct: pct,
        dayType: meta.dayType, holidayReason: meta.holidayReason,
        type: meta.isOff ? 'weekend' : (total === 0 ? 'nodata' : pct >= 75 ? 'high' : pct >= 50 ? 'mid' : 'low'),
        isToday: iso === todayISO
      });
    });
  } else {
    while (cursor <= endDate) {
      const iso = todayIST(cursor);
      const dow = new Date(iso + 'T00:00:00.000Z').getUTCDay();
      const counts = byDate[iso] || { present: 0, absent: 0 };
      const total = counts.present + counts.absent;
      const pct = total ? Math.round(counts.present / total * 1000) / 10 : 0;
      const meta = resolveDayMeta(iso, dow, total);
      chartItems.push({
        label: dayNames[dow], date: iso,
        present: counts.present, absent: counts.absent, total: total, pct: pct,
        dayType: meta.dayType, holidayReason: meta.holidayReason,
        type: meta.isOff ? 'weekend' : (total === 0 ? 'nodata' : pct >= 75 ? 'high' : pct >= 50 ? 'mid' : 'low'),
        isToday: iso === todayISO
      });
      cursor.setDate(cursor.getDate() + 1);
    }
  }
  const validItems = chartItems.filter(function (i) { return i.total > 0; });
  const summary = validItems.length
    ? {
        present: Math.round(validItems.reduce(function (s, i) { return s + i.present; }, 0) / validItems.length),
        absent: Math.round(validItems.reduce(function (s, i) { return s + i.absent; }, 0) / validItems.length),
        pct: Math.round(validItems.reduce(function (s, i) { return s + i.pct; }, 0) / validItems.length) + '%'
      }
    : { present: '—', absent: '—', pct: '—%' };
  res.json({ chartItems: chartItems, summary: summary });
}));

// GET /api/dashboard/defaulters — Students with < 75% attendance
router.get('/defaulters', authMiddleware, requirePage('admin', 'view', { tab: 'dash' }), validate(S['GET /defaulters']), asyncHandler(async (req, res) => {
  const studentAttRecords = await M.StudentAttendance.find()
    .select('studentTrackId records')
    .lean();

  const defaulterStats = [];
  for (const rec of studentAttRecords) {
    if (!Array.isArray(rec.records) || !rec.records.length) continue;
    const totalHeld = rec.records.reduce(function (s, r) { return s + (r.classesHeld || 0); }, 0);
    const totalAttended = rec.records.reduce(function (s, r) { return s + (r.classesAttended || 0); }, 0);
    if (!totalHeld) continue;
    const pct = Math.round(totalAttended / totalHeld * 100);
    if (pct >= 75) continue;
    defaulterStats.push({ studentTrackId: rec.studentTrackId, pct: pct, records: rec.records });
  }

  if (!defaulterStats.length) {
    return res.json([]);
  }

  const trackIds = defaulterStats.map(function (d) { return d.studentTrackId; });
  const students = await M.Student.find({
    $or: [
      { trackId: { $in: trackIds } },
      { _id: { $in: trackIds.filter(function (id) { return mongoose.isValidObjectId(id); }) } }
    ]
  }).select('trackId fullName registerNo classId deptId department deptName class').lean();

  const studentMap = new Map();
  students.forEach(function (s) {
    if (s.trackId) studentMap.set(s.trackId, s);
    studentMap.set(String(s._id), s);
  });

  const classIds = [...new Set(students.map(function (s) { return s.classId; }).filter(Boolean))];
  const classDocs = classIds.length
    ? await M.Class.find({ _id: { $in: classIds } }).select('name').lean()
    : [];
  const classMap = new Map();
  classDocs.forEach(function (c) { classMap.set(String(c._id), c.name); });

  const subjectsList = await M.Subject.find().select('trackId shortForm shortName name code').lean();
  const subjectMap = new Map();
  subjectsList.forEach(sb => {
    const label = sb.shortForm || sb.shortName || sb.code || sb.name;
    if (sb.trackId) subjectMap.set(String(sb.trackId), label);
    subjectMap.set(String(sb._id), label);
    if (sb.code) subjectMap.set(String(sb.code), label);
  });

  const defaulters = [];
  for (const stat of defaulterStats) {
    const stu = studentMap.get(stat.studentTrackId);
    if (!stu) continue;
    const subjRows = (Array.isArray(stat.records) ? stat.records : [])
      .filter(r => (r.classesHeld || 0) > 0)
      .map(r => ({
        subject: subjectMap.get(String(r.subjectTrackId)) || String(r.subjectTrackId || 'Subject'),
        held: r.classesHeld || 0,
        attended: r.classesAttended || 0,
        pct: r.classesHeld ? Math.round((r.classesAttended || 0) / r.classesHeld * 100) : 0
      }));
    defaulters.push({
      studentId: String(stu._id),
      trackId: stu.trackId || '',
      deptId: stu.deptId ? String(stu.deptId) : '',
      name: stu.fullName,
      regNo: stu.registerNo,
      className: classMap.get(String(stu.classId)) || stu.class || '—',
      deptName: stu.department || stu.deptName || '—',
      pct: stat.pct,
      subjects: subjRows
    });
  }

  defaulters.sort(function (a, b) { return a.pct - b.pct; });
  res.json(defaulters);
}));

function romanYearKey(rawYear) {
  const s = String(rawYear || '').trim().toUpperCase();
  if (s === '1' || s === 'I' || s === 'FIRST' || s.startsWith('1')) return 'I';
  if (s === '2' || s === 'II' || s === 'SECOND' || s.startsWith('2')) return 'II';
  if (s === '3' || s === 'III' || s === 'THIRD' || s.startsWith('3')) return 'III';
  if (s === '4' || s === 'IV' || s === 'FOURTH' || s.startsWith('4')) return 'IV';
  return null;
}

// GET /api/dashboard/muster — Today's department muster, year splits, leave & monthly dept averages
router.get('/muster', authMiddleware, requirePage('admin', 'view', { tab: 'dash' }), validate(S['GET /muster']), asyncHandler(async (req, res) => {
  const todayISO = await todayInInstitutionTz();
  const [y, m, d] = todayISO.split('-').map(Number);
  const todayDate = new Date(Date.UTC(y, m - 1, d));
  const lastWeekDate = new Date(todayDate.getTime() - 7 * 86400000);
  const lastWeekISO = lastWeekDate.toISOString().slice(0, 10);
  const monthStartISO = `${String(y)}-${String(m).padStart(2, '0')}-01`;
  const rangeStart = new Date(Math.min(lastWeekDate.getTime(), new Date(monthStartISO + 'T00:00:00.000Z').getTime()));
  const todayEnd = new Date(todayISO + 'T23:59:59.999Z');

  const [depts, classes, studentAgg, teacherDocs, subjects, attDocs, leavesToday, years, counts, maintSetting] = await Promise.all([
    M.Department.find().select('name code twoLetterCode category').sort({ name: 1 }).lean(),
    M.Class.find({ status: { $ne: 'archived' } }).select('_id classTrackId name deptId year batch').lean(),
    M.Student.aggregate([
      { $match: { status: { $ne: 'arrear' } } },
      { $group: { _id: { deptId: '$deptId', classId: '$classId' }, count: { $sum: 1 } } }
    ]),
    M.Teacher.find().select('_id trackId fullName deptId deptCode department').lean(),
    M.Subject.find().select('deptId shortForm shortName code name').lean(),
    M.ClassAttendance.find({ date: { $gte: rangeStart, $lte: todayEnd } }).select('classId departmentCode date periods.periodNumbers periods.records.status periods.records.studentTrackId').lean(),
    M.TeacherLeaveRequest.find({
      status: 'Approved',
      $or: [
        { dates: todayISO },
        { fromDate: { $lte: todayISO }, toDate: { $gte: todayISO } }
      ]
    }).select('teacherId deptId teacherName').lean(),
    M.Year.find().select('academicYear isCurrent').lean(),
    countService.getCounts(),
    getSetting('maintenance').catch(() => ({ active: false }))
  ]);

  const deptById = new Map();
  const deptByCode = new Map();
  depts.forEach(dp => {
    deptById.set(String(dp._id), dp);
    if (dp.code) deptByCode.set(dp.code.toUpperCase(), dp);
  });

  const classMap = new Map();
  const classesByDept = new Map();
  classes.forEach(c => {
    classMap.set(String(c._id), c);
    if (c.classTrackId) classMap.set(String(c.classTrackId), c);
    const dk = String(c.deptId);
    if (!classesByDept.has(dk)) classesByDept.set(dk, []);
    classesByDept.get(dk).push(c);
  });

  const studentsByDept = new Map();
  const yearSplitByDept = new Map();
  const totalYearSplit = { I: 0, II: 0, III: 0, IV: 0 };
  studentAgg.forEach(row => {
    const dk = row._id && row._id.deptId ? String(row._id.deptId) : '';
    const ck = row._id && row._id.classId ? String(row._id.classId) : '';
    const cnt = row.count || 0;
    if (dk) studentsByDept.set(dk, (studentsByDept.get(dk) || 0) + cnt);
    const cls = classMap.get(ck);
    const yrKey = romanYearKey(cls && cls.year);
    if (yrKey) {
      totalYearSplit[yrKey] += cnt;
      if (dk) {
        if (!yearSplitByDept.has(dk)) yearSplitByDept.set(dk, { I: 0, II: 0, III: 0, IV: 0 });
        yearSplitByDept.get(dk)[yrKey] += cnt;
      }
    }
  });

  const teachersByDept = new Map();
  const teacherDeptMap = new Map();
  teacherDocs.forEach(t => {
    const dk = t.deptId ? String(t.deptId) : (t.deptCode && deptByCode.get(t.deptCode.toUpperCase()) ? String(deptByCode.get(t.deptCode.toUpperCase())._id) : '');
    if (dk) {
      teachersByDept.set(dk, (teachersByDept.get(dk) || 0) + 1);
      teacherDeptMap.set(String(t._id), dk);
    }
  });

  const leaveByDept = new Map();
  leavesToday.forEach(l => {
    const dk = l.deptId ? String(l.deptId) : (l.teacherId ? teacherDeptMap.get(String(l.teacherId)) : '');
    if (dk) leaveByDept.set(dk, (leaveByDept.get(dk) || 0) + 1);
  });

  const subjectsByDept = new Map();
  subjects.forEach(s => {
    const dk = s.deptId ? String(s.deptId) : '';
    if (!dk) return;
    if (!subjectsByDept.has(dk)) subjectsByDept.set(dk, new Set());
    subjectsByDept.get(dk).add(s.shortForm || s.shortName || s.code || s.name);
  });

  const todayStats = new Map();
  const lastWeekStats = new Map();
  const monthStats = new Map();
  const markedClassesToday = new Set();
  const markedStudentsTodayByDept = new Map();
  const presentStudentsTodayByDept = new Map();

  const bump = (map, dk, p, t) => {
    if (!dk) return;
    if (!map.has(dk)) map.set(dk, { p: 0, t: 0 });
    const cur = map.get(dk);
    cur.p += p;
    cur.t += t;
  };

  attDocs.forEach(doc => {
    const docDateStr = doc.date ? (typeof doc.date === 'string' ? doc.date.slice(0, 10) : todayIST(doc.date)) : '';
    const cls = classMap.get(String(doc.classId));
    const dk = cls ? String(cls.deptId) : (doc.departmentCode && deptByCode.get(doc.departmentCode.toUpperCase()) ? String(deptByCode.get(doc.departmentCode.toUpperCase())._id) : '');
    let p = 0, t = 0;
    (doc.periods || []).forEach(per => {
      const weight = (Array.isArray(per.periodNumbers) && per.periodNumbers.length) ? per.periodNumbers.length : 1;
      (per.records || []).forEach(r => {
        t += weight;
        if (r.status === 'P') p += weight;
        if (docDateStr === todayISO && dk && r.studentTrackId) {
          if (!markedStudentsTodayByDept.has(dk)) markedStudentsTodayByDept.set(dk, new Set());
          markedStudentsTodayByDept.get(dk).add(String(r.studentTrackId));
          if (r.status === 'P') {
            if (!presentStudentsTodayByDept.has(dk)) presentStudentsTodayByDept.set(dk, new Set());
            presentStudentsTodayByDept.get(dk).add(String(r.studentTrackId));
          }
        }
      });
    });
    if (docDateStr === todayISO) {
      bump(todayStats, dk, p, t);
      if (cls && (doc.periods || []).length) markedClassesToday.add(String(cls._id));
    }
    if (docDateStr === lastWeekISO) {
      bump(lastWeekStats, dk, p, t);
    }
    if (docDateStr >= monthStartISO && docDateStr <= todayISO) {
      bump(monthStats, dk, p, t);
    }
  });

  const isProgrammeDept = dp => {
    const cat = String(dp && dp.category || 'programme').trim().toLowerCase();
    return cat !== 'supporting' && cat !== 'service';
  };

  const departments = depts.filter(isProgrammeDept).map(dp => {
    const dk = String(dp._id);
    const stuCount = studentsByDept.get(dk) || 0;
    const tchCount = teachersByDept.get(dk) || 0;
    const deptClasses = classesByDept.get(dk) || [];
    const td = todayStats.get(dk) || { p: 0, t: 0 };
    const lw = lastWeekStats.get(dk) || { p: 0, t: 0 };
    const mo = monthStats.get(dk) || { p: 0, t: 0 };
    const hasTodayData = td.t > 0;
    const todayPct = hasTodayData ? Math.round((td.p / td.t) * 1000) / 10 : null;
    const lastWeekPct = lw.t > 0 ? Math.round((lw.p / lw.t) * 1000) / 10 : null;
    const monthPct = mo.t > 0 ? Math.round((mo.p / mo.t) * 1000) / 10 : null;
    // BUG-061: Count actual marked/present students instead of multiplying dept enrollment by %
    const markedToday = (markedStudentsTodayByDept.get(dk) || new Set()).size;
    const presentToday = (presentStudentsTodayByDept.get(dk) || new Set()).size;
    const unmarkedToday = Math.max(0, stuCount - markedToday);
    const markedCls = deptClasses.filter(c => markedClassesToday.has(String(c._id))).length;
    return {
      id: dk,
      code: dp.code || dp.name,
      name: dp.name,
      students: stuCount,
      teachers: tchCount,
      classes: deptClasses.length,
      presentToday,
      markedToday,
      unmarkedToday,
      todayPct,
      hasTodayData,
      lastWeekPct,
      monthPct,
      classesMarkedToday: markedCls,
      teachersOnLeaveToday: leaveByDept.get(dk) || 0,
      yearSplit: yearSplitByDept.get(dk) || { I: 0, II: 0, III: 0, IV: 0 },
      subjects: Array.from(subjectsByDept.get(dk) || []).sort()
    };
  });

  const totalStudents = Number(counts?.students) || departments.reduce((s, x) => s + x.students, 0);
  const totalTeachers = Number(counts?.activeTeachers !== undefined ? counts.activeTeachers : counts?.teachers) || departments.reduce((s, x) => s + x.teachers, 0);
  const totalClasses = Number(counts?.classes) || departments.reduce((s, x) => s + x.classes, 0);
  const anyTodayData = departments.some(x => x.hasTodayData);
  const totalPresentToday = departments.reduce((s, x) => s + (x.presentToday || 0), 0);
  const totalMarkedToday = departments.reduce((s, x) => s + (x.markedToday || 0), 0);
  const totalUnmarkedToday = Math.max(0, totalStudents - totalMarkedToday);
  const totalTodayMarks = departments.reduce((s, x) => s + ((todayStats.get(x.id) || { t: 0 }).t), 0);
  const totalPresentMarks = departments.reduce((s, x) => s + ((todayStats.get(x.id) || { p: 0 }).p), 0);
  const totalTodayPct = anyTodayData && totalTodayMarks > 0
    ? Math.round((totalPresentMarks / totalTodayMarks) * 1000) / 10
    : null;

  const lwDepts = departments.filter(x => x.lastWeekPct !== null);
  const lwDenom = lwDepts.reduce((s, x) => s + x.students, 0);
  const totalLastWeekPct = lwDepts.length && lwDenom > 0
    ? Math.round((lwDepts.reduce((s, x) => s + x.lastWeekPct * x.students, 0) / lwDenom) * 10) / 10
    : null;

  const curYear = years.find(yr => yr.isCurrent) || years[0];
  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  res.json({
    ok: true,
    data: {
      todayISO,
      lastWeekISO,
      dayName: dayNames[todayDate.getUTCDay()],
      monthName: monthNames[m - 1] || 'Current month',
      academicYear: curYear ? curYear.academicYear : '',
      departments,
      totals: {
        students: totalStudents,
        presentToday: totalPresentToday,
        markedToday: totalMarkedToday,
        unmarkedToday: totalUnmarkedToday,
        todayPct: totalTodayPct,
        hasTodayData: anyTodayData,
        lastWeekPct: totalLastWeekPct,
        teachers: totalTeachers,
        teachersOnLeaveToday: leavesToday.length,
        classes: totalClasses,
        classesMarkedToday: markedClassesToday.size,
        yearSplit: totalYearSplit,
        attendanceRecords: Number(counts?.attendanceRecords) || 0
      },
      maintenanceActive: Boolean(maintSetting && maintSetting.active)
    }
  });
}));

// POST /api/dashboard/notify-teachers — Persist attendance reminders for unmarked teachers
router.post('/notify-teachers', authMiddleware, clientLogLimiter, requirePage('admin', 'edit', { tab: 'dash' }), validate(S['POST /notify-teachers']), asyncHandler(async (req, res) => {
  const { recipients, priority = 'High', message } = req.body;
  const sent = [];
  for (const r of recipients) {
    const msg = message && message.trim()
      ? message.trim()
      : `Dear ${r.teacherName},\n\nThis is a reminder to mark attendance for ${r.subjectName || 'your subject'} (${r.className || 'your class'}) for the missing days this week.\n\nRegards,\nAdministrator`;
    const told = await sendNotice('att.missing', {
      type: 'attendance-alert',
      priority,
      from: req.user?.name || req.user?.fullName || 'Administrator',
      fromRole: req.user?.role || 'admin',
      toTeacherTrackId: r.teacherTrackId || '',
      toTeacherName: r.teacherName,
      message: msg,
      read: false,
      time: new Date()
    }, { reason: 'chosen' });
    if (told.recipients) sent.push(told);
  }

  await logAction(
    req.user?.trackId || req.user?._id || '',
    req.user?.name || req.user?.fullName || 'Admin',
    req.user?.role || 'admin',
    'Notification Sent',
    `Attendance reminder (${priority}) sent to ${recipients.length === 1 ? recipients[0].teacherName : recipients.length + ' teachers'}`,
    'attendance',
    'info',
    req.ip || '127.0.0.1',
    req.user?.sessionId || ''
  );

  res.json({ ok: true, message: `Sent ${sent.length} reminder${sent.length === 1 ? '' : 's'}.`, data: { count: sent.length } });
}));

module.exports = router;
