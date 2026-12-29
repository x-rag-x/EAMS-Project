'use strict';

/**
 * utils/deptAuthority.js
 * Who may act for a whole department: Sudo Admin and Principal for every department, a HOD or Acting HOD for their own.
 * A sub-admin with page rights is not a department authority. An unknown department is refused, never assumed.
 */

const { isSudoAdmin, isPrincipalUser, hasSpecial } = require('./access');
const { matchesUserDept } = require('./leaveAuth');
const { findActingHodRole } = require('./actingHod');

function hasCollegeAuthority(user) {
  if (!user || user.role === 'student') return false;
  if (isSudoAdmin(user) || user.role === 'sudo') return false;
  return Boolean(user.isPrincipal === true || user.role === 'principal' || isPrincipalUser(user));
}

/** @param {{ deptId?: any, deptCode?: string, deptName?: string }} dept the department the record belongs to */
async function hasDeptAuthority(user, dept) {
  if (!user || user.role === 'student') return false;
  if (hasCollegeAuthority(user)) return true;
  if (!dept) return false;
  const isHod = user.isHod === true || user.role === 'hod' || hasSpecial(user, 'isHod');
  if (isHod && matchesUserDept(user, dept)) return true;
  const code = String(dept.deptCode || '').trim().toUpperCase();
  if (!code) return false;
  const acting = await findActingHodRole(user.trackId);
  return Boolean(acting && String(acting.key || '').trim().toUpperCase() === code);
}

module.exports = { hasCollegeAuthority, hasDeptAuthority };
