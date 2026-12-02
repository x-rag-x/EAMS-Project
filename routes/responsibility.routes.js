const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const M = require('../models');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/responsibility.schema');
const { isSudo, isSudoAdmin, isPrincipalUser, hasInstitutionReach, isHodUser } = require('../utils/access');
const { logAction, getNextLogTrackId } = require('../utils/logAction');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const { matchesUserDept } = require('../utils/leaveAuth');

function canManageResponsibilities(req, targetScope = 'institute', targetDeptId = null) {
  if (!req.user) return false;
  if (isSudo(req) || isSudoAdmin(req.user) || isPrincipalUser(req.user) || hasInstitutionReach(req.user)) return true;
  if ((isHodUser(req.user) || req.user.isHod || req.user.role === 'hod' || req.user.isAdmin) && targetScope === 'department') {
    if (!targetDeptId || !req.user.deptId) return false;
    return String(req.user.deptId) === String(targetDeptId);
  }
  return false;
}

// GET /api/responsibilities — list responsibilities
router.get('/', authMiddleware, validate(S['GET /']), asyncHandler(async (req, res, next) => {
  try {
    const filter = {};
    if (req.query.scope) filter.scope = sanitizeToString(req.query.scope);
    if (req.query.deptId) filter.deptId = sanitizeToString(req.query.deptId);

    const list = await M.Responsibility.find(filter)
      .populate('deptId', 'name code')
      .populate('assignedTeachers', 'fullName name trackId employeeNo department designation')
      .sort({ createdAt: -1 })
      .lean();

    res.json({ ok: true, message: 'Responsibilities retrieved', data: list });
  } catch (err) {
    return next(err);
  }
}));

// GET /api/responsibilities/:id — get single
router.get('/:id', authMiddleware, validate(S['GET /:id']), asyncHandler(async (req, res, next) => {
  try {
    const item = await M.Responsibility.findById(req.params.id)
      .populate('deptId', 'name code')
      .populate('assignedTeachers', 'fullName name trackId employeeNo department designation')
      .lean();

    if (!item) return res.status(404).json({ error: 'Responsibility not found' });
    res.json({ ok: true, message: 'Responsibility retrieved', data: item });
  } catch (err) {
    return next(err);
  }
}));

// POST /api/responsibilities — create responsibility
router.post('/', authMiddleware, validate(S['POST /']), asyncHandler(async (req, res, next) => {
  try {
    const { name, scope, workloadPeriodsPerWeek, deptId, deptName } = req.body;
    if (!name || name.trim() === '') {
      return res.status(400).json({ error: 'Responsibility name is required' });
    }
    const workload = Number(workloadPeriodsPerWeek);
    if (isNaN(workload) || workload < 0) {
      return res.status(400).json({ error: 'Valid workload periods per week required (>= 0)' });
    }

    const assignedScope = scope === 'department' ? 'department' : 'institute';
    if (!canManageResponsibilities(req, assignedScope, deptId)) {
      return res.status(403).json({ error: 'Forbidden: Insufficient permissions to create this responsibility' });
    }

    const trackId = `TR-RES-${Date.now()}-${Math.random().toString(36).substr(2, 6).toUpperCase()}`;
    const actorName = req.user.name || req.user.fullName || req.user.username || 'Admin';

    const respDoc = await M.Responsibility.create({
      trackId,
      name: name.trim(),
      scope: assignedScope,
      workloadPeriodsPerWeek: workload,
      deptId: assignedScope === 'department' ? deptId || null : null,
      deptName: assignedScope === 'department' ? deptName || '' : '',
      assignedTeachers: [],
      createdBy: actorName
    });

    const nextLogTrackId = await getNextLogTrackId();
    await logAction(
      req.user.trackId,
      actorName,
      req.user.role || 'admin',
      'Responsibility Created',
      `Created responsibility "${respDoc.name}" with workload ${respDoc.workloadPeriodsPerWeek} periods/wk`,
      'responsibilities',
      'info',
      req.ip,
      req.user.sessionId,
      { responsibilityId: respDoc._id, trackId: nextLogTrackId }
    );

    res.status(201).json({ ok: true, message: 'Responsibility created', data: respDoc });
  } catch (err) {
    return next(err);
  }
}));

