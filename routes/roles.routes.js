const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const mongoose = require('mongoose');
const M = require('../models');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { rolesSchema: S } = require('../validation/roles.schema');
const { requirePage, assertInScope } = require('../middleware/pageAccess');
const { isSudoAdmin, isSuperAdmin, isPrincipalUser } = require('../utils/access');
const { parseAllowedTabs, PAGE_REGISTRY } = require('../config/pageRegistry');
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
router.put('/departments/:deptId/bulk-advisor-access', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['PUT /departments/:deptId/bulk-advisor-access']), asyncHandler(async (req, res, next) => {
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

/**
 * PUT /api/roles/departments/:deptId/:role
 * Assign / replace department-level role
 */
router.put('/departments/:deptId/:role', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['PUT /departments/:deptId/:role']), asyncHandler(async (req, res, next) => {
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

    const expectedCurrentTeacherId = req.body.expectedCurrentTeacherId !== undefined
      ? (sanitizeToObjectId(req.body.expectedCurrentTeacherId) || null)
      : undefined;

    const assignment = await assignRole({
      role,
      scopeId: deptId,
      teacherId,
      expectedCurrentTeacherId,
      actor: getActor(req),
      reason: sanitizeToString(req.body.reason)
    });

    const roleLabel = DEPT_ROLE_NAMES[role] || role;
    res.json({
      ok: true,
      message: `${roleLabel} assigned successfully.`,
      assignment
    });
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
router.delete('/departments/:deptId/:role', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['DELETE /departments/:deptId/:role']), asyncHandler(async (req, res, next) => {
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

    const assignment = await endRole({
      role,
      scopeId: deptId,
      actor: getActor(req),
      reason: sanitizeToString(req.body.reason) || 'Removed by admin'
    });

    const roleLabel = DEPT_ROLE_NAMES[role] || role;
    res.json({
      ok: true,
      message: `${roleLabel} removed successfully.`,
      assignment
    });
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
router.put('/classes/:classId/advisor', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['PUT /classes/:classId/advisor']), asyncHandler(async (req, res, next) => {
  try {
    const classId = sanitizeToObjectId(req.params.classId);
    if (!classId) return res.status(400).json({ error: 'Invalid class ID' });

    const classDoc = await M.Class.findById(classId).lean();
    if (!classDoc) return res.status(404).json({ error: 'Class not found' });

    if (!assertInScope(req, classDoc.deptId)) {
      return res.status(403).json({ error: 'Access denied: class department is outside your assigned scope', code: 'FORBIDDEN' });
    }

    const teacherId = sanitizeToObjectId(req.body.teacherId);
    if (!teacherId) return res.status(400).json({ error: 'Advisor faculty member ID is required' });

    const expectedCurrentTeacherId = req.body.expectedCurrentTeacherId !== undefined
      ? (sanitizeToObjectId(req.body.expectedCurrentTeacherId) || null)
      : undefined;

    const assignment = await assignRole({
      role: 'classAdvisor',
      scopeId: classId,
      teacherId,
      expectedCurrentTeacherId,
      actor: getActor(req),
      reason: sanitizeToString(req.body.reason)
    });

    res.json({
      ok: true,
      message: 'Class advisor assigned successfully.',
      assignment
    });
  } catch (err) {
    if (err.status) {
      return next(err);
    }
    console.error('[PUT /api/roles/classes/:classId/advisor error]:', err);
    return next(err);
  }
}));

/**
 * DELETE /api/roles/classes/:classId/advisor
 * Remove class advisor
 */
router.delete('/classes/:classId/advisor', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['DELETE /classes/:classId/advisor']), asyncHandler(async (req, res, next) => {
  try {
    const classId = sanitizeToObjectId(req.params.classId);
    if (!classId) return res.status(400).json({ error: 'Invalid class ID' });

    const classDoc = await M.Class.findById(classId).lean();
    if (!classDoc) return res.status(404).json({ error: 'Class not found' });

    if (!assertInScope(req, classDoc.deptId)) {
      return res.status(403).json({ error: 'Access denied: class department is outside your assigned scope', code: 'FORBIDDEN' });
    }

    const assignment = await endRole({
      role: 'classAdvisor',
      scopeId: classId,
      actor: getActor(req),
      reason: sanitizeToString(req.body.reason) || 'Removed advisor'
    });

    res.json({
      ok: true,
      message: 'Class advisor removed successfully.',
      assignment
    });
  } catch (err) {
    if (err.status) {
      return next(err);
    }
    console.error('[DELETE /api/roles/classes/:classId/advisor error]:', err);
    return next(err);
  }
}));

/**
 * PUT /api/roles/classes/:classId/secondary-advisor
 * Assign / replace secondary class advisor (optional)
 */
router.put('/classes/:classId/secondary-advisor', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['PUT /classes/:classId/secondary-advisor']), asyncHandler(async (req, res, next) => {
  try {
    const classId = sanitizeToObjectId(req.params.classId);
    if (!classId) return res.status(400).json({ error: 'Invalid class ID' });

    const classDoc = await M.Class.findById(classId).lean();
    if (!classDoc) return res.status(404).json({ error: 'Class not found' });

    if (!assertInScope(req, classDoc.deptId)) {
      return res.status(403).json({ error: 'Access denied: class department is outside your assigned scope', code: 'FORBIDDEN' });
    }

    const teacherId = sanitizeToObjectId(req.body.teacherId);
    if (!teacherId) return res.status(400).json({ error: 'Secondary advisor faculty member ID is required' });

    const expectedCurrentTeacherId = req.body.expectedCurrentTeacherId !== undefined
      ? (sanitizeToObjectId(req.body.expectedCurrentTeacherId) || null)
      : undefined;

    const assignment = await assignRole({
      role: 'secondaryClassAdvisor',
      scopeId: classId,
      teacherId,
      expectedCurrentTeacherId,
      actor: getActor(req),
      reason: sanitizeToString(req.body.reason)
    });

    res.json({
      ok: true,
      message: 'Secondary class advisor assigned successfully.',
      assignment
    });
  } catch (err) {
    if (err.status) {
      return next(err);
    }
    console.error('[PUT /api/roles/classes/:classId/secondary-advisor error]:', err);
    return next(err);
  }
}));

/**
 * DELETE /api/roles/classes/:classId/secondary-advisor
 * Remove secondary class advisor (optional)
 */
router.delete('/classes/:classId/secondary-advisor', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['DELETE /classes/:classId/secondary-advisor']), asyncHandler(async (req, res, next) => {
  try {
    const classId = sanitizeToObjectId(req.params.classId);
    if (!classId) return res.status(400).json({ error: 'Invalid class ID' });

    const classDoc = await M.Class.findById(classId).lean();
    if (!classDoc) return res.status(404).json({ error: 'Class not found' });

    if (!assertInScope(req, classDoc.deptId)) {
      return res.status(403).json({ error: 'Access denied: class department is outside your assigned scope', code: 'FORBIDDEN' });
    }

    const assignment = await endRole({
      role: 'secondaryClassAdvisor',
      scopeId: classId,
      actor: getActor(req),
      reason: sanitizeToString(req.body.reason) || 'Removed secondary advisor'
    });

    res.json({
      ok: true,
      message: 'Secondary class advisor removed successfully.',
      assignment
    });
  } catch (err) {
    if (err.status) {
      return next(err);
    }
    console.error('[DELETE /api/roles/classes/:classId/secondary-advisor error]:', err);
    return next(err);
  }
}));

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
router.put('/blocks/:blockId/warden', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['PUT /blocks/:blockId/warden']), asyncHandler(async (req, res, next) => {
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

    const expectedCurrentTeacherId = req.body.expectedCurrentTeacherId !== undefined
      ? (sanitizeToObjectId(req.body.expectedCurrentTeacherId) || null)
      : undefined;

    const assignment = await assignRole({
      role: 'warden',
      scopeId: blockId,
      teacherId,
      expectedCurrentTeacherId,
      actor: getActor(req),
      reason: sanitizeToString(req.body.reason)
    });

    res.json({
      ok: true,
      message: 'Hostel block warden assigned successfully.',
      assignment
    });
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
router.delete('/blocks/:blockId/warden', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['DELETE /blocks/:blockId/warden']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user.isSudoAdmin) {
      return res.status(403).json({ error: 'Only Sudo Admin can remove hostel wardens.', code: 'FORBIDDEN' });
    }
    if (await isHostelPortalHidden()) {
      return res.status(403).json({ error: 'Hostel management portal is currently hidden.', code: 'PORTAL_HIDDEN' });
    }

    const blockId = sanitizeToObjectId(req.params.blockId);
    if (!blockId) return res.status(400).json({ error: 'Invalid block ID' });

    const assignment = await endRole({
      role: 'warden',
      scopeId: blockId,
      actor: getActor(req),
      reason: sanitizeToString(req.body.reason) || 'Removed warden'
    });

    res.json({
      ok: true,
      message: 'Hostel block warden removed successfully.',
      assignment
    });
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
router.put('/principal', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['PUT /principal']), asyncHandler(async (req, res, next) => {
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
router.put('/super-admin/bulk-toggle', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['PUT /super-admin/bulk-toggle']), asyncHandler(async (req, res, next) => {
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
router.post('/grants', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['POST /grants']), asyncHandler(async (req, res, next) => {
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
router.delete('/grants/:teacherId/:grantId', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['DELETE /grants/:teacherId/:grantId']), asyncHandler(async (req, res, next) => {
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
router.patch('/grants/:teacherId/:grantId', authMiddleware, requirePage('admin', 'assign', { tab: 'roles' }), validate(S['PATCH /grants/:teacherId/:grantId']), asyncHandler(async (req, res, next) => {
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
