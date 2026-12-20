'use strict';

const mongoose = require('mongoose');
const M = require('../../../models');
const { isSudo, isSudoAdmin } = require('../../../utils/access');

const ROW_LIMIT = 5000;

function toIdStr(v) {
  return v ? String(v) : '';
}

function safeDateStr(d) {
  if (!d) return '';
  const dt = d instanceof Date ? d : new Date(d);
  return Number.isNaN(dt.getTime()) ? '' : dt.toISOString().slice(0, 10);
}

function parseDateBounds(dateRange) {
  const startRaw = dateRange?.start || dateRange?.from || dateRange?.startDate || '';
  const endRaw = dateRange?.end || dateRange?.to || dateRange?.endDate || '';
  let start = startRaw ? new Date(startRaw) : null;
  let end = endRaw ? new Date(endRaw) : null;
  if (start && Number.isNaN(start.getTime())) start = null;
  if (end && Number.isNaN(end.getTime())) end = null;
  if (end) end.setHours(23, 59, 59, 999);
  return { start, end, startStr: safeDateStr(start), endStr: safeDateStr(end) };
}

function formatPeriodLabel(dateRange, fallback = 'Full Semester') {
  const { startStr, endStr } = parseDateBounds(dateRange);
  if (startStr && endStr) return `${startStr} to ${endStr}`;
  if (startStr) return `From ${startStr}`;
  if (endStr) return `Up to ${endStr}`;
  return fallback;
}

function calcPct(attended, held) {
  const h = Number(held) || 0;
  const a = Number(attended) || 0;
  if (h <= 0) return 0;
  return Math.round((a / h) * 1000) / 10;
}

function formatPct(v, decimals = 1) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '0.0%';
  return `${n.toFixed(decimals)}%`;
}

function formatTitleCase(v, fallback = '—') {
  const s = String(v ?? '').trim();
  if (!s) return fallback;
  return s.replace(/[_-]+/g, ' ').replace(/\b\w/g, ch => ch.toUpperCase());
}

function formatResidency(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return 'Day Scholar';
  if (s === 'dayscholar' || s === 'day scholar' || s === 'day_scholar') return 'Day Scholar';
  if (s === 'hostel' || s === 'hosteller') return 'Hosteller';
  return formatTitleCase(s);
}

function formatYearLabel(year) {
  const s = String(year ?? '').trim();
  if (!s) return '—';
  if (/\byear\b/i.test(s)) return s;
  return `Year ${s}`;
}

function formatSemLabel(sem) {
  const s = String(sem ?? '').trim();
  if (!s) return '—';
  if (/^sem(?:ester)?\b/i.test(s)) return s;
  return `Sem ${s}`;
}

function formatShortDate(dateVal) {
  const iso = safeDateStr(dateVal);
  if (!iso) return '—';
  const [y, m, d] = iso.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  if (!y || !m || !d || m < 1 || m > 12) return iso;
  return `${String(d).padStart(2, '0')} ${months[m - 1]} ${y}`;
}

function formatDateListCompact(dates) {
  if (!Array.isArray(dates) || !dates.length) return '—';
  const valid = [...new Set(dates.map(safeDateStr).filter(Boolean))].sort();
  if (!valid.length) return '—';
  if (valid.length === 1) return formatShortDate(valid[0]);
  // Check if dates are consecutive calendar days
  let isConsecutive = true;
  for (let i = 1; i < valid.length; i++) {
    const prev = new Date(`${valid[i - 1]}T00:00:00Z`).getTime();
    const cur = new Date(`${valid[i]}T00:00:00Z`).getTime();
    if (Math.round((cur - prev) / 86400000) !== 1) {
      isConsecutive = false;
      break;
    }
  }
  if (isConsecutive) {
    const start = valid[0];
    const end = valid[valid.length - 1];
    if (start.slice(0, 7) === end.slice(0, 7)) {
      const endShort = formatShortDate(end);
      return `${start.slice(8, 10)}–${endShort}`;
    }
    return `${formatShortDate(start)} – ${formatShortDate(end)}`;
  }
  if (valid.length <= 3) return valid.map(formatShortDate).join(', ');
  return `${formatShortDate(valid[0])} – ${formatShortDate(valid[valid.length - 1])} (${valid.length} dates)`;
}

function lookupSubjectDoc(subjectMap, key) {
  if (!subjectMap || !key) return {};
  const raw = String(key).trim();
  return subjectMap.get(raw) || subjectMap.get(raw.toUpperCase()) || {};
}

