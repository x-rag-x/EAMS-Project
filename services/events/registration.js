'use strict';

const crypto = require('crypto');
const M = require('../../models');
const { findEventByIdOrTrackId, httpErr } = require('./store');
const { isOwner, isDeciderForEvent, helperEntryFor, deptCodeOfUser } = require('./access');
const { parseYearNum } = require('./plan');
const { creditDepartments, revokeEventCredit } = require('./credit');
const { sendNotice } = require('../notify/legacy');
const { getTodayIST } = require('../../middleware/scope');

/** Prevent spreadsheet formula injection (Phase 5.10). */
function csvSafe(val) {
  const s = String(val == null ? '' : val);
  return /^[=+\-@]/.test(s) ? `'${s}` : s;
}

function isStudentEligible(form, student, deptCode) {
  if (!form || !form.open) return false;
  if (form.closesAt && new Date(form.closesAt) < new Date()) return false;
  const hasFilter = (form.deptCodes?.length > 0) || (form.years?.length > 0) || (form.classIds?.length > 0);
  if (!hasFilter) return true;
  if (form.classIds?.length && form.classIds.map(String).includes(String(student.classId))) return true;
  if (form.deptCodes?.length && form.deptCodes.map(c => c.toUpperCase()).includes(String(deptCode || '').toUpperCase())) {
    if (!form.years?.length) return true;
    return form.years.map(Number).includes(parseYearNum(student.year));
  }
  if (!form.deptCodes?.length && form.years?.length && form.years.map(Number).includes(parseYearNum(student.year))) {
    return true;
  }
  return false;
}

async function saveForm(id, payload, user) {
  const event = await findEventByIdOrTrackId(id);
  if (!event) throw httpErr(404, 'Event not found');
  if (!isOwner(user, event)) throw httpErr(404, 'Event not found');

  const wasOpen = Boolean(event.form?.open);
  const nextGroupKey = payload.groupKey || event.form?.groupKey || (event.groups?.[0]?.key || '');
  event.form = {
    open: Boolean(payload.open),
    closesAt: payload.closesAt ? new Date(payload.closesAt) : null,
    groupKey: nextGroupKey,
    seats: Math.max(0, Number(payload.seats) || 0),
    takenSeats: event.form?.takenSeats || 0,
    teamMin: Math.max(1, Number(payload.teamMin) || 1),
    teamMax: Math.max(1, Number(payload.teamMax) || 1),
    deptCodes: (Array.isArray(payload.deptCodes) ? payload.deptCodes : []).map(c => String(c).toUpperCase().trim()).filter(Boolean),
    years: (Array.isArray(payload.years) ? payload.years : []).map(Number).filter(Number.isInteger),
    classIds: (Array.isArray(payload.classIds) ? payload.classIds : []).map(String).filter(Boolean),
    questions: (Array.isArray(payload.questions) ? payload.questions : []).map((q, i) => ({
      key: q.key || `q_${i + 1}`,
      label: String(q.label || '').trim().slice(0, 200),
      type: ['short', 'long', 'single', 'multi', 'number', 'bool', 'file'].includes(q.type) ? q.type : 'short',
      required: Boolean(q.required),
      options: (Array.isArray(q.options) ? q.options : []).map(o => String(o).trim().slice(0, 120)).filter(Boolean)
    })),
    closedNotifiedAt: event.form?.closedNotifiedAt || null
  };
  await event.save();

  // Notify eligible students when opening the form (Phase 5.4)
  if (!wasOpen && event.form.open && event.status === 'approved') {
    const stuFilter = { status: { $ne: 'archived' } };
    if (event.form.classIds.length) stuFilter.classId = { $in: event.form.classIds };
    else if (event.form.deptCodes.length) stuFilter.deptCode = { $in: event.form.deptCodes };
    const students = await M.Student.find(stuFilter).select('trackId').limit(1000).lean().catch(() => []);
    for (const s of students) {
      await sendNotice('event.register', {
        toStudentTrackId: s.trackId,
        from: event.owner?.name || 'Muster',
        message: event.name
      }, {
        reason: 'broadcast',
        params: { label: event.name, dates: event.firstDate || '' },
        subject: { kind: 'event', id: event.trackId }
      }).catch(() => null);
    }
  }

  return event.toObject();
}

