'use strict';

const M = require('../../models');
const { getTodayIST } = require('../../middleware/scope');
const { whyFrozen } = require('../terms/termOf');
const { creditEvent, undoEventCredit } = require('../../utils/reconcileAttendance');
const { planEvent } = require('./plan');

/**
 * Shared helper (Phase 2.7): returns active EVENT OD duty rows for the given students & dates.
 */
async function eventDutyOf(studentTrackIds = [], dates = []) {
  const sids = [...new Set((studentTrackIds || []).map(String).filter(Boolean))];
  const ds = [...new Set((dates || []).map(String).filter(Boolean))];
  if (!sids.length || !ds.length) return [];
  return M.AttendanceEntitlement.find({
    sourceType: 'EVENT',
    status: 'active',
    studentTrackId: { $in: sids },
    date: { $in: ds }
  }).lean();
}

/**
 * Writes EVENT AttendanceEntitlements for active students in the approved departments.
 * - Coming blocks: pending: true, locked: false (R4).
 * - Past blocks (already over when approved): pending: false, locked: true, except skipDates (R8),
 *   and reconciles saved registers via creditEvent.
 * - Cancelled-class periods are already stripped by planEvent (R5).
 * - afterHours blocks are already stripped by planEvent (R9).
 */
async function creditDepartments(event, deptCodes = [], actor = null) {
  const deptSet = new Set((deptCodes || []).map(c => String(c).toUpperCase()).filter(Boolean));
  if (!deptSet.size) return { upserted: 0, frozenDates: [], pastCredited: 0 };

  const today = getTodayIST();
  const plan = await planEvent(event, { today });
  const label = String(event.name || 'Event').slice(0, 120);

  const ops = [];
  const pastReconcile = [];
  const frozenDates = [];

  for (const stu of plan.students) {
    if (!deptSet.has(String(stu.deptCode || '').toUpperCase())) continue;
    for (const blk of stu.blocks) {
      if (!blk.periods.length) continue;
      if (blk.skipped) continue;
      if (blk.frozen) {
        frozenDates.push({ studentTrackId: stu.trackId, date: blk.date, blockKey: blk.blockKey });
        continue;
      }

      const isPast = blk.isPast;
      ops.push({
        updateOne: {
          filter: {
            studentTrackId: stu.trackId,
            sourceId: event.trackId,
            sourcePart: blk.blockKey,
            date: blk.date
          },
          update: {
            $set: {
              studentTrackId: stu.trackId,
              classId: String(stu.classId),
              date: blk.date,
              periodNumbers: blk.periods,
              countsAs: 'present',
              reason: 'od',
              locked: isPast,
              pending: !isPast,
              sourceType: 'EVENT',
              sourceId: event.trackId,
              sourcePart: blk.blockKey,
              label,
              status: 'active'
            }
          },
          upsert: true
        }
      });

      if (isPast) {
        pastReconcile.push({
          eventTrackId: event.trackId,
          studentTrackId: stu.trackId,
          classId: String(stu.classId),
          dates: [blk.date],
          periodNumbers: blk.periods,
          actorTrackId: actor?.trackId || 'system',
          actorRole: actor?.role || 'system'
        });
      }
    }
  }

  if (ops.length > 0) {
    await M.AttendanceEntitlement.bulkWrite(ops);
  }

  let pastCredited = 0;
  for (const item of pastReconcile) {
    const res = await creditEvent(item).catch(() => ({ changed: 0 }));
    pastCredited += (res && res.changed) || 0;
  }

  return { upserted: ops.length, frozenDates, pastCredited };
}

/**
 * Cancels future EVENT entitlements and restores saved registers for this event.
 * Past confirmed credits are kept unless explicitDates are given (e.g. check-in marked absent).
 */
async function revokeEventCredit(event, { studentTrackIds = null, dates = null, blockKey = null, actor = null, restorePast = false } = {}) {
  const today = getTodayIST();
  const filter = {
    sourceType: 'EVENT',
    sourceId: event.trackId,
    status: 'active'
  };
  if (Array.isArray(studentTrackIds) && studentTrackIds.length) {
    filter.studentTrackId = { $in: studentTrackIds };
  }
  if (blockKey) {
    filter.sourcePart = blockKey;
  }
  if (Array.isArray(dates) && dates.length) {
    filter.date = { $in: dates };
  } else if (!restorePast) {
    filter.date = { $gte: today };
  }

  const ents = await M.AttendanceEntitlement.find(filter).lean();
  if (!ents.length) return { cancelled: 0, restored: 0 };

  await M.AttendanceEntitlement.updateMany(
    { _id: { $in: ents.map(e => e._id) } },
    { $set: { status: 'cancelled' } }
  );

  let restored = 0;
  for (const ent of ents) {
    if (await whyFrozen(ent.classId, ent.date).catch(() => null)) continue;
    const res = await undoEventCredit({
      eventTrackId: event.trackId,
      studentTrackId: ent.studentTrackId,
      classId: String(ent.classId),
      dates: [ent.date],
      periodNumbers: ent.periodNumbers || [],
      actorTrackId: actor?.trackId || 'system',
      actorRole: actor?.role || 'system'
    }).catch(() => ({ changed: 0 }));
    restored += (res && res.changed) || 0;
  }

  return { cancelled: ents.length, restored };
}

/**
 * Promotes a single student+block+date entitlement to confirmed/locked (check-in = in)
 * and credits any earlier saved register.
 */
async function confirmCheckinCredit({ event, blockKey, date, studentTrackId, classId, periodNumbers = [], actor = null }) {
  await M.AttendanceEntitlement.updateMany(
    {
      sourceType: 'EVENT',
      sourceId: event.trackId,
      sourcePart: blockKey,
      date,
      studentTrackId
    },
    { $set: { pending: false, locked: true, status: 'active' } }
  );

  return creditEvent({
    eventTrackId: event.trackId,
    studentTrackId,
    classId: String(classId),
    dates: [date],
    periodNumbers,
    actorTrackId: actor?.trackId || 'system',
    actorRole: actor?.role || 'system'
  });
}

module.exports = {
  eventDutyOf,
  creditDepartments,
  revokeEventCredit,
  confirmCheckinCredit
};
