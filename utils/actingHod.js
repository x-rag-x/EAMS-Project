'use strict';

const M = require('../models');
const { todayIST } = require('./institutionTime');

/** The ActingRole row that makes this person Acting HOD on the given day (IST), or null. */
async function findActingHodRole(trackId, day = todayIST()) {
  if (!trackId) return null;
  return M.ActingRole.findOne({
    holderTrackId: trackId,
    role: 'hod',
    status: { $in: ['active', 'pending'] },
    from: { $lte: day },
    to: { $gte: day }
  }).lean();
}

/** True when this person is Acting HOD today of the department with this id. */
async function isActingHodOfDept(trackId, deptId) {
  const role = deptId ? await findActingHodRole(trackId) : null;
  if (!role) return false;
  return Boolean(await M.Department.exists({ _id: deptId, code: String(role.key).toUpperCase() }));
}

module.exports = { findActingHodRole, isActingHodOfDept };
