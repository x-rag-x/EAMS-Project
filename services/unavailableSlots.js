'use strict';

/**
 * Unavailable scheduling slots (Rule Book STF-18). A teacher asks for exact slots of a timing set, the HOD
 * decides, and AutoGen leaves the approved ones free. The HOD's own slots are approved at once.
 */
const M = require('../models');
const TTTime = require('../public/js/shared/ttTime.shared');
const timingSets = require('./timingSets.service');
const { sendNotice, settle } = require('./notify/legacy');
const audience = require('./notify/audience');

const KIND = 'unavailableSlots';
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const keyOf = s => `${s.day}|${s.setCode || ''}|${Number(s.period)}`;
const statusOf = s => s.status || (s.hodApproved ? 'approved' : 'pending');
const isPending = s => statusOf(s) === 'pending';

/** The timing sets in use, with the real clock time of every period, for the slot picker. */
async function pickerSets() {
  const sets = await timingSets.getTimingSets();
  return sets.map(set => ({
    code: set.code,
    name: set.name || set.code,
    periods: (set.periods || []).filter(p => !p.isBreak).map(p => {
      const period = Number(p.periodNumber || p.number);
      const at = TTTime.getSlotInterval({ day: 'Monday', period }, set.code);
      return { period, start: at.startTime, end: at.endTime, startMin: at.startMin, endMin: at.endMin };
    })
  }));
}

/** Keeps the decision on slots that did not change; new slots, and declined ones sent again, wait for approval. */
async function mergeRequest(current, wanted) {
  const known = new Map((current || []).map(s => [keyOf(s), s]));
  const codes = new Set((await timingSets.getTimingSets()).map(s => s.code));
  const seen = new Set();
  const slots = [];
  const added = [];
  for (const w of wanted) {
    const setCode = codes.has(w.setCode) ? w.setCode : '';
    const slot = { day: w.day, period: Number(w.period), setCode };
    const key = keyOf(slot);
    if (seen.has(key)) continue;
    seen.add(key);
    if (known.has(key) && statusOf(known.get(key)) !== 'declined') { slots.push(known.get(key)); continue; }
    const at = setCode ? TTTime.getSlotInterval({ day: w.day, period: slot.period }, setCode) : null;
    const fresh = {
      ...slot,
      startMin: at ? at.startMin : null,
      endMin: at ? at.endMin : null,
      reason: String(w.reason || '').trim().slice(0, 200),
      status: 'pending', hodApproved: false, approvedBy: '', note: '', requestedAt: new Date(), decidedAt: null
    };
    slots.push(fresh);
    added.push(fresh);
  }
  return { slots, added, removed: [...known.values()].filter(s => !seen.has(keyOf(s))) };
}

function describe(slots) {
  return slots.slice(0, 4).map(s => `${s.day} P${s.period}`).join(', ') + (slots.length > 4 ? ` and ${slots.length - 4} more` : '');
}

/** True when the teacher heads the department: nobody else decides on their slots. */
async function isHodOfOwnDept(teacher) {
  if (!teacher.deptId) return false;
  return Boolean(await M.Department.exists({ _id: teacher.deptId, hodId: teacher._id }));
}

async function save(teacher, wanted) {
  const { slots, added, removed } = await mergeRequest(teacher.unavailableSlots, wanted);
  const own = slots.some(isPending) && await isHodOfOwnDept(teacher);
  if (own) slots.filter(isPending).forEach(s => Object.assign(s, { status: 'approved', hodApproved: true, approvedBy: teacher.fullName || 'HOD', decidedAt: new Date() }));
  await M.Teacher.updateOne({ _id: teacher._id }, { $set: { unavailableSlots: slots } });
  const waiting = slots.filter(isPending);
  if (added.length || own || (removed.some(isPending) && !waiting.length)) await settle({ kind: KIND, id: teacher._id, archive: !waiting.length });
  if (waiting.length && added.length) {
    await sendNotice('tt.slot_requested', {
      from: teacher.fullName, fromRole: 'teacher',
      message: `${describe(waiting)}.${added[0].reason ? ` Reason: ${added[0].reason}` : ''}`
    }, { to: [audience.hodOf(teacher.deptId)], subject: { kind: KIND, id: teacher._id } });
  }
  return { slots, added, removed, own };
}

/** Teachers whose requests this Controller user decides: a HOD sees their department but not themselves, the Principal sees none. */
async function approverFilter({ isPrincipal, deptId, userTrackId }) {
  if (isPrincipal) return { _id: { $in: [] } };
  const waiting = {
    unavailableSlots: { $elemMatch: { hodApproved: { $ne: true }, status: { $nin: ['approved', 'declined'] } } },
    trackId: { $ne: userTrackId || '' }
  };
  const heads = await M.Department.find({ hodId: { $ne: null } }).select('hodId').lean();
  const headIds = heads.map(d => d.hodId);
  return { ...waiting, deptId, _id: { $nin: headIds } };
}

function inboxItem(teacher) {
  const waiting = teacher.unavailableSlots.filter(isPending);
  return {
    id: teacher.trackId,
    type: 'unavailable_slots',
    title: `Unavailable slots: ${teacher.fullName}`,
    subtitle: describe(waiting),
    badge: 'Unavailable slots',
    badgeClass: 'warning',
    createdAt: waiting.map(s => s.requestedAt).filter(Boolean).sort((a, b) => a - b)[0] || teacher.updatedAt,
    requester: teacher.fullName,
    department: teacher.deptCode || teacher.department || '',
    isUrgent: false, isOverdue: false, isEscalated: false,
    context: {
      slots: waiting.map(s => ({
        id: String(s._id), day: s.day, period: s.period, setCode: s.setCode || '', reason: s.reason || '',
        time: Number.isFinite(s.startMin) ? `${TTTime.fromMinutes(s.startMin)} to ${TTTime.fromMinutes(s.endMin)}` : ''
      }))
    },
    actions: ['approve', 'reject']
  };
}

/** Decides the waiting slots (all of them, or only `slotIds`) and tells the teacher. */
async function decide(teacher, { approve, slotIds, note, by }) {
  const only = Array.isArray(slotIds) && slotIds.length ? new Set(slotIds.map(String)) : null;
  const decided = [];
  const slots = teacher.unavailableSlots.map(s => {
    if (!isPending(s) || (only && !only.has(String(s._id)))) return s;
    const next = { ...s, status: approve ? 'approved' : 'declined', hodApproved: approve, approvedBy: by || '', note: note || '', decidedAt: new Date() };
    decided.push(next);
    return next;
  });
  if (!decided.length) return { slots, decided };
  await M.Teacher.updateOne({ _id: teacher._id }, { $set: { unavailableSlots: slots } });
  if (!slots.some(isPending)) await settle({ kind: KIND, id: teacher._id });
  await sendNotice('tt.slot_decided', {
    from: by || 'HOD', fromRole: 'hod', toTeacherId: teacher._id,
    message: `${describe(decided)}.${note ? ` Note: ${note}` : ''}`,
    priority: approve ? 'Normal' : 'High'
  }, { reason: 'own_request', params: { status: approve ? 'approved' : 'declined' } });
  return { slots, decided };
}

module.exports = { DAYS, KIND, isHodOfOwnDept, pickerSets, mergeRequest, save, decide, approverFilter, inboxItem, describe, statusOf };
