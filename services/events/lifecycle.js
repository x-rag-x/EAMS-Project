'use strict';

const M = require('../../models');
const { getTodayIST } = require('../../middleware/scope');
const { findEventByIdOrTrackId, httpErr } = require('./store');
const { isOwner, isDeciderForEvent } = require('./access');

/**
 * Completes approved events whose lastDate has passed (Phase 6.1)
 * and creates/links one AcademicEvent (Phase 6.2).
 */
async function completePastEvents() {
  const today = getTodayIST();
  const due = await M.CampusEvent.find({
    status: 'approved',
    lastDate: { $ne: '', $lt: today }
  });
  let completed = 0;
  for (const event of due) {
    event.status = 'completed';
    if (!event.academicEventId && M.AcademicEvent) {
      try {
        const ae = await M.AcademicEvent.create({
          name: event.name,
          organizer: event.owner?.name || 'Campus Event',
          type: 'Technical',
          level: event.collegeWide ? 'Intra-Collegiate' : 'Department',
          startDate: event.firstDate,
          endDate: event.lastDate,
          venue: event.venue || ''
        });
        event.academicEventId = ae._id;
      } catch (_) {}
    }
    await event.save();
    completed++;
  }
  return { completed };
}

async function recordOutcome(id, payload, user) {
  const event = await findEventByIdOrTrackId(id);
  if (!event) throw httpErr(404, 'Event not found');
  if (!isOwner(user, event) && !(await isDeciderForEvent(user, event))) throw httpErr(404, 'Event not found');

  const outcome = {
    groupKey: String(payload.groupKey || '').slice(0, 32),
    studentTrackId: String(payload.studentTrackId || '').slice(0, 64),
    outcome: String(payload.outcome || 'Participated').slice(0, 64),
    fileId: String(payload.fileId || '').slice(0, 128),
    fileName: String(payload.fileName || '').slice(0, 200),
    uploadedBy: { trackId: user.trackId, name: user.fullName || user.name || '' },
    uploadedAt: new Date()
  };
  event.outcomes.push(outcome);
  await event.save();
  return event.toObject();
}

async function getEventReport(id, user) {
  const event = await findEventByIdOrTrackId(id);
  if (!event) throw httpErr(404, 'Event not found');
  if (!isOwner(user, event) && !(await isDeciderForEvent(user, event))) throw httpErr(404, 'Event not found');

  const [regs, checkins, ents, slots] = await Promise.all([
    M.CampusEventRegistration.find({ eventTrackId: event.trackId }).lean(),
    M.CampusEventCheckin.find({ eventTrackId: event.trackId }).lean(),
    M.AttendanceEntitlement.find({ sourceType: 'EVENT', sourceId: event.trackId, status: 'active' }).lean(),
    M.CampusEventSlot.find({ eventTrackId: event.trackId }).lean()
  ]);

  const byBlock = (event.blocks || []).map(b => {
    const bCheck = checkins.filter(c => c.blockKey === b.key);
    return {
      blockKey: b.key,
      name: b.name,
      checkedIn: bCheck.filter(c => c.state === 'in').length,
      markedAbsent: bCheck.filter(c => c.state === 'absent').length
    };
  });

  const odPeriodsGiven = ents.reduce((acc, e) => acc + ((e.periodNumbers && e.periodNumbers.length) || 0), 0);

  return {
    eventTrackId: event.trackId,
    name: event.name,
    status: event.status,
    registered: {
      confirmed: regs.filter(r => r.status === 'confirmed').length,
      waiting: regs.filter(r => r.status === 'waiting').length,
      cancelled: regs.filter(r => r.status === 'cancelled').length
    },
    byBlock,
    odPeriodsGiven,
    classesCancelled: slots.filter(s => s.action === 'cancel' && s.status === 'applied').length,
    substitutesUsed: slots.filter(s => s.action === 'substitute' && s.status === 'applied').length,
    openSlots: slots.filter(s => s.action === 'open' && s.status === 'planned').length,
    refusedSlots: slots.filter(s => s.status === 'refused').length
  };
}

module.exports = {
  completePastEvents,
  recordOutcome,
  getEventReport
};
