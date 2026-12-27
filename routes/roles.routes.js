const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const mongoose = require('mongoose');
const M = require('../models');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { confirmPassword } = require('../middleware/confirmPassword');
const { rolesSchema: S } = require('../validation/roles.schema');
const { requirePage, assertInScope } = require('../middleware/pageAccess');
const { isSudoAdmin, isSuperAdmin, isPrincipalUser } = require('../utils/access');
const { parseAllowedTabs, PAGE_REGISTRY } = require('../config/pageRegistry');
const { resolveAccess } = require('../utils/resolveAccess');
const { assignRole, endRole } = require('../utils/roleAssign');
const { sanitizeToString, sanitizeToObjectId } = require('../utils/sanitizeQuery');
const { logAction } = require('../utils/logAction');
const { getSetting } = require('../utils/settingsCache');

async function isHostelPortalHidden() {
  const pages = await getSetting('pages', {});
  const raw = pages && pages.pageHostel;
  return raw === false || String(raw || '').toLowerCase() === 'hidden';
}

/**
 * Helper to extract actor object for roleAssign service
 */
function getActor(req) {
  return {
    trackId: req.user.trackId || String(req.user._id),
    name: req.user.fullName || req.user.name || req.user.username,
    role: req.user.role || 'teacher',
    ip: req.ip,
    sessionId: req.user.sessionId
  };
}

async function recordRoleHistory(entry) {
  try {
    if (M.RoleHistory && typeof M.RoleHistory.create === 'function') {
      if (mongoose.connection.readyState !== 1 && M.RoleHistory.create === mongoose.Model.create) return;
      await M.RoleHistory.create(entry);
    }
  } catch (err) {
    console.warn('[roles RoleHistory write warning]:', err.message);
  }
}

const DEPT_ROLE_NAMES = {
  hod: 'Head of Department',
  secondaryHod: 'Secondary HOD',
  superAdmin: 'Super Administrator',
  ttCoordinator: 'Timetable Coordinator',
  secondaryTtCoordinator: 'Secondary TT Coordinator',
  placementCoordinator: 'Placement Coordinator',
  classAdvisor: 'Class Advisor',
  secondaryClassAdvisor: 'Secondary Class Advisor',
  subAdmin: 'Sub-Admin Access',
  bulkUpload: 'Bulk Upload Permission',
  bulkAdvisorAccess: 'Advisor Bulk Access'
};

function mergeDepartmentHistory({ dept, roleHistoryRows, allAssignments, logRows, teacherNames }) {
  const items = [];
  const coveredAssignEvents = new Set();

  for (const h of (roleHistoryRows || [])) {
    if (h.assignmentId && h.actionType) {
      coveredAssignEvents.add(`${h.assignmentId}:${h.actionType}`);
    }
    items.push({
      _id: h._id,
      actionType: h.actionType || 'assigned',
      role: h.role || '',
      teacherName: h.teacherName || '',
      previousTeacherName: h.previousTeacherName || '',
      summary: h.summary || '',
      reason: h.reason || '',
      actorName: h.actorName || '',
      createdAt: h.createdAt || h.updatedAt
    });
  }

  for (const a of (allAssignments || [])) {
    const idStr = String(a._id);
    const label = DEPT_ROLE_NAMES[a.role] || a.role;
    if (!a.active && a.to && !coveredAssignEvents.has(`${idStr}:removed`) && !coveredAssignEvents.has(`${idStr}:replaced`)) {
      const type = a.replacedBy ? 'replaced' : 'removed';
      items.push({
        _id: `ra-end-${idStr}`,
        actionType: type,
        role: a.role,
        teacherName: a.teacherName,
        summary: `${label} ${a.replacedBy ? 'replaced' : 'removed'} (${a.teacherName})`,
        reason: a.endReason || '',
        actorName: a.endedBy?.name || '',
        createdAt: a.to || a.updatedAt || a.createdAt
      });
    }
    if (!coveredAssignEvents.has(`${idStr}:assigned`) && !coveredAssignEvents.has(`${idStr}:replaced`)) {
      items.push({
        _id: `ra-start-${idStr}`,
        actionType: 'assigned',
        role: a.role,
        teacherName: a.teacherName,
        summary: `${label} assigned to ${a.teacherName}`,
        reason: '',
        actorName: a.assignedBy?.name || '',
        createdAt: a.from || a.createdAt
      });
    }
  }

  const deptNameLower = String(dept?.name || '').trim().toLowerCase();
  const namesLower = (teacherNames || []).map(n => String(n || '').trim().toLowerCase()).filter(n => n.length >= 3);

  for (const l of (logRows || [])) {
    const details = String(l.details || '');
    const detailsLower = details.toLowerCase();
    const matchesDept = deptNameLower && detailsLower.includes(deptNameLower);
    const matchesTeacher = namesLower.some(n => detailsLower.includes(n));
    if (!matchesDept && !matchesTeacher) continue;

    const ts = new Date(l.time || l.createdAt).getTime();
    const duplicate = items.some(it => {
      const itTs = new Date(it.createdAt).getTime();
      if (isNaN(ts) || isNaN(itTs) || Math.abs(ts - itTs) > 15000) return false;
      return (it.teacherName && detailsLower.includes(it.teacherName.toLowerCase())) || (it.summary && it.summary.toLowerCase() === detailsLower);
    });
    if (duplicate) continue;

    const act = String(l.action || '');
    const actLower = act.toLowerCase();
    let actionType = 'updated';
    if (actLower.includes('revoked') || actLower.includes('removed')) actionType = 'removed';
    else if (actLower.includes('grant added')) actionType = 'granted';
    else if (actLower.includes('assigned')) actionType = 'assigned';
    else if (actLower.includes('permission') || actLower.includes('bulk')) actionType = 'permission';

    items.push({
      _id: `log-${l._id}`,
      actionType,
      role: l.subType === 'grant-update' ? 'subAdmin' : '',
      summary: details || act,
      reason: '',
      actorName: l.userName || '',
      createdAt: l.time || l.createdAt
    });
  }

  items.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
  return items.slice(0, 20);
}

/**
 * GET /api/roles/overview
 * Returns executive overview cards for departments
 */
router.get('/overview', authMiddleware, requirePage('admin', 'view', { tab: 'roles' }), validate(S['GET /overview']), asyncHandler(async (req, res, next) => {
  try {
    let deptQuery = {};
    if (!req.user.isSudoAdmin) {
      // Super Admin limited to own department
      const userDeptId = req.access?.pages?.admin?.deptId || req.user.deptId;
      if (!userDeptId) {
        return res.json([]);
      }
      deptQuery._id = userDeptId;
    }

    const departments = await M.Department.find(deptQuery).sort({ name: 1 }).lean();
    const deptIds = departments.map(d => d._id);

    // Parallel queries for stats and assignments
    const [activeAssignments, classes, teachers, actingRoles] = await Promise.all([
      M.RoleAssignment.find({
        deptId: { $in: deptIds },
        active: true
      }).lean(),
      M.Class.find({ deptId: { $in: deptIds } }).select('deptId advisorTeacherId secondaryAdvisorTeacherId').lean(),
      M.Teacher.aggregate([
        { $match: { deptId: { $in: deptIds } } },
        { $group: { _id: '$deptId', count: { $sum: 1 } } }
      ]),
      M.ActingRole ? M.ActingRole.find({ deptId: { $in: deptIds }, active: true }).lean() : Promise.resolve([])
    ]);

    const teacherCountMap = new Map();
    teachers.forEach(t => teacherCountMap.set(String(t._id), t.count));

    const overview = departments.map(dept => {
      const dIdStr = String(dept._id);
      const deptAssigns = activeAssignments.filter(a => String(a.deptId) === dIdStr);
      const deptClasses = classes.filter(c => String(c.deptId) === dIdStr);

      const hodAssign = deptAssigns.find(a => a.role === 'hod');
      const secondaryHodAssign = deptAssigns.find(a => a.role === 'secondaryHod');
      const superAdminAssign = deptAssigns.find(a => a.role === 'superAdmin');
      const ttAssign = deptAssigns.find(a => a.role === 'ttCoordinator');
      const secondaryTtAssign = deptAssigns.find(a => a.role === 'secondaryTtCoordinator');
      const placementAssign = deptAssigns.find(a => a.role === 'placementCoordinator');
      const actingHod = actingRoles.find(ar => String(ar.deptId) === dIdStr && ar.role === 'hod');

      const totalClasses = deptClasses.length;
      const assignedAdvisors = deptClasses.filter(c => c.advisorTeacherId).length;
      const secondaryAssignedAdvisors = deptClasses.filter(c => c.secondaryAdvisorTeacherId).length;

      return {
        _id: dept._id,
        name: dept.name,
        code: dept.code,
        number: dept.number,
        twoLetterCode: dept.twoLetterCode,
        threeLetterCode: dept.threeLetterCode,
        category: (dept.category === 'supporting' || dept.category === 'service' || ['MAB', 'PHY', 'CHY', 'ENG', 'S&H', 'MATH', 'MATHS'].includes((dept.code || '').toUpperCase()) || /mathematics|physics|chemistry|humanities/i.test(dept.name || '')) ? 'supporting' : (dept.category || 'programme'),
        icon: dept.icon || 'building2',
        staffCount: teacherCountMap.get(dIdStr) || 0,
        classCount: totalClasses,
        hod: hodAssign ? {
          teacherId: hodAssign.teacherId,
          name: hodAssign.teacherName,
          trackId: hodAssign.teacherTrackId
        } : (dept.hodName ? { name: dept.hodName, teacherId: dept.hodId } : null),
        secondaryHod: secondaryHodAssign ? {
          teacherId: secondaryHodAssign.teacherId,
          name: secondaryHodAssign.teacherName,
          trackId: secondaryHodAssign.teacherTrackId
        } : (dept.secondaryHodName ? { name: dept.secondaryHodName, teacherId: dept.secondaryHodId } : null),
        superAdmin: superAdminAssign ? {
          teacherId: superAdminAssign.teacherId,
          name: superAdminAssign.teacherName,
          trackId: superAdminAssign.teacherTrackId
        } : null,
        ttCoordinator: ttAssign ? {
          teacherId: ttAssign.teacherId,
          name: ttAssign.teacherName,
          trackId: ttAssign.teacherTrackId
        } : null,
        secondaryTtCoordinator: secondaryTtAssign ? {
          teacherId: secondaryTtAssign.teacherId,
          name: secondaryTtAssign.teacherName,
          trackId: secondaryTtAssign.teacherTrackId
        } : null,
        placementCoordinator: placementAssign ? {
          teacherId: placementAssign.teacherId,
          name: placementAssign.teacherName,
          trackId: placementAssign.teacherTrackId
        } : null,
        advisors: {
          total: totalClasses,
          assigned: assignedAdvisors,
          secondaryAssigned: secondaryAssignedAdvisors,
          open: Math.max(0, totalClasses - assignedAdvisors)
        },
        actingHod: actingHod ? {
          name: actingHod.actingTeacherName,
          to: actingHod.to
        } : null
      };
    });

    res.json(overview);
  } catch (err) {
    console.error('[GET /api/roles/overview error]:', err);
    return next(err);
  }
}));

/**
 * GET /api/roles/departments/:deptId
 * Drawer: returns role details and privileged staff for a single department
 */
router.get('/departments/:deptId', authMiddleware, requirePage('admin', 'view', { tab: 'roles' }), validate(S['GET /departments/:deptId']), asyncHandler(async (req, res, next) => {
  try {
    const deptId = sanitizeToObjectId(req.params.deptId);
    if (!deptId) return res.status(400).json({ error: 'Invalid department ID' });

    if (!assertInScope(req, deptId)) {
      return res.status(403).json({ error: 'Access denied: department is outside your assigned scope', code: 'FORBIDDEN' });
    }

    const [dept, assignments, privilegedStaff, allAssignments, roleHistoryRows, deptTeachers, logRows] = await Promise.all([
      M.Department.findById(deptId).lean(),
      M.RoleAssignment.find({ deptId, active: true }).lean(),
      M.Teacher.find({
        deptId,
        'pageRights.grants.0': { $exists: true }
      }).select('fullName employeeNo designation department pageRights').lean(),
      M.RoleAssignment.find({ deptId }).sort({ updatedAt: -1, createdAt: -1 }).limit(30).lean(),
      (M.RoleHistory && typeof M.RoleHistory.find === 'function')
        ? M.RoleHistory.find({ deptId }).sort({ createdAt: -1 }).limit(30).lean().catch(() => [])
        : Promise.resolve([]),
      M.Teacher.find({ deptId }).select('fullName').lean().catch(() => []),
      (M.Log && typeof M.Log.find === 'function')
        ? M.Log.find({ module: 'admin', subType: { $in: ['role-assign', 'role-remove', 'grant-update'] } })
            .select('action details userName subType time createdAt')
            .sort({ createdAt: -1 })
            .limit(60)
            .lean()
            .catch(() => [])
        : Promise.resolve([])
    ]);

    if (!dept) return res.status(404).json({ error: 'Department not found' });

    const history = mergeDepartmentHistory({
      dept,
      roleHistoryRows,
      allAssignments,
      logRows,
      teacherNames: (deptTeachers || []).map(t => t.fullName)
    });

    // Super Admin bulk upload setting status
    const superAdminTeacher = assignments.find(a => a.role === 'superAdmin');
    let bulkEnabled = false;
    if (superAdminTeacher) {
      const saDoc = await M.Teacher.findById(superAdminTeacher.teacherId).select('pageRights').lean();
      const bulkGrant = (saDoc?.pageRights?.grants || []).find(g => g.page === 'bulk');
      bulkEnabled = Boolean(bulkGrant && bulkGrant.enabled);
    }

    res.json({
      department: dept,
      roles: {
        hod: assignments.find(a => a.role === 'hod') || null,
        secondaryHod: assignments.find(a => a.role === 'secondaryHod') || null,
        superAdmin: superAdminTeacher || null,
        ttCoordinator: assignments.find(a => a.role === 'ttCoordinator') || null,
        secondaryTtCoordinator: assignments.find(a => a.role === 'secondaryTtCoordinator') || null,
        placementCoordinator: assignments.find(a => a.role === 'placementCoordinator') || null
      },
      privilegedStaff: privilegedStaff.map(p => ({
        _id: p._id,
        fullName: p.fullName,
        employeeNo: p.employeeNo,
        designation: p.designation,
        accessRole: p.pageRights?.accessRole,
        grants: p.pageRights?.grants || []
      })),
      superAdminSettings: {
        bulkUploadsAllowed: bulkEnabled
      },
      history
    });
  } catch (err) {
    if (err.status === 403) return next(err);
    console.error('[GET /api/roles/departments/:deptId error]:', err);
    return next(err);
  }
}));

