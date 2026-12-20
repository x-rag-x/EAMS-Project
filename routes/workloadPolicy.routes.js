const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const M = require('../models');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/workloadPolicy.schema');
const { isSudo, isSudoAdmin } = require('../utils/access');
const { logAction, getNextLogTrackId } = require('../utils/logAction');
const { invalidateSettingsCache } = require('../utils/settingsCache');
const ttAccess = require('../services/ttAccess');

const DEFAULT_RULES = [
  { designation: 'Professor', minPerWeek: 14, maxPerWeek: 18, maxPerDay: 4, maxInRow: 2, floorLoad: 8 },
  { designation: 'Associate Professor', minPerWeek: 16, maxPerWeek: 20, maxPerDay: 4, maxInRow: 3, floorLoad: 10 },
  { designation: 'Assistant Professor', minPerWeek: 18, maxPerWeek: 24, maxPerDay: 5, maxInRow: 3, floorLoad: 10 },
  { designation: 'Lecturer', minPerWeek: 18, maxPerWeek: 24, maxPerDay: 5, maxInRow: 3, floorLoad: 10 },
  { designation: 'Default', minPerWeek: 18, maxPerWeek: 24, maxPerDay: 5, maxInRow: 3, floorLoad: 10 }
];

// GET /api/workload-policy — list all or filter by deptId
router.get('/', authMiddleware, validate(S['GET /']), asyncHandler(async (req, res, next) => {
  try {
    if (req.user && req.user.role === 'student') {
      return res.status(403).json({ error: 'Forbidden: Students cannot access workload policies' });
    }
    const u = req.user || {};
    const isInstWide = Boolean(u.isAdmin || u.isSudoAdmin || u.isSuperAdmin || u.isPrincipal || ['admin', 'sudo', 'principal'].includes(u.role));
    const filter = {};
    if (isInstWide) {
      if (req.query.deptId) filter.deptId = req.query.deptId;
    } else {
      const callerDeptId = u.deptId ? String(u.deptId) : '';
      if (!callerDeptId) {
        return res.json({ ok: true, message: 'Workload policies retrieved', data: [] });
      }
      if (req.query.deptId && String(req.query.deptId) !== callerDeptId) {
        return res.status(403).json({ error: 'Forbidden: You can only view workload policies for your own department.' });
      }
      filter.deptId = callerDeptId;
    }
    const policies = await M.WorkloadPolicy.find(filter).populate('deptId', 'name code').lean();
    res.json({ ok: true, message: 'Workload policies retrieved', data: policies });
  } catch (err) {
    return next(err);
  }
}));

// GET /api/workload-policy/:deptId — get specific department policy (with fallback)
router.get('/:deptId', authMiddleware, validate(S['GET /:deptId']), asyncHandler(async (req, res, next) => {
  try {
    if (req.user && req.user.role === 'student') {
      return res.status(403).json({ error: 'Forbidden: Students cannot access workload policies' });
    }
    const { deptId } = req.params;
    const u = req.user || {};
    const isInstWide = Boolean(u.isAdmin || u.isSudoAdmin || u.isSuperAdmin || u.isPrincipal || ['admin', 'sudo', 'principal'].includes(u.role));
    if (!isInstWide && (!u.deptId || String(u.deptId) !== String(deptId))) {
      return res.status(403).json({ error: 'Forbidden: You can only view workload policies for your own department.' });
    }
    let policy = await M.WorkloadPolicy.findOne({ deptId }).populate('deptId', 'name code').lean();
    if (!policy) {
      const dept = await M.Department.findById(deptId).lean();
      policy = {
        deptId: dept ? dept._id : deptId,
        deptName: dept ? (dept.name || dept.code) : '',
        designationRules: DEFAULT_RULES,
        isDefault: true
      };
    }
    res.json({ ok: true, message: 'Policy retrieved', data: policy });
  } catch (err) {
    return next(err);
  }
}));