// PUT /api/responsibilities/:id — update responsibility
router.put('/:id', authMiddleware, validate(S['PUT /:id']), asyncHandler(async (req, res, next) => {
  try {
    const item = await M.Responsibility.findById(req.params.id);
    if (!item) return res.status(404).json({ error: 'Responsibility not found' });

    if (!canManageResponsibilities(req, item.scope, item.deptId)) {
      return res.status(403).json({ error: 'Forbidden: Insufficient permissions to update this responsibility' });
    }

    const { name, scope, workloadPeriodsPerWeek, deptId, deptName } = req.body;
    const nextScope = scope !== undefined ? (scope === 'department' ? 'department' : 'institute') : item.scope;
    const nextDeptId = nextScope === 'department'
      ? (deptId !== undefined ? deptId : item.deptId)
      : null;

    if (!canManageResponsibilities(req, nextScope, nextDeptId)) {
      return res.status(403).json({ error: 'Forbidden: Cannot change responsibility scope or department outside your authority' });
    }

    if (name !== undefined) item.name = name.trim();
    if (workloadPeriodsPerWeek !== undefined) {
      const w = Number(workloadPeriodsPerWeek);
      if (isNaN(w) || w < 0) return res.status(400).json({ error: 'Workload must be >= 0' });
      item.workloadPeriodsPerWeek = w;
    }
    item.scope = nextScope;
    item.deptId = nextScope === 'department' ? nextDeptId : null;
    if (deptName !== undefined || nextScope !== 'department') {
      item.deptName = nextScope === 'department' ? (deptName !== undefined ? deptName : item.deptName) : '';
    }

    await item.save();

    const actorName = req.user.name || req.user.fullName || req.user.username || 'Admin';
    const nextLogTrackId = await getNextLogTrackId();
    await logAction(
      req.user.trackId,
      actorName,
      req.user.role || 'admin',
      'Responsibility Updated',
      `Updated responsibility "${item.name}"`,
      'responsibilities',
      'info',
      req.ip,
      req.user.sessionId,
      { responsibilityId: item._id, trackId: nextLogTrackId }
    );

    res.json({ ok: true, message: 'Responsibility updated', data: item });
  } catch (err) {
    return next(err);
  }
}));

// DELETE /api/responsibilities/:id — delete responsibility
router.delete('/:id', authMiddleware, validate(S['DELETE /:id']), asyncHandler(async (req, res, next) => {
  try {
    const item = await M.Responsibility.findById(req.params.id);
    if (!item) return res.status(404).json({ error: 'Responsibility not found' });

    if (!canManageResponsibilities(req, item.scope, item.deptId)) {
      return res.status(403).json({ error: 'Forbidden: Insufficient permissions to delete this responsibility' });
    }

    // Unassign from all teachers first
    await M.Teacher.updateMany(
      { responsibilities: item._id },
      { $pull: { responsibilities: item._id } }
    );

    await M.Responsibility.findByIdAndDelete(req.params.id);

    const actorName = req.user.name || req.user.fullName || req.user.username || 'Admin';
    const nextLogTrackId = await getNextLogTrackId();
    await logAction(
      req.user.trackId,
      actorName,
      req.user.role || 'admin',
      'Responsibility Deleted',
      `Deleted responsibility "${item.name}"`,
      'responsibilities',
      'warning',
      req.ip,
      req.user.sessionId,
      { responsibilityId: item._id, trackId: nextLogTrackId }
    );

    res.json({ ok: true, message: 'Responsibility deleted successfully' });
  } catch (err) {
    return next(err);
  }
}));