/**
 * GET /api/roles/departments/:deptId/staff?role=
 * Searchable staff picker for assigning roles
 */
router.get('/departments/:deptId/staff', authMiddleware, requirePage('admin', 'view', { tab: 'roles' }), validate(S['GET /departments/:deptId/staff']), asyncHandler(async (req, res, next) => {
  try {
    const deptId = sanitizeToObjectId(req.params.deptId);
    if (!deptId) return res.status(400).json({ error: 'Invalid department ID' });

    if (!assertInScope(req, deptId)) {
      return res.status(403).json({ error: 'Access denied: department is outside your assigned scope', code: 'FORBIDDEN' });
    }

    const targetRole = sanitizeToString(req.query.role);
    const dept = await M.Department.findById(deptId).lean();
    const queryConditions = [{ deptId }];
    if (dept) {
      if (dept.name) queryConditions.push({ department: dept.name });
      if (dept.code) queryConditions.push({ deptCode: dept.code });
    }
    const teachers = await M.Teacher.find(queryConditions.length > 1 ? { $or: queryConditions } : { deptId })
      .select('fullName firstName lastName employeeNo designation department specials pageRights gender joiningDate joined isSudoAdmin isSuperAdmin role adminFlag')
      .sort({ fullName: 1 })
      .lean();

    const teacherIds = teachers.map(t => t._id);
    const activeAssignments = await M.RoleAssignment.find({
      teacherId: { $in: teacherIds },
      active: true
    }).lean();

    const staffWithRoles = teachers.map(t => {
      const tIdStr = String(t._id);
      const rolesHeld = activeAssignments
        .filter(a => String(a.teacherId) === tIdStr)
        .map(a => a.role);

      const grants = Array.isArray(t.pageRights?.grants) ? t.pageRights.grants : [];
      const isSudoAdminFlag = Boolean(
        t.isSudoAdmin ||
        t.pageRights?.accessRole === 'sudoAdmin' ||
        grants.some(g => g && g.enabled !== false && g.accessRole === 'sudoAdmin') ||
        (t.specials || []).some(s => s && s.option === 'isAdmin' && s.value !== false && (t.pageRights?.accessRole === 'sudoAdmin' || ['admin', 'sudo'].includes(t.role)))
      );
      const isSuperAdminFlag = Boolean(
        rolesHeld.includes('superAdmin') ||
        t.isSuperAdmin ||
        t.pageRights?.accessRole === 'superAdmin' ||
        grants.some(g => g && g.enabled !== false && g.accessRole === 'superAdmin')
      );

      let isEligible = true;
      if (targetRole === 'superAdmin' && isSudoAdminFlag) isEligible = false;
      if (targetRole === 'secondaryHod' && rolesHeld.includes('hod')) isEligible = false;
      if (targetRole === 'hod' && rolesHeld.includes('secondaryHod')) isEligible = false;
      if (targetRole === 'secondaryTtCoordinator' && rolesHeld.includes('ttCoordinator')) isEligible = false;
      if (targetRole === 'ttCoordinator' && rolesHeld.includes('secondaryTtCoordinator')) isEligible = false;

      const rawJoined = t.joiningDate || t.joined || null;
      const joinedMs = rawJoined ? new Date(rawJoined).getTime() : NaN;
      const joiningDate = !isNaN(joinedMs) ? new Date(joinedMs).toISOString() : null;

      return {
        _id: t._id,
        fullName: t.fullName,
        employeeNo: t.employeeNo,
        designation: t.designation,
        department: t.department,
        gender: t.gender,
        joiningDate,
        rolesHeld,
        isSudoAdmin: isSudoAdminFlag,
        isSuperAdmin: isSuperAdminFlag,
        isHod: rolesHeld.includes('hod'),
        isSecondaryHod: rolesHeld.includes('secondaryHod'),
        isEligible
      };
    });

    if (targetRole === 'hod' || targetRole === 'secondaryHod') {
      staffWithRoles.sort((a, b) => {
        const aAdmin = (a.isSudoAdmin || a.isSuperAdmin) ? 1 : 0;
        const bAdmin = (b.isSudoAdmin || b.isSuperAdmin) ? 1 : 0;
        if (aAdmin !== bAdmin) return aAdmin - bAdmin;

        const aJoined = a.joiningDate ? new Date(a.joiningDate).getTime() : NaN;
        const bJoined = b.joiningDate ? new Date(b.joiningDate).getTime() : NaN;
        const aHasJoined = !isNaN(aJoined) ? 0 : 1;
        const bHasJoined = !isNaN(bJoined) ? 0 : 1;
        if (aHasJoined !== bHasJoined) return aHasJoined - bHasJoined;

        if (aHasJoined === 0 && aJoined !== bJoined) return aJoined - bJoined;

        return String(a.fullName || '').localeCompare(String(b.fullName || ''));
      });
    }

    res.json(staffWithRoles);
  } catch (err) {
    if (err.status === 403) return next(err);
    console.error('[GET /api/roles/departments/:deptId/staff error]:', err);
    return next(err);
  }
}));

/**
 * PUT /api/roles/departments/:deptId/bulk-advisor-access
 * Sudo only: lets this department's class advisors use Bulk imports (student imports for the
 * classes they advise, while the import window is open). Stored on Department.bulkAdvisorAccess.
 */
router.put('/departments/:deptId/bulk-advisor-access', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['PUT /departments/:deptId/bulk-advisor-access']), confirmPassword('roles'), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user.isSudoAdmin) {
      return res.status(403).json({ error: 'Only Sudo Admin can change who can use Bulk imports.', code: 'FORBIDDEN' });
    }
    const deptId = sanitizeToObjectId(req.params.deptId);
    if (!deptId) return res.status(400).json({ error: 'Department ID is required' });
    const enabled = Boolean(req.body.enabled);

    const dept = await M.Department.findByIdAndUpdate(
      deptId,
      { $set: { bulkAdvisorAccess: { enabled, updatedBy: req.user.name || '', updatedAt: new Date() } } },
      { returnDocument: 'after' }
    ).select('name code bulkAdvisorAccess').lean();
    if (!dept) return res.status(404).json({ error: 'Department not found' });

    const actor = getActor(req);
    await recordRoleHistory({
      deptId,
      scopeType: 'department',
      scopeId: deptId,
      scopeName: dept.name || '',
      actionType: 'permission',
      role: 'bulkAdvisorAccess',
      summary: `${enabled ? 'Enabled' : 'Disabled'} Bulk imports for Class Advisors`,
      actorTrackId: actor.trackId,
      actorName: actor.name
    });

    await logAction(
      req.user.trackId,
      req.user.name,
      req.user.role,
      'Bulk Advisor Access Changed',
      `${enabled ? 'Allowed' : 'Stopped'} class advisors of ${dept.name} using Bulk imports`,
      'admin',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'admin', subType: 'role-assign', deptId: String(deptId), bulkAdvisorAccess: enabled }
    );

    res.json({
      ok: true,
      message: enabled
        ? `Class advisors of ${dept.name} can now use Bulk imports.`
        : `Class advisors of ${dept.name} can no longer start Bulk imports.`,
      data: { bulkAdvisorAccess: dept.bulkAdvisorAccess },
      bulkAdvisorAccess: dept.bulkAdvisorAccess
    });
  } catch (err) {
    console.error('[PUT /api/roles/departments/:deptId/bulk-advisor-access error]:', err);
    return next(err);
  }
}));

/** Assigns the role and answers. Who may do it is checked by each route before this. */
async function answerAssigned(req, res, { role, scopeId, teacherId }, label) {
  const expected = req.body.expectedCurrentTeacherId;
  const assignment = await assignRole({
    role,
    scopeId,
    teacherId,
    expectedCurrentTeacherId: expected !== undefined ? (sanitizeToObjectId(expected) || null) : undefined,
    actor: getActor(req),
    reason: sanitizeToString(req.body.reason)
  });
  res.json({ ok: true, message: `${label} assigned successfully.`, assignment });
}

async function answerRemoved(req, res, { role, scopeId }, label, defaultReason) {
  const assignment = await endRole({ role, scopeId, actor: getActor(req), reason: sanitizeToString(req.body.reason) || defaultReason });
  res.json({ ok: true, message: `${label} removed successfully.`, assignment });
}

/** The id of the class in the address, when it is in the caller's scope. Null when the refusal has already been sent. */
async function classInScope(req, res) {
  const refuse = (status, body) => { res.status(status).json(body); return null; };
  const classId = sanitizeToObjectId(req.params.classId);
  if (!classId) return refuse(400, { error: 'Invalid class ID' });
  const classDoc = await M.Class.findById(classId).lean();
  if (!classDoc) return refuse(404, { error: 'Class not found' });
  if (!assertInScope(req, classDoc.deptId)) return refuse(403, { error: 'Access denied: class department is outside your assigned scope', code: 'FORBIDDEN' });
  return classId;
}

/** Passes every error on; one that carries no status of its own is also written to the server log. */
const logUnplanned = handler => asyncHandler(async (req, res) => {
  try {
    await handler(req, res);
  } catch (err) {
    if (!err.status) console.error(`[${req.method} ${req.baseUrl}${req.route?.path || req.path} error]:`, err);
    throw err;
  }
});

const assignAdvisor = (role, label, teacherMissing) => logUnplanned(async (req, res) => {
  const scopeId = await classInScope(req, res);
  if (!scopeId) return;
  const teacherId = sanitizeToObjectId(req.body.teacherId);
  if (!teacherId) return res.status(400).json({ error: teacherMissing });
  await answerAssigned(req, res, { role, scopeId, teacherId }, label);
});

const removeAdvisor = (role, label, defaultReason) => logUnplanned(async (req, res) => {
  const scopeId = await classInScope(req, res);
  if (scopeId) await answerRemoved(req, res, { role, scopeId }, label, defaultReason);
});

/**
 * PUT /api/roles/departments/:deptId/:role
 * Assign / replace department-level role
 */
router.put('/departments/:deptId/:role', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['PUT /departments/:deptId/:role']), confirmPassword('roles'), asyncHandler(async (req, res, next) => {
  try {
    const deptId = sanitizeToObjectId(req.params.deptId);
    const role = sanitizeToString(req.params.role);
    if (!deptId) return res.status(400).json({ error: 'Invalid department ID' });

    if (!assertInScope(req, deptId)) {
      return res.status(403).json({ error: 'Access denied: department is outside your assigned scope', code: 'FORBIDDEN' });
    }

    // Permission Matrix: Super Admin can only assign ttCoordinator, placementCoordinator
    if (!req.user.isSudoAdmin && !['ttCoordinator', 'secondaryTtCoordinator', 'placementCoordinator'].includes(role)) {
      return res.status(403).json({
        error: `Super Admins cannot assign or modify "${role}". Only Sudo Admin can manage HODs and Super Admins.`,
        code: 'FORBIDDEN'
      });
    }

    const teacherId = sanitizeToObjectId(req.body.teacherId);
    if (!teacherId) return res.status(400).json({ error: 'Faculty member ID is required', code: 'TEACHER_REQUIRED' });

    // Self-grant guard
    if (!req.user.isSudoAdmin && String(teacherId) === String(req.user._id)) {
      return res.status(403).json({
        error: 'Administrators cannot assign roles to themselves.',
        code: 'SELF_GRANT_FORBIDDEN'
      });
    }

    await answerAssigned(req, res, { role, scopeId: deptId, teacherId }, DEPT_ROLE_NAMES[role] || role);
  } catch (err) {
    if (err.status) {
      return next(err);
    }
    console.error('[PUT /api/roles/departments/:deptId/:role error]:', err);
    return next(err);
  }
}));

/**
 * DELETE /api/roles/departments/:deptId/:role
 * Remove department-level role
 */
router.delete('/departments/:deptId/:role', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['DELETE /departments/:deptId/:role']), confirmPassword('roles'), asyncHandler(async (req, res, next) => {
  try {
    const deptId = sanitizeToObjectId(req.params.deptId);
    const role = sanitizeToString(req.params.role);
    if (!deptId) return res.status(400).json({ error: 'Invalid department ID' });

    if (!assertInScope(req, deptId)) {
      return res.status(403).json({ error: 'Access denied: department is outside your assigned scope', code: 'FORBIDDEN' });
    }

    if (!req.user.isSudoAdmin && !['ttCoordinator', 'secondaryTtCoordinator', 'placementCoordinator'].includes(role)) {
      return res.status(403).json({
        error: `Super Admins cannot remove "${role}". Only Sudo Admin can manage HODs and Super Admins.`,
        code: 'FORBIDDEN'
      });
    }

    await answerRemoved(req, res, { role, scopeId: deptId }, DEPT_ROLE_NAMES[role] || role, 'Removed by admin');
  } catch (err) {
    if (err.status) {
      return next(err);
    }
    console.error('[DELETE /api/roles/departments/:deptId/:role error]:', err);
    return next(err);
  }
}));

/**
 * GET /api/roles/departments/:deptId/advisors
 * Drawer: returns classes and advisors for a department
 */
