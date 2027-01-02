'use strict';

const M = require('../../models');
const { creditDepartments, revokeEventCredit } = require('./credit');
const { applySlotChanges, releaseSlots } = require('./slots');

/**
 * Applies OD entitlements, cancelled classes, and substitutes for the given approved departments.
 * Idempotent: safe to re-run from eventTick or a Retry button.
 */
async function applyDepartments(eventDocOrId, deptCodes = [], actor = null) {
  const event = typeof eventDocOrId === 'string'
    ? await M.CampusEvent.findOne({ trackId: eventDocOrId })
    : eventDocOrId;
  if (!event) return { ok: false, error: 'Event not found' };

  const targetDepts = [...new Set((deptCodes || []).map(c => String(c).toUpperCase()).filter(Boolean))];
  if (!targetDepts.length) return { ok: true, deptCodes: [] };

  event.apply = {
    state: 'applying',
    deptCodes: [...new Set([...(event.apply?.deptCodes || []), ...targetDepts])],
    error: '',
    startedAt: new Date()
  };
  await event.save();

  try {
    const creditRes = await creditDepartments(event.toObject ? event.toObject() : event, targetDepts, actor);
    const slotRes = await applySlotChanges(event.toObject ? event.toObject() : event, targetDepts, actor);

    event.apply.state = 'applied';
    event.apply.error = '';
    await event.save();

    return { ok: true, deptCodes: targetDepts, credit: creditRes, slots: slotRes };
  } catch (err) {
    event.apply.state = 'failed';
    event.apply.error = String(err.message || 'Apply failed').slice(0, 1000);
    await event.save();
    throw err;
  }
}

/**
 * Releases all upcoming changes owned by this event: restores previous overrides,
 * releases cancelled/substitute slots, and cancels future event entitlements.
 */
async function releaseEvent(eventDocOrId, actor = null) {
  const event = typeof eventDocOrId === 'string'
    ? await M.CampusEvent.findOne({ trackId: eventDocOrId })
    : eventDocOrId;
  if (!event) return { ok: false, error: 'Event not found' };

  event.apply = {
    state: 'releasing',
    deptCodes: event.apply?.deptCodes || [],
    error: '',
    startedAt: new Date()
  };
  await event.save();

  try {
    const slotRes = await releaseSlots(event.toObject ? event.toObject() : event, actor);
    const creditRes = await revokeEventCredit(event.toObject ? event.toObject() : event, { actor, restorePast: false });

    event.apply.state = 'idle';
    event.apply.error = '';
    await event.save();

    return { ok: true, slots: slotRes, credit: creditRes };
  } catch (err) {
    event.apply.state = 'failed';
    event.apply.error = String(err.message || 'Release failed').slice(0, 1000);
    await event.save();
    throw err;
  }
}

module.exports = {
  applyDepartments,
  releaseEvent
};
