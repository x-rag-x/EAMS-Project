/**
 * utils/departmentCoordinator.js
 *
 * Authoritative resolver for department timetable coordinators (ROLE-1, PER-14).
 * Queries RoleAssignment ONLY: { deptId, role: 'ttCoordinator', active: true }.
 * Strictly no fallback to Department.coordinatorTeacherId or Teacher/user flags.
 */

'use strict';

const M = require('../models');

/**
 * Returns the active timetable coordinator for the given department ID.
 *
 * @param {string|import('mongoose').Types.ObjectId} deptId
 * @returns {Promise<Object|null>} RoleAssignment document (lean) or null
 */
async function getCoordinator(deptId) {
  if (!deptId) return null;

  try {
    const coordinator = await M.RoleAssignment.findOne({
      deptId,
      role: 'ttCoordinator',
      active: true
    }).lean();

    return coordinator;
  } catch (err) {
    console.error(`[getCoordinator] Error fetching coordinator for dept ${deptId}:`, err.message);
    return null;
  }
}

module.exports = {
  getCoordinator
};
