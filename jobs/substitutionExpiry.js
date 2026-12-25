const mongoose = require('mongoose');
const M = require('../models');
const { getTodayIST } = require('../middleware/scope');
const { getSettings } = require('../utils/settingsCache');

// Set by server.js. The notice service loads the sign-in code, which loads this job, so it cannot be required here.
let onExpired = async () => {};
function setOnExpired(fn) { onExpired = fn; }

let lastRunAt = null;
let lastExpiredCount = 0;
let skippedForMaintenance = 0;
let lastSkippedAt = null;

/**
 * Expire unanswered substitution requests within 2 hours of the scheduled period
 * 
 * @param {string} [customToday] Optional IST date string (YYYY-MM-DD)
 * @param {string} [customTime] Optional current time 'HH:MM'
 * @returns {Promise<{ expiredCount: number }>}
 */
async function expireSubstitutions(customToday = null, customTime = null) {
  const todayIST = customToday || getTodayIST();
  const settings = await getSettings(['substitution']);
  const expireMin = Number(settings.substitution?.expireBeforePeriodMin) || 120;

  let currentMin = 0;
  if (typeof customTime === 'number') {
    currentMin = customTime;
  } else if (typeof customTime === 'string') {
    const [h, m] = customTime.split(':').map(Number);
    currentMin = h * 60 + m;
  } else {
    const d = new Date();
    const istTime = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(d);
    const [h, m] = istTime.split(':').map(Number);
    currentMin = h * 60 + m;
  }

  // Find requests covering today with pending substitutions
  const activeRequests = await M.TeacherLeaveRequest.find({
    dates: todayIST,
    status: { $in: ['draft', 'pending_hod', 'pending_principal', 'Pending'] },
    'substitutions.status': { $in: ['pending', 'requested'] }
  });

  let expiredCount = 0;

  for (const req of activeRequests) {
    const expired = [];
    for (const sub of req.substitutions) {
      if (sub.date === todayIST && ['pending', 'requested'].includes(sub.status)) {
        // Approximate standard college period start:
        // P1: 08:30 (510 min), P2: 09:20 (560 min), P3: 10:20 (620 min), etc.
        const pNum = Number(sub.periodNumber) || 1;
        const periodStartMinutes = 510 + (pNum - 1) * 55;

        if (periodStartMinutes - currentMin <= expireMin) {
          sub.status = 'expired';
          sub.rejectionReason = 'Request expired (no answer 2 hours before period)';
          sub.isUnresolved = true;
          expired.push(sub);
          expiredCount++;
        }
      }
    }
    if (expired.length) {
      await req.save();
      await onExpired(req, expired);
    }
  }

  return { expiredCount };
}

let subInterval = null;

function startJob(intervalMs = 15 * 60 * 1000) {
  if (subInterval) return;
  if (mongoose.connection && mongoose.connection.readyState === 1) {
    expireSubstitutions().catch(err => {
      console.warn('[Substitution Expiry Initial Run Error]:', err.message);
    });
  }
  subInterval = setInterval(async () => {
    if (mongoose.connection && mongoose.connection.readyState === 1) {
      try {
        const s = await getSettings(['maintenance']);
        if (s?.maintenance?.active) {
          skippedForMaintenance++;
          lastSkippedAt = new Date();
          return;
        }
      } catch (_) {}
      expireSubstitutions().then((res) => {
        lastRunAt = new Date();
        lastExpiredCount = res?.expiredCount || 0;
      }).catch(err => {
        console.warn('[Substitution Expiry Periodic Error]:', err.message);
      });
    }
  }, intervalMs);
  if (subInterval.unref) subInterval.unref();
}

function stopJob() {
  if (subInterval) {
    clearInterval(subInterval);
    subInterval = null;
  }
}

function getStatus() {
  return {
    running: Boolean(subInterval),
    lastRunAt,
    lastExpiredCount,
    skippedForMaintenance,
    lastSkippedAt
  };
}

function resetSkipCounter() {
  skippedForMaintenance = 0;
  lastSkippedAt = null;
}

module.exports = {
  setOnExpired,
  expireSubstitutions,
  startJob,
  stopJob,
  getStatus,
  resetSkipCounter
};
