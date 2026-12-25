/**
 * services/backupRegistry.js
 * Which collections a backup holds and how the restore screen groups them.
 *
 * Every registered mongoose model is backed up except volatile ones (decision 8, 2026-11-27):
 * login sessions, rate-limit/lockout entries, caches and short-lived codes. Grouping and
 * dependency rules come from config/restoreCollections.json; models missing there go in "Other".
 *
 * Keys: the 25 collections of the old backup format keep their old data keys (students,
 * academicYears, ...) so old archives still restore. Every other model uses the grouping key,
 * or its model name with a lower-case first letter.
 */
const mongoose = require('mongoose');
require('../models');
const GROUPING = require('../config/restoreCollections.json');

const SCHEMA_VERSION = 3;

// Not backed up: sessions, lockouts, caches, short-lived codes and tickets, error reports, and the restore
// history itself (a restore must never overwrite the record of its own undo).
const VOLATILE = ['LoginSession', 'LinkCode', 'AggregatedCount', 'SecurityBlock', 'DeviceRegistrationTicket', 'QuickPassSession', 'RestoreRun', 'BackupRecord', 'ErrorReport'];

const LEGACY_KEYS = {
  Student: 'students', Teacher: 'teachers', Department: 'departments', Class: 'classes', Subject: 'subjects',
  ClassAttendance: 'classAttendance', StudentAttendance: 'studentAttendance', Timetable: 'timetables',
  LayoutPreset: 'layoutPresets', TimetableVersion: 'timetableVersions', Assignment: 'assignments',
  Settings: 'settings', Year: 'academicYears', Exam: 'exams', Hostel: 'hostels', DeviceBinding: 'deviceBindings',
  AccessRequest: 'accessRequests', RoleAssignment: 'roleAssignments', ODRequest: 'odRequests',
  LeaveRequest: 'studentLeaveRequests', TeacherLeaveRequest: 'teacherLeaveRequests', HostelLeave: 'hostelLeaves',
  User: 'users', Password: 'passwords'
};
const LEGACY_COUNT = Object.keys(LEGACY_KEYS).length;

function lcfirst(s) { return s.charAt(0).toLowerCase() + s.slice(1); }
function humanize(name) {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase());
}

let cache = null;

/** Every model: { model, key (screen), dataKey (in archives), label, group, volatile } */
function list() {
  if (cache) return cache;
  const byModel = {};
  for (const g of GROUPING.groups || []) {
    for (const c of g.collections || []) byModel[c.model] = { key: c.key, label: c.label, group: g.group };
  }
  cache = mongoose.modelNames()
    .filter(name => !/^_restore_tmp_/.test(name))
    .map(name => {
      const j = byModel[name];
      return {
        model: name,
        key: j ? j.key : (LEGACY_KEYS[name] || lcfirst(name)),
        dataKey: LEGACY_KEYS[name] || (j ? j.key : lcfirst(name)),
        label: j ? j.label : humanize(name),
        group: j ? j.group : 'Other',
        volatile: VOLATILE.includes(name)
      };
    });
  return cache;
}

function backedUp() {
  return list().filter(x => !x.volatile);
}

/** Model name for any key a backup or the screen may use (screen key, data key, old alias, model name) */
function resolve(key) {
  const k = String(key || '');
  const hit = list().find(x => x.key === k || x.dataKey === k || x.model === k || lcfirst(x.model) === k);
  if (hit) return hit;
  const aliases = { years: 'Year', academicYears: 'Year', leaveRequests: 'LeaveRequest', studentLeaveRequests: 'LeaveRequest', calendars: 'CalendarDay' };
  if (aliases[k]) return list().find(x => x.model === aliases[k]) || null;
  return null;
}

function modelOf(entry) {
  return mongoose.model(entry.model);
}

/** "+password +passwordHistory" for every select:false path, so backups keep them */
function selectAllPaths(model) {
  const hidden = [];
  model.schema.eachPath((p, type) => {
    if (type && type.options && type.options.select === false) hidden.push('+' + p);
  });
  return hidden.join(' ');
}

function groups() {
  return (GROUPING.groups || []).map(g => g.group).concat(['Other']);
}

function dependencies() {
  return GROUPING.dependencies || [];
}

module.exports = { SCHEMA_VERSION, VOLATILE, LEGACY_KEYS, LEGACY_COUNT, list, backedUp, resolve, modelOf, selectAllPaths, groups, dependencies };
