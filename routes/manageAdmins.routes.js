/**
 * routes/manageAdmins.routes.js
 * Manage Portal Admin Management API
 * Backed by modern M.Teacher.pageRights access system.
 * Allows viewing, granting, and revoking Manage portal delegated access.
 */

const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const mongoose = require('mongoose');
const M = require('../models');
const { authMiddleware, isSudo, assertInScope } = require('../middleware/auth');
const { isTabAllowed } = require('../config/pageRegistry');
const { isSudoAdmin, isSuperAdmin, isPrincipalUser } = require('../utils/access');
const { validate } = require('../middleware/validate');
const { confirmPassword } = require('../middleware/confirmPassword');
const S = require('../validation/manageAdmins.schema');
const { logAction } = require('../utils/logAction');
const { sanitizeToObjectId } = require('../utils/sanitizeQuery');
const { parseAllowedTabs } = require('../config/pageRegistry');
const { assertNotLastSudoAdmin } = require('../utils/adminGuards');

const MANAGE_PORTAL_MODULES = ['calendar', 'exam', 'attendance', 'subjects', 'years'];

/**
 * Authorize Executive Access (admin page, roles tab) or Sudo Admin / legacy manage settings access.
 * Enforces `req.scope` cleanly so department-scoped callers only see/manage their department.
 */
function requirePortalAdminsAccess(mode = 'view') {
  return function portalAdminsGuard(req, res, next) {
    if (!req.user) {
      return res.status(401).json({ error: 'Unauthorized: Authentication required.' });
    }
    if (isSudo(req)) {
      req.scope = { type: 'institution', deptId: null, deptName: null };
      return next();
    }

    const pages = req.access?.pages || {};
    const adminGrant = pages.admin;
    const manageGrant = pages.manage;

    const canViaAdminRoles = Boolean(
      adminGrant &&
      (!Array.isArray(adminGrant.allowedTabs) || adminGrant.allowedTabs.includes('*') || adminGrant.allowedTabs.includes('roles')) &&
      isTabAllowed('admin', 'roles', adminGrant.module) &&
      (() => {
        const actions = (adminGrant.tabActions && Array.isArray(adminGrant.tabActions.roles))
          ? adminGrant.tabActions.roles
          : (Array.isArray(adminGrant.actions) ? adminGrant.actions : []);
        return mode === 'view'
          ? actions.includes('view')
          : (actions.includes('edit') || actions.includes('assign') || actions.includes('*'));
      })()
    );

    const canViaManage = Boolean(
      manageGrant &&
      (!Array.isArray(manageGrant.allowedTabs) || manageGrant.allowedTabs.includes('*')) &&
      (() => {
        const actions = Array.isArray(manageGrant.actions) ? manageGrant.actions : [];
        return mode === 'view' ? actions.includes('view') : (actions.includes('edit') || actions.includes('*'));
      })()
    );

    if (!canViaAdminRoles && !canViaManage) {
      return res.status(403).json({
        error: 'Access denied: insufficient page rights',
        page: 'admin',
        tab: 'roles',
        action: mode
      });
    }

    const grant = canViaAdminRoles ? adminGrant : manageGrant;
    if ((grant.scope || 'department') === 'institution') {
      req.scope = { type: 'institution', deptId: null, deptName: null };
    } else {
      req.scope = {
        type: 'department',
        deptId: grant.deptId || req.user.deptId || req.user.departmentId || null,
        deptName: grant.dept || req.user.department || req.user.deptName || null
      };
      if (!req.scope.deptId && grant.dept) req.scope.deptId = grant.dept;
    }
    next();
  };
}

/**
 * GET /api/manage-admins
 * Returns all teachers who have access to the Manage portal
 */
