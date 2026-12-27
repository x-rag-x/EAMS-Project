'use strict';

const M = require('../models');

/**
 * Shared teacher identity matching helper.
 * Stored timetable slots, overrides, and leave records may populate only
 * `teacherId` (leaving `teacherTrackId` empty) or only `teacherTrackId`.
 * Always collect and compare BOTH `_id` and `trackId`.
 */
function addTeacherKeys(target, entity, fields = {}) {
  if (!entity || typeof entity !== 'object') return target;
  const trackFields = fields.track || ['trackId', 'teacherTrackId', 'substituteTeacherTrackId'];
  const idFields = fields.id || ['_id', 'teacherId', 'substituteTeacherId'];
  for (const f of trackFields) {
    const v = entity[f];
    if (v !== undefined && v !== null) {
      const s = String(v).trim();
      if (s) target.add(s);
    }
  }
  for (const f of idFields) {
    const v = entity[f];
    if (v !== undefined && v !== null) {
      const s = String(v).trim();
      if (s && s !== '[object Object]') target.add(s);
    }
  }
  return target;
}

function teacherMatchesSet(set, teacher) {
  if (!set || !teacher) return false;
  const tr = teacher.trackId ? String(teacher.trackId).trim() : '';
  const id = teacher._id ? String(teacher._id).trim() : '';
  return Boolean((tr && set.has(tr)) || (id && set.has(id)));
}

function getTeacherWorkload(map, teacher) {
  if (!map || !teacher) return 0;
  const tr = teacher.trackId ? String(teacher.trackId).trim() : '';
  const id = teacher._id ? String(teacher._id).trim() : '';
  if (tr && map.has(tr)) return map.get(tr) || 0;
  if (id && map.has(id)) return map.get(id) || 0;
  return 0;
}

function incrementTeacherWorkload(map, entity, amount = 1) {
  if (!map || !entity) return;
  const keys = new Set();
  addTeacherKeys(keys, entity);
  for (const k of keys) {
    map.set(k, (map.get(k) || 0) + amount);
  }
}

function expandPeriodNumbers(periodNumber, span, periods) {
  if (Array.isArray(periods) && periods.length > 0) {
    return [...new Set(periods.map(Number).filter(n => Number.isFinite(n) && n > 0))].sort((a, b) => a - b);
  }
  const start = Number(periodNumber);
  if (!Number.isFinite(start) || start <= 0) return [];
  const len = Math.max(1, Number(span) || 1);
  return Array.from({ length: len }, (_, i) => start + i);
}

/**
 * Counts working days among YYYY-MM-DD strings according to Sundays and M.CalendarDay
 * (global holidays: !d.year && dayType in ['leave', 'holiday', 'vacation']).
 * Department-level holidays in M.DeptHoliday are excluded when `deptCode` is provided.
 */
async function countWorkingLeaveDays(dates, deptCode = '') {
  if (!Array.isArray(dates) || dates.length === 0) return 0;
  const validDates = dates.map(d => String(d || '').slice(0, 10)).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d));
  if (validDates.length === 0) return 0;

  const minDate = new Date(validDates[0] + 'T00:00:00.000Z');
  const maxDate = new Date(validDates[validDates.length - 1] + 'T23:59:59.999Z');

  let calDays = [];
  if (M.CalendarDay && typeof M.CalendarDay.find === 'function') {
    calDays = await M.CalendarDay.find({ date: { $gte: minDate, $lte: maxDate } }).lean().catch(() => []);
  }
  let deptHols = [];
  if (deptCode && M.DeptHoliday && typeof M.DeptHoliday.find === 'function') {
    deptHols = await M.DeptHoliday.find({
      date: { $gte: validDates[0], $lte: validDates[validDates.length - 1] },
      deptCode: String(deptCode).trim().toUpperCase(),
      dayType: { $in: ['holiday', 'leave', 'vacation'] }
    }).lean().catch(() => []);
  }

  const holidayDates = new Set();
  for (const cd of calDays) {
    const key = new Date(cd.date).toISOString().slice(0, 10);
    const globalOff = (cd.details || []).some(d => !d.year && ['leave', 'holiday', 'vacation'].includes(d.dayType));
    if (globalOff) holidayDates.add(key);
  }
  for (const dh of deptHols) {
    if (dh.date) holidayDates.add(String(dh.date).slice(0, 10));
  }

  let count = 0;
  for (const ds of validDates) {
    const dt = new Date(ds + 'T00:00:00.000Z');
    if (isNaN(dt.getTime())) continue;
    if (dt.getUTCDay() === 0) continue; // Sunday
    if (holidayDates.has(ds)) continue;
    count++;
  }
  return count;
}

module.exports = {
  addTeacherKeys,
  teacherMatchesSet,
  getTeacherWorkload,
  incrementTeacherWorkload,
  expandPeriodNumbers,
  countWorkingLeaveDays
};