router.get('/departments/:deptId/advisors', authMiddleware, requirePage('admin', 'view', { tab: 'roles' }), validate(S['GET /departments/:deptId/advisors']), asyncHandler(async (req, res, next) => {
  try {
    const deptId = sanitizeToObjectId(req.params.deptId);
    if (!deptId) return res.status(400).json({ error: 'Invalid department ID' });

    if (!assertInScope(req, deptId)) {
      return res.status(403).json({ error: 'Access denied: department is outside your assigned scope', code: 'FORBIDDEN' });
    }

    const classes = await M.Class.find({ deptId })
      .populate('advisorTeacherId', 'fullName employeeNo designation trackId')
      .populate('secondaryAdvisorTeacherId', 'fullName employeeNo designation trackId')
      .sort({ academicYear: -1, year: 1, section: 1 })
      .lean();

    res.json(classes.map(c => ({
      _id: c._id,
      name: c.name || `${c.year} ${c.deptCode || ''} ${c.section || ''}`.trim(),
      year: c.year,
      section: c.section,
      batch: c.batch,
      academicYear: c.academicYear,
      advisor: c.advisorTeacherId ? {
        _id: c.advisorTeacherId._id,
        fullName: c.advisorTeacherId.fullName,
        employeeNo: c.advisorTeacherId.employeeNo,
        designation: c.advisorTeacherId.designation
      } : null,
      secondaryAdvisor: c.secondaryAdvisorTeacherId ? {
        _id: c.secondaryAdvisorTeacherId._id,
        fullName: c.secondaryAdvisorTeacherId.fullName,
        employeeNo: c.secondaryAdvisorTeacherId.employeeNo,
        designation: c.secondaryAdvisorTeacherId.designation
      } : null
    })));
  } catch (err) {
    if (err.status === 403) return next(err);
    console.error('[GET /api/roles/departments/:deptId/advisors error]:', err);
    return next(err);
  }
}));

/**
 * PUT /api/roles/classes/:classId/advisor
 * Assign / replace class advisor
 */
router.put('/classes/:classId/advisor', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['PUT /classes/:classId/advisor']), confirmPassword('roles'), assignAdvisor('classAdvisor', 'Class advisor', 'Advisor faculty member ID is required'));

/**
 * DELETE /api/roles/classes/:classId/advisor
 * Remove class advisor
 */
router.delete('/classes/:classId/advisor', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['DELETE /classes/:classId/advisor']), confirmPassword('roles'), removeAdvisor('classAdvisor', 'Class advisor', 'Removed advisor'));

/**
 * PUT /api/roles/classes/:classId/secondary-advisor
 * Assign / replace secondary class advisor (optional)
 */
router.put('/classes/:classId/secondary-advisor', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['PUT /classes/:classId/secondary-advisor']), confirmPassword('roles'), assignAdvisor('secondaryClassAdvisor', 'Secondary class advisor', 'Secondary advisor faculty member ID is required'));

/**
 * DELETE /api/roles/classes/:classId/secondary-advisor
 * Remove secondary class advisor (optional)
 */
router.delete('/classes/:classId/secondary-advisor', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['DELETE /classes/:classId/secondary-advisor']), confirmPassword('roles'), removeAdvisor('secondaryClassAdvisor', 'Secondary class advisor', 'Removed secondary advisor'));

/**
 * GET /api/roles/wardens
 * Sudo only: lists hostel blocks and wardens
 */
router.get('/wardens', authMiddleware, requirePage('admin', 'view', { tab: 'roles' }), validate(S['GET /wardens']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user.isSudoAdmin) {
      return res.status(403).json({ error: 'Only Sudo Admin can view hostel wardens.', code: 'FORBIDDEN' });
    }
    if (await isHostelPortalHidden()) {
      return res.status(403).json({ error: 'Hostel management portal is currently hidden.', code: 'PORTAL_HIDDEN' });
    }

    const hostels = await M.Hostel.find().sort({ code: 1 }).lean();
    const blocks = await M.Block.find().sort({ code: 1 }).lean();
    const blockIds = blocks.map(b => b._id);

    const activeAssignments = await M.RoleAssignment.find({
      scopeId: { $in: blockIds },
      role: 'warden',
      active: true
    }).populate('teacherId', 'fullName employeeNo department gender').lean();

    const result = hostels.map(h => {
      const hBlocks = blocks.filter(b => String(b.hostelId) === String(h._id)).map(b => {
        const assign = activeAssignments.find(a => String(a.scopeId) === String(b._id));
        return {
          _id: b._id,
          code: b.code,
          name: b.name,
          floors: b.floors,
          warden: assign ? {
            teacherId: assign.teacherId?._id || assign.teacherId,
            fullName: assign.teacherName,
            department: assign.teacherId?.department || '',
            gender: assign.teacherId?.gender || ''
          } : null
        };
      });

      return {
        _id: h._id,
        code: h.code,
        name: h.name,
        gender: h.gender,
        blocks: hBlocks
      };
    });

    res.json(result);
  } catch (err) {
    console.error('[GET /api/roles/wardens error]:', err);
    return next(err);
  }
}));

/**
 * PUT /api/roles/blocks/:blockId/warden
 * Sudo only: assigns hostel block warden
 */
router.put('/blocks/:blockId/warden', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['PUT /blocks/:blockId/warden']), confirmPassword('roles'), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user.isSudoAdmin) {
      return res.status(403).json({ error: 'Only Sudo Admin can assign hostel wardens.', code: 'FORBIDDEN' });
    }
    if (await isHostelPortalHidden()) {
      return res.status(403).json({ error: 'Hostel management portal is currently hidden.', code: 'PORTAL_HIDDEN' });
    }

    const blockId = sanitizeToObjectId(req.params.blockId);
    const teacherId = sanitizeToObjectId(req.body.teacherId);
    if (!blockId || !teacherId) return res.status(400).json({ error: 'Block ID and Teacher ID are required' });

    await answerAssigned(req, res, { role: 'warden', scopeId: blockId, teacherId }, 'Hostel block warden');
  } catch (err) {
    if (err.status) {
      return next(err);
    }
    console.error('[PUT /api/roles/blocks/:blockId/warden error]:', err);
    return next(err);
  }
}));

/**
 * DELETE /api/roles/blocks/:blockId/warden
 * Sudo only: removes hostel block warden
 */
router.delete('/blocks/:blockId/warden', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['DELETE /blocks/:blockId/warden']), confirmPassword('roles'), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user.isSudoAdmin) {
      return res.status(403).json({ error: 'Only Sudo Admin can remove hostel wardens.', code: 'FORBIDDEN' });
    }
    if (await isHostelPortalHidden()) {
      return res.status(403).json({ error: 'Hostel management portal is currently hidden.', code: 'PORTAL_HIDDEN' });
    }

    const blockId = sanitizeToObjectId(req.params.blockId);
    if (!blockId) return res.status(400).json({ error: 'Invalid block ID' });

    await answerRemoved(req, res, { role: 'warden', scopeId: blockId }, 'Hostel block warden', 'Removed warden');
  } catch (err) {
    if (err.status) {
      return next(err);
    }
    console.error('[DELETE /api/roles/blocks/:blockId/warden error]:', err);
    return next(err);
  }
}));

/**
 * GET /api/roles/staff
 * College-wide staff list for Principal and Warden assignments
 */
router.get('/staff', authMiddleware, requirePage('admin', 'view', { tab: 'roles' }), validate(S['GET /staff']), asyncHandler(async (req, res, next) => {
  try {
    const targetRole = sanitizeToString(req.query.role);
    const requiredGender = sanitizeToString(req.query.gender);

    if (targetRole === 'warden' && await isHostelPortalHidden()) {
      return res.status(403).json({ error: 'Hostel management portal is currently hidden.', code: 'PORTAL_HIDDEN' });
    }

    const match = { active: { $ne: false } };
    if (requiredGender) match.gender = requiredGender;

    const teachers = await M.Teacher.find(match)
      .select('fullName employeeNo designation department deptId gender pageRights specials')
      .sort({ fullName: 1 })
      .lean();

    const teacherIds = teachers.map(t => t._id);
    const activeAssignments = await M.RoleAssignment.find({
      teacherId: { $in: teacherIds },
      active: true
    }).lean();

    const staffWithRoles = teachers.map(t => {
      const tIdStr = String(t._id);
      const rolesHeld = activeAssignments
        .filter(a => String(a.teacherId) === tIdStr)
        .map(a => a.role);

      let isEligible = true;
      if (targetRole === 'warden' && rolesHeld.includes('warden')) {
        isEligible = false;
      }
      if (targetRole === 'principal' && t.pageRights?.accessRole === 'sudoAdmin') {
        isEligible = true; // Sudo can be Principal or faculty
      }

      return {
        _id: t._id,
        fullName: t.fullName,
        employeeNo: t.employeeNo,
        designation: t.designation,
        department: t.department,
        deptId: t.deptId,
        gender: t.gender,
        rolesHeld,
        isEligible
      };
    });

    res.json(staffWithRoles);
  } catch (err) {
    console.error('[GET /api/roles/staff error]:', err);
    return next(err);
  }
}));

/**
 * GET /api/roles/institution
 * Returns institutional summary: Principal, Sudo Admins, Super Admins, Sub-Admins
 */
router.get('/institution', authMiddleware, requirePage('admin', 'view', { tab: 'roles' }), validate(S['GET /institution']), asyncHandler(async (req, res, next) => {
  try {
    // Current Principal
    const principalAssignment = await M.RoleAssignment.findOne({ role: 'principal', active: true }).lean();
    let principal = null;
    if (principalAssignment) {
      const teacher = await M.Teacher.findById(principalAssignment.teacherId).select('fullName email employeeNo department deptId').lean();
      principal = {
        teacherId: principalAssignment.teacherId,
        fullName: principalAssignment.teacherName || teacher?.fullName,
        trackId: principalAssignment.teacherTrackId,
        email: teacher?.email,
        employeeNo: teacher?.employeeNo,
        department: teacher?.department,
        deptId: teacher?.deptId,
        from: principalAssignment.from
      };
    }

    // Sudo Admins
    const sudoAdmins = await M.Teacher.find({
      $or: [{ 'pageRights.accessRole': 'sudoAdmin' }, { isSudoAdmin: true }],
      active: { $ne: false }
    }).select('fullName employeeNo department email').lean();

    // Super Admins
    const superAssignments = await M.RoleAssignment.find({ role: 'superAdmin', active: true }).lean();
    const superAdmins = superAssignments.map(sa => ({
      teacherId: sa.teacherId,
      name: sa.teacherName,
      trackId: sa.teacherTrackId,
      deptId: sa.deptId,
      from: sa.from
    }));

    // Sub-Admins count
    const subAdminCount = await M.Teacher.countDocuments({
      'pageRights.grants.0': { $exists: true },
      active: { $ne: false }
    });

    res.json({
      ok: true,
      principal,
      sudoAdmins,
      superAdmins,
      subAdminCount
    });
  } catch (err) {
    console.error('[GET /api/roles/institution error]:', err);
    return next(err);
  }
}));

/**
 * PUT /api/roles/principal
 * Sudo only: appoints institutional Principal
 */
router.put('/principal', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['PUT /principal']), confirmPassword('roles'), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user.isSudoAdmin) {
      return res.status(403).json({ error: 'Only Sudo Admin can appoint Principal.', code: 'FORBIDDEN' });
    }

    const teacherId = sanitizeToObjectId(req.body.teacherId);
    if (!teacherId) return res.status(400).json({ error: 'Faculty member ID is required' });

    const expectedCurrentTeacherId = req.body.expectedCurrentTeacherId !== undefined
      ? (sanitizeToObjectId(req.body.expectedCurrentTeacherId) || null)
      : undefined;

    const assignment = await assignRole({
      role: 'principal',
      scopeId: null,
      teacherId,
      expectedCurrentTeacherId,
      actor: getActor(req),
      reason: sanitizeToString(req.body.reason)
    });

    res.json({
      ok: true,
      message: 'Principal appointed successfully.',
      assignment
    });
  } catch (err) {
    if (err.status) {
      return next(err);
    }
    console.error('[PUT /api/roles/principal error]:', err);
    return next(err);
  }
}));

/**
 * PUT /api/roles/super-admin/bulk-toggle
 * Sudo only: enables or disables bulk upload permission for a Super Admin
 */
router.put('/super-admin/bulk-toggle', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['PUT /super-admin/bulk-toggle']), confirmPassword('roles'), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user.isSudoAdmin) {
      return res.status(403).json({ error: 'Only Sudo Admin can configure bulk upload permissions for Super Admins.', code: 'FORBIDDEN' });
    }

    const teacherId = sanitizeToObjectId(req.body.teacherId);
    const enabled = Boolean(req.body.enabled);
    if (!teacherId) return res.status(400).json({ error: 'Teacher ID is required' });

    const teacher = await M.Teacher.findById(teacherId);
    if (!teacher) return res.status(404).json({ error: 'Teacher not found' });

    let grants = teacher.pageRights?.grants || [];
    let bulkGrant = grants.find(g => g.page === 'bulk');
    if (bulkGrant) {
      bulkGrant.enabled = enabled;
    } else {
      grants.push({
        page: 'bulk',
        module: '-dept',
        scope: 'department',
        deptId: teacher.deptId,
        dept: teacher.department,
        actions: ['view', 'create'],
        enabled: enabled
      });
    }

    teacher.pageRights = {
      ...teacher.pageRights,
      version: (teacher.pageRights?.version || 0) + 1,
      grants
    };
    teacher.accessVersion = (teacher.accessVersion || 0) + 1;
    await teacher.save();

    const actor = getActor(req);
    await recordRoleHistory({
      deptId: teacher.deptId || null,
      scopeType: 'department',
      scopeId: teacher.deptId || null,
      scopeName: teacher.department || '',
      actionType: 'permission',
      role: 'bulkUpload',
      teacherId: teacher._id,
      teacherTrackId: teacher.trackId || '',
      teacherName: teacher.fullName || '',
      summary: `${enabled ? 'Enabled' : 'Disabled'} Bulk upload permission for ${teacher.fullName}`,
      actorTrackId: actor.trackId,
      actorName: actor.name
    });

    await logAction(
      req.user.trackId,
      req.user.name,
      req.user.role,
      'Super Admin Bulk Permission Changed',
      `${enabled ? 'Enabled' : 'Disabled'} bulk upload permission for Super Admin ${teacher.fullName}`,
      'admin',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'admin', subType: 'role-assign', teacherId, bulkEnabled: enabled }
    );

    res.json({
      ok: true,
      message: `Bulk upload permissions ${enabled ? 'enabled' : 'disabled'} for ${teacher.fullName}.`,
      bulkEnabled: enabled
    });
  } catch (err) {
    console.error('[PUT /api/roles/super-admin/bulk-toggle error]:', err);
    return next(err);
  }
}));

