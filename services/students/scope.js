'use strict';

/**
 * Department scope for student writes (muster-features Students, ST-S1).
 * `req.scope` comes from requirePage; everything the page sends is checked against it.
 */
const mongoose = require('mongoose');
const M = require('../../models');
const { isSudo } = require('../../utils/access');
const { assertInScope } = require('../../middleware/pageAccess');

function institutionWide(req) {
  return isSudo(req) || Boolean(req.scope && req.scope.type === 'institution');
}

async function departmentNameInScope(req, name) {
  if (assertInScope(req, name)) return true;
  const dept = await M.Department.findOne({ $or: [{ name }, { code: name }] }).select('_id').lean();
  return Boolean(dept) && assertInScope(req, dept._id);
}

/**
 * True when the department and class an edit would move a student to are inside the caller's scope.
 * Fields the body doesn't carry are not checked.
 */
async function targetInScope(req, body) {
  if (institutionWide(req)) return true;
  const { deptId, deptName, classId, className } = body;

  // Clearing the department would take the student out of it.
  if (deptId !== undefined && !deptId) return false;
  if (deptId && !assertInScope(req, deptId)) return false;
  if (deptName && !(await departmentNameInScope(req, String(deptName)))) return false;

  if (classId) {
    const ref = String(classId);
    const cls = await M.Class.findOne({
      $or: [
        ...(mongoose.Types.ObjectId.isValid(ref) ? [{ _id: ref }] : []),
        { classTrackId: ref },
        { name: ref }
      ]
    }).select('deptId deptName deptCode').lean();
    if (!cls || !assertInScope(req, cls.deptId || cls.deptName || cls.deptCode)) return false;
  } else if (className) {
    const named = await M.Class.find({ name: String(className) }).select('deptId deptName deptCode').lean();
    if (named.length && !named.some(c => assertInScope(req, c.deptId || c.deptName || c.deptCode))) return false;
  }
  return true;
}

/** Mongo filter for the students an admin may read or act on. Matches nothing without a department. */
async function adminFilter(req) {
  if (institutionWide(req)) return {};
  const grant = (req.access && req.access.pages && req.access.pages.admin) || {};
  const deptId = grant.deptId || (req.scope && req.scope.deptId) || null;
  const known = [deptId, grant.dept].filter(Boolean).map(String);
  if (!known.length) return { _id: null };
  const dept = await M.Department.findOne({
    $or: [
      ...known.filter(k => mongoose.Types.ObjectId.isValid(k)).map(k => ({ _id: k })),
      ...known.map(k => ({ name: k })),
      ...known.map(k => ({ code: k }))
    ]
  }).select('_id name').lean();
  const any = [];
  const id = dept ? dept._id : (deptId && mongoose.Types.ObjectId.isValid(String(deptId)) ? deptId : null);
  if (id) any.push({ deptId: id });
  const name = (dept && dept.name) || grant.dept;
  if (name) any.push({ department: name });
  return any.length ? { $or: any } : { _id: null };
}

module.exports = { targetInScope, institutionWide, adminFilter };
