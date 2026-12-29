'use strict';

/**
 * What the student drawer shows (muster-features Students §3), from stored records only.
 * Built field by field, so passwords and device keys can never travel.
 */
const M = require('../../models');
const { standingOf } = require('./standing');
const { findSubjects } = require('../attendanceInsights');
const { activeTerm } = require('../terms/termOf');
const { semestersOf } = require('../terms/results');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const isPresent = status => status === 'P' || status === 'PRESENT' || status === 'present';

async function profile(stu) {
  const [cls, dept, hostel, shadow, login] = await Promise.all([
    stu.classId ? M.Class.findById(stu.classId).lean() : null,
    stu.deptId ? M.Department.findById(stu.deptId).lean() : null,
    stu.hostelId ? M.Hostel.findById(stu.hostelId).lean() : null,
    M.User.findOne({ role: 'student', $or: [{ trackId: stu.trackId }, { username: stu.username }] }).lean(),
    M.LoginHistory.findOne({ trackId: stu.trackId }).lean()
  ]);
  const signIns = ((login && login.history) || []).map(h => h.loginTime).filter(Boolean).sort((a, b) => new Date(b) - new Date(a));
  return {
    id: String(stu._id),
    name: stu.fullName,
    regNo: stu.registerNo,
    rollNo: stu.rollNo || '',
    trackId: stu.trackId,
    username: stu.username,
    email: stu.email || '',
    gender: stu.gender || '',
    residency: stu.residency || 'dayscholar',
    hostelName: (hostel && hostel.name) || '',
    admissionType: stu.admissionType || 'Regular',
    courseType: stu.courseType || '',
    branch: stu.branch || '',
    batch: stu.batch || '',
    deptId: stu.deptId ? String(stu.deptId) : '',
    deptName: (dept && dept.name) || stu.department || '',
    deptCode: (dept && dept.code) || '',
    classId: stu.classId ? String(stu.classId) : '',
    className: (cls && cls.name) || stu.class || '',
    advisorName: (cls && cls.advisorTeacherName) || '',
    hallNo: (cls && cls.hallNo) || '',
    isRep: Boolean(stu.isRep),
    status: shadow && shadow.status !== 'active' ? 'restricted' : 'active',
    lastSignIn: signIns[0] || null
  };
}

async function attendance(stu, identifiers) {
  const term = stu.classId ? await activeTerm(String(stu.classId)) : null; // the months are those of the running semester
  const [standing, semesters, record, docs] = await Promise.all([
    standingOf(stu),
    semestersOf(stu),
    M.StudentAttendance.findOne({ studentTrackId: stu.trackId }).lean(),
    M.ClassAttendance.find({ 'periods.records.studentTrackId': { $in: identifiers }, ...(term ? { termId: term.trackId } : {}) }).select('date periods').limit(2000).lean()
  ]);
  const records = (record && record.records) || [];

  const byId = await findSubjects(records.map(r => r.subjectTrackId));
  const bySubject = records.filter(r => r.classesHeld > 0).map(r => {
    const s = byId.get(r.subjectTrackId);
    return {
      code: (s && (s.code || s.subjectCode)) || '',
      name: (s && s.name) || r.subjectTrackId,
      held: r.classesHeld,
      present: r.classesAttended,
      percentage: Math.round((r.classesAttended / r.classesHeld) * 100)
    };
  });

  const months = new Map();
  for (const doc of docs) {
    const d = new Date(doc.date);
    if (isNaN(d.getTime())) continue;
    const key = d.getFullYear() * 12 + d.getMonth();
    for (const period of doc.periods || []) {
      const mine = (period.records || []).find(r => identifiers.includes(r.studentTrackId));
      if (!mine) continue;
      const weight = (period.periodNumbers && period.periodNumbers.length) || 1;
      const m = months.get(key) || { key, month: MONTHS[d.getMonth()], year: d.getFullYear(), held: 0, present: 0 };
      m.held += weight;
      if (isPresent(mine.status)) m.present += weight;
      months.set(key, m);
    }
  }
  const byMonth = [...months.values()].sort((a, b) => a.key - b.key).slice(-6)
    .map(m => ({ month: m.month, year: m.year, held: m.held, present: m.present, percentage: Math.round((m.present / m.held) * 100) }));

  const { pct, held, present, correction, minimum } = standing;
  return { percentage: pct, held, present, absent: held - present, correction, minimum, bySubject, byMonth, semesters: semesters.map(({ subjects: _subjects, ...s }) => s) };
}

function safeHref(url) {
  const s = String(url || '').trim();
  return /^https?:\/\//i.test(s) ? s : '';
}