async function addMemberForRegistration(event, student, deptCode, className) {
  const groupKey = event.form?.groupKey || event.groups?.[0]?.key;
  if (!groupKey) return;
  await M.CampusEventMember.findOneAndUpdate(
    { eventTrackId: event.trackId, groupKey, trackId: student.trackId },
    {
      $set: {
        kind: 'student',
        personId: student._id,
        name: student.fullName || student.name || '',
        regNo: student.registerNo || student.regNo || '',
        classId: String(student.classId || ''),
        className: className || student.className || '',
        deptCode,
        source: 'registered',
        status: 'active',
        addedBy: { trackId: student.trackId, name: student.fullName || student.name || '' }
      }
    },
    { upsert: true }
  );
  if (event.status === 'approved' && deptCode) {
    await creditDepartments(event.toObject ? event.toObject() : event, [deptCode], null).catch(() => null);
  }
}

/**
 * Atomic seat reservation (Phase 5.5):
 * 50 students registering at once for 20 seats gives EXACTLY 20 confirmed & 30 waiting.
 */
async function takeSeatAtomic(eventId) {
  const doc = await M.CampusEvent.findOne({ _id: eventId }).select('form.seats').lean();
  const limit = Number(doc?.form?.seats) || 0;
  if (limit <= 0) {
    // Unlimited seats
    await M.CampusEvent.updateOne({ _id: eventId }, { $inc: { 'form.takenSeats': 1 } });
    return true;
  }
  const updated = await M.CampusEvent.findOneAndUpdate(
    { _id: eventId, 'form.takenSeats': { $lt: limit } },
    { $inc: { 'form.takenSeats': 1 } },
    { returnDocument: 'after' }
  );
  return Boolean(updated);
}

