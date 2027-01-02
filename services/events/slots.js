'use strict';

const M = require('../../models');
const { saveOverride, finish } = require('../sessionChange.service');
const { getFreeTeachers } = require('../../utils/freeTeachers');
const { staffAwayOn } = require('../../utils/staffLeave');
const { isExcludedLeadershipRole } = require('./access');
const { getTodayIST } = require('../../middleware/scope');
const { sendNotice } = require('../notify/legacy');
const { cancelDayInMatrices, restoreDayInMatrices } = require('../substitutionSyncService');

const dayRange = dateStr => ({
  $gte: new Date(`${dateStr}T00:00:00.000Z`),
  $lte: new Date(`${dateStr}T23:59:59.999Z`)
});

/**
 * Checks whether a candidate teacher is already booked for another approved event slot at the same date & period.
 */
async function isTeacherOnEventDuty(teacherTrackId, date, period, excludeEventTrackId = null) {
  const filter = {
    status: { $in: ['planned', 'applied'] },
    date,
    periods: Number(period),
    $or: [
      { 'teacher.trackId': teacherTrackId },
      { 'substitute.trackId': teacherTrackId }
    ]
  };
  if (excludeEventTrackId) filter.eventTrackId = { $ne: excludeEventTrackId };
  const hit = await M.CampusEventSlot.findOne(filter).select('_id').lean();
  return Boolean(hit);
}

/**
 * Returns ranked substitute candidates for a slot, excluding HOD/Principal/Sudo (T9),
 * teachers on leave, teachers on event duty, and the original teacher.
 */
async function candidatesForSlot(slot) {
  const period = (slot.periods && slot.periods[0]) || Number(slot.start) || 1;
  const classId = slot.classIds && slot.classIds[0];
  let raw = [];
  try {
    const res = await getFreeTeachers({
      date: slot.date,
      period,
      classId,
      subjectName: slot.subject || ''
    });
    raw = Array.isArray(res) ? res : (res?.candidates || res?.teachers || res?.free || []);
  } catch (_) {
    raw = [];
  }

  const away = await staffAwayOn(slot.date).catch(() => null);
  const out = [];
  for (const c of raw) {
    const tid = c.trackId || c.teacherTrackId;
    if (!tid || tid === slot.teacher?.trackId) continue;
    if (isExcludedLeadershipRole(c)) continue;
    if (away && away(tid, period)) continue;
    if (await isTeacherOnEventDuty(tid, slot.date, period, slot.eventTrackId)) continue;
    out.push({
      trackId: tid,
      name: c.name || c.fullName || '',
      deptCode: c.deptCode || '',
      id: c._id || c.id || null,
      score: c.score || 0
    });
  }
  return out;
}

/**
 * Re-validates chosen substitutes at approval time (Phase 3.5).
 * Returns array of conflicts; if non-empty, nothing is saved.
 */
async function verifyAndSaveSlotChoices(event, choices = [], hodDepts = [], isPrincipal = false) {
  const conflicts = [];
  const toUpdate = [];
  const seenPicked = new Set(); // prevent double-booking same teacher within this batch

  for (const ch of choices) {
    if (!ch || !ch.slotId) continue;
    const slot = await M.CampusEventSlot.findOne({ _id: ch.slotId, eventTrackId: event.trackId });
    if (!slot) continue;
    if (!isPrincipal && !hodDepts.includes(String(slot.deptCode || '').toUpperCase())) continue;

    if (ch.action === 'cancel' || ch.action === 'open') {
      toUpdate.push({ slot, action: ch.action, substitute: { trackId: '', name: '', id: null } });
      continue;
    }

    if (ch.action === 'substitute' && ch.substituteTrackId) {
      const tid = String(ch.substituteTrackId).trim();
      const teacher = await M.Teacher.findOne({ trackId: tid }).select('_id trackId fullName name role isHod isPrincipal').lean();
      if (!teacher || isExcludedLeadershipRole(teacher)) {
        conflicts.push({ slotId: String(slot._id), teacherTrackId: tid, reason: 'Leadership roles or unknown teacher cannot substitute' });
        continue;
      }
      const period = (slot.periods && slot.periods[0]) || 1;
      const away = await staffAwayOn(slot.date).catch(() => null);
      if (away && away(tid, period)) {
        conflicts.push({ slotId: String(slot._id), teacherTrackId: tid, reason: 'On approved leave' });
        continue;
      }
      const batchKey = `${tid}|${slot.date}|${period}`;
      if (seenPicked.has(batchKey) || await isTeacherOnEventDuty(tid, slot.date, period, event.trackId)) {
        conflicts.push({ slotId: String(slot._id), teacherTrackId: tid, reason: 'Already assigned to another slot at this time' });
        continue;
      }
      seenPicked.add(batchKey);
      toUpdate.push({
        slot,
        action: 'substitute',
        substitute: { trackId: teacher.trackId, name: teacher.fullName || teacher.name || '', id: teacher._id }
      });
    }
  }

  if (conflicts.length > 0) return conflicts;

  for (const u of toUpdate) {
    u.slot.action = u.action;
    u.slot.substitute = u.substitute;
    await u.slot.save();
  }
  return [];
}