async function activities(stu) {
  const rows = await M.ODRequest.find({ studentTrackId: stu.trackId }).sort({ createdAt: -1 }).limit(20).lean();
  return rows.map(od => {
    const event = od.eventDetails || {};
    const dates = Array.isArray(od.dates) ? od.dates.filter(Boolean).sort() : [];
    const from = event.startDate || dates[0] || '';
    const to = event.endDate || dates[dates.length - 1] || from;
    const outcome = od.outcome || {};
    const outcomeEv = outcome.evidence || {};
    const verification = od.verification || {};
    const approvalChain = Array.isArray(od.approvalChain) ? od.approvalChain.map(step => ({
      stage: step.stage || '',
      approverName: step.approverName || '',
      approverRole: step.approverRole || '',
      status: step.status || '',
      decidedAt: step.decidedAt || null,
      remarks: step.remarks || ''
    })) : [];
    const evidence = Array.isArray(od.evidenceAtRequest) ? od.evidenceAtRequest.map(ev => ({
      type: ev.type || 'event_proof',
      fileName: ev.fileName || '',
      webViewLink: safeHref(ev.webViewLink)
    })).filter(ev => ev.fileName || ev.webViewLink) : [];
    const partialRejections = Array.isArray(od.partialRejections) ? od.partialRejections.map(pr => ({
      dates: Array.isArray(pr.dates) ? pr.dates.filter(Boolean) : [],
      periods: Array.isArray(pr.periods) ? pr.periods : [],
      rejectedBy: pr.rejectedBy || '',
      rejectedAt: pr.rejectedAt || null,
      reason: pr.reason || ''
    })) : [];
    return {
      id: String(od._id),
      requestId: od.requestId || '',
      name: event.name || event.eventName || event.title || 'On-duty request',
      organizer: event.organizer || event.hostCollege || event.venue || '',
      type: event.type || '',
      subType: event.subType || '',
      level: event.level || '',
      mode: event.mode || '',
      hostCollege: event.hostCollege || '',
      venue: event.venue || '',
      city: event.city || '',
      websiteUrl: safeHref(event.websiteUrl),
      description: event.description || '',
      from,
      to,
      dates,
      days: od.daysCount || dates.length || 0,
      coverage: od.coverage || '',
      periods: Array.isArray(od.periods) ? od.periods : [],
      isGroupOD: Boolean(od.isGroupOD),
      mentorName: od.mentorName || '',
      advisorName: od.advisorName || '',
      substituteRepName: od.substituteRepName || '',
      status: od.status || '',
      currentStage: od.currentStage || '',
      createdAt: od.createdAt || null,
      outcome: {
        primaryOutcome: outcome.primaryOutcome || '',
        submittedAt: outcome.submittedAt || null,
        dueAt: outcome.dueAt || null,
        fileName: outcomeEv.fileName || '',
        webViewLink: safeHref(outcomeEv.webViewLink)
      },
      evidence,
      verification: {
        status: verification.status || '',
        verifiedByName: verification.verifiedByName || '',
        verifiedByRole: verification.verifiedByRole || '',
        verifiedAt: verification.verifiedAt || null,
        comment: verification.comment || ''
      },
      approvalChain,
      partialRejections
    };
  });
}

async function leaves(stu) {
  const [college, hostel] = await Promise.all([
    M.LeaveRequest.find({ studentId: stu._id }).sort({ createdAt: -1 }).limit(20).lean(),
    M.HostelLeave.find({ studentTrackId: stu.trackId }).sort({ createdAt: -1 }).limit(10).lean()
  ]);
  const day = d => (d ? new Date(d).toISOString().slice(0, 10) : '');
  return [
    ...college.map(l => ({ id: String(l._id), kind: 'leave', type: l.leaveType || l.leaveCategory || 'Leave', from: l.fromDate || '', to: l.toDate || '', days: l.daysCount || 0, status: l.status || '', reason: l.reason || '' })),
    ...hostel.map(l => ({ id: String(l._id), kind: 'hostel', type: l.type ? `Hostel ${l.type}` : 'Hostel leave', from: day(l.from), to: day(l.to), days: 0, status: l.status || '', reason: l.reason || l.destination || '' }))
  ];
}

async function trust(stu) {
  const [events, devices] = await Promise.all([
    M.TrustEvent.find({ studentId: stu._id }).sort({ at: -1 }).limit(15).lean(),
    M.StudentDevice.find({ studentId: stu._id }).sort({ createdAt: -1 }).limit(5).lean()
  ]);
  const t = stu.trust || {};
  return {
    score: typeof t.score === 'number' ? t.score : 100,
    locked: Boolean(t.lockedUntil && new Date(t.lockedUntil) > new Date()),
    lockReason: t.lockReason || '',
    history: events.map(e => ({ type: e.type, delta: e.delta, after: e.after, at: e.at })),
    devices: devices.map(d => {
      const info = d.info || {};
      return {
        name: [info.deviceName || info.model, info.browser, info.os].filter(Boolean).join(' · ') || 'Registered device',
        status: d.status,
        boundAt: d.verifiedAt || d.createdAt || null,
        lastSeenAt: d.lastSeenAt || null
      };
    })
  };
}

async function overview(stu) {
  const identifiers = [stu.trackId, stu.registerNo, String(stu._id)].filter(Boolean);
  const [p, a, od, leave, t] = await Promise.all([profile(stu), attendance(stu, identifiers), activities(stu), leaves(stu), trust(stu)]);
  return { profile: p, attendance: a, activities: od, leaves: leave, trust: t };
}

module.exports = { overview };
