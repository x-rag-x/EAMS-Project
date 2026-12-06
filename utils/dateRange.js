'use strict';

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Enumerate inclusive YYYY-MM-DD UTC calendar dates between startStr and endStr.
 * Rejects malformed strings, inverted ranges (endStr < startStr), and spans exceeding maxDays (HTTP 400).
 *
 * @param {string} startStr
 * @param {string} endStr
 * @param {{ maxDays?: number, label?: string }} [options]
 * @returns {string[]}
 */
function getDatesInRange(startStr, endStr, options = {}) {
  const maxDays = Number(options.maxDays) > 0 ? Number(options.maxDays) : 60;
  const label = options.label || 'Date';
  const start = String(startStr || '').trim();
  const end = String(endStr || start).trim();

  if (!YMD_RE.test(start) || !YMD_RE.test(end)) {
    const err = new Error('Dates must be in YYYY-MM-DD format');
    err.status = 400;
    throw err;
  }

  const curr = new Date(`${start}T00:00:00.000Z`);
  const endDate = new Date(`${end}T00:00:00.000Z`);
  if (
    isNaN(curr.getTime()) ||
    isNaN(endDate.getTime()) ||
    curr.toISOString().slice(0, 10) !== start ||
    endDate.toISOString().slice(0, 10) !== end
  ) {
    const err = new Error('Invalid calendar date');
    err.status = 400;
    throw err;
  }

  if (endDate < curr) {
    const err = new Error('End date cannot be earlier than start date');
    err.status = 400;
    throw err;
  }

  const diffDays = Math.floor((endDate.getTime() - curr.getTime()) / 86400000) + 1;
  if (diffDays > maxDays) {
    const err = new Error(`${label} date range cannot exceed ${maxDays} days`);
    err.status = 400;
    throw err;
  }

  const dates = [];
  while (curr <= endDate && dates.length < maxDays) {
    dates.push(curr.toISOString().split('T')[0]);
    curr.setUTCDate(curr.getUTCDate() + 1);
  }
  return dates;
}

module.exports = { getDatesInRange };
