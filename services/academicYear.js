'use strict';

/**
 * The academic year of the portal: a name with a start date. It moves no class, timetable or percentage. Those follow
 * the semester of each batch (services/terms/batches.js).
 */
const M = require('../models');
const { invalidateSettingsCache } = require('../utils/settingsCache');
const { logAction } = require('../utils/logAction');
const { todayIST } = require('../utils/institutionTime');
const { batchesOfYear } = require('./terms/batches');

/** Marks a year as the current one, and writes the running semester of each batch in it. */
async function makeCurrent(year, by) {
  const before = await M.Year.findOne({ isCurrent: true, _id: { $ne: year._id } }).select('academicYear regulations').lean();
  const batches = await batchesOfYear((year.toObject ? year.toObject() : year).batches, { academicYear: year.academicYear, isCurrent: true, refresh: true });
  await M.Year.updateMany({ _id: { $ne: year._id }, isCurrent: true }, { $set: { isCurrent: false } });
  // The minimum attendance of each regulation is read from the current year
  const regulations = (year.regulations || []).length || !before ? {} : { regulations: before.regulations };
  const saved = await M.Year.findByIdAndUpdate(year._id, {
    $set: { isCurrent: true, hidden: false, batches, ...regulations },
    $push: { history: { field: 'isCurrent', oldValue: before ? before.academicYear : '', newValue: year.academicYear, updatedBy: by, updatedAt: new Date() } }
  }, { returnDocument: 'after', runValidators: true });
  await M.Settings.findOneAndUpdate({ key: 'academic' }, { $set: { 'value.academicYear': year.academicYear } }, { upsert: true });
  invalidateSettingsCache('academic');
  return saved;
}

/** Makes the newest year whose date has come the current one. Safe to call again. */
async function changeOnDate(today = todayIST()) {
  const due = await M.Year.findOne({ effectiveFrom: { $gt: '', $lte: today } }).sort({ effectiveFrom: -1 });
  if (!due || due.isCurrent) return null;
  const current = await M.Year.findOne({ isCurrent: true }).select('academicYear').lean();
  // A year somebody marked by hand stays until a later one is due
  if (current && current.academicYear >= due.academicYear) return null;
  const saved = await makeCurrent(due, 'System');
  await logAction('system', 'System', 'system', 'Academic Year Changed', `${current ? current.academicYear : 'None'} to ${saved.academicYear}`, 'year', 'info', '', '',
    { module: 'manage', subType: 'field-edit' });
  return saved;
}

module.exports = { makeCurrent, changeOnDate };