function formatSubjectComponent(sDoc, fallbackCode = '') {
  if (sDoc && sDoc.isBlend) return 'Blend';
  if (sDoc && sDoc.type && /^(Theory|Lab|Project)$/i.test(String(sDoc.type).trim())) {
    return formatTitleCase(sDoc.type);
  }
  const comp = String(sDoc && sDoc.component || '').trim().toLowerCase();
  if (comp === 'lab') return 'Lab';
  if (comp === 'both') return 'Theory + Lab';
  if (comp === 'theory' && sDoc && (sDoc.name || sDoc.courseCode || sDoc.code)) return 'Theory';
  if (/[-_]L$/i.test(String(fallbackCode || '').trim())) return 'Lab';
  return 'Theory';
}

function calcRecoveryClasses(held, attended, thresholdPct = 75) {
  const h = Number(held) || 0;
  const a = Number(attended) || 0;
  const t = Math.min(99.9, Math.max(1, Number(thresholdPct) || 75)) / 100;
  if (h <= 0) return 0;
  if (a / h >= t) return 0;
  return Math.max(0, Math.ceil((t * h - a) / (1 - t)));
}

function getStandingLabel(pct, threshold = 75) {
  const p = Number(pct);
  const t = Number(threshold) || 75;
  if (!Number.isFinite(p)) return 'No Data';
  if (p >= t) return 'Eligible';
  if (p >= Math.max(0, t - 10)) return 'Condonation';
  return 'Detained / Shortage';
}

function getPrimaryGuardian(student) {
  const gs = Array.isArray(student?.guardians) ? student.guardians : [];
  const primary = gs.find(g => g && g.isPrimary) || gs[0] || null;
  return primary
    ? { name: primary.name || '—', relation: primary.relation || 'Guardian' }
    : { name: '—', relation: 'Guardian' };
}

function isPrivilegedUser(req) {
  const u = req?.user;
  if (!u) return false;
  return Boolean(
    isSudo(req || u) ||
    isSudoAdmin(u) ||
    u.role === 'admin' ||
    u.role === 'principal' ||
    u.isPrincipal ||
    u.role === 'controller' ||
    u.isController ||
    req?.access?.pages?.export?.scope === 'institution'
  );
}

/**
 * Resolves Department lookup map.
 */
async function getDepartmentMap() {
  const depts = await M.Department.find({}).select('_id name code shortName hodName').lean();
  const byId = new Map();
  const byCode = new Map();
  depts.forEach(d => {
    byId.set(String(d._id), d);
    if (d.code) byCode.set(String(d.code).toUpperCase(), d);
  });
  return { list: depts, byId, byCode };
}

/**
 * Resolves live v3.8 Class documents matching filters & user scope.
 */
async function resolveScopedClasses(filters = {}, req = null) {
  const query = { status: { $ne: 'archived' } };
  const deptVal = filters.deptId || filters.departmentId;
  const isPriv = !req || isPrivilegedUser(req);
  const scopeDept = !isPriv ? (req.access?.pages?.export?.deptId || req.user?.deptId || null) : null;
  if (!isPriv) {
    if (!scopeDept) {
      return { classes: [], byId: new Map(), byKey: new Map() };
    }
    if (deptVal && deptVal !== 'all' && deptVal !== '__all__' && String(deptVal) !== String(scopeDept)) {
      return { classes: [], byId: new Map(), byKey: new Map() };
    }
    query.deptId = mongoose.isValidObjectId(scopeDept) ? new mongoose.Types.ObjectId(scopeDept) : scopeDept;
  } else if (deptVal && deptVal !== 'all' && deptVal !== '__all__') {
    if (mongoose.isValidObjectId(deptVal)) {
      query.deptId = new mongoose.Types.ObjectId(deptVal);
    } else {
      query.$or = [{ deptCode: deptVal }, { deptName: deptVal }];
    }
  }

  if (filters.classId && filters.classId !== 'all') {
    if (mongoose.isValidObjectId(filters.classId)) {
      query._id = new mongoose.Types.ObjectId(filters.classId);
    } else {
      query.$or = [{ trackId: filters.classId }, { name: filters.classId }];
    }
  }
  if (filters.year && filters.year !== 'all') {
    const yr = Number(filters.year);
    if (Number.isFinite(yr)) query.year = yr;
  }
  if (filters.batch && filters.batch !== 'all') {
    query.batch = String(filters.batch).trim();
  }
  if (filters.section && filters.section !== 'all') {
    query.section = String(filters.section).trim();
  }
  if (filters.semester && filters.semester !== 'all') {
    const sm = Number(filters.semester);
    if (Number.isFinite(sm)) query.sem = sm;
  }

  const classes = await M.Class.find(query).sort({ deptCode: 1, year: 1, section: 1, name: 1 }).lean();
  const byId = new Map();
  const byKey = new Map();
  classes.forEach(c => {
    byId.set(String(c._id), c);
    byKey.set(String(c._id), c);
    if (c.trackId) byKey.set(String(c.trackId), c);
    if (c.name) byKey.set(String(c.name), c);
  });
  return { classes, byId, byKey };
}