router.get('/', authMiddleware, requirePortalAdminsAccess('view'), validate(S['GET /']), asyncHandler(async (req, res, next) => {
  try {
    const teachers = await M.Teacher.find({
      $or: [
        { 'pageRights.grants.page': 'manage' },
        { 'pageRights.grants.page': '*' },
        { 'pageRights.accessRole': 'sudoAdmin' },
        { 'specials.option': 'isAdmin' }
      ]
    }).select('fullName username email department deptId specials pageRights createdAt').lean();

    const result = [];
    const seenTeacherIds = new Set();

    for (const t of teachers) {
      if (!assertInScope(req, t.deptId || t.department)) continue;
      const isSudoUser = t.pageRights?.accessRole === 'sudoAdmin' || (Array.isArray(t.specials) && t.specials.some(s => s && s.option === 'isAdmin'));
      const grants = (Array.isArray(t.pageRights?.grants) ? t.pageRights.grants : []).filter(g => g && g.enabled !== false && (g.page === 'manage' || g.page === '*'));

      if (grants.length > 0) {
        for (const g of grants) {
          let perms = [];
          if (Array.isArray(g.allowedTabs) && g.allowedTabs.length && !g.allowedTabs.includes('*')) {
            perms = g.allowedTabs;
          } else if (g.module && g.module !== '*') {
            perms = parseAllowedTabs('manage', g.module);
          } else {
            perms = [...MANAGE_PORTAL_MODULES];
          }

          result.push({
            _id: String(g._id || t._id),
            grantId: String(g._id || ''),
            teacherId: String(t._id),
            name: t.fullName,
            username: t.username,
            email: t.email || '',
            department: t.department || '',
            type: 'teacher',
            active: g.enabled !== false,
            isFullAdmin: isSudoUser,
            permissions: perms,
            addedBy: g.grantedBy?.name || (isSudoUser ? 'System' : 'Administrator'),
            grantedAt: g.grantedAt || t.createdAt || new Date()
          });
          seenTeacherIds.add(String(t._id));
        }
      } else if (isSudoUser && !seenTeacherIds.has(String(t._id))) {
        result.push({
          _id: String(t._id),
          grantId: '',
          teacherId: String(t._id),
          name: t.fullName,
          username: t.username,
          email: t.email || '',
          department: t.department || '',
          type: 'teacher',
          active: true,
          isFullAdmin: true,
          permissions: [...MANAGE_PORTAL_MODULES],
          addedBy: 'Super Administrator',
          grantedAt: t.createdAt || new Date()
        });
        seenTeacherIds.add(String(t._id));
      }
    }

    res.json(result);
  } catch (err) {
    console.error('[GET /api/manage-admins error]:', err);
    return next(err);
  }
}));

/**
 * POST /api/manage-admins
 * Grant Manage portal access to a teacher
 */
router.post('/', authMiddleware, requirePortalAdminsAccess('edit'), validate(S['POST /']), confirmPassword('roles'), asyncHandler(async (req, res, next) => {
  try {
    const { teacherId, permissions } = req.body;
    const tId = sanitizeToObjectId(teacherId);
    if (!tId) {
      return res.status(400).json({ error: 'Faculty member ID is required' });
    }

    const teacher = await M.Teacher.findById(tId);
    if (!teacher) {
      return res.status(404).json({ error: 'Faculty member not found' });
    }

    if (!assertInScope(req, teacher.deptId || teacher.department)) {
      return res.status(403).json({ error: 'Access denied: faculty member is outside your department scope' });
    }

    if (
      String(teacher._id) === String(req.user._id) ||
      (req.user.trackId && teacher.trackId && String(teacher.trackId) === String(req.user.trackId))
    ) {
      return res.status(403).json({ error: 'Access denied: cannot grant or elevate your own Manage portal access' });
    }

    const isCallerSudo = isSudo(req) || isSudoAdmin(req.user);
    if (!isCallerSudo && (isSudoAdmin(teacher) || isSuperAdmin(teacher) || isPrincipalUser(teacher))) {
      return res.status(403).json({ error: 'Access denied: cannot modify protected administrator privileges' });
    }

    const allManageTabs = MANAGE_PORTAL_MODULES;
    const allowedManageTabs = [...MANAGE_PORTAL_MODULES, 'settings'];
    const requestedPerms = Array.isArray(permissions) && permissions.length > 0
      ? permissions.filter(p => allowedManageTabs.includes(p))
      : [...allManageTabs];

    let selectedPerms = requestedPerms;
    let grantedActions = ['view', 'create', 'edit'];

    if (!isCallerSudo) {
      const callerManage = req.access?.pages?.manage;
      if (!callerManage) {
        return res.status(403).json({ error: 'Access denied: manage portal right required' });
      }
      const callerActions = Array.isArray(callerManage.actions) ? callerManage.actions : [];
      const callerTabs = Array.isArray(callerManage.allowedTabs) ? callerManage.allowedTabs : [];
      const callerHasAllTabs = callerTabs.includes('*') || allowedManageTabs.every(t => callerTabs.includes(t));

      if (!callerHasAllTabs) {
        const unauthorizedTab = requestedPerms.find(p => !callerTabs.includes(p));
        if (Array.isArray(permissions) && permissions.length > 0 && unauthorizedTab) {
          return res.status(403).json({ error: `Privilege ceiling exceeded: tab '${unauthorizedTab}' not held` });
        }
        selectedPerms = requestedPerms.filter(p => callerTabs.includes(p));
      }
      if (selectedPerms.length === 0) {
        return res.status(403).json({ error: 'Privilege ceiling exceeded: no delegable manage tabs held' });
      }
      if (!callerActions.includes('*')) {
        grantedActions = grantedActions.filter(a => callerActions.includes(a));
      }
      if (grantedActions.length === 0) grantedActions = ['view'];
    }

    const grantId = new mongoose.Types.ObjectId();
    const isAll = selectedPerms.length === allManageTabs.length && isCallerSudo;
    const moduleRule = isAll ? '*' : selectedPerms.map(t => `+${t}`).join(',');

    const newGrant = {
      _id: grantId,
      page: 'manage',
      module: moduleRule,
      scope: isCallerSudo ? 'institution' : 'department',
      deptId: teacher.deptId || null,
      dept: teacher.department || '',
      actions: grantedActions,
      allowedTabs: selectedPerms,
      tabActions: selectedPerms.reduce((acc, tab) => {
        acc[tab] = [...grantedActions];
        return acc;
      }, {}),
      enabled: true,
      validFrom: new Date(),
      source: isCallerSudo ? 'sudo' : 'superAdmin',
      grantedBy: {
        trackId: req.user.trackId || String(req.user._id),
        name: req.user.fullName || req.user.name || req.user.username
      },
      grantedAt: new Date()
    };

    let pr = teacher.pageRights || { accessRole: 'none', version: 0, grants: [] };
    if (!Array.isArray(pr.grants)) pr.grants = [];

    // Replace any existing manage portal grant with the updated one
    pr.grants = pr.grants.filter(g => g.page !== 'manage');
    pr.grants.push(newGrant);

    if (pr.accessRole === 'none' || !pr.accessRole) {
      pr.accessRole = 'subAdmin';
    }
    pr.version = (pr.version || 0) + 1;

    teacher.pageRights = { ...pr };
    teacher.markModified('pageRights');
    teacher.accessVersion = (teacher.accessVersion || 0) + 1;
    await teacher.save();

    await logAction(
      req.user.trackId || String(req.user._id),
      req.user.name || req.user.fullName || req.user.username,
      req.user.role || 'admin',
      'Manage Portal Access Granted',
      `Granted Manage portal access to ${teacher.fullName} (${selectedPerms.join(', ')})`,
      'manage',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'manage', subType: 'grant-manage-access', teacherId: teacher._id, grantId }
    );

    res.json({
      ok: true,
      message: 'Manage portal access granted successfully',
      data: { grantId, teacherId: teacher._id }
    });
  } catch (err) {
    console.error('[POST /api/manage-admins error]:', err);
    return next(err);
  }
}));