/**
 * GET /api/roles/history
 * Returns role history logs
 */
router.get('/history', authMiddleware, requirePage('admin', 'view', { tab: 'roles' }), validate(S['GET /history']), asyncHandler(async (req, res, next) => {
  try {
    const query = {};
    if (!req.user.isSudoAdmin) {
      const userDeptId = req.access?.pages?.admin?.deptId || req.user.deptId;
      if (!userDeptId) return res.json([]);
      query.deptId = userDeptId;
    } else if (req.query.deptId) {
      const dId = sanitizeToObjectId(req.query.deptId);
      if (dId) query.deptId = dId;
    }

    if (req.query.role) query.role = sanitizeToString(req.query.role);

    const historyRows = (M.RoleHistory && typeof M.RoleHistory.find === 'function')
      ? await M.RoleHistory.find(query).sort({ createdAt: -1 }).limit(100).lean().catch(() => [])
      : [];
    const assignmentRows = await M.RoleAssignment.find(query)
      .sort({ updatedAt: -1, createdAt: -1 })
      .limit(100)
      .lean();

    const history = mergeDepartmentHistory({
      dept: null,
      roleHistoryRows: historyRows,
      allAssignments: assignmentRows,
      logRows: [],
      teacherNames: []
    });

    res.json(history);
  } catch (err) {
    console.error('[GET /api/roles/history error]:', err);
    return next(err);
  }
}));

/**
 * GET /api/roles/grants
 * Returns privileged staff / sub-admin grants for a teacher or department
 */
router.get('/grants', authMiddleware, requirePage('admin', 'view', { tab: 'roles' }), validate(S['GET /grants']), asyncHandler(async (req, res, next) => {
  try {
    const teacherId = req.query.teacherId ? sanitizeToObjectId(req.query.teacherId) : null;
    const deptId = req.query.deptId ? sanitizeToObjectId(req.query.deptId) : null;

    let query = {};
    if (teacherId) {
      query._id = teacherId;
      if (!req.user.isSudoAdmin) {
        const userDeptId = req.scope?.deptId || req.access?.pages?.admin?.deptId || req.user.deptId;
        if (!userDeptId) {
          return res.status(403).json({ error: 'Department scope is required', code: 'FORBIDDEN' });
        }
        query.deptId = userDeptId;
      }
    } else if (deptId) {
      if (!assertInScope(req, deptId)) {
        return res.status(403).json({ error: 'Access denied: department is outside your assigned scope', code: 'FORBIDDEN' });
      }
      query.deptId = deptId;
      query['pageRights.grants.0'] = { $exists: true };
    } else if (!req.user.isSudoAdmin) {
      const userDeptId = req.access?.pages?.admin?.deptId || req.user.deptId;
      if (!userDeptId) return res.json([]);
      query.deptId = userDeptId;
      query['pageRights.grants.0'] = { $exists: true };
    } else {
      query['pageRights.grants.0'] = { $exists: true };
    }

    const teachers = await M.Teacher.find(query)
      .select('fullName employeeNo designation department deptId pageRights accessVersion')
      .lean();

    const result = teachers.map(t => ({
      teacherId: t._id,
      fullName: t.fullName,
      employeeNo: t.employeeNo,
      designation: t.designation,
      department: t.department,
      deptId: t.deptId,
      accessRole: t.pageRights?.accessRole || 'none',
      grants: t.pageRights?.grants || []
    }));

    res.json(result);
  } catch (err) {
    if (err.status === 403) return next(err);
    console.error('[GET /api/roles/grants error]:', err);
    return next(err);
  }
}));

/**
 * POST /api/roles/grants
 * Add privileged staff / sub-admin grant
 */
router.post('/grants', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['POST /grants']), confirmPassword('roles'), asyncHandler(async (req, res, next) => {
  try {
    const { teacherId, page, module = '*', scope = 'department', actions = ['view'], tabActions, validFrom, validTo, reason } = req.body;
    const tId = sanitizeToObjectId(teacherId);
    if (!tId) return res.status(400).json({ error: 'Faculty member ID is required', code: 'TEACHER_REQUIRED' });
    if (!page) return res.status(400).json({ error: 'Page key is required', code: 'PAGE_REQUIRED' });

    const teacher = await M.Teacher.findById(tId);
    if (!teacher) return res.status(404).json({ error: 'Faculty member not found', code: 'TEACHER_NOT_FOUND' });

    // 1. Reject self-grants (compare _id and trackId)
    if (
      String(teacher._id) === String(req.user._id) ||
      (req.user.trackId && teacher.trackId && String(teacher.trackId) === String(req.user.trackId))
    ) {
      return res.status(403).json({
        error: 'Cannot grant privileges to yourself.',
        code: 'SELF_GRANT_FORBIDDEN'
      });
    }

    const normalizedPage = sanitizeToString(page).toLowerCase();
    const normalizedActions = Array.isArray(actions) ? actions.map(a => sanitizeToString(a).toLowerCase()).filter(Boolean) : ['view'];
    const DELEGABLE_PAGES = ['admin', 'manage', 'export', 'timetable'];

    // 2. Allow only fixed list of delegable pages; never *, control, settings, logs, bulk
    if (!req.user.isSudoAdmin) {
      const regTabs = PAGE_REGISTRY[normalizedPage]?.tabs || [];
      const callerGrant = req.access?.pages?.[normalizedPage];
      const callerDeptId = req.access?.pages?.admin?.deptId || req.user.deptId;
      if (!callerDeptId || String(teacher.deptId) !== String(callerDeptId)) {
        return res.status(403).json({
          error: 'Super Admins can only grant privileges to faculty in their own department.',
          code: 'CROSS_DEPT_FORBIDDEN'
        });
      }
      if (isSudoAdmin(teacher) || isSuperAdmin(teacher) || isPrincipalUser(teacher)) {
        return res.status(403).json({
          error: 'Cannot grant or modify privileges of Sudo Admin, Super Admin, or Principal.',
          code: 'PROTECTED_TIER_FORBIDDEN'
        });
      }
      if (scope !== 'department') {
        return res.status(403).json({
          error: 'Super Admins can only grant department-scoped access.',
          code: 'SCOPE_FORBIDDEN'
        });
      }
      if (!DELEGABLE_PAGES.includes(normalizedPage)) {
        return res.status(403).json({
          error: `Page '${normalizedPage}' cannot be delegated by non-Sudo administrators.`,
          code: 'PAGE_DELEGATION_FORBIDDEN'
        });
      }
      if (!callerGrant) {
        return res.status(403).json({
          error: `Privilege ceiling exceeded: You do not hold access to page '${normalizedPage}'.`,
          code: 'PRIVILEGE_CEILING_EXCEEDED'
        });
      }
      const callerActions = Array.isArray(callerGrant.actions) ? callerGrant.actions : [];
      const callerRawTabs = Array.isArray(callerGrant.allowedTabs) && callerGrant.allowedTabs.length
        ? callerGrant.allowedTabs
        : parseAllowedTabs(normalizedPage, callerGrant.module || '*');
      const callerAllowedTabs = callerRawTabs.includes('*')
        ? (regTabs.length ? [...regTabs] : ['*'])
        : callerRawTabs.map(t => String(t).toLowerCase());
      const callerHasAllTabs = regTabs.length ? regTabs.every(t => callerAllowedTabs.includes(t)) : callerAllowedTabs.includes('*');

      const callerHasWildcardAction = callerActions.includes('*');
      for (const act of normalizedActions) {
        if (act === '*' && !callerHasWildcardAction) {
          return res.status(403).json({ error: 'Cannot delegate wildcard action', code: 'PRIVILEGE_CEILING_EXCEEDED' });
        }
        if (!callerHasWildcardAction && !callerActions.includes(act)) {
          return res.status(403).json({
            error: `Privilege ceiling exceeded: You do not hold action '${act}' on page '${normalizedPage}'.`,
            code: 'PRIVILEGE_CEILING_EXCEEDED'
          });
        }
      }

      // A3: Cap module and allowedTabs strictly to caller's held tabs
      const explicitModule = req.body.module !== undefined ? sanitizeToString(req.body.module) : null;
      if (explicitModule) {
        if (explicitModule === '*' && !callerHasAllTabs) {
          return res.status(403).json({
            error: `Privilege ceiling exceeded: Cannot grant wildcard module on '${normalizedPage}' when your tab access is restricted.`,
            code: 'PRIVILEGE_CEILING_EXCEEDED'
          });
        }
        if (explicitModule !== '*') {
          const requestedTabs = parseAllowedTabs(normalizedPage, explicitModule);
          for (const rt of requestedTabs) {
            if (!callerHasAllTabs && !callerAllowedTabs.includes(rt)) {
              return res.status(403).json({
                error: `Privilege ceiling exceeded: You do not hold tab '${rt}' on page '${normalizedPage}'.`,
                code: 'PRIVILEGE_CEILING_EXCEEDED'
              });
            }
          }
          // Reject explicit unheld +tab tokens even if parseAllowedTabs ignored unknown tokens
          for (const tok of explicitModule.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)) {
            if (tok.startsWith('+')) {
              const tName = (PAGE_REGISTRY[normalizedPage]?.tabAliases?.[tok.slice(1)]) || tok.slice(1);
              if (!callerHasAllTabs && !callerAllowedTabs.includes(tName)) {
                return res.status(403).json({
                  error: `Privilege ceiling exceeded: You do not hold tab '${tName}' on page '${normalizedPage}'.`,
                  code: 'PRIVILEGE_CEILING_EXCEEDED'
                });
              }
            }
          }
        }
      }

      if (tabActions && typeof tabActions === 'object') {
        for (const [tabKey, tabActs] of Object.entries(tabActions)) {
          const cleanTab = sanitizeToString(tabKey).toLowerCase();
          if (!callerHasAllTabs && !callerAllowedTabs.includes(cleanTab)) {
            return res.status(403).json({
              error: `Privilege ceiling exceeded: You do not hold tab '${cleanTab}' on page '${normalizedPage}'.`,
              code: 'PRIVILEGE_CEILING_EXCEEDED'
            });
          }
          const callerTabActs = (callerGrant.tabActions && Array.isArray(callerGrant.tabActions[cleanTab]))
            ? callerGrant.tabActions[cleanTab]
            : callerActions;
          const tabHasWildcard = callerTabActs.includes('*');
          for (const tAct of (Array.isArray(tabActs) ? tabActs : [])) {
            const cleanAct = sanitizeToString(tAct).toLowerCase();
            if ((cleanAct === '*' && !tabHasWildcard) || (!tabHasWildcard && !callerTabActs.includes(cleanAct))) {
              return res.status(403).json({
                error: `Privilege ceiling exceeded: You do not hold action '${cleanAct}' on tab '${cleanTab}'.`,
                code: 'PRIVILEGE_CEILING_EXCEEDED'
              });
            }
          }
        }
      }
      if (!validTo) {
        return res.status(400).json({
          error: 'An expiration date (validTo) is required for Super Admin delegation (max 90 days).',
          code: 'VALID_TO_REQUIRED'
        });
      }
      const maxDays = 90;
      const validToDate = new Date(validTo);
      const now = Date.now();
      if (isNaN(validToDate.getTime()) || validToDate.getTime() - now > maxDays * 24 * 60 * 60 * 1000) {
        return res.status(400).json({
          error: `Delegation period exceeds maximum of ${maxDays} days.`,
          code: 'MAX_DELEGATION_EXCEEDED'
        });
      }
    }

    // Compute capped module & allowedTabs to persist on the grant
    let persistedModule = sanitizeToString(module) || '*';
    let persistedAllowedTabs = parseAllowedTabs(normalizedPage, persistedModule);
    if (!req.user.isSudoAdmin) {
      const regTabs = PAGE_REGISTRY[normalizedPage]?.tabs || [];
      const callerGrant = req.access?.pages?.[normalizedPage];
      const callerRawTabs = Array.isArray(callerGrant?.allowedTabs) && callerGrant.allowedTabs.length
        ? callerGrant.allowedTabs
        : parseAllowedTabs(normalizedPage, callerGrant?.module || '*');
      const callerTabs = callerRawTabs.includes('*')
        ? (regTabs.length ? [...regTabs] : ['*'])
        : callerRawTabs.map(t => String(t).toLowerCase());
      const callerHasAllTabs = regTabs.length ? regTabs.every(t => callerTabs.includes(t)) : callerTabs.includes('*');
      if (!callerHasAllTabs) {
        persistedAllowedTabs = persistedAllowedTabs.includes('*')
          ? callerTabs
          : persistedAllowedTabs.filter(t => callerTabs.includes(t));
        persistedModule = persistedAllowedTabs.length
          ? persistedAllowedTabs.map(t => `+${t}`).join(',')
          : '+__none__';
      }
    }

    const grantDoc = {
      _id: new (require('mongoose').Types.ObjectId)(),
      page: normalizedPage,
      module: persistedModule,
      allowedTabs: persistedAllowedTabs,
      scope: req.user.isSudoAdmin ? (['institution', 'department'].includes(scope) ? scope : 'department') : 'department',
      deptId: teacher.deptId || null,
      dept: teacher.department || '',
      actions: normalizedActions,
      tabActions: tabActions || null,
      enabled: true,
      validFrom: validFrom ? new Date(validFrom) : new Date(),
      validTo: validTo ? new Date(validTo) : null,
      source: req.user.isSudoAdmin ? 'sudo' : 'superAdmin',
      grantedBy: {
        trackId: req.user.trackId || String(req.user._id),
        name: req.user.fullName || req.user.name || req.user.username
      },
      grantedAt: new Date()
    };

    let pr = teacher.pageRights || { accessRole: 'none', version: 0, grants: [] };
    if (!Array.isArray(pr.grants)) pr.grants = [];

    pr.grants.push(grantDoc);
    if (pr.accessRole === 'none') {
      pr.accessRole = 'subAdmin';
    }
    pr.version = (pr.version || 0) + 1;

    teacher.pageRights = { ...pr };
    teacher.markModified('pageRights');
    teacher.accessVersion = (teacher.accessVersion || 0) + 1;
    await teacher.save();

    const actor = getActor(req);
    await recordRoleHistory({
      deptId: teacher.deptId || null,
      scopeType: grantDoc.scope === 'institution' ? 'institution' : 'department',
      scopeId: teacher.deptId || null,
      scopeName: teacher.department || '',
      actionType: 'granted',
      role: 'subAdmin',
      teacherId: teacher._id,
      teacherTrackId: teacher.trackId || '',
      teacherName: teacher.fullName || '',
      summary: `Delegated ${grantDoc.page} (${grantDoc.actions.join(', ')}) to ${teacher.fullName}`,
      reason: sanitizeToString(reason) || '',
      actorTrackId: actor.trackId,
      actorName: actor.name
    });

    await logAction(
      req.user.trackId,
      req.user.name,
      req.user.role,
      'Privileged Staff Grant Added',
      `Granted ${grantDoc.page} (${grantDoc.actions.join(', ')}) to ${teacher.fullName}`,
      'admin',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'admin', subType: 'role-assign', teacherId: teacher._id, page: grantDoc.page, actions: grantDoc.actions }
    );

    res.status(201).json({
      ok: true,
      message: `Privileges granted to ${teacher.fullName}.`,
      grant: grantDoc
    });
  } catch (err) {
    console.error('[POST /api/roles/grants error]:', err);
    return next(err);
  }
}));

