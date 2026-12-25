'use strict';

/**
 * Signing in and out again and again (v3.11 plan 3): more than 5 sign-ins in 5 minutes pauses the account's
 * sign-in for 15 minutes. Counted on LoginSession, which the sign-in itself writes, so nothing can slip past.
 */
const M = require('../../models');

const REASON = 'login-pace';
const num = (v, fallback) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fallback);

function limits(security = {}) {
  return {
    max: num(security.quickLoginMax, 5),
    windowMins: num(security.quickLoginWindowMins, 5),
    blockMins: num(security.quickLoginBlockMins, 15)
  };
}

const message = mins => `You signed in and out too many times. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`;

/** Returns null when the sign-in may go on, or the refusal to send. */
async function check({ trackId, username, ip }, security) {
  const { max, windowMins, blockMins } = limits(security);
  const since = new Date(Date.now() - windowMins * 60 * 1000);
  const recent = await M.LoginSession.countDocuments({ trackId, createdAt: { $gte: since } });
  if (recent < max) return null;
  const now = new Date();
  await M.SecurityBlock.create({
    blockType: 'account', identifier: username, username, ip: ip || '', reason: REASON, failedCount: recent,
    blockedAt: now, expiresAt: new Date(now.getTime() + blockMins * 60 * 1000), active: true, createdBy: 'system'
  });
  return { error: message(blockMins), code: 'QUICK_LOGIN_BLOCKED', retryAfter: blockMins * 60 };
}

module.exports = { check, limits, message, REASON };