// PUT /api/workload-policy/:deptId — update department workload policy
router.put('/:deptId', authMiddleware, validate(S['PUT /:deptId']), asyncHandler(async (req, res, next) => {
  try {
    const { deptId } = req.params;
    const { designationRules } = req.body;

    const caller = req.callerContext || await ttAccess.resolveCallerContext(req).catch(() => null);
    const isTtcLegacy = Boolean(
      req.user.isTimeTableCoordinator === true ||
      req.user.role === 'ttc' ||
      (Array.isArray(req.user.roles) && (req.user.roles.includes('ttCoordinator') || req.user.roles.includes('ttc'))) ||
      (Array.isArray(req.user.specials) && req.user.specials.some(s => s && s.option === 'isTimeTableCoordinator' && s.value !== false))
    );
    const isTtcRole = (caller ? await ttAccess.isCoordinatorForDept(deptId, req.user, caller).catch(() => false) : false) ||
      (isTtcLegacy && String(req.user.deptId || caller?.deptId || '') === String(deptId));
    const isHodForDept = (req.user.isHod && String(req.user.deptId || '') === String(deptId)) ||
      (caller && ttAccess.isHodUserRole(req.user, caller) && String(req.user.deptId || caller.deptId || '') === String(deptId));
    const canEdit = isSudo(req) || isSudoAdmin(req.user) || ttAccess.isRealSudoUser(req.user) || isTtcRole || isHodForDept;

    if (!canEdit) {
      return res.status(403).json({ error: 'Forbidden: Insufficient permissions to edit workload policy' });
    }

    if (!Array.isArray(designationRules) || designationRules.length === 0) {
      return res.status(400).json({ error: 'designationRules array is required' });
    }

    const sanitizedRules = designationRules.map(r => ({
      designation: String(r.designation || '').trim(),
      minPerWeek: Number(r.minPerWeek ?? 18),
      maxPerWeek: Number(r.maxPerWeek ?? 24),
      maxPerDay: Number(r.maxPerDay ?? 5),
      maxInRow: Number(r.maxInRow ?? 3),
      floorLoad: Number(r.floorLoad ?? 10),
      rank: (r.rank === null || r.rank === undefined || r.rank === '') ? null : Number(r.rank)
    }));

    const dept = await M.Department.findById(deptId).lean();
    const deptName = dept ? (dept.name || dept.code) : '';
    const prevPolicy = typeof M.WorkloadPolicy.findOne === 'function'
      ? await M.WorkloadPolicy.findOne({ deptId }).lean().catch(() => null)
      : null;
    const actorName = req.user.name || req.user.fullName || req.user.username || 'Admin';

    const policy = await M.WorkloadPolicy.findOneAndUpdate(
      { deptId },
      {
        $set: {
          deptId,
          deptName,
          designationRules: sanitizedRules,
          updatedBy: actorName
        }
      },
      { upsert: true, returnDocument: 'after' }
    );

    try {
      if (M.SettingHistory && typeof M.SettingHistory.create === 'function') {
        await M.SettingHistory.create({
          card: 'Timetable Rule Book',
          key: 'timetableWorkload',
          field: (dept && (dept.code || dept.name)) || String(deptId),
          previousValue: prevPolicy ? prevPolicy.designationRules : null,
          newValue: sanitizedRules,
          updatedBy: {
            role: req.user.role || 'ttc',
            username: String(req.user.username || actorName).toLowerCase().slice(0, 64),
            name: actorName.slice(0, 120),
            trackId: req.user.trackId || '',
            ip: req.ip || ''
          }
        });
      }
    } catch { /* non-fatal history snapshot */ }

    invalidateSettingsCache('timetableWorkload');

    const nextLogTrackId = await getNextLogTrackId();
    await logAction(
      req.user.trackId,
      actorName,
      req.user.role || 'admin',
      'Workload Policy Updated',
      `Updated workload policy for department ${deptName}`,
      'timetable',
      'info',
      req.ip,
      req.user.sessionId,
      { deptId, policyId: policy._id, trackId: nextLogTrackId }
    );

    res.json({ ok: true, message: 'Workload policy updated', data: policy });
  } catch (err) {
    return next(err);
  }
}));

async function canEditDeptWorkload(req, deptId) {
  const caller = req.callerContext || await ttAccess.resolveCallerContext(req).catch(() => null);
  const isTtcLegacy = Boolean(
    req.user.isTimeTableCoordinator === true ||
    req.user.role === 'ttc' ||
    (Array.isArray(req.user.roles) && (req.user.roles.includes('ttCoordinator') || req.user.roles.includes('ttc'))) ||
    (Array.isArray(req.user.specials) && req.user.specials.some(s => s && s.option === 'isTimeTableCoordinator' && s.value !== false))
  );
  const isTtcRole = (caller ? await ttAccess.isCoordinatorForDept(deptId, req.user, caller).catch(() => false) : false) ||
    (isTtcLegacy && String(req.user.deptId || caller?.deptId || '') === String(deptId));
  const isHodForDept = (req.user.isHod && String(req.user.deptId || '') === String(deptId)) ||
    (caller && ttAccess.isHodUserRole(req.user, caller) && String(req.user.deptId || caller.deptId || '') === String(deptId));
  return isSudo(req) || isSudoAdmin(req.user) || ttAccess.isRealSudoUser(req.user) || isTtcRole || isHodForDept;
}