async function registerStudent(id, { answers = [], teamName = '', inviteRegNos = [] }, studentUser) {
  const event = await findEventByIdOrTrackId(id);
  if (!event || event.status !== 'approved' || !event.form?.open) {
    throw httpErr(404, 'Event registration is not open');
  }
  if (event.form.closesAt && new Date(event.form.closesAt) < new Date()) {
    throw httpErr(400, 'Registration has closed');
  }

  const student = await M.Student.findOne({ trackId: studentUser.trackId }).lean();
  if (!student) throw httpErr(403, 'Only students can register');

  const cls = student.classId ? await M.Class.findById(student.classId).select('_id name year deptId deptCode').lean() : null;
  let deptCode = await deptCodeOfUser({ ...student, deptCode: student.deptCode || cls?.deptCode });
  if (!deptCode && cls?.deptId) {
    const d = await M.Department.findById(cls.deptId).select('code shortCode').lean();
    deptCode = String(d?.code || d?.shortCode || '').toUpperCase();
  }

  if (!isStudentEligible(event.form, { ...student, year: cls?.year }, deptCode)) {
    throw httpErr(403, 'You are not eligible to register for this event');
  }

  // Duplicate check
  const existing = await M.CampusEventRegistration.findOne({ eventTrackId: event.trackId, studentTrackId: student.trackId }).lean();
  if (existing && existing.status !== 'cancelled' && existing.status !== 'invited') {
    throw httpErr(409, 'You are already registered for this event');
  }

  // Refuse if clashes with an exam (Phase 5.9)
  const eventDates = [...new Set((event.blocks || []).flatMap(b => b.dates || []).filter(Boolean))];
  if (eventDates.length && student.classId) {
    const exam = await M.Exam.findOne({
      $or: [{ classId: student.classId }, { classIds: student.classId }],
      date: {
        $gte: new Date(`${eventDates[0]}T00:00:00.000Z`),
        $lte: new Date(`${eventDates[eventDates.length - 1]}T23:59:59.999Z`)
      }
    }).select('title date').lean().catch(() => null);
    if (exam) {
      throw httpErr(409, `Registration refused: clashes with exam${exam.title ? ` (${exam.title})` : ''}`);
    }
  }

  // Warnings (non-blocking): leave or other event clashes
  const warnings = [];
  if (eventDates.length) {
    const leaveHit = M.StudentLeaveRequest ? await M.StudentLeaveRequest.findOne({
      studentTrackId: student.trackId,
      status: { $in: ['Approved', 'approved'] },
      dates: { $in: eventDates }
    }).select('_id').lean().catch(() => null) : null;
    if (leaveHit) warnings.push('Clashes with approved leave');
    const otherHit = await M.AttendanceEntitlement.findOne({
      sourceType: 'EVENT',
      sourceId: { $ne: event.trackId },
      studentTrackId: student.trackId,
      status: 'active',
      date: { $in: eventDates }
    }).select('label').lean().catch(() => null);
    if (otherHit) warnings.push(`Clashes with another event: ${otherHit.label}`);
  }

  const gotSeat = await takeSeatAtomic(event._id);
  const status = gotSeat ? 'confirmed' : 'waiting';
  const teamCode = teamName ? `T-${crypto.randomBytes(3).toString('hex').toUpperCase()}` : (existing?.team?.code || '');

  const reg = await M.CampusEventRegistration.findOneAndUpdate(
    { eventTrackId: event.trackId, studentTrackId: student.trackId },
    {
      $set: {
        studentName: student.fullName || student.name || '',
        studentRegNo: student.registerNo || student.regNo || '',
        classId: student.classId ? String(student.classId) : '',
        className: cls?.name || student.className || '',
        deptCode,
        answers: Array.isArray(answers) ? answers.slice(0, 100) : [],
        team: teamCode ? { code: teamCode, name: String(teamName).slice(0, 120), lead: student.trackId } : (existing?.team || {}),
        status,
        at: new Date()
      }
    },
    { upsert: true, returnDocument: 'after' }
  ).lean();

  if (status === 'confirmed') {
    await addMemberForRegistration(event, student, deptCode, cls?.name || '');
  }

  // Team invites (Phase 5.6)
  if (Array.isArray(inviteRegNos) && inviteRegNos.length && teamCode && (event.form.teamMax || 1) > 1) {
    const cleanRegs = [...new Set(inviteRegNos.map(r => String(r).trim().toUpperCase()).filter(Boolean))].slice(0, (event.form.teamMax || 1) - 1);
    const teammates = await M.Student.find({
      $or: [{ registerNo: { $in: cleanRegs } }, { regNo: { $in: cleanRegs } }],
      trackId: { $ne: student.trackId }
    }).select('_id trackId fullName name registerNo regNo classId className deptCode').lean();
    for (const tm of teammates) {
      await M.CampusEventRegistration.updateOne(
        { eventTrackId: event.trackId, studentTrackId: tm.trackId },
        {
          $setOnInsert: {
            studentName: tm.fullName || tm.name || '',
            studentRegNo: tm.registerNo || tm.regNo || '',
            classId: tm.classId ? String(tm.classId) : '',
            className: tm.className || '',
            deptCode: tm.deptCode || '',
            team: { code: teamCode, name: String(teamName).slice(0, 120), lead: student.trackId },
            status: 'invited',
            at: new Date()
          }
        },
        { upsert: true }
      );
    }
  }

  return { registration: reg, warnings };
}

async function cancelRegistration(id, studentUser) {
  const event = await findEventByIdOrTrackId(id);
  if (!event) throw httpErr(404, 'Event not found');
  const reg = await M.CampusEventRegistration.findOne({ eventTrackId: event.trackId, studentTrackId: studentUser.trackId });
  if (!reg || reg.status === 'cancelled') throw httpErr(404, 'Registration not found');

  const wasConfirmed = reg.status === 'confirmed';
  reg.status = 'cancelled';
  await reg.save();

  if (wasConfirmed) {
    await M.CampusEvent.updateOne({ _id: event._id, 'form.takenSeats': { $gt: 0 } }, { $inc: { 'form.takenSeats': -1 } });
    await revokeEventCredit(event, { studentTrackIds: [studentUser.trackId], dates: null, actor: studentUser, restorePast: false }).catch(() => null);
    await M.CampusEventMember.updateMany(
      { eventTrackId: event.trackId, trackId: studentUser.trackId, source: 'registered' },
      { $set: { status: 'removed' } }
    );

    // Promote first waiting student (Phase 5.5)
    const nextWaiter = await M.CampusEventRegistration.findOneAndUpdate(
      { eventTrackId: event.trackId, status: 'waiting' },
      { $set: { status: 'confirmed' } },
      { sort: { at: 1 }, returnDocument: 'after' }
    );
    if (nextWaiter) {
      await takeSeatAtomic(event._id);
      const stu = await M.Student.findOne({ trackId: nextWaiter.studentTrackId }).lean();
      if (stu) await addMemberForRegistration(event, stu, nextWaiter.deptCode, nextWaiter.className);
    }
  }
  return { cancelled: true };
}

