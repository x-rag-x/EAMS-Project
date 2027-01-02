'use strict';

const crypto = require('crypto');
const M = require('../../models');
const { generateQRToken, verifyQRToken } = require('../../utils/qrToken');
const { periodsForCoverage } = require('../odEntitlements');
const { forenoonPeriods } = require('../../utils/staffLeave');
const { canCheckinBlock, getEventsSettings, isDeciderForEvent } = require('./access');
const { classRuleCancels, parseYearNum } = require('./plan');
const { confirmCheckinCredit, revokeEventCredit } = require('./credit');
const { getTodayIST } = require('../../middleware/scope');
const { findEventByIdOrTrackId, httpErr } = require('./store');

const CODE_TTL_MS = 10 * 60 * 1000;
const CODE_MAX_TRIES = 500;

async function ensureSecret(event) {
  const full = await M.CampusEvent.findById(event._id).select('+checkinSecret +checkinCode.value');
  if (!full.checkinSecret) {
    full.checkinSecret = crypto.randomBytes(24).toString('hex');
    await full.save();
  }
  return full;
}

async function isBlockCancelledForStudent(event, block, studentClassId) {
  if (!block || !block.classRule || block.classRule.mode !== 'cancel') return false;
  if (block.classRule.all) return true;
  if (!studentClassId) return false;
  const cls = await M.Class.findById(studentClassId).select('_id deptCode deptId year').lean();
  if (!cls) return false;
  let deptCode = cls.deptCode || '';
  if (!deptCode && cls.deptId) {
    const d = await M.Department.findById(cls.deptId).select('code shortCode').lean();
    deptCode = d?.code || d?.shortCode || '';
  }
  const fn = await forenoonPeriods();
  const bp = periodsForCoverage(block.coverage, block.periods, fn);
  const testPeriods = bp.length ? bp : [1, 2, 3, 4, 5, 6, 7];
  return testPeriods.every(p => classRuleCancels(block.classRule, { ...cls, deptCode, year: parseYearNum(cls.year) }, p, bp));
}

/** Ensures check-in is allowed for this block & date (R5: not offered on a cancelled full event day). */
function getBlockOrThrow(event, blockKey) {
  const block = (event.blocks || []).find(b => b.key === blockKey);
  if (!block) throw httpErr(404, 'Block not found');
  if (block.classRule?.mode === 'cancel' && block.classRule?.all) {
    throw httpErr(400, 'Check-in is not offered on a full event day with classes cancelled for everyone');
  }
  return block;
}

async function getCheckinRoster(id, blockKey, date, user) {
  const event = await findEventByIdOrTrackId(id);
  if (!event) throw httpErr(404, 'Event not found');
  if (!canCheckinBlock(user, event, blockKey)) throw httpErr(404, 'Event not found');
  const block = getBlockOrThrow(event, blockKey);

  const groupKeys = (event.grid || []).filter(g => g.blockKey === blockKey).map(g => g.groupKey);
  const members = await M.CampusEventMember.find({
    eventTrackId: event.trackId,
    groupKey: { $in: groupKeys },
    kind: 'student',
    status: 'active'
  }).select('trackId name regNo className classId').lean();

  const seen = new Set();
  const uniqueStudents = members.filter(m => {
    if (seen.has(m.trackId)) return false;
    seen.add(m.trackId);
    return true;
  });

  const targetDate = date || (block.dates || [])[0] || getTodayIST();
  const existing = await M.CampusEventCheckin.find({
    eventTrackId: event.trackId,
    blockKey,
    date: targetDate
  }).lean();
  const stateByStudent = new Map(existing.map(c => [c.studentTrackId, c.state]));

  // Helpers only see name, regNo, class, and check-in state (Phase 4.6)
  return {
    eventTrackId: event.trackId,
    blockKey,
    blockName: block.name,
    date: targetDate,
    students: uniqueStudents.map(s => ({
      studentTrackId: s.trackId,
      name: s.name,
      regNo: s.regNo,
      className: s.className,
      state: stateByStudent.get(s.trackId) || 'pending'
    }))
  };
}