// GET /api/workload-policy/:deptId/staff — list all staff in department with their workload overrides
router.get('/:deptId/staff', authMiddleware, validate(S['GET /:deptId/staff']), asyncHandler(async (req, res, next) => {
  try {
    if (req.user && req.user.role === 'student') {
      return res.status(403).json({ error: 'Forbidden: Students cannot access staff workload details' });
    }
    const { deptId } = req.params;
    const isPriv = isSudo(req) || isSudoAdmin(req.user) || ttAccess.isRealSudoUser(req.user) || req.user.role === 'principal' || req.user.isPrincipal;
    if (!isPriv && !(await canEditDeptWorkload(req, deptId)) && String(req.user.deptId || '') !== String(deptId)) {
      return res.status(403).json({ error: 'Forbidden: Department outside your scope' });
    }
    const dept = await M.Department.findById(deptId).lean();
    if (!dept) return res.status(404).json({ error: 'Department not found' });

    const orClauses = [{ deptId: dept._id }];
    if (dept.code) orClauses.push({ deptCode: String(dept.code).toUpperCase() });
    if (dept.name) orClauses.push({ department: dept.name });

    const staff = await M.Teacher.find({
      status: { $ne: 'archived' },
      $or: orClauses
    })
      .select('_id fullName name displayName employeeNo designation deptId deptCode department workloadOverride responsibilities')
      .populate('responsibilities', 'name workloadPeriodsPerWeek')
      .sort({ fullName: 1 })
      .lean();

    res.json({
      ok: true,
      message: 'Department staff workloads retrieved',
      data: {
        dept: { _id: dept._id, name: dept.name, code: dept.code },
        staff
      }
    });
  } catch (err) {
    return next(err);
  }
}));

// PUT /api/workload-policy/:deptId/staff — update per-staff workload overrides
router.put('/:deptId/staff', authMiddleware, validate(S['PUT /:deptId/staff']), asyncHandler(async (req, res, next) => {
  try {
    const { deptId } = req.params;
    const { staffWorkloads } = req.body;

    const canEdit = await canEditDeptWorkload(req, deptId);
    if (!canEdit) {
      return res.status(403).json({ error: 'Forbidden: Insufficient permissions to edit staff workloads' });
    }

    const dept = await M.Department.findById(deptId).lean();
    if (!dept) return res.status(404).json({ error: 'Department not found' });

    const normNum = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
    const bulkOps = [];
    for (const item of staffWorkloads) {
      const ov = {
        minPerWeek: normNum(item.minPerWeek),
        maxPerWeek: normNum(item.maxPerWeek),
        maxPerDay: normNum(item.maxPerDay),
        maxInRow: normNum(item.maxInRow),
        floorLoad: normNum(item.floorLoad)
      };
      const hasAny = Object.values(ov).some(v => v !== null && Number.isFinite(v));
      bulkOps.push({
        updateOne: {
          filter: { _id: item.teacherId, deptId: dept._id },
          update: { $set: { workloadOverride: hasAny ? ov : { minPerWeek: null, maxPerWeek: null, maxPerDay: null, maxInRow: null, floorLoad: null } } }
        }
      });
    }

    if (bulkOps.length > 0) {
      await M.Teacher.bulkWrite(bulkOps);
    }

    const actorName = req.user.name || req.user.fullName || req.user.username || 'Admin';
    const deptLabel = (dept && (dept.code || dept.name)) || String(deptId);
    try {
      if (M.SettingHistory && typeof M.SettingHistory.create === 'function') {
        await M.SettingHistory.create({
          card: 'Timetable Rule Book',
          key: 'timetableWorkload',
          field: `${deptLabel} Staff Workloads`,
          previousValue: null,
          newValue: staffWorkloads.map(s => ({
            teacherId: String(s.teacherId),
            maxPerWeek: s.maxPerWeek ?? null,
            minPerWeek: s.minPerWeek ?? null
          })),
          updatedBy: {
            role: req.user.role || 'ttc',
            username: String(req.user.username || actorName).toLowerCase().slice(0, 64),
            name: actorName.slice(0, 120),
            trackId: req.user.trackId || '',
            ip: req.ip || ''
          }
        });
      }
    } catch { /* non-fatal history snapshot */ }

    invalidateSettingsCache('timetableWorkload');

    const nextLogTrackId = await getNextLogTrackId();
    await logAction(
      req.user.trackId,
      actorName,
      req.user.role || 'admin',
      'Staff Workloads Updated',
      `Updated individual staff workload overrides for ${deptLabel} (${bulkOps.length} staff)`,
      'timetable',
      'info',
      req.ip,
      req.user.sessionId,
      { deptId, updatedCount: bulkOps.length, trackId: nextLogTrackId }
    );

    res.json({ ok: true, message: 'Staff workloads updated', data: { updatedCount: bulkOps.length } });
  } catch (err) {
    return next(err);
  }
}));

module.exports = router;
