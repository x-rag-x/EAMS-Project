const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const M = require('../models');
const { authMiddleware, requirePage } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/departments.schema');
const { logAction } = require('../utils/logAction');
const countService = require('../services/countService');
const { sanitizeFixedActivities } = require('../utils/fixedActivities');

const allowedDepartmentFields = [
  'name', 'code', 'number', 'twoLetterCode', 'threeLetterCode',
  'hodId', 'hodName', 'secondaryHodId', 'secondaryHodName',
  'category', 'courseType', 'branch', 'icon',
  'fixedActivities' // plan 2.5: the department's list of fixed activities, validated below
];

function normalizeDeptCategory(val) {
  const s = String(val || '').trim().toLowerCase();
  if (s.includes('serv') || s.includes('supp')) return 'supporting';
  if (s.includes('prog')) return 'programme';
  return val;
}

router.get('/', authMiddleware, validate(S['GET /']), async (req, res) => res.json(await M.Department.find().sort({ name: 1 }).lean()));

router.post('/', authMiddleware, requirePage('admin', 'create', { tab: 'depts' }), validate(S['POST /']), asyncHandler(async (req, res, next) => {
  try {
    const safeData = {};
    for (const f of allowedDepartmentFields) {
      if (req.body[f] !== undefined) safeData[f] = req.body[f];
    }
    if (safeData.category !== undefined) {
      safeData.category = normalizeDeptCategory(safeData.category);
    }
    if (safeData.fixedActivities !== undefined) {
      try {
        safeData.fixedActivities = sanitizeFixedActivities(safeData.fixedActivities);
      } catch (e) {
        return next(e);
      }
    }
    const dept = await M.Department.create(safeData);
    await countService.modifyCount('departments', 1).catch(() => {});
    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      req.user.role,
      'Department Added',
      `${dept.name} (${dept.deptNumber || dept.code || ''})`,
      'data',
      'info',
      req.ip,
      req.user.sessionId,
      {
        module: 'admin',
        subType: 'entry-create',
        trackId: req.user.trackId,
        actingWithAdminRights: req.user.actingWithAdminRights,
        changes: { before: null, after: dept.toObject ? dept.toObject() : dept }
      }
    );
    res.status(201).json(dept);
  } catch (err) { return next(err); }
}));

router.put('/:id', authMiddleware, requirePage('admin', 'edit', { tab: 'depts' }), validate(S['PUT /:id']), asyncHandler(async (req, res, next) => {
  try {
    const before = await M.Department.findById(req.params.id).lean();
    const safeUpdate = {};
    for (const f of allowedDepartmentFields) {
      if (req.body[f] !== undefined) safeUpdate[f] = req.body[f];
    }
    if (safeUpdate.category !== undefined) {
      safeUpdate.category = normalizeDeptCategory(safeUpdate.category);
    }
    if (safeUpdate.fixedActivities !== undefined) {
      try {
        safeUpdate.fixedActivities = sanitizeFixedActivities(safeUpdate.fixedActivities);
      } catch (e) {
        return next(e);
      }
    }
    const dept = await M.Department.findByIdAndUpdate(req.params.id, safeUpdate, { returnDocument: 'after' }).lean();
    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      req.user.role,
      'Department Updated',
      dept?.name || '',
      'data',
      'info',
      req.ip,
      req.user.sessionId,
      {
        module: 'admin',
        subType: 'field-edit',
        trackId: req.user.trackId,
        actingWithAdminRights: req.user.actingWithAdminRights,
        changes: { before, after: dept }
      }
    );
    res.json(dept);
  } catch (err) { return next(err); }
}));

router.delete('/:id', authMiddleware, requirePage('admin', 'delete', { tab: 'depts' }), validate(S['DELETE /:id']), asyncHandler(async (req, res, next) => {
  try {
    const dept = await M.Department.findById(req.params.id).lean();
    if (dept) {
      await M.UndoLog.create({
        collectionName: 'departments', label: `Department: ${dept.name}`,
        snapshot: dept, deletedBy: req.user.name, expiresAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000)
      });
      const deletedDept = await M.Department.findByIdAndDelete(req.params.id);
      if (deletedDept !== null) {
        await Promise.resolve(countService.modifyCount && countService.modifyCount('departments', -1)).catch(() => {});
      }
    }
    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      req.user.role,
      'Department Deleted',
      dept?.name || '',
      'data',
      'warning',
      req.ip,
      req.user.sessionId,
      {
        module: 'admin',
        subType: 'entry-delete',
        trackId: req.user.trackId,
        actingWithAdminRights: req.user.actingWithAdminRights,
        changes: { before: dept, after: null }
      }
    );
    res.json({ deleted: true });
  } catch (err) { return next(err); }
}));

module.exports = router;