/**
 * DELETE /api/manage-admins/:id
 * Revoke Manage portal access from a teacher or grant
 */
router.delete('/:id', authMiddleware, requirePortalAdminsAccess('edit'), validate(S['DELETE /:id']), confirmPassword('roles'), asyncHandler(async (req, res, next) => {
  try {
    const idStr = String(req.params.id);
    let teacher = null;

    if (mongoose.isValidObjectId(idStr)) {
      teacher = await M.Teacher.findOne({
        $or: [
          { _id: idStr },
          { 'pageRights.grants._id': idStr }
        ]
      });
    }

    if (!teacher) {
      teacher = await M.Teacher.findOne({ trackId: idStr });
    }

    if (!teacher) {
      return res.status(404).json({ error: 'Manage portal admin record not found' });
    }

    if (!assertInScope(req, teacher.deptId || teacher.department)) {
      return res.status(403).json({ error: 'Access denied: faculty member is outside your department scope' });
    }

    const isCallerSudo = isSudo(req) || isSudoAdmin(req.user);
    const isTargetSudo = teacher.pageRights?.accessRole === 'sudoAdmin' || isSudoAdmin(teacher);
    if (isTargetSudo) {
      const lastCheck = await assertNotLastSudoAdmin(teacher._id);
      if (!lastCheck.allowed) {
        return res.status(400).json({ error: `Cannot revoke: ${lastCheck.error || lastCheck.reason || 'Cannot remove last sudo admin'}` });
      }
      if (!isCallerSudo) {
        return res.status(403).json({ error: 'Only Sudo Admin can revoke full administrator privileges' });
      }
    }
    if (!isCallerSudo && (isSuperAdmin(teacher) || isPrincipalUser(teacher))) {
      return res.status(403).json({ error: 'Access denied: cannot modify protected administrator privileges' });
    }

    let pr = teacher.pageRights || { accessRole: 'none', version: 0, grants: [] };
    if (!Array.isArray(pr.grants)) pr.grants = [];

    // Only remove 'manage' portal grants (never arbitrary grants for other portals)
    pr.grants = pr.grants.filter(g => !(g.page === 'manage' || (String(g._id) === idStr && g.page === 'manage')));

    const liveGrants = pr.grants.filter(g => g.enabled);
    if (liveGrants.length === 0 && pr.accessRole === 'subAdmin') {
      pr.accessRole = 'none';
    }
    pr.version = (pr.version || 0) + 1;

    teacher.pageRights = { ...pr };
    teacher.markModified('pageRights');
    teacher.accessVersion = (teacher.accessVersion || 0) + 1;
    await teacher.save();

    await logAction(
      req.user.trackId || String(req.user._id),
      req.user.name || req.user.fullName || req.user.username,
      req.user.role || 'admin',
      'Manage Portal Access Revoked',
      `Revoked Manage portal access from ${teacher.fullName}`,
      'manage',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'manage', subType: 'revoke-manage-access', teacherId: teacher._id }
    );

    res.json({
      ok: true,
      message: `Manage portal access revoked for ${teacher.fullName}`
    });
  } catch (err) {
    console.error('[DELETE /api/manage-admins error]:', err);
    return next(err);
  }
}));

module.exports = router;