/**
 * DELETE /api/roles/grants/:teacherId/:grantId
 * Revoke privileged staff / sub-admin grant
 */
router.delete('/grants/:teacherId/:grantId', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['DELETE /grants/:teacherId/:grantId']), confirmPassword('roles'), asyncHandler(async (req, res, next) => {
  try {
    const tId = sanitizeToObjectId(req.params.teacherId);
    const grantId = req.params.grantId;
    if (!tId || !grantId) return res.status(400).json({ error: 'Teacher ID and Grant ID are required' });

    const teacher = await M.Teacher.findById(tId);
    if (!teacher) return res.status(404).json({ error: 'Faculty member not found' });

    if (
      String(teacher._id) === String(req.user._id) ||
      (req.user.trackId && teacher.trackId && String(teacher.trackId) === String(req.user.trackId))
    ) {
      return res.status(403).json({ error: 'Cannot revoke your own privileges', code: 'SELF_GRANT_FORBIDDEN' });
    }

    let pr = teacher.pageRights || { accessRole: 'none', version: 0, grants: [] };
    const targetGrant = (pr.grants || []).find(g => String(g._id) === String(grantId));
    if (!targetGrant) {
      return res.status(404).json({ error: 'Grant not found on teacher record' });
    }

    if (!req.user.isSudoAdmin) {
      const callerDeptId = req.access?.pages?.admin?.deptId || req.user.deptId;
      if (!callerDeptId || String(teacher.deptId) !== String(callerDeptId)) {
        return res.status(403).json({ error: 'Access denied: cannot modify faculty outside own department', code: 'FORBIDDEN' });
      }
      if (isSudoAdmin(teacher) || isSuperAdmin(teacher) || isPrincipalUser(teacher)) {
        return res.status(403).json({ error: 'Cannot revoke privileges from Sudo Admin, Super Admin, or Principal', code: 'PROTECTED_TIER_FORBIDDEN' });
      }
      if (targetGrant.source !== 'superAdmin') {
        return res.status(403).json({ error: 'Non-Sudo administrators can only revoke grants issued at the Super Admin tier', code: 'GRANT_SOURCE_FORBIDDEN' });
      }
      const targetPage = String(targetGrant.page || '').toLowerCase();
      if (!req.access?.pages?.[targetPage]) {
        return res.status(403).json({ error: `Privilege ceiling exceeded: page '${targetPage}' not held`, code: 'PRIVILEGE_CEILING_EXCEEDED' });
      }
    }

    const initialLen = (pr.grants || []).length;
    pr.grants = (pr.grants || []).filter(g => String(g._id) !== String(grantId));

    if (pr.grants.length === initialLen) {
      return res.status(404).json({ error: 'Grant not found on teacher record' });
    }

    const liveGrants = pr.grants.filter(g => g.enabled);
    if (liveGrants.length === 0 && pr.accessRole === 'subAdmin') {
      pr.accessRole = 'none';
    }
    pr.version = (pr.version || 0) + 1;

    teacher.pageRights = { ...pr };
    teacher.markModified('pageRights');
    teacher.accessVersion = (teacher.accessVersion || 0) + 1;
    await teacher.save();

    const actor = getActor(req);
    await recordRoleHistory({
      deptId: teacher.deptId || null,
      scopeType: targetGrant.scope === 'institution' ? 'institution' : 'department',
      scopeId: teacher.deptId || null,
      scopeName: teacher.department || '',
      actionType: 'revoked',
      role: 'subAdmin',
      teacherId: teacher._id,
      teacherTrackId: teacher.trackId || '',
      teacherName: teacher.fullName || '',
      summary: `Revoked ${targetGrant.page} delegation from ${teacher.fullName}`,
      actorTrackId: actor.trackId,
      actorName: actor.name
    });

    await logAction(
      req.user.trackId,
      req.user.name,
      req.user.role,
      'Privileged Staff Grant Revoked',
      `Revoked grant from ${teacher.fullName}`,
      'admin',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'admin', subType: 'role-remove', teacherId: teacher._id, grantId }
    );

    res.json({
      ok: true,
      message: `Grant revoked from ${teacher.fullName}.`
    });
  } catch (err) {
    console.error('[DELETE /api/roles/grants error]:', err);
    return next(err);
  }
}));

/**
 * PATCH /api/roles/grants/:teacherId/:grantId
 * Extend or update an active sub-admin grant
 */
router.patch('/grants/:teacherId/:grantId', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['PATCH /grants/:teacherId/:grantId']), confirmPassword('roles'), asyncHandler(async (req, res, next) => {
  try {
    const tId = sanitizeToObjectId(req.params.teacherId);
    const grantId = req.params.grantId;
    if (!tId || !grantId) return res.status(400).json({ error: 'Teacher ID and Grant ID are required' });

    const teacher = await M.Teacher.findById(tId);
    if (!teacher) return res.status(404).json({ error: 'Faculty member not found' });

    if (
      String(teacher._id) === String(req.user._id) ||
      (req.user.trackId && teacher.trackId && String(teacher.trackId) === String(req.user.trackId))
    ) {
      return res.status(403).json({ error: 'Cannot modify your own privileges', code: 'SELF_GRANT_FORBIDDEN' });
    }

    if (!req.user.isSudoAdmin) {
      const callerDeptId = req.access?.pages?.admin?.deptId || req.user.deptId;
      if (!callerDeptId || String(teacher.deptId) !== String(callerDeptId)) {
        return res.status(403).json({ error: 'Access denied: cannot modify faculty outside own department', code: 'FORBIDDEN' });
      }
    }

    let pr = teacher.pageRights || { accessRole: 'none', version: 0, grants: [] };
    const grant = (pr.grants || []).find(g => String(g._id) === String(grantId));
    if (!grant) {
      return res.status(404).json({ error: 'Grant not found on teacher record' });
    }

    const { validTo, actions, tabs, enabled, reason } = req.body;
    const oldSnapshot = { validTo: grant.validTo, actions: grant.actions, enabled: grant.enabled };

    if (!req.user.isSudoAdmin) {
      const DELEGABLE_PAGES = ['admin', 'manage', 'export', 'timetable'];
      if (isSudoAdmin(teacher) || isSuperAdmin(teacher) || isPrincipalUser(teacher)) {
        return res.status(403).json({ error: 'Cannot modify privileges of Sudo Admin, Super Admin, or Principal', code: 'PROTECTED_TIER_FORBIDDEN' });
      }
      if (grant.source !== 'superAdmin') {
        return res.status(403).json({ error: 'Non-Sudo administrators can only modify grants issued with source superAdmin', code: 'GRANT_SOURCE_FORBIDDEN' });
      }
      const targetPage = String(grant.page || '').toLowerCase();
      if (!DELEGABLE_PAGES.includes(targetPage)) {
        return res.status(403).json({ error: `Page '${targetPage}' cannot be modified by non-Sudo administrators`, code: 'PAGE_DELEGATION_FORBIDDEN' });
      }
      const callerGrant = req.access?.pages?.[targetPage];
      if (!callerGrant) {
        return res.status(403).json({ error: `Privilege ceiling exceeded for page '${targetPage}'`, code: 'PRIVILEGE_CEILING_EXCEEDED' });
      }
      if (Array.isArray(actions)) {
        const callerActions = Array.isArray(callerGrant.actions) ? callerGrant.actions : [];
        const hasWildcard = callerActions.includes('*');
        for (const a of actions) {
          const cleanAct = sanitizeToString(a).toLowerCase();
          if ((cleanAct === '*' && !hasWildcard) || (!hasWildcard && !callerActions.includes(cleanAct))) {
            return res.status(403).json({ error: `Privilege ceiling exceeded: action '${cleanAct}' not held`, code: 'PRIVILEGE_CEILING_EXCEEDED' });
          }
        }
      }
      const regTabs = PAGE_REGISTRY[targetPage]?.tabs || [];
      const callerRawTabs = Array.isArray(callerGrant.allowedTabs) && callerGrant.allowedTabs.length
        ? callerGrant.allowedTabs
        : parseAllowedTabs(targetPage, callerGrant.module || '*');
      const callerAllowedTabs = callerRawTabs.includes('*')
        ? (regTabs.length ? [...regTabs] : ['*'])
        : callerRawTabs.map(t => String(t).toLowerCase());
      const callerHasAllTabs = regTabs.length ? regTabs.every(t => callerAllowedTabs.includes(t)) : callerAllowedTabs.includes('*');

      if (Array.isArray(tabs) && !callerHasAllTabs) {
        for (const t of tabs) {
          const cleanTab = sanitizeToString(t).toLowerCase();
          if (!callerAllowedTabs.includes(cleanTab)) {
            return res.status(403).json({ error: `Privilege ceiling exceeded: tab '${cleanTab}' not held`, code: 'PRIVILEGE_CEILING_EXCEEDED' });
          }
        }
      }
    }

    if (validTo !== undefined) {
      if (validTo === null && !req.user.isSudoAdmin) {
        return res.status(400).json({ error: 'Super Admin delegation must specify a validTo expiration (max 90 days)', code: 'VALID_TO_REQUIRED' });
      }
      if (validTo !== null) {
        const newValidTo = new Date(validTo);
        if (isNaN(newValidTo.getTime())) {
          return res.status(400).json({ error: 'Invalid validTo date format' });
        }
        if (!req.user.isSudoAdmin) {
          const maxMs = 90 * 24 * 60 * 60 * 1000;
          if (newValidTo.getTime() - Date.now() > maxMs) {
            return res.status(400).json({ error: 'Extension exceeds maximum allowed duration (90 days)', code: 'MAX_DURATION_EXCEEDED' });
          }
        }
        grant.validTo = newValidTo;
      } else {
        grant.validTo = null;
      }
    }

    if (Array.isArray(actions)) {
      grant.actions = actions.map(a => sanitizeToString(a).toLowerCase());
    }
    if (Array.isArray(tabs)) {
      const cleanTabs = tabs.map(t => sanitizeToString(t).toLowerCase()).filter(Boolean);
      grant.tabs = cleanTabs;
      grant.allowedTabs = cleanTabs;
      grant.module = cleanTabs.length ? cleanTabs.map(t => `+${t}`).join(',') : '+__none__';
    } else if (!req.user.isSudoAdmin) {
      // Always keep allowedTabs/module bounded by caller ceiling on PATCH
      const targetPage = String(grant.page || '').toLowerCase();
      const regTabs = PAGE_REGISTRY[targetPage]?.tabs || [];
      const callerGrant = req.access?.pages?.[targetPage];
      const callerRawTabs = Array.isArray(callerGrant?.allowedTabs) && callerGrant.allowedTabs.length
        ? callerGrant.allowedTabs
        : parseAllowedTabs(targetPage, callerGrant?.module || '*');
      const callerAllowedTabs = callerRawTabs.includes('*')
        ? (regTabs.length ? [...regTabs] : ['*'])
        : callerRawTabs.map(t => String(t).toLowerCase());
      const callerHasAllTabs = regTabs.length ? regTabs.every(t => callerAllowedTabs.includes(t)) : callerAllowedTabs.includes('*');
      if (!callerHasAllTabs) {
        const currentTabs = Array.isArray(grant.allowedTabs) && grant.allowedTabs.length
          ? grant.allowedTabs
          : parseAllowedTabs(targetPage, grant.module || '*');
        const capped = currentTabs.includes('*')
          ? callerAllowedTabs
          : currentTabs.filter(t => callerAllowedTabs.includes(t));
        grant.allowedTabs = capped;
        grant.module = capped.length ? capped.map(t => `+${t}`).join(',') : '+__none__';
      }
    }
    if (typeof enabled === 'boolean') {
      grant.enabled = enabled;
    }

    grant.lastModifiedBy = {
      trackId: req.user.trackId || String(req.user._id),
      name: req.user.fullName || req.user.name || req.user.username,
      at: new Date()
    };
    if (reason) {
      grant.lastReason = sanitizeToString(reason);
    }

    pr.version = (pr.version || 0) + 1;
    teacher.pageRights = { ...pr };
    teacher.markModified('pageRights');
    teacher.accessVersion = (teacher.accessVersion || 0) + 1;
    await teacher.save();

    const actor = getActor(req);
    await recordRoleHistory({
      deptId: teacher.deptId || null,
      scopeType: grant.scope === 'institution' ? 'institution' : 'department',
      scopeId: teacher.deptId || null,
      scopeName: teacher.department || '',
      actionType: 'updated',
      role: 'subAdmin',
      teacherId: teacher._id,
      teacherTrackId: teacher.trackId || '',
      teacherName: teacher.fullName || '',
      summary: `Updated ${grant.page} delegation for ${teacher.fullName}`,
      reason: sanitizeToString(reason) || '',
      actorTrackId: actor.trackId,
      actorName: actor.name
    });

    await logAction(
      req.user.trackId,
      req.user.name,
      req.user.role,
      'Privileged Staff Grant Modified',
      `Modified grant for ${teacher.fullName} (page: ${grant.page}). Reason: ${reason || 'Update'}`,
      'admin',
      'info',
      req.ip,
      req.user.sessionId,
      {
        module: 'admin',
        subType: 'grant-update',
        teacherId: teacher._id,
        grantId,
        before: oldSnapshot,
        after: { validTo: grant.validTo, actions: grant.actions, enabled: grant.enabled }
      }
    );

    res.json({
      ok: true,
      message: `Grant for ${teacher.fullName} updated successfully.`,
      grant
    });
  } catch (err) {
    console.error('[PATCH /api/roles/grants error]:', err);
    return next(err);
  }
}));

