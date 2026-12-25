'use strict';

/**
 * The signed-in person's own password again, before a dangerous action.
 * `once`  : a restore or its undo. One confirmation is good for one action, within 5 minutes.
 * `roles` : role and page-right changes. One confirmation is good for 10 minutes in the same sign-in.
 * `action`: a form that already asks for the password itself (Clean up).
 * Five wrong passwords stop further tries for 15 minutes. Only the result is kept, never the password.
 */
const M = require('../models');
const { passwordMatches } = require('./archive/stepUp');
const { logAction } = require('../utils/logAction');

const MINUTE = 60 * 1000;
const PURPOSE = { once: 'pw-once', roles: 'pw-roles', action: 'pw-action' };
const LASTS = { once: 5 * MINUTE, roles: 10 * MINUTE };
const MAX_WRONG = 5;
const WRONG_WINDOW = 15 * MINUTE;

const personId = user => String(user.trackId || user._id);

/** Checks the password. Answers { id } or { status, code, error }. */
async function check(user, password, use, ip = '') {
  const userId = personId(user);
  const sessionId = String(user.sessionId || '');
  // The try is written down before it is judged, so many tries sent at once are all counted
  const row = await M.StepUpCode.create({ userId, sessionId, purpose: PURPOSE[use], expiresAt: new Date(Date.now() + 60 * MINUTE), createdAt: new Date() });
  const tries = await M.StepUpCode.countDocuments({
    userId, purpose: { $in: Object.values(PURPOSE) }, verifiedAt: null, createdAt: { $gte: new Date(Date.now() - WRONG_WINDOW) }
  });
  if (tries > MAX_WRONG) {
    await M.StepUpCode.deleteOne({ _id: row._id });
    return { status: 429, code: 'TOO_MANY', error: 'Too many wrong passwords. Try again in 15 minutes.' };
  }
  if (!await passwordMatches({ trackId: user.trackId, id: user.roleDocId || user._id }, password)) {
    await logAction(user.trackId || user._id, user.name || '', user.role, 'Password Check Failed', `Wrong password before a protected action (${use})`,
      'security', 'warn', ip, user.sessionId, { module: 'auth', subType: 'action' });
    return { status: 403, code: 'WRONG_PASSWORD', error: 'That password is not right.' };
  }
  await M.StepUpCode.updateOne({ _id: row._id }, { $set: { verifiedAt: new Date(), usedAt: use === 'action' ? new Date() : null } });
  return { id: String(row._id) };
}

/** Uses a confirmation. False when there is none, it is too old, or it belongs to someone else or another sign-in. */
async function allowed(user, use, id) {
  const mine = {
    userId: personId(user), sessionId: String(user.sessionId || ''), purpose: PURPOSE[use],
    verifiedAt: { $gte: new Date(Date.now() - LASTS[use]) }
  };
  if (use === 'roles') return Boolean(await M.StepUpCode.exists(mine));
  if (!/^[a-f0-9]{24}$/.test(String(id || ''))) return false;
  const res = await M.StepUpCode.updateOne({ _id: id, usedAt: null, ...mine }, { $set: { usedAt: new Date() } });
  return res.modifiedCount === 1;
}

module.exports = { check, allowed };
