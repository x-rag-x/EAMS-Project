'use strict';
/**
 * services/studentPortal/studentData.js
 * Database-facing side of the student portal redesign: loads what the pure modules need and
 * returns the payloads of GET /api/student/dashboard, GET /api/student/attendance/summary and the
 * self-absent actions. Every rule lives in the pure modules (studentDay.shared, selfAbsent,
 * attendanceSummary); this file only reads, writes and notifies.
 */
const M = require('../../models');
const { sendNotice, alreadySent } = require('../notify/legacy');
const { getSettings } = require('../../utils/settingsCache');
const { todayIST } = require('../../utils/institutionTime');
const { normalizeYearRange } = require('../../utils/yearFormat');
const StudentDay = require('../../public/js/shared/studentDay.shared.js');
const { buildSummary } = require('./attendanceSummary');
const { loadTodayPlan } = require('./todayPlan');
const SA = require('./selfAbsent');

const SELF_TYPE = 'Self-Declared Absence';
const OD_APPROVED = ['approved', 'awaiting_outcome', 'evidence_overdue', 'completed'];
const OD_ACTIVE = ['pending', 'approved', 'awaiting_outcome', 'evidence_overdue'];
const ROMAN = { '1': 'I', '2': 'II', '3': 'III', '4': 'IV' };
const romanYear = (y) => { const s = String(y == null ? '' : y).trim().toUpperCase(); return ROMAN[s] || s; };

// ── configuration (settings.academic, never literals) ────────────────────────────────────────────

async function getAcademicConfig(student) {
  const s = await getSettings(['academic']);
  const a = (s && s.academic) || {};
  let min = Number(a.minAttendance) || 75;
  const reg = student && student.regulation;
  if (reg && a.regulationMinAttendance && a.regulationMinAttendance[reg] !== undefined) min = Number(a.regulationMinAttendance[reg]);
  return {
    label: a.academicYear || '',
    minAttendance: min,
    periodsPerDay: Number(a.periodsPerDay) || 9,
    workingDays: a.workingDays == null ? 6 : Number(a.workingDays),
    fnPeriods: Number(a.fnPeriods) || 4,
    yearStart: /^\d{2}-\d{2}$/.test(String(a.academicYearStart || '')) ? a.academicYearStart : '06-01'
  };
}