async function markCheckin(id, { blockKey, date, studentTrackId, state, via = 'list', clientId = '' }, user) {
  const event = await findEventByIdOrTrackId(id);
  if (!event) throw httpErr(404, 'Event not found');
  const isHodDecider = await isDeciderForEvent(user, event);
  if (!canCheckinBlock(user, event, blockKey) && !isHodDecider && via !== 'qr' && via !== 'code') {
    throw httpErr(404, 'Event not found');
  }
  const block = getBlockOrThrow(event, blockKey);

  // Enforce checkinFixDays window for non-HOD corrections
  const settings = await getEventsSettings();
  const today = getTodayIST();
  const daysSince = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86400000);
  if (daysSince > settings.checkinFixDays && !isHodDecider) {
    throw httpErr(403, `Check-in window closed (${settings.checkinFixDays} day limit). Ask the HOD to update it.`);
  }

  // Idempotent by clientId if provided
  if (clientId) {
    const dup = await M.CampusEventCheckin.findOne({ eventTrackId: event.trackId, blockKey, date, studentTrackId, clientId }).lean();
    if (dup) return { checkin: dup, duplicate: true };
  }

  const groupKeys = (event.grid || []).filter(g => g.blockKey === blockKey).map(g => g.groupKey);
  const member = await M.CampusEventMember.findOne({
    eventTrackId: event.trackId,
    groupKey: { $in: groupKeys },
    kind: 'student',
    trackId: studentTrackId,
    status: 'active'
  }).lean();
  if (!member) throw httpErr(404, 'Student is not assigned to this block');

  if (await isBlockCancelledForStudent(event, block, member.classId)) {
    throw httpErr(400, 'Classes are cancelled for this student on this block; no check-in needed');
  }

  const rec = await M.CampusEventCheckin.findOneAndUpdate(
    { eventTrackId: event.trackId, blockKey, date, studentTrackId },
    {
      $set: {
        state,
        via,
        by: { trackId: user.trackId || '', name: user.fullName || user.name || '' },
        at: new Date(),
        clientId: String(clientId || '').slice(0, 128)
      }
    },
    { upsert: true, returnDocument: 'after' }
  ).lean();

  const fn = await forenoonPeriods();
  const periodNumbers = periodsForCoverage(block.coverage, block.periods, fn);

  if (state === 'in') {
    await confirmCheckinCredit({
      event,
      blockKey,
      date,
      studentTrackId,
      classId: member.classId,
      periodNumbers,
      actor: user
    });
  } else {
    // Changed to absent -> cancel entitlement & restore teacher's mark (T8)
    await revokeEventCredit(event, {
      studentTrackIds: [studentTrackId],
      dates: [date],
      blockKey,
      actor: user,
      restorePast: true
    });
  }

  return { checkin: rec, duplicate: false };
}

async function generateCheckinQr(id, { blockKey, date }, user) {
  const event = await findEventByIdOrTrackId(id);
  if (!event) throw httpErr(404, 'Event not found');
  if (!canCheckinBlock(user, event, blockKey)) throw httpErr(404, 'Event not found');
  getBlockOrThrow(event, blockKey);

  const full = await ensureSecret(event);
  const targetDate = date || getTodayIST();
  const token = generateQRToken(`${event.trackId}:${blockKey}:${targetDate}`, full.checkinSecret);
  const code = String(crypto.randomInt(100000, 999999));
  full.checkinCode = {
    value: code,
    expiresAt: new Date(Date.now() + CODE_TTL_MS),
    blockKey,
    date: targetDate,
    tries: 0
  };
  await full.save();

  return {
    eventTrackId: event.trackId,
    blockKey,
    date: targetDate,
    qrToken: token,
    code,
    expiresAt: full.checkinCode.expiresAt
  };
}

async function scanCheckin({ eventTrackId, blockKey, date, qrToken, code }, studentUser) {
  const event = await findEventByIdOrTrackId(eventTrackId);
  if (!event || event.status !== 'approved') throw httpErr(404, 'Event not found');
  const full = await M.CampusEvent.findById(event._id).select('+checkinSecret +checkinCode.value');
  if (!full) throw httpErr(404, 'Event not found');

  let via = null;
  if (qrToken && full.checkinSecret) {
    const check = verifyQRToken(qrToken, full.checkinSecret);
    if (check && check.valid && check.rollCallId === `${event.trackId}:${blockKey}:${date}`) via = 'qr';
  }
  if (!via && code && full.checkinCode?.value) {
    if (full.checkinCode.expiresAt && full.checkinCode.expiresAt < new Date()) {
      throw httpErr(400, 'Check-in code has expired');
    }
    if ((full.checkinCode.tries || 0) >= CODE_MAX_TRIES) {
      throw httpErr(429, 'Too many code attempts. Ask for a new code.');
    }
    if (full.checkinCode.blockKey === blockKey && full.checkinCode.date === date && full.checkinCode.value === String(code).trim()) {
      via = 'code';
    } else {
      full.checkinCode.tries = (full.checkinCode.tries || 0) + 1;
      await full.save();
    }
  }
  if (!via) throw httpErr(400, 'Invalid or expired check-in QR/code');

  return markCheckin(event.trackId, {
    blockKey,
    date,
    studentTrackId: studentUser.trackId,
    state: 'in',
    via
  }, studentUser);
}

module.exports = {
  getCheckinRoster,
  markCheckin,
  generateCheckinQr,
  scanCheckin
};
