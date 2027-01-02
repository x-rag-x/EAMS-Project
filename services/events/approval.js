'use strict';

const M = require('../../models');
const { notifyHodOfDept, notifyOwner } = require('./notify');
const { isOwner, hodDeptCodesForUser, isDeciderForEvent, canCancelAfterApproval } = require('./access');
const { isPrincipalUser, isSudoAdmin } = require('../../utils/access');
const { findEventByIdOrTrackId, httpErr } = require('./store');
const { planEvent } = require('./plan');

/**
 * Computes required approvals when submitting an event (R2):
 * - one `host` row per host department
 * - one `people` row per other department with members, cancelled classes, or eligible registration
 * - one `principal` row if collegeWide is true
 * Owner HOD/Acting HOD rows are auto-approved, and a host dept is never listed twice as people.
 */
function buildApprovals(event, plan, ownerHodDepts = [], ownerIsPrincipal = false, owner = {}) {
  const hostSet = new Set((event.hostDepts || []).map(c => String(c).toUpperCase()).filter(Boolean));
  const peopleSet = new Set();
  for (const c of (plan?.depts?.people || [])) {
    const up = String(c).toUpperCase();
    if (up && !hostSet.has(up)) peopleSet.add(up);
  }
  for (const c of (event.form?.deptCodes || [])) {
    const up = String(c).toUpperCase();
    if (up && !hostSet.has(up)) peopleSet.add(up);
  }

  const hodSet = new Set(ownerHodDepts.map(c => String(c).toUpperCase()));
  const now = new Date();
  const autoBy = { trackId: owner.trackId || '', name: owner.name || '' };
  const rows = [];

  for (const deptCode of hostSet) {
    const auto = hodSet.has(deptCode);
    rows.push({
      stage: 'host',
      deptCode,
      status: auto ? 'approved' : 'pending',
      by: auto ? autoBy : { trackId: '', name: '' },
      at: auto ? now : null,
      note: auto ? 'Auto-approved (owner is HOD)' : ''
    });
  }
  for (const deptCode of peopleSet) {
    const auto = hodSet.has(deptCode);
    rows.push({
      stage: 'people',
      deptCode,
      status: auto ? 'approved' : 'pending',
      by: auto ? autoBy : { trackId: '', name: '' },
      at: auto ? now : null,
      note: auto ? 'Auto-approved (owner is HOD)' : ''
    });
  }
  if (event.collegeWide) {
    rows.push({
      stage: 'principal',
      deptCode: '',
      status: ownerIsPrincipal ? 'approved' : 'pending',
      by: ownerIsPrincipal ? autoBy : { trackId: '', name: '' },
      at: ownerIsPrincipal ? now : null,
      note: ownerIsPrincipal ? 'Auto-approved (owner is Principal)' : ''
    });
  }
  return rows;
}

/** Which departments are ready to be applied right now? */
function readyDepts(event) {
  const approvals = event.approvals || [];
  const hostRows = approvals.filter(a => a.stage === 'host');
  const hostDone = hostRows.length > 0 && hostRows.every(a => a.status === 'approved');
  const principalRow = approvals.find(a => a.stage === 'principal');
  const principalDone = !principalRow || principalRow.status === 'approved';
  if (!hostDone || !principalDone) return [];

  const ready = hostRows.map(a => a.deptCode);
  for (const p of approvals.filter(a => a.stage === 'people' && a.status === 'approved')) {
    if (!ready.includes(p.deptCode)) ready.push(p.deptCode);
  }
  return ready;
}

