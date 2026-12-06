/**
 * services/bulk/window.js
 * Student import window: one active window at a time (decision 9).
 */
const M = require('../../models');

const DAY = 24 * 60 * 60 * 1000;

/** Status a window should have right now, from its dates (a manual close always wins). */
function effectiveStatus(w, now = new Date()) {
  if (!w) return 'none';
  if (w.status === 'closed') return 'closed';
  if (now < new Date(w.opensAt)) return 'scheduled';
  if (now > new Date(w.closesAt)) return 'closed';
  return 'open';
}

/** The window that matters now: open, else the next scheduled, else the most recent. */
async function currentWindow() {
  const now = new Date();
  const recent = await M.ImportWindow.find({}).sort({ opensAt: -1 }).limit(10).lean();
  if (!recent.length) return null;
  const open = recent.find(w => effectiveStatus(w, now) === 'open');
  if (open) return open;
  const upcoming = recent.filter(w => effectiveStatus(w, now) === 'scheduled')
    .sort((a, b) => new Date(a.opensAt) - new Date(b.opensAt))[0];
  return upcoming || recent[0];
}

function windowInfo(w, now = new Date()) {
  if (!w) return { id: null, open: false, status: 'none', opensAt: null, closesAt: null, daysLeft: 0, roles: [], deptIds: [], year: null };
  const status = effectiveStatus(w, now);
  const daysLeft = status === 'open' ? Math.max(0, Math.ceil((new Date(w.closesAt) - now) / DAY)) : 0;
  return {
    id: String(w._id),
    year: w.year,
    open: status === 'open',
    status,
    opensAt: w.opensAt,
    closesAt: w.closesAt,
    daysLeft,
    roles: w.roles || [],
    deptIds: (w.deptIds || []).map(String),
    types: w.types || ['student'],
    createdBy: w.createdBy || '',
    closedBy: w.closedBy || '',
    closedAt: w.closedAt || null,
    remindersSentAt: w.remindersSentAt || null
  };
}

/**
 * Whether the window lets this advisor start a student import for one class.
 * @param {object} info windowInfo()
 * @param {{deptId:string, advisorKind:'primary'|'secondary'}} cls a class from advisorScope
 */
function allowsClass(info, cls) {
  if (!info || !info.open) return false;
  const role = cls.advisorKind === 'primary' ? 'classAdvisor' : 'secondaryClassAdvisor';
  if (info.roles.length && !info.roles.includes(role)) return false;
  if (info.deptIds.length && !info.deptIds.includes(String(cls.deptId))) return false;
  return true;
}

const CLOSED_MESSAGE = 'Student import is closed. It opens once a year, set by the Sudo Admin.';

module.exports = { effectiveStatus, currentWindow, windowInfo, allowsClass, CLOSED_MESSAGE };
