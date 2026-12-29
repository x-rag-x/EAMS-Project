'use strict';

/**
 * Who may see which grievance (muster-features Grievances, G-S1).
 * Sudo Admins and the Principal see all; an admin holding the `grievance` tab sees their department;
 * a teacher sees their own, and ones they watch. Students and boards see nothing.
 */
const mongoose = require('mongoose');
const M = require('../../models');
const { isSudo, isPrincipalUser } = require('../../utils/access');
const { holdsAdminTab } = require('../../utils/notificationScope');

const STAFF_ROLES = ['teacher', 'hod', 'admin', 'principal'];
const NOTHING = Object.freeze({ _id: null });

function staffOnly(req, res, next) {
  if (!req.user || !STAFF_ROLES.includes(req.user.role)) {
    return res.status(403).json({ error: 'Grievances are for staff only', code: 'FORBIDDEN' });
  }
  next();
}

function seesAll(req) {
  if (isSudo(req) || req.user?.role === 'sudo') return false;
  return req.user?.isPrincipal === true || Boolean(isPrincipalUser && isPrincipalUser(req.user));
}

/** The admin's department in every form a ticket may carry it. */
async function departmentOf(req) {
  const grant = (req.access && req.access.pages && req.access.pages.admin) || {};
  const known = [grant.deptId, grant.dept].filter(Boolean).map(String);
  if (!known.length) return null;
  const dept = await M.Department.findOne({
    $or: [
      ...known.filter(k => mongoose.Types.ObjectId.isValid(k)).map(k => ({ _id: k })),
      ...known.map(k => ({ name: k })),
      ...known.map(k => ({ code: k }))
    ]
  }).select('_id name code').lean();
  const keys = dept ? [...known, String(dept._id), dept.name, dept.code] : known;
  return {
    id: dept ? String(dept._id) : known.find(k => mongoose.Types.ObjectId.isValid(k)) || null,
    name: dept ? dept.name : known[0],
    code: dept ? dept.code : '',
    keys: [...new Set(keys.filter(Boolean))]
  };
}

/** Filter for tickets of one department. Rows from before the migration only have the text field. */
function departmentFilter(dept) {
  const legacy = { deptId: null, teacherDept: { $in: dept.keys } };
  return dept.id ? { $or: [{ deptId: dept.id }, legacy] } : legacy;
}

/** Filter for the tickets the caller handles as an admin; matches nothing when they handle none. */
async function handlerScope(req) {
  if (seesAll(req)) return {};
  if (!holdsAdminTab(req, 'grievance')) return NOTHING;
  const dept = await departmentOf(req);
  return dept ? departmentFilter(dept) : NOTHING;
}

/** Filter for everything the caller may read: what they handle, filed or watch. */
async function grievanceScope(req) {
  const handled = await handlerScope(req);
  if (!Object.keys(handled).length) return {};
  const own = [{ teacherId: req.user._id }, { watchers: req.user._id }];
  return { $or: handled === NOTHING ? own : [...own, handled] };
}

module.exports = { staffOnly, seesAll, departmentOf, departmentFilter, grievanceScope, handlerScope, NOTHING };