async function submitEvent(id, user) {
  const event = await findEventByIdOrTrackId(id);
  if (!event) throw httpErr(404, 'Event not found');
  if (!isOwner(user, event)) throw httpErr(404, 'Event not found');
  if (!['draft', 'returned'].includes(event.status)) {
    throw httpErr(400, `Cannot submit event with status '${event.status}'`);
  }
  if (!event.name) throw httpErr(400, 'Event name is required');
  if (!(event.blocks || []).length) throw httpErr(400, 'Add at least one block before submitting');
  if (!(event.hostDepts || []).length) throw httpErr(400, 'Select at least one host department');

  const plan = await planEvent(event.toObject());
  const ownerHodDepts = await hodDeptCodesForUser(user);
  const ownerIsPrincipal = isPrincipalUser(user);

  event.approvals = buildApprovals(event.toObject(), plan, ownerHodDepts, ownerIsPrincipal, {
    trackId: user.trackId,
    name: user.fullName || user.name || ''
  });
  event.status = 'pending';
  event.revision += 1;
  event.history.push({
    action: 'submitted',
    by: { trackId: user.trackId, name: user.fullName || user.name || '' },
    at: new Date(),
    rev: event.revision
  });

  // Check if all approvals were auto-approved immediately
  const allApproved = event.approvals.length > 0 && event.approvals.every(a => a.status === 'approved');
  if (allApproved) {
    event.status = 'approved';
  }
  await event.save();

  // Save planned slots idempotently so HODs can review/edit substitutes
  if (plan.allSlots.length) {
    const ops = plan.allSlots.map(s => ({
      updateOne: {
        filter: { eventTrackId: event.trackId, slotKey: s.slotKey },
        update: {
          $setOnInsert: {
            eventTrackId: event.trackId,
            slotKey: s.slotKey,
            blockKey: s.blockKey,
            date: s.date,
            classIds: s.classIds,
            classNames: s.classNames,
            deptCode: s.deptCode,
            start: s.start,
            periods: s.periods,
            starts: s.starts,
            subject: s.subject,
            room: s.room,
            teacher: s.teacher,
            action: s.action,
            substitute: s.substitute,
            status: s.status,
            skipReason: s.skipReason
          }
        },
        upsert: true
      }
    }));
    await M.CampusEventSlot.bulkWrite(ops);
  }

  if (allApproved) {
    const depts = readyDepts(event);
    const apply = require('./apply');
    await apply.applyDepartments(event, depts, user).catch(err => {
      console.warn('[events.submit] auto-apply warn:', err.message);
    });
  } else {
    const pendingDepts = [...new Set(event.approvals.filter(a => a.status === 'pending' && a.deptCode).map(a => a.deptCode))];
    for (const d of pendingDepts) {
      await notifyHodOfDept(d, 'event.requested', event, user.fullName || user.name || '');
    }
  }

  return { event: event.toObject(), plan };
}

async function withdrawEvent(id, user) {
  const event = await findEventByIdOrTrackId(id);
  if (!event) throw httpErr(404, 'Event not found');
  if (!isOwner(user, event)) throw httpErr(404, 'Event not found');
  if (event.status !== 'pending') {
    throw httpErr(400, `Cannot withdraw event with status '${event.status}'`);
  }
  event.status = 'draft';
  event.approvals = [];
  event.revision += 1;
  event.history.push({ action: 'withdrawn', by: { trackId: user.trackId, name: user.fullName || user.name || '' }, at: new Date(), rev: event.revision });
  await event.save();
  return event.toObject();
}

async function cancelEvent(id, user, note = '', scope = null) {
  const event = await findEventByIdOrTrackId(id);
  if (!event) throw httpErr(404, 'Event not found');
  const allowed = await canCancelAfterApproval(user, event, scope);
  if (!allowed) throw httpErr(404, 'Event not found');
  if (event.status === 'cancelled') throw httpErr(400, 'Event is already cancelled');

  const wasApproved = event.status === 'approved';
  event.status = 'cancelled';
  event.revision += 1;
  event.history.push({ action: 'cancelled', by: { trackId: user.trackId, name: user.fullName || user.name || '' }, at: new Date(), note, rev: event.revision });
  await event.save();

  if (wasApproved) {
    const apply = require('./apply');
    await apply.releaseEvent(event, user).catch(err => {
      console.warn('[events.cancel] release warn:', err.message);
    });
  }

  await notifyOwner('event.cancelled', event, 'cancelled', user.fullName || user.name || '', note);
  return event.toObject();
}