async function listRegistrations(id, user, { format = 'json' } = {}) {
  const event = await findEventByIdOrTrackId(id);
  if (!event) throw httpErr(404, 'Event not found');
  const helper = helperEntryFor(user, event);
  const canView = isOwner(user, event) || (helper && (helper.can || []).includes('registrations')) || await isDeciderForEvent(user, event);
  if (!canView) throw httpErr(404, 'Event not found');

  const rows = await M.CampusEventRegistration.find({ eventTrackId: event.trackId }).sort({ at: 1 }).lean();
  if (format === 'csv') {
    const header = ['RegNo', 'Name', 'Class', 'Dept', 'Status', 'Team', 'RegisteredAt', 'Answers'];
    const lines = [header.join(',')];
    for (const r of rows) {
      const cols = [
        r.studentRegNo, r.studentName, r.className, r.deptCode, r.status,
        r.team?.name || '', r.at ? new Date(r.at).toISOString() : '',
        JSON.stringify(r.answers || [])
      ].map(v => `"${csvSafe(v).replace(/"/g, '""')}"`);
      lines.push(cols.join(','));
    }
    return { csv: lines.join('\n'), count: rows.length };
  }
  return { registrations: rows, count: rows.length };
}

async function listOpenEventsForStudent(studentUser) {
  const student = await M.Student.findOne({ trackId: studentUser.trackId }).lean();
  if (!student) return [];
  const cls = student.classId ? await M.Class.findById(student.classId).select('_id name year deptId deptCode').lean() : null;
  const deptCode = await deptCodeOfUser({ ...student, deptCode: student.deptCode || cls?.deptCode });

  const today = getTodayIST();
  const events = await M.CampusEvent.find({
    status: 'approved',
    $or: [{ 'form.open': true }, { lastDate: { $gte: today } }]
  }).select('-checkinSecret -checkinCode.value').sort({ firstDate: 1 }).lean();

  const myRegs = await M.CampusEventRegistration.find({
    studentTrackId: student.trackId,
    eventTrackId: { $in: events.map(e => e.trackId) }
  }).lean();
  const regMap = new Map(myRegs.map(r => [r.eventTrackId, r]));

  const myMembers = await M.CampusEventMember.find({
    trackId: student.trackId,
    status: 'active',
    eventTrackId: { $in: events.map(e => e.trackId) }
  }).lean();
  const memSet = new Set(myMembers.map(m => m.eventTrackId));

  return events.filter(e => memSet.has(e.trackId) || isStudentEligible(e.form, { ...student, year: cls?.year }, deptCode)).map(e => ({
    trackId: e.trackId,
    name: e.name,
    description: e.description,
    venue: e.venue,
    firstDate: e.firstDate,
    lastDate: e.lastDate,
    blocks: (e.blocks || []).map(b => ({ key: b.key, name: b.name, dates: b.dates, coverage: b.coverage, venue: b.venue })),
    form: e.form ? {
      open: e.form.open,
      closesAt: e.form.closesAt,
      seats: e.form.seats,
      takenSeats: e.form.takenSeats,
      teamMin: e.form.teamMin,
      teamMax: e.form.teamMax,
      questions: e.form.questions
    } : null,
    isMember: memSet.has(e.trackId),
    registration: regMap.get(e.trackId) || null
  }));
}

module.exports = {
  csvSafe,
  isStudentEligible,
  saveForm,
  registerStudent,
  cancelRegistration,
  listRegistrations,
  listOpenEventsForStudent
};