/**
 * Applies planned cancel & substitute slots for approved departments.
 * Saves existing live override in `previous` before overwriting (T3).
 * Never adds a new ClassSession.status: uses `cancelled` with reason `Event: <name>` (T1).
 */
async function applySlotChanges(event, deptCodes = [], actor = null) {
  const deptSet = new Set((deptCodes || []).map(c => String(c).toUpperCase()).filter(Boolean));
  if (!deptSet.size) return { cancelled: 0, substituted: 0, skipped: 0 };

  const slots = await M.CampusEventSlot.find({
    eventTrackId: event.trackId,
    deptCode: { $in: [...deptSet] },
    status: 'planned'
  });

  let cancelled = 0;
  let substituted = 0;
  let skipped = 0;
  const subNotices = new Map(); // trackId -> lines[]

  for (const slot of slots) {
    const period = (slot.periods && slot.periods[0]) || Number(slot.start) || 1;
    const classIds = slot.classIds || [];

    if (slot.action === 'open') {
      // Leave open slots visible/red for HOD
      continue;
    }

    if (slot.action === 'cancel') {
      for (const cid of classIds) {
        // Save existing live override first (T3)
        const existingOv = await M.Override.findOne({
          classId: cid,
          date: dayRange(slot.date),
          $or: [{ period }, { periodNumber: period }],
          status: { $nin: ['released', 'cancelled'] }
        }).lean();

        if (existingOv && !slot.previous) {
          slot.previous = existingOv;
        }

        const reason = `Event: ${event.name}`.slice(0, 500);
        const existingSession = await M.ClassSession.findOne({ classId: String(cid), date: slot.date, periodNumber: period });
        const sessionLike = existingSession || {
          classId: String(cid),
          className: slot.classNames?.[0] || '',
          date: slot.date,
          periodNumber: period,
          subjectName: slot.subject || '',
          room: slot.room || '',
          scheduledTeacher: slot.teacher || {}
        };

        await saveOverride(sessionLike, { trackId: actor?.trackId || 'system', role: 'hod' }, {
          type: 'cancelled',
          reason,
          source: { type: 'EVENT', requestId: event.trackId }
        }).catch(() => null);

        if (existingSession) {
          await finish(existingSession, { status: 'cancelled', cancelReason: reason }).catch(() => null);
        }

        if (typeof cancelDayInMatrices === 'function') {
          await cancelDayInMatrices({ classId: cid, date: slot.date, period, reason, eventTrackId: event.trackId }).catch(() => null);
        }
      }

      slot.status = 'applied';
      await slot.save();
      cancelled++;
      continue;
    }

    if (slot.action === 'substitute' && slot.substitute?.trackId) {
      for (const cid of classIds) {
        const existingOv = await M.Override.findOne({
          classId: cid,
          date: dayRange(slot.date),
          $or: [{ period }, { periodNumber: period }],
          status: { $nin: ['released', 'cancelled'] }
        }).lean();
        if (existingOv && !slot.previous) {
          slot.previous = existingOv;
        }

        const reason = `Event: ${event.name}`.slice(0, 500);
        const existingSession = await M.ClassSession.findOne({ classId: String(cid), date: slot.date, periodNumber: period });
        const sessionLike = existingSession || {
          classId: String(cid),
          className: slot.classNames?.[0] || '',
          date: slot.date,
          periodNumber: period,
          subjectName: slot.subject || '',
          room: slot.room || '',
          scheduledTeacher: slot.teacher || {}
        };

        await saveOverride(sessionLike, { trackId: actor?.trackId || 'system', role: 'hod' }, {
          type: 'substitute',
          reason,
          source: { type: 'EVENT', requestId: event.trackId },
          substitute: { trackId: slot.substitute.trackId, name: slot.substitute.name },
          newSlot: { teacher: slot.substitute.name, teacherTrackId: slot.substitute.trackId, subject: slot.subject, room: slot.room }
        }).catch(() => null);

        if (existingSession) {
          await finish(existingSession, {
            status: 'substituted',
            actualTeacher: { trackId: slot.substitute.trackId, name: slot.substitute.name }
          }).catch(() => null);
        }
      }

      slot.status = 'applied';
      await slot.save();
      substituted++;

      const tid = slot.substitute.trackId;
      if (!subNotices.has(tid)) subNotices.set(tid, []);
      subNotices.get(tid).push(`${slot.date} P${period} ${slot.classNames.join(', ')}`);
    }
  }

  // One notice per substitute teacher listing all their slots
  for (const [tid, lines] of subNotices.entries()) {
    await sendNotice('sub.assigned', {
      toTeacherTrackId: tid,
      from: actor?.fullName || actor?.name || 'Muster',
      message: `Event: ${event.name} (${lines.join('; ')})`
    }, {
      reason: 'chosen',
      params: { label: `${event.name}: ${lines.join(', ')}` },
      subject: { kind: 'event', id: event.trackId }
    }).catch(() => null);
  }

  return { cancelled, substituted, skipped };
}