async function decideEvent(id, { decision, note = '', revision, slots = [] }, user, scope = null) {
  if (isSudoAdmin(user)) throw httpErr(403, 'Sudo Admin does not have an HOD event decision');
  const event = await findEventByIdOrTrackId(id);
  if (!event) throw httpErr(404, 'Event not found');
  if (!(await isDeciderForEvent(user, event, scope))) throw httpErr(404, 'Event not found');
  if (event.status !== 'pending' && !event.pendingEdit) {
    throw httpErr(400, `Cannot decide event with status '${event.status}'`);
  }
  if (revision !== undefined && Number(revision) !== event.revision) {
    throw httpErr(409, 'This event was updated since you opened it. Reload and try again.');
  }
  if (!['approve', 'return', 'reject'].includes(decision)) {
    throw httpErr(400, 'Invalid decision');
  }

  const hodDepts = scope && Array.isArray(scope.deptCodes)
    ? scope.deptCodes.map(c => String(c).toUpperCase())
    : await hodDeptCodesForUser(user);
  const principal = isPrincipalUser(user) && event.collegeWide;

  const matchingRows = event.approvals.filter(a => {
    if (a.status !== 'pending') return false;
    if (a.stage === 'principal') return principal;
    return hodDepts.includes(String(a.deptCode || '').toUpperCase());
  });
  if (!matchingRows.length) {
    throw httpErr(409, 'No pending approval belongs to your role or department');
  }

  // Re-check any substitute selections passed with the decision (Phase 3.5)
  if (decision === 'approve' && Array.isArray(slots) && slots.length > 0) {
    const { verifyAndSaveSlotChoices } = require('./slots');
    const conflicts = await verifyAndSaveSlotChoices(event, slots, hodDepts, principal);
    if (conflicts.length > 0) {
      const err = httpErr(409, 'Some chosen substitutes are no longer free');
      err.details = { conflicts };
      throw err;
    }
  }

  const now = new Date();
  const by = { trackId: user.trackId, name: user.fullName || user.name || '' };
  const mappedStatus = decision === 'approve' ? 'approved' : decision === 'return' ? 'returned' : 'rejected';

  for (const row of matchingRows) {
    row.status = mappedStatus;
    row.by = by;
    row.at = now;
    row.note = String(note || '').slice(0, 1000);
  }

  // Decide event-level outcome
  if (decision === 'return' && matchingRows.some(r => r.stage === 'host' || r.stage === 'principal')) {
    event.status = 'returned';
  } else if (decision === 'reject') {
    if (matchingRows.some(r => r.stage === 'host' || r.stage === 'principal')) {
      event.status = 'rejected';
    } else {
      // People rejection removes only that department's members and classes (plan Phase 1.6)
      const rejectedDepts = matchingRows.map(r => r.deptCode);
      await M.CampusEventMember.updateMany(
        { eventTrackId: event.trackId, deptCode: { $in: rejectedDepts }, status: 'active' },
        { $set: { status: 'declined' } }
      );
      await M.CampusEventSlot.updateMany(
        { eventTrackId: event.trackId, deptCode: { $in: rejectedDepts }, status: 'planned' },
        { $set: { status: 'skipped', skipReason: 'dept_rejected' } }
      );
    }
  }

  const stillWaiting = event.approvals.some(a => a.status === 'pending');
  const hostRejected = event.approvals.some(a => (a.stage === 'host' || a.stage === 'principal') && a.status === 'rejected');
  if (!stillWaiting && !hostRejected && event.status === 'pending') {
    event.status = 'approved';
  }

  event.revision += 1;
  event.history.push({ action: `decided_${decision}`, by, at: now, note: String(note || '').slice(0, 1000), rev: event.revision });
  await event.save();

  // Apply every department that now has host + principal (if needed) + own approval
  let appliedDepts = [];
  if (decision === 'approve' && event.status !== 'rejected' && event.status !== 'returned') {
    const ready = readyDepts(event);
    const already = new Set(event.apply?.deptCodes || []);
    const todo = ready.filter(d => !already.has(d));
    if (todo.length > 0) {
      const apply = require('./apply');
      await apply.applyDepartments(event, todo, user);
      appliedDepts = todo;
    }
  }

  await notifyOwner('event.decided', event, mappedStatus, by.name, note);
  return { event: event.toObject(), appliedDepts };
}

module.exports = {
  buildApprovals,
  readyDepts,
  submitEvent,
  withdrawEvent,
  cancelEvent,
  decideEvent,
  notifyHodOfDept,
  notifyOwner
};
