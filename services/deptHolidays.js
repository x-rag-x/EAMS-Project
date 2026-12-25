'use strict';

/**
 * services/deptHolidays.js
 * Department holidays: declare, remove, and lay them over the college calendar for one class.
 * A college day off always wins over the department entry.
 */

const mongoose = require('mongoose');
const M = require('../models');

const OFF_TYPES = ['leave', 'holiday', 'vacation', 'exam', 'event'];
const ROMAN = { 1: 'I', 2: 'II', 3: 'III', 4: 'IV' };
const CACHE_MS = 30 * 1000;
let cache = { at: 0, byKey: null, codeById: null };

const upper = (v) => String(v || '').trim().toUpperCase();
const romanYear = (v) => ROMAN[upper(v)] || upper(v);
const keyOf = (date, deptCode) => `${date}|${upper(deptCode)}`;

function invalidateDeptHolidays() {
  cache = { at: 0, byKey: null, codeById: null };
}

async function load() {
  if (cache.byKey && Date.now() - cache.at < CACHE_MS) return cache;
  const rows = await M.DeptHoliday.find({}).lean();
  const depts = rows.length
    ? await M.Department.find({ code: { $in: [...new Set(rows.map(r => r.deptCode))] } }).select('code').lean()
    : [];
  cache = {
    at: Date.now(),
    byKey: new Map(rows.map(r => [keyOf(r.date, r.deptCode), r])),
    codeById: new Map(depts.map(d => [String(d._id), upper(d.code)]))
  };
  return cache;
}

/** The department holiday of a class on a date (YYYY-MM-DD), or null. */
async function holidayOf(classDoc, dateStr) {
  if (!classDoc || !dateStr || !mongoose.connection || mongoose.connection.readyState !== 1) return null;
  const { byKey, codeById } = await load();
  if (!byKey.size) return null;
  const deptId = classDoc.deptId && String(classDoc.deptId._id || classDoc.deptId);
  const codes = [codeById.get(deptId), classDoc.departmentCode, classDoc.deptCode].filter(Boolean);
  return codes.map(c => byKey.get(keyOf(dateStr, c))).find(Boolean) || null;
}

/** The calendar day as this class sees it. Returns `calDay` unchanged when its department has nothing on that date. */
async function calendarForClass(calDay, classDoc, dateStr) {
  const hol = await holidayOf(classDoc, dateStr);
  if (!hol) return calDay;
  const year = romanYear(classDoc.year);
  const details = (calDay && Array.isArray(calDay.details) && calDay.details) || [];
  const isMine = (d) => !d.year || romanYear(d.year) === year;
  if (details.some(d => OFF_TYPES.includes(d.dayType) && isMine(d))) return calDay;
  return {
    ...(calDay || { date: new Date(`${dateStr}T00:00:00.000Z`) }),
    details: [
      { year, dayType: hol.dayType, comments: hol.comments || 'Department holiday', scope: 'department' },
      ...details.filter(d => !isMine(d))
    ]
  };
}

async function declare({ date, deptCodes, dayType, comments, by }) {
  await Promise.all(deptCodes.map(code => M.DeptHoliday.findOneAndUpdate(
    { date, deptCode: upper(code) },
    { $set: { dayType, comments: comments || '', declaredBy: { trackId: (by && by.trackId) || '', name: (by && by.name) || '' } } },
    { upsert: true, runValidators: true }
  )));
  invalidateDeptHolidays();
}

async function remove(id) {
  const row = await M.DeptHoliday.findByIdAndDelete(id).lean();
  invalidateDeptHolidays();
  return row;
}

/**
 * Put a day off or half-day on the class sessions that already exist. Only normal classes change, so a cancelled class
 * or an exam stays as it is, and other flags are kept.
 */
async function applyToSessions(filter, dayType) {
  const flag = `calendar_${dayType}`;
  if (dayType === 'half-day') {
    // A day off that becomes a half-day gives its classes back
    await M.ClassSession.updateMany(
      { ...filter, status: 'holiday', flags: { $in: ['calendar_holiday', 'calendar_leave'] } },
      { $set: { status: 'scheduled' } }
    );
  }
  await M.ClassSession.updateMany(
    { ...filter, status: 'scheduled' },
    { $pull: { flags: { $in: ['calendar_holiday', 'calendar_leave', 'calendar_half-day'].filter(f => f !== flag) } } }
  );
  await M.ClassSession.updateMany(
    { ...filter, status: 'scheduled' },
    { $addToSet: { flags: flag }, ...(dayType === 'half-day' ? {} : { $set: { status: 'holiday' } }) }
  );
}

/** Undo applyToSessions for a removed holiday. Sessions made by the day-start job have the status but no flag. */
async function clearFromSessions(filter) {
  const flags = ['calendar_holiday', 'calendar_leave', 'calendar_half-day'];
  await M.ClassSession.updateMany({ ...filter, status: 'holiday' }, { $set: { status: 'scheduled' } });
  await M.ClassSession.updateMany({ ...filter, flags: { $in: flags } }, { $pull: { flags: { $in: flags } } });
}

module.exports = {
  holidayOf,
  calendarForClass,
  declare,
  remove,
  applyToSessions,
  clearFromSessions,
  invalidateDeptHolidays
};