// POST /api/responsibilities/:id/assign — assign teacher(s)
router.post('/:id/assign', authMiddleware, validate(S['POST /:id/assign']), asyncHandler(async (req, res, next) => {
  try {
    const item = await M.Responsibility.findById(req.params.id);
    if (!item) return res.status(404).json({ error: 'Responsibility not found' });

    if (!canManageResponsibilities(req, item.scope, item.deptId)) {
      return res.status(403).json({ error: 'Forbidden: Insufficient permissions' });
    }

    const { teacherIds } = req.body;
    if (!Array.isArray(teacherIds) || teacherIds.length === 0) {
      return res.status(400).json({ error: 'teacherIds array is required' });
    }

    if (item.scope === 'department') {
      const teachers = await M.Teacher.find({ _id: { $in: teacherIds } })
        .select('_id deptId deptCode department deptName')
        .lean();
      if (teachers.length !== teacherIds.length) {
        return res.status(404).json({ error: 'One or more teachers were not found' });
      }
      const targetDept = { deptId: item.deptId, deptName: item.deptName };
      const crossDept = teachers.some(t => !matchesUserDept(targetDept, t) && (!item.deptId || String(t.deptId || '') !== String(item.deptId)));
      if (crossDept) {
        return res.status(403).json({ error: 'All assigned teachers must belong to the responsibility department' });
      }
    }

    // Add to responsibility
    await M.Responsibility.findByIdAndUpdate(item._id, {
      $addToSet: { assignedTeachers: { $each: teacherIds } }
    });

    // Add to each teacher document
    await M.Teacher.updateMany(
      { _id: { $in: teacherIds } },
      { $addToSet: { responsibilities: item._id } }
    );

    const updated = await M.Responsibility.findById(item._id)
      .populate('assignedTeachers', 'fullName name trackId employeeNo department designation')
      .lean();

    const actorName = req.user.name || req.user.fullName || req.user.username || 'Admin';
    const nextLogTrackId = await getNextLogTrackId();
    await logAction(
      req.user.trackId || req.user._id,
      actorName,
      req.user.role || 'admin',
      'Responsibility Teachers Assigned',
      `Assigned ${teacherIds.length} teacher(s) to "${item.name}"`,
      'responsibilities',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'responsibilities', responsibilityId: item._id, teacherIds, trackId: nextLogTrackId }
    );

    res.json({ ok: true, message: 'Teachers assigned successfully', data: updated });
  } catch (err) {
    return next(err);
  }
}));

// POST /api/responsibilities/:id/unassign — unassign teacher
router.post('/:id/unassign', authMiddleware, validate(S['POST /:id/unassign']), asyncHandler(async (req, res, next) => {
  try {
    const item = await M.Responsibility.findById(req.params.id);
    if (!item) return res.status(404).json({ error: 'Responsibility not found' });

    if (!canManageResponsibilities(req, item.scope, item.deptId)) {
      return res.status(403).json({ error: 'Forbidden: Insufficient permissions' });
    }

    const { teacherId } = req.body;
    if (!teacherId) return res.status(400).json({ error: 'teacherId is required' });

    await M.Responsibility.findByIdAndUpdate(item._id, {
      $pull: { assignedTeachers: teacherId }
    });

    await M.Teacher.findByIdAndUpdate(teacherId, {
      $pull: { responsibilities: item._id }
    });

    const updated = await M.Responsibility.findById(item._id)
      .populate('assignedTeachers', 'fullName name trackId employeeNo department designation')
      .lean();

    const actorName = req.user.name || req.user.fullName || req.user.username || 'Admin';
    const nextLogTrackId = await getNextLogTrackId();
    await logAction(
      req.user.trackId || req.user._id,
      actorName,
      req.user.role || 'admin',
      'Responsibility Teacher Unassigned',
      `Unassigned teacher ${teacherId} from "${item.name}"`,
      'responsibilities',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'responsibilities', responsibilityId: item._id, teacherId, trackId: nextLogTrackId }
    );

    res.json({ ok: true, message: 'Teacher unassigned successfully', data: updated });
  } catch (err) {
    return next(err);
  }
}));

module.exports = router;