/**
 * Builds all possible ClassAttendance.classId keys for a list of Class docs.
 */
function buildClassAttendanceKeys(classes) {
  const keys = new Set();
  (classes || []).forEach(c => {
    keys.add(String(c._id));
    if (c.trackId) keys.add(String(c.trackId));
    if (c.name) keys.add(String(c.name));
  });
  return [...keys];
}

/**
 * Resolves live v3.8 Students enriched with their real Class and Department metadata.
 */
async function resolveScopedStudents(filters = {}, options = {}, req = null) {
  const { classes, byId: classById } = await resolveScopedClasses(filters, req);
  const deptMaps = await getDepartmentMap();
  const studentQuery = {};

  const isPriv = !req || isPrivilegedUser(req);
  const scopeDept = !isPriv ? (req.access?.pages?.export?.deptId || req.user?.deptId || null) : null;
  if (!isPriv && !scopeDept) {
    return { students: [], classes, classById, deptMaps };
  }

  const targetStudentId = options.studentId || filters.studentId;
  if (targetStudentId) {
    if (mongoose.isValidObjectId(targetStudentId)) {
      studentQuery._id = new mongoose.Types.ObjectId(targetStudentId);
    } else {
      studentQuery.$or = [{ trackId: targetStudentId }, { registerNo: targetStudentId }];
    }
    if (!isPriv) {
      studentQuery.deptId = mongoose.isValidObjectId(scopeDept) ? new mongoose.Types.ObjectId(scopeDept) : scopeDept;
    }
  } else if (filters.classId || filters.year || filters.section || filters.batch || filters.semester) {
    const classIds = classes.map(c => c._id);
    if (!classIds.length) {
      return { students: [], classes, classById, deptMaps };
    }
    studentQuery.classId = { $in: classIds };
    if (!isPriv) {
      studentQuery.deptId = mongoose.isValidObjectId(scopeDept) ? new mongoose.Types.ObjectId(scopeDept) : scopeDept;
    }
  } else {
    const deptVal = filters.deptId || filters.departmentId;
    if (!isPriv) {
      studentQuery.deptId = mongoose.isValidObjectId(scopeDept) ? new mongoose.Types.ObjectId(scopeDept) : scopeDept;
    } else if (deptVal && deptVal !== 'all' && deptVal !== '__all__' && mongoose.isValidObjectId(deptVal)) {
      studentQuery.deptId = new mongoose.Types.ObjectId(deptVal);
    }
  }

  const statusFilter = options.studentStatus || filters.studentStatus || '';
  if (statusFilter && statusFilter !== 'all') {
    studentQuery.status = statusFilter;
  }

  const rawStudents = await M.Student.find(studentQuery)
    .sort({ registerNo: 1, rollNo: 1, fullName: 1 })
    .limit(ROW_LIMIT)
    .lean();

  // Backfill any missing Class docs if queried directly by studentId
  const missingClassIds = [...new Set(rawStudents.map(s => toIdStr(s.classId)).filter(id => id && !classById.has(id)))];
  if (missingClassIds.length) {
    const extraClasses = await M.Class.find({ _id: { $in: missingClassIds } }).lean();
    extraClasses.forEach(c => classById.set(String(c._id), c));
  }

  const students = rawStudents.map(s => {
    const cls = classById.get(toIdStr(s.classId)) || null;
    const dept = deptMaps.byId.get(toIdStr(s.deptId || cls?.deptId)) || null;
    return {
      ...s,
      _trackKey: s.trackId || String(s._id),
      _class: cls,
      _className: cls?.name || s.class || '—',
      _deptName: dept?.name || cls?.deptName || s.department || '—',
      _deptCode: dept?.code || cls?.deptCode || '',
      _year: cls?.year ?? '',
      _sem: cls?.sem ?? '',
      _section: cls?.section || '',
      _batch: s.batch || cls?.batch || '',
      _advisor: cls?.advisorTeacherName || '—',
      _guardian: getPrimaryGuardian(s)
    };
  });

  return { students, classes, classById, deptMaps };
}

/**
 * Loads Subject and Teacher lookup maps keyed by both _id and trackId.
 */
