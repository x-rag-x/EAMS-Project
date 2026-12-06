'use strict';

/**
 * Due times for grievances, counted in working hours of the institution's timezone
 * (settings `grievances`). Holidays are not skipped. Pure functions.
 */
const { DEFAULT_SETTINGS_MAP } = require('../../config/defaultSettings');

const DEFAULTS = DEFAULT_SETTINGS_MAP.grievances.value;
const HOUR = 3600000;
const DAY = 86400000;

function offsetMs(date, tz) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(date);
  const get = type => Number(parts.find(p => p.type === type).value);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - Math.floor(date.getTime() / 1000) * 1000;
}

// "Local" milliseconds: the wall-clock time read as if it were UTC.
const toLocal = (date, tz) => date.getTime() + offsetMs(date, tz);
const fromLocal = (ms, tz) => new Date(ms - offsetMs(new Date(ms), tz));

function minutesOfDay(value, fallback) {
  const m = /^(\d{2}):(\d{2})$/.exec(value || '') || /^(\d{2}):(\d{2})$/.exec(fallback);
  return (Number(m[1]) * 60 + Number(m[2])) * 60000;
}

function calendar(cfg) {
  let start = minutesOfDay(cfg && cfg.dayStart, DEFAULTS.dayStart);
  let end = minutesOfDay(cfg && cfg.dayEnd, DEFAULTS.dayEnd);
  if (end <= start) {
    start = minutesOfDay(DEFAULTS.dayStart, DEFAULTS.dayStart);
    end = minutesOfDay(DEFAULTS.dayEnd, DEFAULTS.dayEnd);
  }
  const days = cfg && Array.isArray(cfg.workingDays) && cfg.workingDays.length ? cfg.workingDays : DEFAULTS.workingDays;
  return { start, end, days };
}

/** The working window of the local day starting at `dayMs`, or null on a day off. */
function windowOf(dayMs, cal) {
  if (!cal.days.includes(new Date(dayMs).getUTCDay())) return null;
  return { from: dayMs + cal.start, to: dayMs + cal.end };
}

function addWorkingMs(date, ms, cfg, tz) {
  const cal = calendar(cfg);
  let cursor = toLocal(new Date(date), tz);
  let left = Math.max(0, ms);
  for (let day = Math.floor(cursor / DAY) * DAY, i = 0; i < 3660; day += DAY, i++) {
    const w = windowOf(day, cal);
    if (!w || cursor >= w.to) continue;
    cursor = Math.max(cursor, w.from);
    if (left <= w.to - cursor) return fromLocal(cursor + left, tz);
    left -= w.to - cursor;
    cursor = w.to;
  }
  return fromLocal(cursor, tz);
}

function workingMsBetween(a, b, cfg, tz) {
  const cal = calendar(cfg);
  const from = toLocal(new Date(a), tz);
  const to = toLocal(new Date(b), tz);
  let total = 0;
  for (let day = Math.floor(from / DAY) * DAY, i = 0; day < to && i < 3660; day += DAY, i++) {
    const w = windowOf(day, cal);
    if (w) total += Math.max(0, Math.min(to, w.to) - Math.max(from, w.from));
  }
  return total;
}

function targets(priority, cfg) {
  const sla = (cfg && cfg.sla) || DEFAULTS.sla;
  return sla[priority] || DEFAULTS.sla[priority] || DEFAULTS.sla.Normal;
}

function computeDue(priority, filedAt, cfg, tz) {
  const target = targets(priority, cfg);
  return {
    replyBy: addWorkingMs(filedAt, target.replyHours * HOUR, cfg, tz),
    resolveBy: addWorkingMs(filedAt, target.resolveHours * HOUR, cfg, tz),
    pausedAt: null,
    pausedTotalMs: 0
  };
}

const plainDue = due => ({
  replyBy: due.replyBy || null, resolveBy: due.resolveBy || null,
  pausedAt: due.pausedAt || null, pausedTotalMs: due.pausedTotalMs || 0,
  pausedWorkingMs: due.pausedWorkingMs || 0
});

function pauseDue(due, now) {
  const d = plainDue(due || {});
  if (!d.pausedAt) d.pausedAt = now;
  return d;
}

function resumeDue(due, now, cfg, tz) {
  const d = plainDue(due || {});
  if (!d.pausedAt) return d;
  const paused = workingMsBetween(d.pausedAt, now, cfg, tz);
  if (d.replyBy) d.replyBy = addWorkingMs(d.replyBy, paused, cfg, tz);
  if (d.resolveBy) d.resolveBy = addWorkingMs(d.resolveBy, paused, cfg, tz);
  d.pausedTotalMs += now.getTime() - new Date(d.pausedAt).getTime();
  d.pausedWorkingMs += paused;
  d.pausedAt = null;
  return d;
}

module.exports = { computeDue, pauseDue, resumeDue, addWorkingMs, workingMsBetween, targets, DEFAULTS };