/**
 * GET /api/roles/page-access
 * Returns every registered Muster page with all users who currently have access
 * and their exact effective access (tier, scope, allowed tabs, actions, source, validity).
 * - Sudo Admin: institution-wide across staff, students, and smart boards.
 * - Super Admin / delegated admin:roles viewer: strictly scoped to own department.
 */
router.get('/page-access', authMiddleware, requirePage('admin', 'view', { tab: 'roles' }), validate(S['GET /page-access']), asyncHandler(async (req, res, next) => {
  try {
    const isCallerSudo = isSudoAdmin(req.user) || Boolean(req.access?.flags?.isSudo);
    const requestedDeptId = req.query.deptId ? sanitizeToObjectId(req.query.deptId) : null;
    const includeStudents = !['false', '0'].includes(String(req.query.includeStudents || 'true').toLowerCase());

    if (!isCallerSudo && requestedDeptId && !assertInScope(req, requestedDeptId)) {
      return res.status(403).json({
        error: 'Access denied: department is outside your assigned scope',
        code: 'FORBIDDEN'
      });
    }

    const now = new Date();
    // Pages every teacher or student can open list a few names and the total; the People view finds the rest.
    const EVERYONE_PAGES = new Set(['teacher', 'selector', 'student', 'attendance']);
    const EVERYONE_SHOWN = 8;
    const STUDENT_LIMIT = 200;

    const PAGE_CATALOG = [
      { key: 'admin', name: 'Admin Dashboard', route: '/admin', file: 'admin.html', category: 'management', kind: 'grant', settingKey: null, isEditable: false },
      { key: 'manage', name: 'Manage Portal', route: '/manage', file: 'manage.html', category: 'management', kind: 'grant', settingKey: 'pageManage', isEditable: true },
      { key: 'control', name: 'Control Panel', route: '/control', file: 'control.html', category: 'system', kind: 'grant', settingKey: 'pageControl', isEditable: false },
      { key: 'settings', name: 'System Settings', route: '/settings', file: 'settings.html', category: 'system', kind: 'grant', settingKey: null, isEditable: false },
      { key: 'bulk', name: 'Bulk Upload', route: '/bulk', file: 'bulk.html', category: 'operations', kind: 'grant', settingKey: 'pageBulk', isEditable: false },
      { key: 'export', name: 'Export Center', route: '/export', file: 'export.html', category: 'operations', kind: 'grant', settingKey: 'pageExport', isEditable: false },
      { key: 'logs', name: 'Activity Logs', route: '/logs', file: 'logs.html', category: 'system', kind: 'grant', settingKey: 'pageLogs', isEditable: false },
      { key: 'rooms', name: 'Room & Board Manager', route: '/rooms', file: 'rooms.html', category: 'operations', kind: 'grant', settingKey: 'pageRooms', isEditable: false },
      { key: 'timetable', name: 'Timetable Manager', route: '/timetable', file: 'timetable.html', category: 'academic', kind: 'grant', settingKey: 'pageTimeTable', isEditable: false },
      { key: 'timetable-share', name: 'Shared Timetables', route: '/timetable/share', file: 'timetable-share.html', category: 'academic', kind: 'shared', settingKey: 'pageTimeTable', isEditable: false },
      { key: 'controller', name: 'Controller Hub', route: '/hod', file: 'controller.html', category: 'leadership', kind: 'role', settingKey: 'pageController', isEditable: false },
      { key: 'teacher', name: 'Teacher Portal', route: '/teacher', file: 'teacher.html', category: 'portal', kind: 'implicit', settingKey: 'pageTeachers', isEditable: false },
      { key: 'selector', name: 'App Hub', route: '/home', file: 'selector.html', category: 'portal', kind: 'implicit', settingKey: 'pageSelector', isEditable: false },
      { key: 'hostel', name: 'Hostel Portal', route: '/hostel', file: 'hostel.html', category: 'portal', kind: 'role', settingKey: 'pageHostel', isEditable: false },
      { key: 'student', name: 'Student Portal', route: '/student', file: 'student.html', category: 'portal', kind: 'implicit', settingKey: 'pageStudents', isEditable: false },
      { key: 'attendance', name: 'Attendance Pass', route: '/attendance', file: 'attendance.html', category: 'portal', kind: 'implicit', settingKey: 'pageStudents', isEditable: false },
      { key: 'board', name: 'Smart Board', route: '/board', file: 'board.html', category: 'device', kind: 'device', settingKey: 'pageRooms', isEditable: false }
    ];

    const deptMatch = requestedDeptId ? { deptId: requestedDeptId } : {};

    const [
      pageSettings,
      departments,
      teachersRaw,
      shadowUsers,
      activeAssignments,
      activeActingRoles,
      classesRaw,
      blocksRaw,
      workspaceShares,
      workspaces,
      studentsRaw,
      totalStudentsCount,
      hostelStudentsCount,
      boardsRaw,
      roomsRaw
    ] = await Promise.all([
      getSetting('pages', {}),
      M.Department.find({}).select('name code bulkAdvisorAccess').sort({ name: 1 }).lean(),
      M.Teacher.find(deptMatch)
        .select('fullName username email department deptId deptCode employeeNo designation trackId specials pageRights isAdmin isSudoAdmin isSuperAdmin isPrincipal isHod isTimeTableCoordinator isSecondaryTimeTableCoordinator TTdeptName active createdAt')
        .sort({ fullName: 1 })
        .lean(),
      M.User.find({ role: { $in: ['teacher', 'student'] } })
        .select('username trackId role status online')
        .lean(),
      M.RoleAssignment.find({ active: true })
        .select('role scopeType scopeId deptId teacherId teacherTrackId teacherName from')
        .lean(),
      M.ActingRole && typeof M.ActingRole.find === 'function'
        ? M.ActingRole.find({ status: 'active' }).select('role key holderTrackId from to status').lean()
        : Promise.resolve([]),
      M.Class.find({}).select('name deptId advisorTeacherId secondaryAdvisorTeacherId').lean(),
      M.Block && typeof M.Block.find === 'function'
        ? M.Block.find({}).select('name code hostelId wardenTrackId').populate('hostelId', 'name gender').lean()
        : Promise.resolve([]),
      M.WorkspaceShare && typeof M.WorkspaceShare.find === 'function'
        ? M.WorkspaceShare.find({ status: 'active' }).select('workspaceId userId userName userDeptId toDeptId toDeptName level scope kind expiresAt sharedAt sharedBy').lean()
        : Promise.resolve([]),
      M.TimetableWorkspace && typeof M.TimetableWorkspace.find === 'function'
        ? M.TimetableWorkspace.find({}).select('name trackId deptId deptName').lean()
        : Promise.resolve([]),
      includeStudents
        ? M.Student.find(deptMatch)
          .select('fullName username email registerNo rollNo class classId department deptId residency trackId')
          .sort({ fullName: 1 })
          .limit(STUDENT_LIMIT)
          .lean()
        : Promise.resolve([]),
      includeStudents ? M.Student.countDocuments(deptMatch) : Promise.resolve(0),
      includeStudents ? M.Student.countDocuments({ ...deptMatch, residency: 'hostel' }) : Promise.resolve(0),
      isCallerSudo && M.SmartBoard && typeof M.SmartBoard.find === 'function'
        ? M.SmartBoard.find({}).select('boardName deviceId roomId status connectionStatus networkStatus lastSeenAt').sort({ boardName: 1 }).lean()
        : Promise.resolve([]),
      isCallerSudo && M.Room && typeof M.Room.find === 'function'
        ? M.Room.find({}).select('hallNo deptId buildingId').lean()
        : Promise.resolve([])
    ]);

    const normalizeTriState = (val) => {
      if (val === false) return 'hidden';
      const s = String(val === undefined || val === null ? 'enabled' : val).trim().toLowerCase();
      if (['enabled', 'disabled', 'readonly', 'maintenance', 'hidden'].includes(s)) return s;
      return 'enabled';
    };

    const deptById = new Map();
    const visibleDepts = [];
    for (const d of departments) {
      deptById.set(String(d._id), d);
      if (isCallerSudo || assertInScope(req, d._id || d.name)) {
        visibleDepts.push({
          _id: String(d._id),
          name: d.name || d.code || 'Department',
          code: d.code || ''
        });
      }
    }

    const userStatusByUsername = new Map();
    const userStatusByTrackId = new Map();
    for (const u of shadowUsers) {
      const st = String(u.status || 'active').toLowerCase();
      if (u.username) userStatusByUsername.set(String(u.username).toLowerCase(), st);
      if (u.trackId) userStatusByTrackId.set(String(u.trackId), st);
    }

    const assignmentsByTeacherId = new Map();
    for (const a of activeAssignments) {
      const tid = String(a.teacherId || '');
      if (!tid) continue;
      if (!assignmentsByTeacherId.has(tid)) assignmentsByTeacherId.set(tid, []);
      assignmentsByTeacherId.get(tid).push(a);
    }

    const actingByTrackId = new Map();
    for (const ar of activeActingRoles) {
      const tid = String(ar.holderTrackId || '');
      if (!tid) continue;
      if (!actingByTrackId.has(tid)) actingByTrackId.set(tid, []);
      actingByTrackId.get(tid).push(ar);
    }

    const advisorClassesByTeacherId = new Map();
    for (const c of classesRaw) {
      const addAdv = (id) => {
        if (!id) return;
        const k = String(id);
        if (!advisorClassesByTeacherId.has(k)) advisorClassesByTeacherId.set(k, []);
        advisorClassesByTeacherId.get(k).push(c);
      };
      addAdv(c.advisorTeacherId);
      addAdv(c.secondaryAdvisorTeacherId);
    }

    const blocksByWardenTrackId = new Map();
    for (const b of blocksRaw) {
      if (!b.wardenTrackId) continue;
      const k = String(b.wardenTrackId);
      if (!blocksByWardenTrackId.has(k)) blocksByWardenTrackId.set(k, []);
      blocksByWardenTrackId.get(k).push({
        id: String(b._id),
        name: b.name || b.code || 'Block',
        code: b.code || '',
        gender: b.hostelId?.gender || ''
      });
    }

    const wsById = new Map(workspaces.map(w => [String(w._id), w]));
    const roomById = new Map(roomsRaw.map(r => [String(r._id), r]));

    // Filter teachers/students strictly within caller scope
    const teachers = teachersRaw.filter(t => isCallerSudo || assertInScope(req, t.deptId || t.department));
    const students = studentsRaw.filter(st => isCallerSudo || assertInScope(req, st.deptId || st.department));

    const getTeacherAccountStatus = (t) => {
      if (t.active === false) return 'inactive';
      const byTrack = t.trackId ? userStatusByTrackId.get(String(t.trackId)) : null;
      const byUser = t.username ? userStatusByUsername.get(String(t.username).toLowerCase()) : null;
      return byTrack || byUser || 'active';
    };

    const getStudentAccountStatus = (st) => {
      const byTrack = st.trackId ? userStatusByTrackId.get(String(st.trackId)) : null;
      const byUser = st.username ? userStatusByUsername.get(String(st.username).toLowerCase()) : null;
      return byTrack || byUser || 'active';
    };

    const isGrantCurrentlyLive = (g) => {
      if (!g || g.enabled === false) return false;
      const nowMs = now.getTime();
      if (g.validFrom) {
        const fromMs = new Date(g.validFrom).getTime();
        if (!Number.isFinite(fromMs) || fromMs > nowMs) return false;
      }
      if (g.validTo) {
        const toMs = new Date(g.validTo).getTime();
        if (!Number.isFinite(toMs) || toMs <= nowMs) return false;
      }
      return true;
    };

    const resolveDeptName = (deptIdVal, deptNameVal) => {
      if (deptNameVal) return String(deptNameVal);
      if (deptIdVal && deptById.has(String(deptIdVal))) {
        const d = deptById.get(String(deptIdVal));
        return d.name || d.code || '';
      }
      return '';
    };

    const formatScopeLabel = (scope, deptIdVal, deptNameVal) => {
      const s = String(scope || 'department').toLowerCase();
      if (s === 'institution') return 'Institution-wide';
      if (s === 'own') return 'Own Records';
      if (s === 'assigned') return 'Assigned';
      if (s === 'workspace') return 'Workspace Share';
      const dName = resolveDeptName(deptIdVal, deptNameVal);
      return dName ? `Dept: ${dName}` : 'Department';
    };

    const ROLE_LABELS = {
      sudoAdmin: 'Sudo Admin',
      superAdmin: 'Super Admin',
      subAdmin: 'Sub-Admin',
      principal: 'Principal',
      hod: 'HOD',
      secondaryHod: 'Sec. HOD',
      ttCoordinator: 'TT Coordinator',
      secondaryTtCoordinator: 'Sec. TT Coord.',
      placementCoordinator: 'Placement Coord.',
      warden: 'Warden',
      classAdvisor: 'Class Advisor',
      secondaryClassAdvisor: 'Sec. Advisor'
    };

    const pagesMap = new Map();
    for (const meta of PAGE_CATALOG) {
      const reg = PAGE_REGISTRY[meta.key];
      const status = meta.settingKey ? normalizeTriState(pageSettings?.[meta.settingKey]) : 'enabled';
      pagesMap.set(meta.key, {
        ...meta,
        status,
        tabs: reg && Array.isArray(reg.tabs) && reg.tabs.length ? [...reg.tabs] : (meta.key === 'hostel' ? ['tonight', 'leaves', 'rooms', 'history'] : []),
        availableActions: reg && Array.isArray(reg.actions) ? [...reg.actions] : ['view'],
        users: []
      });
    }

    const teacherById = new Map();
    const teacherByUsername = new Map();
    const teacherMetaById = new Map();

    // Helper: push unique user row per page
    const pageUserSeen = new Map();
    const addPageUser = (pageKey, row) => {
      const bucket = pagesMap.get(pageKey);
      if (!bucket) return;
      if (!pageUserSeen.has(pageKey)) pageUserSeen.set(pageKey, new Set());
      const seen = pageUserSeen.get(pageKey);
      const dedupeKey = `${row.userType || 'teacher'}:${row.userId}`;
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);
      bucket.users.push(row);
    };

    // 1. Evaluate every teacher via canonical resolveAccess()
    for (const t of teachers) {
      const tId = String(t._id);
      teacherById.set(tId, t);
      if (t.username) teacherByUsername.set(String(t.username).toLowerCase(), t);

      const assigns = assignmentsByTeacherId.get(tId) || [];
      const acting = t.trackId ? (actingByTrackId.get(String(t.trackId)) || []) : [];
      const specials = Array.isArray(t.specials) ? t.specials : [];
      const resolved = resolveAccess('teacher', t, { env: process.env.NODE_ENV || 'production', now, acting });
      const flags = resolved.flags || {};
      const accountStatus = getTeacherAccountStatus(t);
      const deptName = resolveDeptName(t.deptId, t.department);

      const advClasses = advisorClassesByTeacherId.get(tId) || [];
      const isAdv = advClasses.length > 0 || specials.some(s => s && (s.option === 'isClassAdvisor' || s.option === 'isSecondaryClassAdvisor') && s.value !== false && s.value !== 'false');
      const isWarden = (t.trackId && blocksByWardenTrackId.has(String(t.trackId))) ||
        assigns.some(a => a.role === 'warden') ||
        specials.some(s => s && s.option === 'isWarden' && s.value !== false && s.value !== 'false');
      const isActingHod = acting.some(ar => ar && ar.role === 'hod');
      const isSecHod = assigns.some(a => a.role === 'secondaryHod') || specials.some(s => s && s.option === 'isSecondaryHod' && s.value !== false && s.value !== 'false');
      const isSecTtc = assigns.some(a => a.role === 'secondaryTtCoordinator') || specials.some(s => s && s.option === 'isSecondaryTimeTableCoordinator' && s.value !== false && s.value !== 'false');

      const extraRoles = [];
      if (flags.isSudo) extraRoles.push('Sudo Admin');
      if (flags.isSuper) extraRoles.push('Super Admin');
      if (flags.isPrincipal) extraRoles.push('Principal');
      if (flags.isHod) extraRoles.push(isActingHod ? 'Acting HOD' : (isSecHod ? 'Sec. HOD' : 'HOD'));
      if (flags.isTimeTableCoordinator) extraRoles.push(isSecTtc ? 'Sec. TT Coord.' : 'TT Coord.');
      if (isWarden) extraRoles.push('Warden');
      if (isAdv) extraRoles.push('Class Advisor');
      if (flags.isSub && !extraRoles.length) extraRoles.push('Sub-Admin');
      for (const a of assigns) {
        const lbl = ROLE_LABELS[a.role];
        if (lbl && !extraRoles.includes(lbl)) extraRoles.push(lbl);
      }

      const primaryRole = flags.isSudo ? 'Sudo Admin'
        : flags.isSuper ? 'Super Admin'
          : flags.isPrincipal ? 'Principal'
            : flags.isHod ? (isActingHod ? 'Acting HOD' : 'HOD')
              : flags.isSub ? 'Sub-Admin'
                : flags.isTimeTableCoordinator ? 'TT Coordinator'
                  : isWarden ? 'Warden'
                    : isAdv ? 'Class Advisor'
                      : 'Faculty';

      const rawGrants = Array.isArray(t.pageRights?.grants)
        ? t.pageRights.grants
        : (Array.isArray(t.pageRights) ? t.pageRights : []);
      const liveGrants = rawGrants.filter(isGrantCurrentlyLive);

      teacherMetaById.set(tId, {
        resolved,
        flags,
        accountStatus,
        deptName,
        primaryRole,
        extraRoles,
        advClasses,
        isAdv,
        isWarden,
        assigns,
        liveGrants
      });

      const resolvedPages = resolved.pages || {};
      const pageKeysToCheck = ['admin', 'manage', 'control', 'settings', 'bulk', 'export', 'logs', 'rooms', 'timetable', 'controller', 'teacher', 'selector'];

      for (const pKey of pageKeysToCheck) {
        const entry = resolvedPages[pKey];
        if (!entry) continue;

        const matchingGrant = liveGrants.find(g => g.page === pKey || g.page === '*') || null;
        const reg = PAGE_REGISTRY[pKey];
        const allTabs = reg && Array.isArray(reg.tabs) ? reg.tabs : [];
        const rawAllowed = Array.isArray(entry.allowedTabs) ? entry.allowedTabs : [];
        const hasAllTabs = !allTabs.length || rawAllowed.includes('*') || (allTabs.length > 0 && allTabs.every(tb => rawAllowed.includes(tb)));
        const allowedTabs = hasAllTabs && allTabs.length ? [...allTabs] : rawAllowed.filter(tb => tb !== '*');

        let accessSource = 'Implicit';
        let addedBy = '';
        let note = '';

        if (flags.isSudo) {
          accessSource = 'Sudo Admin';
          addedBy = matchingGrant?.grantedBy?.name || 'System';
          if (pKey === 'timetable') {
            note = 'Read-only in workspaces & AutoGen';
          }
        } else if (matchingGrant) {
          accessSource = matchingGrant.source === 'sudo'
            ? 'Sudo Grant'
            : (matchingGrant.source === 'superAdmin' ? 'Super Admin Grant' : 'Direct Grant');
          addedBy = matchingGrant.grantedBy?.name || 'Administrator';
        } else if (flags.isSuper && ['admin', 'manage', 'export', 'timetable'].includes(pKey)) {
          accessSource = 'Super Admin Role';
          addedBy = 'Role Assignment';
        } else if (pKey === 'controller' && (flags.isPrincipal || flags.isHod)) {
          accessSource = flags.isPrincipal ? 'Principal Role' : (isActingHod ? 'Acting HOD' : 'HOD Role');
          addedBy = 'Role Assignment';
        } else if (pKey === 'timetable' && (flags.isPrincipal || flags.isHod || flags.isTimeTableCoordinator)) {
          accessSource = flags.isPrincipal ? 'Principal Role' : (flags.isHod ? 'HOD Role' : 'TT Coordinator Role');
          addedBy = 'Role Assignment';
          if (flags.isPrincipal) {
            note = 'Read-only in workspaces & AutoGen';
          }
        } else if (pKey === 'export' && (flags.isPrincipal || flags.isTimeTableCoordinator)) {
          accessSource = flags.isPrincipal ? 'Principal Role' : 'TT Coordinator Role';
          addedBy = 'Role Assignment';
        } else if (pKey === 'teacher' || pKey === 'selector') {
          accessSource = 'Default Staff';
          addedBy = 'System';
        }

        const isProtectedTarget = flags.isSudo || flags.isSuper || flags.isPrincipal;
        const canEditManage = pKey === 'manage' && !flags.isSudo && (isCallerSudo || !isProtectedTarget);
        const canEditGrant = Boolean(
          ['admin', 'manage', 'control', 'bulk', 'export', 'logs', 'rooms', 'settings', 'timetable'].includes(pKey) &&
          matchingGrant &&
          !flags.isSudo &&
          (isCallerSudo || (!isProtectedTarget && ['admin', 'manage', 'export', 'timetable'].includes(pKey) && matchingGrant.source === 'superAdmin'))
        );

        addPageUser(pKey, {
          userId: tId,
          teacherId: tId,
          grantId: matchingGrant ? String(matchingGrant._id || '') : '',
          userType: 'teacher',
          name: t.fullName || t.username || 'Faculty',
          username: t.username || '',
          email: t.email || '',
          department: deptName,
          deptId: t.deptId ? String(t.deptId) : '',
          meta: t.designation || t.employeeNo || '',
          roleLabel: primaryRole,
          roles: extraRoles,
          accessTier: resolved.tier || 'none',
          accountStatus,
          enabled: matchingGrant ? matchingGrant.enabled !== false : true,
          isFullAdmin: Boolean(flags.isSudo),
          accessSource,
          scope: entry.scope || 'department',
          scopeLabel: formatScopeLabel(entry.scope || 'department', entry.deptId || t.deptId, entry.dept || deptName),
          hasAllTabs,
          allowedTabs,
          tabActions: entry.tabActions || null,
          actions: Array.isArray(entry.actions) ? [...entry.actions] : ['view'],
          addedBy,
          grantedAt: matchingGrant?.grantedAt || t.createdAt || null,
          validFrom: matchingGrant?.validFrom || null,
          validTo: matchingGrant?.validTo || null,
          note,
          canEditManage,
          canRevokeManage: Boolean(canEditManage && matchingGrant),
          canEditGrant,
          canRevokeGrant: canEditGrant
        });
      }

      // Bulk Upload: Class Advisors in departments with bulkAdvisorAccess.enabled
      if (!resolvedPages.bulk && isAdv) {
        const advisorDept = advClasses
          .map(c => (c.deptId ? deptById.get(String(c.deptId)) : null))
          .find(d => d && d.bulkAdvisorAccess && d.bulkAdvisorAccess.enabled);
        const ownDept = (!advisorDept && t.deptId) ? deptById.get(String(t.deptId)) : null;
        const enabledDept = advisorDept || (ownDept && ownDept.bulkAdvisorAccess?.enabled ? ownDept : null);
        if (enabledDept) {
          addPageUser('bulk', {
            userId: tId,
            teacherId: tId,
            grantId: '',
            userType: 'teacher',
            name: t.fullName || t.username || 'Faculty',
            username: t.username || '',
            email: t.email || '',
            department: deptName,
            deptId: t.deptId ? String(t.deptId) : '',
            meta: t.designation || 'Class Advisor',
            roleLabel: 'Class Advisor',
            roles: extraRoles,
            accessTier: resolved.tier || 'none',
            accountStatus,
            enabled: true,
            isFullAdmin: false,
            accessSource: 'Advisor Bulk Access',
            scope: 'own',
            scopeLabel: `Own Classes (${enabledDept.code || enabledDept.name})`,
            hasAllTabs: false,
            allowedTabs: parseAllowedTabs('bulk', '-dept'),
            tabActions: null,
            actions: ['view', 'create'],
            addedBy: enabledDept.bulkAdvisorAccess?.updatedBy || 'Department Setting',
            grantedAt: enabledDept.bulkAdvisorAccess?.updatedAt || null,
            validFrom: null,
            validTo: null,
            note: 'Active while import window is open',
            canEditManage: false,
            canRevokeManage: false
          });
        }
      }

      // Hostel Portal: Sudo Admin, Principal, Wardens, and explicit hostel grants
      const hostelGrant = liveGrants.find(g => g.page === 'hostel' || g.page === '*') || null;
      if (flags.isSudo || flags.isPrincipal || isWarden || hostelGrant) {
        const assignedBlocks = t.trackId ? (blocksByWardenTrackId.get(String(t.trackId)) || []) : [];
        const blockNames = assignedBlocks.map(b => b.name).filter(Boolean);
        let hActions = ['view'];
        let hScope = 'own';
        let hScopeLabel = deptName ? `Dept: ${deptName}` : 'Department';
        let hSource = 'Role Assignment';
        let hNote = '';

        if (flags.isSudo) {
          hActions = ['view', 'create', 'edit', 'approve', 'export'];
          hScope = 'institution';
          hScopeLabel = 'Institution-wide';
          hSource = 'Sudo Admin';
        } else if (hostelGrant) {
          hActions = Array.isArray(hostelGrant.actions) && hostelGrant.actions.length ? [...hostelGrant.actions] : ['view'];
          hScope = hostelGrant.scope || 'department';
          hScopeLabel = formatScopeLabel(hScope, hostelGrant.deptId || t.deptId, hostelGrant.dept || deptName);
          hSource = hostelGrant.source === 'sudo' ? 'Sudo Grant' : 'Direct Grant';
        } else if (isWarden) {
          hActions = ['view', 'approve'];
          hScope = 'assigned';
          hScopeLabel = blockNames.length ? `Blocks: ${blockNames.join(', ')}` : 'Assigned Blocks';
          hSource = 'Warden Role';
        } else if (flags.isPrincipal) {
          hActions = ['view'];
          hScope = 'institution';
          hScopeLabel = 'Institution-wide';
          hSource = 'Principal Role';
          hNote = 'Overview / snapshot access';
        }

        addPageUser('hostel', {
          userId: tId,
          teacherId: tId,
          grantId: hostelGrant ? String(hostelGrant._id || '') : '',
          userType: 'teacher',
          name: t.fullName || t.username || 'Faculty',
          username: t.username || '',
          email: t.email || '',
          department: deptName,
          deptId: t.deptId ? String(t.deptId) : '',
          meta: t.designation || t.employeeNo || '',
          roleLabel: flags.isSudo ? 'Sudo Admin' : (isWarden ? 'Warden' : primaryRole),
          roles: extraRoles,
          accessTier: resolved.tier || 'none',
          accountStatus,
          enabled: true,
          isFullAdmin: Boolean(flags.isSudo),
          accessSource: hSource,
          scope: hScope,
          scopeLabel: hScopeLabel,
          hasAllTabs: true,
          allowedTabs: ['tonight', 'leaves', 'rooms', 'history'],
          tabActions: null,
          actions: hActions,
          addedBy: hostelGrant?.grantedBy?.name || 'Role Assignment',
          grantedAt: hostelGrant?.grantedAt || t.createdAt || null,
          validFrom: hostelGrant?.validFrom || null,
          validTo: hostelGrant?.validTo || null,
          note: hNote,
          canEditManage: false,
          canRevokeManage: false
        });
      }
    }

    // 2. Shared Timetables: active WorkspaceShare collaborators
    const userObjById = new Map(shadowUsers.map(u => [String(u._id), u]));
    for (const share of workspaceShares) {
      if (!share.userId) continue;
      const ws = wsById.get(String(share.workspaceId)) || {};
      const shUser = userObjById.get(String(share.userId));
      const matchedTeacher = teacherById.get(String(share.userId)) ||
        (shUser?.username ? teacherByUsername.get(String(shUser.username).toLowerCase()) : null);
      if (!matchedTeacher) continue;

      const tId = String(matchedTeacher._id);
      const tMeta = teacherMetaById.get(tId);
      const shareLevel = String(share.level || 'view').toLowerCase();
      const shareActions = shareLevel === 'edit' ? ['view', 'edit', 'comment'] : (shareLevel === 'comment' ? ['view', 'comment'] : ['view']);

      addPageUser('timetable-share', {
        userId: tId,
        teacherId: tId,
        grantId: String(share._id || ''),
        userType: 'teacher',
        name: matchedTeacher.fullName || share.userName || matchedTeacher.username,
        username: matchedTeacher.username || '',
        email: matchedTeacher.email || '',
        department: tMeta?.deptName || share.toDeptName || '',
        deptId: matchedTeacher.deptId ? String(matchedTeacher.deptId) : '',
        meta: ws.name || ws.trackId || 'Shared Workspace',
        roleLabel: tMeta?.primaryRole || 'Collaborator',
        roles: tMeta?.extraRoles || [],
        accessTier: tMeta?.resolved?.tier || 'none',
        accountStatus: tMeta?.accountStatus || 'active',
        enabled: true,
        isFullAdmin: false,
        accessSource: 'Workspace Share',
        scope: 'workspace',
        scopeLabel: ws.name || ws.trackId || 'Shared Workspace',
        hasAllTabs: false,
        allowedTabs: ['grid'],
        tabActions: null,
        actions: shareActions,
        addedBy: share.sharedBy?.name || 'Coordinator',
        grantedAt: share.sharedAt || null,
        validFrom: null,
        validTo: share.expiresAt || null,
        note: share.kind && share.kind !== 'manual' ? `Share (${share.kind})` : '',
        canEditManage: false,
        canRevokeManage: false
      });
    }

    // 3. Students: Student Portal, Attendance Pass, and Hostel Residents on Hostel Portal
    for (const st of students) {
      const sId = String(st._id);
      const deptName = resolveDeptName(st.deptId, st.department);
      const accStatus = getStudentAccountStatus(st);
      const metaParts = [st.registerNo || st.rollNo, st.class].filter(Boolean);

      const baseStudent = {
        userId: sId,
        teacherId: '',
        grantId: '',
        userType: 'student',
        name: st.fullName || st.username || 'Student',
        username: st.username || '',
        email: st.email || '',
        department: deptName,
        deptId: st.deptId ? String(st.deptId) : '',
        meta: metaParts.join(' · '),
        roleLabel: 'Student',
        roles: ['Student'],
        accessTier: 'student',
        accountStatus: accStatus,
        enabled: true,
        isFullAdmin: false,
        scope: 'own',
        scopeLabel: st.class ? `Own · ${st.class}` : 'Own Records',
        hasAllTabs: true,
        allowedTabs: [],
        tabActions: null,
        addedBy: 'System',
        grantedAt: null,
        validFrom: null,
        validTo: null,
        note: '',
        canEditManage: false,
        canRevokeManage: false
      };

      addPageUser('student', {
        ...baseStudent,
        accessSource: 'Default Student',
        actions: ['view']
      });
      addPageUser('attendance', {
        ...baseStudent,
        accessSource: 'Default Student',
        actions: ['view', 'create']
      });
      if (String(st.residency || '').toLowerCase() === 'hostel') {
        addPageUser('hostel', {
          ...baseStudent,
          roleLabel: 'Hostel Student',
          roles: ['Student', 'Hostel'],
          accessSource: 'Hostel Resident',
          actions: ['view', 'create'],
          allowedTabs: ['tonight', 'leaves', 'rooms', 'history']
        });
      }
    }

    // 4. Smart Boards (Sudo only)
    if (isCallerSudo) {
      for (const b of boardsRaw) {
        const room = b.roomId ? roomById.get(String(b.roomId)) : null;
        addPageUser('board', {
          userId: String(b._id),
          teacherId: '',
          grantId: '',
          userType: 'board',
          name: b.boardName || b.deviceId || 'Smart Board',
          username: b.deviceId || '',
          email: '',
          department: '',
          deptId: '',
          meta: room?.hallNo ? `Room ${room.hallNo}` : 'Unassigned Room',
          roleLabel: 'Smart Board',
          roles: ['Smart Board'],
          accessTier: 'board',
          accountStatus: String(b.status || 'active').toLowerCase(),
          enabled: String(b.status || 'Active').toLowerCase() === 'active',
          isFullAdmin: false,
          accessSource: 'Device Registry',
          scope: 'institution',
          scopeLabel: room?.hallNo ? `Room ${room.hallNo}` : 'Institution Display',
          hasAllTabs: true,
          allowedTabs: [],
          tabActions: null,
          actions: ['view'],
          addedBy: 'Device Registry',
          grantedAt: b.lastSeenAt || null,
          validFrom: null,
          validTo: null,
          note: b.connectionStatus || '',
          canEditManage: false,
          canRevokeManage: false
        });
      }
    }

    // Sort users inside each page: Sudo -> Full Admin -> Role/Grant -> Faculty -> Student -> Board, then name
    const USER_ORDER = (u) => {
      if (u.isFullAdmin) return 0;
      if (u.accessTier === 'superAdmin') return 1;
      if (u.accessTier === 'principal') return 2;
      if (u.accessTier === 'subAdmin' || (u.accessSource && /Grant/i.test(u.accessSource))) return 3;
      if (u.userType === 'teacher' && u.accessSource !== 'Default Staff') return 4;
      if (u.userType === 'teacher') return 5;
      if (u.userType === 'board') return 6;
      return 7;
    };

    const pages = [];
    let enabledPages = 0;
    let disabledPages = 0;
    let hiddenPages = 0;
    let totalAccessEntries = 0;

    for (const meta of PAGE_CATALOG) {
      const p = pagesMap.get(meta.key);
      if (!p) continue;
      // Non-sudo users don't see device registry unless assigned
      if (meta.key === 'board' && !isCallerSudo && p.users.length === 0) continue;

      p.users.sort((a, b) => {
        const diff = USER_ORDER(a) - USER_ORDER(b);
        if (diff !== 0) return diff;
        return String(a.name || '').localeCompare(String(b.name || ''));
      });
      p.userCount = p.users.length;
      if (meta.key === 'student' || meta.key === 'attendance') {
        p.totalAudienceCount = totalStudentsCount;
        p.userCount = totalStudentsCount;
      }
      if (EVERYONE_PAGES.has(meta.key)) p.users = p.users.slice(0, EVERYONE_SHOWN);
      if (meta.key === 'hostel') {
        const staff = p.users.filter(u => u.userType !== 'student');
        p.userCount = staff.length + hostelStudentsCount;
        p.users = [...staff, ...p.users.filter(u => u.userType === 'student').slice(0, EVERYONE_SHOWN)];
      }
      totalAccessEntries += p.userCount;
      if (p.status === 'hidden') hiddenPages++;
      else if (p.status === 'disabled' || p.status === 'maintenance') disabledPages++;
      else enabledPages++;
      pages.push(p);
    }

    res.json({
      ok: true,
      message: 'Page access directory loaded.',
      data: {
        scope: isCallerSudo ? 'institution' : 'department',
        generatedAt: now.toISOString(),
        summary: {
          totalPages: pages.length,
          enabledPages,
          disabledPages,
          hiddenPages,
          totalStaff: teachers.length,
          totalStudents: totalStudentsCount,
          loadedStudents: students.length,
          totalBoards: boardsRaw.length,
          totalAccessEntries,
          studentsTruncated: totalStudentsCount > students.length
        },
        departments: visibleDepts,
        pages
      }
    });
  } catch (err) {
    console.error('[GET /api/roles/page-access error]:', err);
    return next(err);
  }
}));