/** Academic year window. Start = settings.academic.academicYearStart (MM-DD) of the first year. */
function academicWindow(cfg) {
  const norm = normalizeYearRange(cfg.label);
  const m = /^(\d{4})-(\d{4})$/.exec(norm);
  if (!m) return null;
  const start = m[1] + '-' + cfg.yearStart;
  const nextStart = (Number(m[1]) + 1) + '-' + cfg.yearStart;
  const end = new Date(Date.parse(nextStart + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
  return { label: m[1] + '–' + m[2].slice(2), longLabel: norm, start, end };
}

// ── student / class ──────────────────────────────────────────────────────────────────────────────

function studentIdentifiers(student) {
  return [student.trackId, student.registerNo, String(student._id)].filter(Boolean);
}
function classIdCandidates(student, cls) {
  const out = new Set();
  if (student.classId) out.add(String(student.classId));
  if (student.class) out.add(String(student.class));
  if (cls) [cls._id, cls.trackId, cls.name].filter(Boolean).forEach(v => out.add(String(v)));
  return Array.from(out);
}

/** Per-day held/present for the student, from ClassAttendance. Held counts every period number of a block. */
function foldAttendance(docs, ids) {
  const byDate = {};
  const periodsByDate = {};
  for (const doc of docs) {
    const d = todayIST(doc.date);
    if (!d) continue;
    for (const p of doc.periods || []) {
      const mine = (p.records || []).find(r => ids.includes(r.studentTrackId));
      if (!mine) continue;
      const nums = (p.periodNumbers && p.periodNumbers.length) ? p.periodNumbers : [p.periodNumber].filter(n => n != null);
      const n = Math.max(1, nums.length);
      if (!byDate[d]) byDate[d] = { held: 0, present: 0 };
      byDate[d].held += n;
      if (mine.status === 'P') byDate[d].present += n;
      if (!periodsByDate[d]) periodsByDate[d] = {};
      nums.forEach(num => { periodsByDate[d][num] = mine.status; });
    }
  }
  return { byDate, periodsByDate };
}

// ── attendance summary ───────────────────────────────────────────────────────────────────────────

async function loadSummary(student, cls, nowP) {
  const cfg = await getAcademicConfig(student);
  const win = academicWindow(cfg);
  if (!win) return { error: { status: 409, message: 'The academic year is not configured (settings.academic.academicYear).' } };

  const ids = studentIdentifiers(student);
  const classIds = classIdCandidates(student, cls);
  const from = new Date(win.start + 'T00:00:00.000Z');
  from.setUTCDate(from.getUTCDate() - 1); // institution-day edges: widen by a day, fold() re-dates each doc
  const to = new Date(nowP.dateStr + 'T23:59:59.999Z');
  to.setUTCDate(to.getUTCDate() + 1);

  const [docs, ods, leaves, cal, yearDoc] = await Promise.all([
    M.ClassAttendance.find({ classId: { $in: classIds }, date: { $gte: from, $lte: to } })
      .select('date periods.periodNumber periods.periodNumbers periods.records.studentTrackId periods.records.status').lean(),
    M.ODRequest.find({ studentTrackId: student.trackId, status: { $in: OD_APPROVED }, coverage: { $ne: 'none' } })
      .select('requestId eventDetails.name dates').lean(),
    M.LeaveRequest.find({ studentTrackId: student.trackId, status: 'Approved', leaveType: { $ne: SELF_TYPE } })
      .select('requestId dates').lean(),
    M.CalendarDay.find({ date: { $gte: from, $lte: to } }).select('date details').lean(),
    M.Year.findOne({ academicYear: normalizeYearRange(cfg.label) }).lean()
  ]);

  const { byDate } = foldAttendance(docs, ids);
  const od = {}, leave = {};
  ods.forEach(r => (r.dates || []).forEach(d => { if (!od[d]) od[d] = { requestId: r.requestId, title: r.eventDetails && r.eventDetails.name }; }));
  leaves.forEach(r => (r.dates || []).forEach(d => { if (!leave[d]) leave[d] = { requestId: r.requestId }; }));

  const myYear = romanYear(cls && cls.year || student.currentYear);
  const holidays = {};
  cal.forEach(c => {
    const hit = (c.details || []).find(x => ['holiday', 'vacation', 'leave'].includes(x.dayType) && (!x.year || String(x.year).toUpperCase() === myYear));
    if (hit) holidays[todayIST(c.date)] = hit.comments || (hit.dayType[0].toUpperCase() + hit.dayType.slice(1));
  });
  const terms = ((yearDoc && yearDoc.semesterDates) || [])
    .filter(t => t.startDate && t.endDate && (!t.year || String(t.year).toUpperCase() === myYear))
    .map(t => ({ start: todayIST(t.startDate), end: todayIST(t.endDate) }));

  const summary = buildSummary({
    academicYear: win, today: nowP.dateStr, minAttendance: cfg.minAttendance, periodsPerDay: cfg.periodsPerDay,
    workingDays: cfg.workingDays, terms, holidays, attendance: byDate, od, leave
  });
  return { summary, cfg, win };
}

async function getAttendanceSummary(reqUser, nowP) {
  const plan = await loadTodayPlan(reqUser, nowP);
  if (plan.error) return { error: plan.error };
  const r = await loadSummary(plan.student, plan.cls, nowP);
  if (r.error) return { error: r.error };
  return { data: Object.assign({ now: nowInfo(nowP) }, r.summary) };
}

// ── requests tile ────────────────────────────────────────────────────────────────────────────────

async function getRequestsTile(student) {
  const [ods, leaves] = await Promise.all([
    M.ODRequest.find({ studentTrackId: student.trackId, status: { $in: OD_ACTIVE } })
      .select('status currentStage outcome.submittedAt verification.status').lean(),
    M.LeaveRequest.countDocuments({ studentTrackId: student.trackId, status: 'Pending', leaveType: { $ne: SELF_TYPE } })
  ]);
  let waitingMentor = 0, withApprovers = 0, certificatesDue = 0, verifying = 0;
  for (const o of ods) {
    const submitted = !!(o.outcome && o.outcome.submittedAt);
    const vs = o.verification && o.verification.status;
    if (o.status === 'pending') { if (o.currentStage === 'mentor') waitingMentor++; else withApprovers++; }
    else if (o.status === 'awaiting_outcome' || o.status === 'evidence_overdue') {
      if (!submitted || vs === 'needs_correction' || vs === 'invalid') certificatesDue++; else verifying++;
    }
  }
  const parts = [];
  if (waitingMentor) parts.push(waitingMentor + ' waiting on mentor');
  if (withApprovers) parts.push(withApprovers + ' with advisor / HoD');
  if (leaves) parts.push(leaves + ' leave pending');
  if (certificatesDue) parts.push(certificatesDue + ' certificate due');
  if (verifying) parts.push(verifying + ' under verification');
  return {
    inProgress: waitingMentor + withApprovers + leaves + certificatesDue + verifying,
    waitingMentor, withApprovers, leavePending: leaves, certificatesDue, verifying,
    text: parts.length ? parts.join(' · ') : 'Nothing in progress'
  };
}

// ── today's schedule → blocks ────────────────────────────────────────────────────────────────────

function nowInfo(nowP) {
  return { iso: nowP.iso, epoch: nowP.epoch, dateStr: nowP.dateStr, day: nowP.day, hhmm: nowP.hhmm, nowMin: StudentDay.toMin(nowP.hhmm) };
}

async function resolveSubjects(items, allSlots, day) {
  const slotByPeriod = {};
  (allSlots || []).filter(s => s.day === day).forEach(s => { slotByPeriod[s.period] = s; });
  const ids = new Set(), names = new Set();
  items.forEach(it => {
    const sl = slotByPeriod[it.period];
    if (sl && sl.subjectId) ids.add(String(sl.subjectId));
    if (it.subject) names.add(String(it.subject));
  });
  const or = [];
  if (ids.size) { or.push({ _id: { $in: Array.from(ids).filter(i => /^[0-9a-f]{24}$/i.test(i)) } }); or.push({ subjectTrackId: { $in: Array.from(ids) } }); }
  if (names.size) { or.push({ subjectCode: { $in: Array.from(names) } }); or.push({ name: { $in: Array.from(names) } }); }
  const subs = or.length ? await M.Subject.find({ $or: or }).select('name subjectCode subjectTrackId').lean() : [];
  const byKey = new Map();
  subs.forEach(s => { [String(s._id), s.subjectTrackId, s.subjectCode, s.name].filter(Boolean).forEach(k => byKey.set(String(k), s)); });
  return (it) => {
    const sl = slotByPeriod[it.period];
    const hit = (sl && sl.subjectId && byKey.get(String(sl.subjectId))) || byKey.get(String(it.subject || ''));
    return { code: (hit && hit.subjectCode) || it.subject || '', name: (hit && hit.name) || it.subject || '' };
  };
}

function periodTimeMap(periodsInfo) {
  const out = {};
  (periodsInfo || []).forEach(p => { if (!p.isBreak && p.periodNumber != null && p.start && p.end) out[p.periodNumber] = { start: p.start, end: p.end }; });
  return out;
}

/** The student's own class periods today (span expanded) -> { n: {start,end,staff,staffTrackId,code} } */
function ownPeriodsToday(plan, rows) {
  const times = periodTimeMap(plan.periodsInfo);
  const out = {};
  rows.forEach(r => {
    if (r.isCancelled) return;
    const span = Math.max(1, Number(r.span) || 1);
    for (let i = 0; i < span; i++) {
      const n = Number(r.period) + i;
      const t = times[n] || (i === 0 ? { start: r.start, end: r.end } : {});
      out[n] = { start: t.start || '', end: t.end || '', staff: r.teacher, staffTrackId: r.notifyTrackId || '', code: r.code };
    }
  });
  return out;
}

function substituteTrackId(plan, period) {
  const ov = (plan.overrides || []).find(o => (o.period === period || o.periodNumber === period) && o.type === 'substitute');
  if (!ov) return '';
  const n = ov.newSlot || {};
  return n.teacherTrackId || (ov.substituteTeacher && (ov.substituteTeacher.trackId || ov.substituteTeacher.teacherTrackId)) || '';
}

async function buildRows(plan) {
  const pick = await resolveSubjects(plan.todaySchedule, plan.allSlots, plan.currentDay);
  return plan.todaySchedule.map(it => {
    const sub = pick(it);
    const notifyTrackId = it.isSubstituted ? (substituteTrackId(plan, it.period) || it.teacherTrackId || '') : (it.teacherTrackId || '');
    return {
      period: it.period, span: it.span, start: it.start, end: it.end,
      code: sub.code, name: sub.name,
      teacher: it.teacher || '', teacherTrackId: it.isSubstituted ? 'sub:' + (it.teacher || '') : (it.teacherTrackId || it.teacher || ''),
      notifyTrackId,
      isLab: !!it.isLab, isCancelled: !!it.isCancelled, note: it.note || ''
    };
  });
}

async function selfAbsentDocs(studentId, dateStr) {
  return M.LeaveRequest.find({ studentId, dates: dateStr, leaveType: SELF_TYPE, status: 'Approved' }).lean();
}

function recordsFor(docs, ids, dateStr) {
  const f = foldAttendance(docs, ids);
  return f.periodsByDate[dateStr] || {};
}

async function todaysAttendanceDocs(student, cls, nowP) {
  const classIds = classIdCandidates(student, cls);
  const from = new Date(nowP.dateStr + 'T00:00:00.000Z'); from.setUTCDate(from.getUTCDate() - 1);
  const to = new Date(nowP.dateStr + 'T23:59:59.999Z'); to.setUTCDate(to.getUTCDate() + 1);
  const docs = await M.ClassAttendance.find({ classId: { $in: classIds }, date: { $gte: from, $lte: to } })
    .select('date periods.periodNumber periods.periodNumbers periods.records.studentTrackId periods.records.status').lean();
  return docs.filter(d => todayIST(d.date) === nowP.dateStr);
}

// ── dashboard ────────────────────────────────────────────────────────────────────────────────────

async function getDashboard(reqUser, nowP) {
  const plan = await loadTodayPlan(reqUser, nowP);
  if (plan.error) return { error: plan.error };
  const student = plan.student;
  const cfg = await getAcademicConfig(student);
  const now = nowInfo(nowP);

  const base = {
    now,
    student: { name: student.fullName || student.name || reqUser.name || '', regNo: student.registerNo || '', className: (plan.cls && plan.cls.name) || student.class || '', section: student.section || (plan.cls && plan.cls.section) || '' },
    config: { minAttendance: cfg.minAttendance, periodsPerDay: cfg.periodsPerDay, reasons: SA.REASONS },
    dayKind: 'classes', holidayReason: '', blocks: [], breaks: [], summary: StudentDay.summarize([]), selfAbsent: { records: [], periods: [] }
  };
  if (plan.noClass) { base.dayKind = 'no_class'; }
  else if (plan.isHoliday) { base.dayKind = 'holiday'; base.holidayReason = plan.holidayReason; }
  else if (!plan.todaySchedule.length) { base.dayKind = 'no_timetable'; }

  let sa = [];
  if (!plan.noClass) {
    sa = await selfAbsentDocs(student._id, nowP.dateStr);
    base.selfAbsent = { records: sa.map(r => ({ _id: r._id, periods: r.periods || [], reason: r.reason || '' })), periods: Array.from(new Set(sa.flatMap(r => r.periods || []))).sort((a, b) => a - b) };
  }

  if (base.dayKind === 'classes') {
    const rows = await buildRows(plan);
    const times = periodTimeMap(plan.periodsInfo);
    const blocks = StudentDay.mergeBlocks(rows, times);
    const docs = await todaysAttendanceDocs(student, plan.cls, nowP);
    const records = recordsFor(docs, studentIdentifiers(student), nowP.dateStr);
    const withStatus = StudentDay.withStatus(blocks, now.nowMin, { records, selfAbsent: base.selfAbsent.periods });
    base.blocks = withStatus;
    base.breaks = StudentDay.breaksBetween(blocks, plan.periodsInfo);
    base.summary = StudentDay.summarize(withStatus);
    // keep the payload small: the summary carries references by id
    base.summary = Object.assign({}, base.summary, { next: base.summary.next && base.summary.next.id, live: base.summary.live && base.summary.live.id });
  }

  const [sumRes, requests] = await Promise.all([loadSummary(student, plan.cls, nowP), getRequestsTile(student)]);
  base.tiles = {
    attendance: sumRes.summary ? Object.assign({ minAttendance: cfg.minAttendance }, sumRes.summary.tiles) : null,
    requests
  };
  return { data: base };
}

// ── self-absent ──────────────────────────────────────────────────────────────────────────────────

async function loadCovered(student, dateStr, dayPeriods, fnPeriods) {
  const [leaves, ods] = await Promise.all([
    M.LeaveRequest.find({ studentTrackId: student.trackId, dates: dateStr, status: { $in: ['Pending', 'Approved'] }, leaveType: { $ne: SELF_TYPE } }).select('coverage periods').lean(),
    M.ODRequest.find({ studentTrackId: student.trackId, dates: dateStr, status: { $in: ['pending'].concat(OD_APPROVED) } }).select('coverage periods').lean()
  ]);
  return SA.coveredPeriods([].concat(leaves, ods), dayPeriods, fnPeriods);
}

function periodsLabel(periods) { return StudentDay.periodLabel(periods); }

async function notifyStaff({ student, plan, own, periods, reason, undo }) {
  const byStaff = new Map();
  periods.forEach(n => {
    const o = own[n]; if (!o || !o.staffTrackId) return;
    if (!byStaff.has(o.staffTrackId)) byStaff.set(o.staffTrackId, { name: o.staff, periods: [], codes: new Set() });
    const e = byStaff.get(o.staffTrackId); e.periods.push(n); if (o.code) e.codes.add(o.code);
  });
  const who = (student.fullName || student.name || 'A student') + (student.registerNo ? ' (' + student.registerNo + ')' : '');
  let sent = 0;
  for (const [tid, e] of byStaff) {
    const label = periodsLabel(e.periods.sort((a, b) => a - b)) + (e.codes.size ? ' ' + Array.from(e.codes).join('/') : '');
    const key = (undo ? 'selfabs-undo:' : 'selfabs:') + [plan.todayDateStr, student.trackId, tid, e.periods.join('-')].join(':');
    if (await alreadySent(key)) continue;
    const out = await sendNotice('att.alert', {
      type: 'attendance-alert', from: student.fullName || student.name || 'Student', fromRole: 'Student',
      toTeacherTrackId: tid, toTeacherName: e.name || '',
      classId: plan.cls && plan.cls._id, className: (plan.cls && plan.cls.name) || student.class || '',
      message: undo
        ? who + ' has cancelled the self-absence for ' + label + ' today.'
        : who + ' will be absent for ' + label + ' today' + (reason ? ' (' + reason.toLowerCase() + ')' : '') + '.',
      priority: 'Normal', status: 'Delivered', dedupeKey: key
    }, { reason: 'chosen', once: true });
    if (out.recipients) sent++;
  }
  return sent;
}

async function createSelfAbsent(reqUser, body, nowP, deps) {
  const plan = await loadTodayPlan(reqUser, nowP);
  if (plan.error) return { status: plan.error.status, error: plan.error.message };
  if (plan.noClass) return { status: 400, error: 'Your class could not be found.' };
  const student = plan.student;
  const cfg = await getAcademicConfig(student);
  const rows = await buildRows(plan);
  const own = ownPeriodsToday(plan, rows);
  const docs = await selfAbsentDocs(student._id, nowP.dateStr);
  const existing = new Set(docs.flatMap(r => r.periods || []));
  const covered = await loadCovered(student, nowP.dateStr, Object.keys(own).map(Number), cfg.fnPeriods);

  const check = SA.checkCreate({
    todayStr: nowP.dateStr, nowMin: StudentDay.toMin(nowP.hhmm), date: body && body.date, periods: body && body.periods,
    reason: body && body.reason, ownPeriods: own, covered, existing, isHoliday: plan.isHoliday
  });
  if (!check.ok) return { status: check.status, error: check.error };
  if (!check.changed) return { status: 200, data: { record: docs[0] || null, periods: check.periods, alreadyMarked: check.alreadyMarked, changed: false, notified: 0 }, message: 'Already marked absent for ' + periodsLabel(check.periods) + '.' };

  const reason = check.reason || 'Self-declared period absence';
  const target = docs[0];
  let record;
  if (target) {
    record = await M.LeaveRequest.findOneAndUpdate(
      { _id: target._id },
      { $addToSet: { periods: { $each: check.toAdd } }, $set: { reason } },
      { returnDocument: 'after' }
    );
    // keep the day count in step with the periods held
    const n = (record.periods || []).length;
    record.daysCount = Math.round((n / cfg.periodsPerDay) * 100) / 100;
    await record.save();
  } else {
    const { generateNumericCode } = require('../../utils/codeGenerator');
    const n = check.toAdd.length;
    record = await M.LeaveRequest.create({
      requestId: 'SA-' + nowP.dateStr.replace(/-/g, '') + '-' + generateNumericCode(6),
      studentId: student._id, studentTrackId: student.trackId,
      studentName: student.fullName || student.name || reqUser.name, studentRegNo: student.registerNo || student.regNo || '',
      classId: student.classId || plan.cls._id, className: student.class || plan.cls.name || 'Class',
      deptId: student.deptId || plan.cls.deptId, deptName: student.department || plan.cls.deptName || '',
      category: 'Permission', leaveCategory: 'Personal', leaveType: SELF_TYPE, slot: 'Custom Periods', coverage: 'periods',
      periods: check.toAdd, fromDate: nowP.dateStr, toDate: nowP.dateStr, dates: [nowP.dateStr],
      daysCount: Math.round((n / cfg.periodsPerDay) * 100) / 100,
      reason, status: 'Approved', advisorStatus: 'Approved', advisorRemarks: 'Self-declared period absence',
      hodStatus: 'Approved', hodRemarks: 'Self-declared period absence',
      reviewedBy: student.fullName || reqUser.name, reviewedAt: new Date(), reviewRemarks: 'Self-declared by student via portal', filedByAdvisor: false
    });
  }

  let notified = 0;
  try { notified = await notifyStaff({ student, plan, own, periods: check.toAdd, reason: check.reason, undo: false }); }
  catch (e) { if (deps && deps.warn) deps.warn('[Self-Absent notify]', e.message); }

  return {
    status: 200,
    message: 'Marked absent for ' + periodsLabel(check.toAdd) + '.',
    data: { record, periods: check.periods, alreadyMarked: check.alreadyMarked, changed: true, notified },
    audit: { student, periods: check.toAdd, reason: check.reason }
  };
}

async function undoSelfAbsent(reqUser, id, requested, nowP, deps) {
  const plan = await loadTodayPlan(reqUser, nowP);
  if (plan.error) return { status: plan.error.status, error: plan.error.message };
  if (plan.noClass) return { status: 400, error: 'Your class could not be found.' };
  const student = plan.student;

  const mongoose = require('mongoose');
  if (!mongoose.isValidObjectId(id)) return { status: 404, error: 'Self-absence record not found' };
  const record = await M.LeaveRequest.findOne({ _id: id, studentId: student._id, leaveType: SELF_TYPE });
  if (!record) return { status: 404, error: 'Self-absence record not found' };
  if (!(record.dates || []).includes(nowP.dateStr)) return { status: 400, error: 'Only today’s self-absence can be undone.' };

  const rows = await buildRows(plan);
  const own = ownPeriodsToday(plan, rows);
  const check = SA.checkUndo({ nowMin: StudentDay.toMin(nowP.hhmm), recordPeriods: new Set(record.periods || []), requested, ownPeriods: own });
  if (!check.ok) return { status: check.status || 400, error: check.error };

  if (check.deleteRecord) {
    await M.LeaveRequest.deleteOne({ _id: record._id });
  } else {
    record.periods = check.remaining;
    const cfg = await getAcademicConfig(student);
    record.daysCount = Math.round((check.remaining.length / cfg.periodsPerDay) * 100) / 100;
    await record.save();
  }
  let notified = 0;
  try { notified = await notifyStaff({ student, plan, own, periods: check.periods, reason: '', undo: true }); }
  catch (e) { if (deps && deps.warn) deps.warn('[Self-Absent undo notify]', e.message); }
  return { status: 200, message: 'Self-absence removed for ' + periodsLabel(check.periods) + '.', data: { removed: check.periods, remaining: check.remaining, notified }, audit: { student, periods: check.periods } };
}

module.exports = {
  getAcademicConfig, academicWindow, getDashboard, getAttendanceSummary, getRequestsTile,
  createSelfAbsent, undoSelfAbsent, selfAbsentDocs,
  // exported for tests
  _foldAttendance: foldAttendance, _ownPeriodsToday: ownPeriodsToday
};
