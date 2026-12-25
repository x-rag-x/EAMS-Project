const M = require('../models');
const { sendNotice } = require('../services/notify/legacy');
const { getTodayIST } = require('../middleware/scope');
const jobTimer = require('../utils/jobTimer');

/**
 * Sync Acting Roles (activate on start date, end when period expires)
 * Typically runs at midnight IST.
 * 
 * @param {string} [customToday] Optional IST date string (YYYY-MM-DD)
 * @returns {Promise<{ activated: number, ended: number }>}
 */
async function syncActingRoles(customToday = null) {
  const todayIST = customToday || getTodayIST();
  let activated = 0;
  let ended = 0;

  // 1. Activate pending roles that reach their start date
  const pendingRoles = await M.ActingRole.find({
    status: 'pending',
    from: { $lte: todayIST },
    to: { $gte: todayIST }
  });

  for (const role of pendingRoles) {
    role.status = 'active';
    await role.save();
    activated++;

    // Notify holder of active role
    await sendNotice('acc.acting_role', {
      type: 'acting-role-active',
      from: 'Muster System',
      fromRole: 'system',
      toTeacherTrackId: role.holderTrackId,
      message: `Your Acting ${role.role.toUpperCase()} assignment for ${role.key} is now ACTIVE (${role.from} to ${role.to}).`,
      priority: 'Normal',
      time: new Date()
    }, { reason: 'own_access' }).catch(err => console.warn('[notify] failed', 'acting-role-active', err.name));
  }

  // 2. End active roles whose end date has passed
  const expiredRoles = await M.ActingRole.find({
    status: 'active',
    to: { $lt: todayIST }
  });

  for (const role of expiredRoles) {
    role.status = 'ended';
    await role.save();
    ended++;
  }

  return { activated, ended };
}

const timer = jobTimer(phase => {
  syncActingRoles().catch(err => console.warn(`[Acting Roles Sync ${phase} Error]:`, err.message));
}, 60 * 60 * 1000, { needsDb: true, runAtStart: true });

module.exports = {
  syncActingRoles,
  ...timer
};