/**
 * GET /api/roles/share-notices
 * Rule SHR-10: Lists workspace shares granted to users who lack Timetable page access.
 * - Sudo Admin: institution-wide visibility
 * - Super Admin: scoped strictly to their own department
 */
router.get('/share-notices', authMiddleware, requirePage('admin', 'view', { tab: 'roles' }), validate(S['GET /share-notices']), asyncHandler(async (req, res, next) => {
  try {
    const ttAccess = require('../services/ttAccess');
    const { resolveAccess } = require('../utils/resolveAccess');

    const isSudo = ttAccess.isRealSudoUser(req.user);
    const isSuper = !isSudo && (
      req.user.accessRole === 'superAdmin' ||
      req.user.isSuperAdmin === true ||
      req.access?.pages?.admin?.level === 'department' ||
      req.user.role === 'superAdmin'
    );

    if (!isSudo && !isSuper) {
      return res.status(403).json({
        error: 'Access denied: Only Sudo Admin or Super Admin may view timetable share notices (Rule SHR-10).',
        code: 'SHR-10'
      });
    }

    const callerDeptId = req.access?.pages?.admin?.deptId || req.user.deptId || null;
    if (!isSudo && !callerDeptId) {
      return res.status(403).json({ error: 'Super Admin department scope is missing', code: 'SHR-10' });
    }

    const statusParam = sanitizeToString(req.query.status || 'active').toLowerCase() || 'active';
    const requestedDeptId = req.query.deptId ? sanitizeToObjectId(req.query.deptId) : null;
    if (!isSudo && requestedDeptId && String(requestedDeptId) !== String(callerDeptId)) {
      return res.status(403).json({ error: 'Access denied: cannot view share notices outside your department', code: 'SHR-10' });
    }

    const shareQuery = {};
    if (statusParam !== 'all' && ['active', 'expired', 'revoked', 'done'].includes(statusParam)) {
      shareQuery.status = statusParam;
    }

    const shares = await M.WorkspaceShare.find(shareQuery).sort({ sharedAt: -1, createdAt: -1 }).lean();
    if (!shares.length) {
      return res.json({
        ok: true,
        data: {
          scope: isSudo ? 'institution' : 'department',
          notices: []
        }
      });
    }

    const wsIds = [...new Set(shares.map(s => s.workspaceId).filter(Boolean).map(String))];
    const workspaces = wsIds.length ? await M.TimetableWorkspace.find({ _id: { $in: wsIds } }).lean() : [];
    const wsMap = new Map(workspaces.map(w => [String(w._id), w]));

    const userIds = [...new Set(shares.map(s => s.userId).filter(Boolean).map(String))];
    const users = userIds.length ? await M.User.find({ _id: { $in: userIds } }).lean() : [];
    const userMap = new Map(users.map(u => [String(u._id), u]));

    const teacherCandidateIds = [...new Set([
      ...userIds,
      ...users.map(u => u.teacherId).filter(Boolean).map(String)
    ])];
    const teachers = teacherCandidateIds.length
      ? await M.Teacher.find({ _id: { $in: teacherCandidateIds } }).lean()
      : [];
    const teacherById = new Map(teachers.map(t => [String(t._id), t]));

    const activeCoordAssignments = await M.RoleAssignment.find({
      role: 'ttCoordinator',
      active: true
    }).lean();
    const coordTeacherIds = new Set(activeCoordAssignments.map(a => String(a.teacherId)));

    const depts = await M.Department.find({}).lean();
    const deptNameMap = new Map(depts.map(d => [String(d._id), d.name || d.code || '']));

    const effectiveDeptFilter = !isSudo ? String(callerDeptId) : (requestedDeptId ? String(requestedDeptId) : null);
    const notices = [];

    for (const share of shares) {
      const ws = wsMap.get(String(share.workspaceId)) || {};
      const u = share.userId ? userMap.get(String(share.userId)) : null;
      const teacher = (u?.teacherId ? teacherById.get(String(u.teacherId)) : null) ||
        (share.userId ? teacherById.get(String(share.userId)) : null);

      const wsDeptId = ws.deptId ? String(ws.deptId) : '';
      const recDeptId = String(share.userDeptId || teacher?.deptId || u?.deptId || share.toDeptId || '');

      if (effectiveDeptFilter && wsDeptId !== effectiveDeptFilter && recDeptId !== effectiveDeptFilter) {
        continue;
      }

      // Auto-supporting shares always target a coordinator who has timetable access; inspect resolved rights anyway
      const resolvedEntity = teacher || u || null;
      let hasTimetableAccess = false;
      if (resolvedEntity) {
        try {
          const accessSummary = resolveAccess(resolvedEntity);
          hasTimetableAccess = Boolean(accessSummary?.pages?.timetable?.view);
        } catch (_) {}
      }
      if (!hasTimetableAccess && teacher && coordTeacherIds.has(String(teacher._id))) {
        hasTimetableAccess = true;
      }
      if (!hasTimetableAccess && u && ttAccess.isRealSudoUser(u)) {
        hasTimetableAccess = true;
      }

      // Only show shares for users who lack standing Timetable page access (SHR-10)
      if (hasTimetableAccess) continue;

      notices.push({
        _id: share._id,
        workspaceId: share.workspaceId,
        workspaceName: ws.name || ws.trackId || 'Timetable Workspace',
        workspaceTrackId: ws.trackId || '',
        workspaceDeptId: wsDeptId || null,
        workspaceDeptName: ws.deptName || (wsDeptId ? deptNameMap.get(wsDeptId) : '') || '',
        recipientUserId: share.userId || null,
        recipientName: share.userName || teacher?.fullName || u?.name || share.toDeptName || 'Collaborator',
        recipientDeptId: recDeptId || null,
        recipientDeptName: share.toDeptName || teacher?.department || (recDeptId ? deptNameMap.get(recDeptId) : '') || '',
        level: share.level || 'view',
        scope: share.scope || 'workspace',
        kind: share.kind || 'manual',
        status: share.status || 'active',
        expiresAt: share.expiresAt || share.endsAt || null,
        sharedAt: share.sharedAt || share.createdAt,
        sharedByName: share.sharedBy?.name || 'Coordinator',
        hasTimetablePageAccess: false
      });
    }

    return res.json({
      ok: true,
      data: {
        scope: isSudo ? 'institution' : 'department',
        deptId: effectiveDeptFilter,
        notices
      }
    });
  } catch (err) {
    console.error('[GET /api/roles/share-notices error]:', err);
    return next(err);
  }
}));

module.exports = router;
