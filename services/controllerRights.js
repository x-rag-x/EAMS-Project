'use strict';

/**
 * Rights of the Principal, HOD and Acting HOD on the Controller page (v3.11 plan 9).
 * A right is true or false per role, or null when the role can never have it. The Sudo Admin switches them
 * (settings key "controllerRights", only the changed ones are stored); middleware/controllerCapabilities.js enforces them.
 */
const { getSetting } = require('../utils/settingsCache');

const ROLES = [{ key: 'principal', label: 'Principal' }, { key: 'hod', label: 'HOD' }, { key: 'actingHod', label: 'Acting HOD' }];
const right = (key, group, label, principal, hod, actingHod) => ({ key, group, label, roles: { principal, hod, actingHod } });

const RIGHTS = [
  right('nudgeTeacher', 'Classes today', 'Remind a teacher to mark attendance', true, true, true),
  right('assignSubstitute', 'Classes today', 'Put a substitute in a class', true, true, true),
  right('cancelPeriod', 'Classes today', 'Cancel a class', true, true, true),
  right('moveRoom', 'Classes today', 'Move a class to another room', true, true, true),
  right('extendLock', 'Classes today', 'Give more time to mark attendance', true, true, true),
  right('approveUnlockRequest', 'Attendance', 'Open saved attendance for a correction', null, true, true),
  right('adjustAttendance', 'Attendance', 'Correct a student’s attendance percentage', true, true, null),
  right('warnStudents', 'Attendance', 'Send warnings and meeting requests about attendance', true, true, true),
  right('assignClassRoles', 'People', 'Choose class advisors and class reps', false, true, false),
  right('editStaffLimits', 'People', 'Change workload and leave limits of staff', true, true, true),
  right('decideUnavailableSlots', 'People', 'Decide on unavailable slots', null, true, true),
  right('setDeptLeavePolicy', 'People', 'Change the leave policy of the department', null, true, null),
  right('helpSignIn', 'Accounts', 'Make a one-time password and sign a person out everywhere', false, false, false),
  right('pauseAccounts', 'Accounts', 'Pause and resume an account', false, false, false),
  right('broadcast', 'Office', 'Send notices', true, true, true),
  right('declareHoliday', 'Office', 'Declare a holiday', true, true, true),
  right('export', 'Office', 'Download lists and reports', true, true, true),
  right('decideEvents', 'Office', 'Decide on events', true, true, true)
];
const BY_KEY = new Map(RIGHTS.map(r => [r.key, r]));

const roleOf = ctx => (ctx && ctx.role === 'principal' ? 'principal' : ctx && ctx.isActing ? 'actingHod' : 'hod');

/** { key: boolean } for one role. `stored` is the settings value; anything it does not name keeps its default. */
function resolve(role, stored) {
  const own = (stored && stored[role]) || {};
  return Object.fromEntries(RIGHTS.map(r => [r.key, r.roles[role] === null ? false : (typeof own[r.key] === 'boolean' ? own[r.key] : r.roles[role])]));
}
/** The Sudo Admin opens this page like a Principal, without the limits. */
const unlimited = () => Object.fromEntries(RIGHTS.map(r => [r.key, r.roles.principal !== null]));

async function forContext(ctx) {
  return resolve(roleOf(ctx), await getSetting('controllerRights'));
}

module.exports = { ROLES, RIGHTS, BY_KEY, roleOf, resolve, unlimited, forContext };