async function getSubjectAndTeacherMaps() {
  const [subjects, teachers] = await Promise.all([
    M.Subject.find({}).select('_id trackId name courseCode code subjectCode shortForm shortName credits type component isBlend category regulation slotsTarget deptId deptCode deptName').lean(),
    M.Teacher.find({}).select('_id trackId employeeNo fullName displayName designation deptId deptCode department email workloadOverride responsibilities specials').lean()
  ]);
  const subjectMap = new Map();
  const addKey = (k, doc) => {
    if (!k) return;
    const s = String(k).trim();
    if (!s) return;
    subjectMap.set(s, doc);
    subjectMap.set(s.toUpperCase(), doc);
  };
  subjects.forEach(s => {
    addKey(s._id, s);
    addKey(s.trackId, s);
    addKey(s.subjectCode, s);
    addKey(s.courseCode, s);
    addKey(s.code, s);
  });
  const teacherMap = new Map();
  teachers.forEach(t => {
    teacherMap.set(String(t._id), t);
    if (t.trackId) teacherMap.set(String(t.trackId), t);
    if (t.employeeNo) teacherMap.set(String(t.employeeNo), t);
  });
  return { subjects, teachers, subjectMap, teacherMap };
}

/**
 * Loads StudentAttendance, AttendanceAdjustment, ODRequest, LeaveRequest maps for a set of students.
 */
async function getStudentComplianceMaps(students, semFilter) {
  const trackIds = students.map(s => s._trackKey).filter(Boolean);
  if (!trackIds.length) {
    return { attMap: new Map(), adjMap: new Map(), odMap: new Map(), leaveMap: new Map() };
  }

  const [attDocs, adjDocs, odDocs, leaveDocs] = await Promise.all([
    M.StudentAttendance.find({ studentTrackId: { $in: trackIds } }).lean(),
    M.AttendanceAdjustment ? M.AttendanceAdjustment.find({ studentTrackId: { $in: trackIds } }).lean().catch(() => []) : [],
    M.ODRequest ? M.ODRequest.find({ studentTrackId: { $in: trackIds }, status: { $in: ['approved', 'Approved'] } }).lean().catch(() => []) : [],
    M.LeaveRequest ? M.LeaveRequest.find({ studentTrackId: { $in: trackIds }, status: { $in: ['Approved', 'approved'] } }).lean().catch(() => []) : []
  ]);

  const attMap = new Map();
  attDocs.forEach(a => attMap.set(String(a.studentTrackId), a));

  const adjMap = new Map();
  (adjDocs || []).forEach(a => {
    if (semFilter && a.semester && String(a.semester) !== String(semFilter)) return;
    const k = String(a.studentTrackId);
    adjMap.set(k, (adjMap.get(k) || 0) + (Number(a.deltaPct) || 0));
  });

  const odMap = new Map();
  (odDocs || []).forEach(o => {
    const k = String(o.studentTrackId);
    if (!odMap.has(k)) odMap.set(k, []);
    odMap.get(k).push(o);
  });

  const leaveMap = new Map();
  (leaveDocs || []).forEach(l => {
    const k = String(l.studentTrackId);
    if (!leaveMap.has(k)) leaveMap.set(k, []);
    leaveMap.get(k).push(l);
  });

  return { attMap, adjMap, odMap, leaveMap };
}

/**
 * Computes attendance totals for a single student from StudentAttendance + Adjustments.
 */
function summarizeStudentAttendance(student, attDoc, deltaPct = 0, semFilter = null) {
  let held = 0;
  let attended = 0;
  const bySubject = [];
  if (attDoc && Array.isArray(attDoc.records)) {
    attDoc.records.forEach(r => {
      if (semFilter && r.sem && String(r.sem) !== String(semFilter)) return;
      const h = Number(r.classesHeld) || 0;
      const a = Number(r.classesAttended) || 0;
      held += h;
      attended += a;
      bySubject.push({
        subjectTrackId: r.subjectTrackId,
        sem: r.sem,
        held: h,
        attended: a,
        pct: calcPct(a, h)
      });
    });
  }
  const basePct = held > 0
    ? calcPct(attended, held)
    : (Number.isFinite(Number(attDoc?.overallPercentage))
      ? Number(attDoc.overallPercentage)
      : (Number.isFinite(Number(student.attendancePercentage)) ? Number(student.attendancePercentage) : 0));
  const finalPct = Math.min(100, Math.max(0, Math.round((basePct + (Number(deltaPct) || 0)) * 10) / 10));
  return {
    held,
    attended,
    absent: Math.max(0, held - attended),
    basePct,
    deltaPct: Number(deltaPct) || 0,
    finalPct,
    bySubject
  };
}

module.exports = {
  ROW_LIMIT,
  toIdStr,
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
  calcRecoveryClasses,
  getStandingLabel,
  getPrimaryGuardian,
  isPrivilegedUser,
  getDepartmentMap,
  resolveScopedClasses,
  buildClassAttendanceKeys,
  resolveScopedStudents,
  getSubjectAndTeacherMaps,
  getStudentComplianceMaps,
  summarizeStudentAttendance
};