/**
 * Releases upcoming slots owned by this event and restores `previous` override if saved (T3).
 * Never touches overrides modified by another source since the event applied.
 */
async function releaseSlots(event, _actor = null) {
  const today = getTodayIST();
  const slots = await M.CampusEventSlot.find({
    eventTrackId: event.trackId,
    status: { $in: ['applied', 'refused', 'planned'] },
    date: { $gte: today }
  });

  let released = 0;
  for (const slot of slots) {
    const period = (slot.periods && slot.periods[0]) || Number(slot.start) || 1;
    for (const cid of (slot.classIds || [])) {
      const ov = await M.Override.findOne({
        classId: cid,
        date: dayRange(slot.date),
        $or: [{ period }, { periodNumber: period }],
        'source.type': 'EVENT',
        'source.requestId': event.trackId
      });

      if (ov) {
        if (slot.previous && slot.previous.type) {
          // Restore previous live override (e.g., leave substitute)
          ov.type = slot.previous.type;
          ov.reason = slot.previous.reason || '';
          ov.source = slot.previous.source || { type: 'MANUAL', requestId: '' };
          ov.originalSlot = slot.previous.originalSlot;
          ov.newSlot = slot.previous.newSlot;
          ov.originalTeacher = slot.previous.originalTeacher;
          ov.substituteTeacher = slot.previous.substituteTeacher;
          ov.status = slot.previous.status || 'confirmed';
          await ov.save();
        } else {
          ov.status = 'released';
          await ov.save();
        }
      }

      const existingSession = await M.ClassSession.findOne({ classId: String(cid), date: slot.date, periodNumber: period });
      if (existingSession && (existingSession.status === 'cancelled' || existingSession.status === 'substituted')) {
        await finish(existingSession, { status: 'scheduled', cancelReason: '' }).catch(() => null);
      }

      if (typeof restoreDayInMatrices === 'function') {
        await restoreDayInMatrices({ classId: cid, date: slot.date, period, eventTrackId: event.trackId }).catch(() => null);
      }
    }

    slot.status = 'released';
    await slot.save();
    released++;
  }

  return { released };
}

/**
 * Substitute refusal (R3): keeps the class with the substitute until HOD reassigns,
 * marks slot refused with reason, and notifies HOD.
 */
async function refuseSlot(event, slotId, reason, user) {
  const slot = await M.CampusEventSlot.findOne({ _id: slotId, eventTrackId: event.trackId });
  if (!slot) {
    const err = new Error('Slot not found');
    err.status = 404;
    throw err;
  }
  if (slot.substitute?.trackId !== user.trackId) {
    const err = new Error('Slot not found');
    err.status = 404;
    throw err;
  }
  slot.status = 'refused';
  slot.refusedReason = String(reason || '').trim().slice(0, 500);
  await slot.save();

  const { notifyHodOfDept } = require('./notify');
  await notifyHodOfDept(slot.deptCode, 'sub.declined', event, user.fullName || user.name || '', {
    className: slot.classNames.join(', '),
    dates: slot.date,
    label: slot.refusedReason
  });
  return slot.toObject();
}

module.exports = {
  isTeacherOnEventDuty,
  candidatesForSlot,
  verifyAndSaveSlotChoices,
  applySlotChanges,
  releaseSlots,
  refuseSlot
};
