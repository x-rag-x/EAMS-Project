const express = require('express');
const mongoose = require('mongoose');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const M = require('../models');
const { authMiddleware, requirePage } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/assignments.schema');
const { logAction } = require('../utils/logAction');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const { syncClassSubjectSet } = require('../services/subjectSetService');

// The Admin page asks for everyone's allocations. Its admins are stored as teachers, so the role alone says nothing.
const adminForAll = requirePage('admin', 'view');
router.get('/', authMiddleware, validate(S['GET /']), (req, res, next) => (req.query.all === 'true' ? adminForAll(req, res, next) : next()), asyncHandler(async (req, res) => {
  const filter = {};
  if (req.query.all === 'true') {
    if (req.scope?.type === 'department') {
      if (!req.scope.deptId) return res.json([]);
      const [classes, teachers] = await Promise.all([M.Class, M.Teacher].map(Model => Model.find({ deptId: req.scope.deptId }).select('_id').lean()));
      filter.$or = [{ classId: { $in: classes.map(c => String(c._id)) } }, { teacherId: { $in: teachers.map(t => String(t._id)) } }];
    }
    return res.json(await M.Assignment.find(filter).sort({ teacherName: 1 }).lean());
  }
  if (req.user.role === 'student') {
    if (!req.user.classId && !req.user.class) return res.json([]);
    filter.classId = req.user.classId || req.user.class;
    return res.json(await M.Assignment.find(filter).sort({ teacherName: 1 }));
  }
  if (req.query.subjectId) filter.subjectId = sanitizeToString(req.query.subjectId);
  if (req.query.teacherId) filter.teacherId = sanitizeToString(req.query.teacherId);
  else if (!req.query.subjectId && !req.query.classId && req.user.role === 'teacher')
    filter.teacherId = req.user.roleId || req.user._id;
  if (req.query.classId) filter.classId = sanitizeToString(req.query.classId);
  res.json(await M.Assignment.find(filter).sort({ teacherName: 1 }));
}));

router.post('/', authMiddleware, validate(S['POST /']), requirePage('admin', 'create', { tab: 'struct' }), asyncHandler(async (req, res) => {
  const teacherId = sanitizeToString(req.body.teacherId);
  const classId = sanitizeToString(req.body.classId);
  const subjectId = sanitizeToString(req.body.subjectId);

  if (!teacherId || !classId || !subjectId) {
    return res.status(400).json({ error: 'teacherId, classId, and subjectId are required' });
  }
  if (mongoose.isValidObjectId(classId)) {
    const clsQuery = M.Class.findById(classId);
    const targetCls = clsQuery && typeof clsQuery.select === 'function'
      ? await clsQuery.select('deptId').lean()
      : await clsQuery;
    if (targetCls && !req.user?.isSudoAdmin && req.scope?.deptId && String(targetCls.deptId) !== String(req.scope.deptId)) {
      return res.status(403).json({ error: 'Access denied: class is outside your department scope' });
    }
  }

  const existing = await M.Assignment.findOne({ teacherId, classId, subjectId });
  if (existing) return res.status(409).json({ error: 'Assignment already exists' });
  const allowedFields = [
    'teacherId', 'teacherName', 'classId', 'className',
    'subjectId', 'subjectName', 'hallNo', 'roomId',
    'periodsPerWeek', 'isLab', 'deptName', 'deptCode',
    'remarks', 'source', 'timetableTrackId'
  ];
  const safeData = {};
  for (const f of allowedFields) {
    if (req.body[f] !== undefined) safeData[f] = req.body[f];
  }
  safeData.teacherId = teacherId;
  safeData.classId = classId;
  safeData.subjectId = subjectId;
  if (req.body.teacherName) safeData.teacherName = String(req.body.teacherName).trim();
  if (req.body.className) safeData.className = String(req.body.className).trim();
  if (req.body.subjectName) safeData.subjectName = String(req.body.subjectName).trim();
  const asgn = await M.Assignment.create(safeData);
  if (classId) {
    const allForClass = await M.Assignment.find({ classId }).lean();
    await syncClassSubjectSet(classId, allForClass, req.user).catch(e => console.warn('[SubjectSet Sync Warn]:', e.message));
  }
  await logAction(req.user._id, req.user.name, req.user.role, 'Assignment Created', `${safeData.subjectName || req.body.subjectName || ''} → ${safeData.className || req.body.className || ''}`, 'data', 'info', req.ip);
  res.status(201).json(asgn);
}));

const SAFE_ASSIGN_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SAFE_HALL_NO_RE = /^[A-Za-z0-9 _./-]{1,32}$/;

function buildSafeAssignmentRow(a, fallbackClassId, fallbackSubjectId, fallbackTeacherId, actorInfo) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
  const targetClassId = a.classId !== undefined ? a.classId : fallbackClassId;
  const targetSubjectId = a.subjectId !== undefined ? a.subjectId : fallbackSubjectId;
  const targetTeacherId = a.teacherId !== undefined ? a.teacherId : fallbackTeacherId;
  if (
    typeof targetClassId !== 'string' || !SAFE_ASSIGN_ID_RE.test(targetClassId) ||
    typeof targetSubjectId !== 'string' || !SAFE_ASSIGN_ID_RE.test(targetSubjectId) ||
    typeof targetTeacherId !== 'string' || !SAFE_ASSIGN_ID_RE.test(targetTeacherId)
  ) {
    return null;
  }
  const hallNo = typeof a.hallNo === 'string' ? a.hallNo.trim() : '';
  if (!hallNo || !SAFE_HALL_NO_RE.test(hallNo)) {
    return null;
  }
  const row = {
    classId: targetClassId,
    subjectId: targetSubjectId,
    teacherId: targetTeacherId,
    hallNo,
    createdBy: actorInfo,
    updatedBy: actorInfo
  };
  if (typeof a.className === 'string') row.className = a.className.trim().slice(0, 120);
  if (typeof a.subjectName === 'string') row.subjectName = a.subjectName.trim().slice(0, 120);
  if (typeof a.teacherName === 'string') row.teacherName = a.teacherName.trim().slice(0, 120);
  if (typeof a.deptName === 'string') row.deptName = a.deptName.trim().slice(0, 120);
  if (typeof a.deptCode === 'string') row.deptCode = a.deptCode.trim().slice(0, 64);
  if (typeof a.remarks === 'string') row.remarks = a.remarks.trim().slice(0, 500);
  if (typeof a.source === 'string' && (a.source === 'timetable' || a.source === 'manual')) row.source = a.source;
  if (typeof a.timetableTrackId === 'string' && SAFE_ASSIGN_ID_RE.test(a.timetableTrackId)) row.timetableTrackId = a.timetableTrackId;
  if (typeof a.roomId === 'string' && SAFE_ASSIGN_ID_RE.test(a.roomId)) row.roomId = a.roomId;
  if (typeof a.periodsPerWeek === 'number' && Number.isFinite(a.periodsPerWeek) && a.periodsPerWeek >= 0 && a.periodsPerWeek <= 50) {
    row.periodsPerWeek = a.periodsPerWeek;
  }
  if (typeof a.isLab === 'boolean') row.isLab = a.isLab;
  return row;
}

router.post('/bulk', authMiddleware, validate(S['POST /bulk']), requirePage('admin', 'create', { tab: 'struct' }), asyncHandler(async (req, res, next) => {
  try {
    const { subjectId, classId, teacherId, assignments } = req.body;

    // Validation: either subjectId, classId, or teacherId must be provided as safe string <= 64 chars
    if (!subjectId && !classId && !teacherId)
      return res.status(400).json({ error: 'Either subjectId, classId, or teacherId is required' });
    if (subjectId !== undefined && subjectId !== null && (typeof subjectId !== 'string' || !SAFE_ASSIGN_ID_RE.test(subjectId)))
      return res.status(400).json({ error: 'Invalid subjectId' });
    if (classId !== undefined && classId !== null && (typeof classId !== 'string' || !SAFE_ASSIGN_ID_RE.test(classId)))
      return res.status(400).json({ error: 'Invalid classId' });
    if (teacherId !== undefined && teacherId !== null && (typeof teacherId !== 'string' || !SAFE_ASSIGN_ID_RE.test(teacherId)))
      return res.status(400).json({ error: 'Invalid teacherId' });
    if (!Array.isArray(assignments) || assignments.length === 0 || assignments.length > 500)
      return res.status(400).json({ error: 'assignments[] must be a non-empty array of at most 500 rows' });

    const actorInfo = { userId: req.user._id, name: req.user.name, trackId: req.user.trackId || '' };
    const prepared = [];
    for (let i = 0; i < assignments.length; i++) {
      const safeRow = buildSafeAssignmentRow(assignments[i], classId, subjectId, teacherId, actorInfo);
      if (!safeRow) {
        return res.status(400).json({ error: `Row ${i + 1}: valid classId, subjectId, teacherId and hallNo are required` });
      }
      prepared.push(safeRow);
    }

    if (subjectId) {
      // Duplicate section check (same subject + class)
      const classIds = prepared.map(a => a.classId);
      const uniqueIds = new Set(classIds);
      if (uniqueIds.size !== classIds.length)
        return res.status(409).json({ error: 'Duplicate section detected — each class must appear only once per subject' });

      // Replace: delete old assignments for this subject
      const deleted = await M.Assignment.deleteMany({ subjectId });

      // Insert all new rows in one shot
      const saved = await M.Assignment.insertMany(prepared);
      const affectedClassIds = [...new Set(saved.map(s => s.classId).filter(Boolean))];
      for (const cid of affectedClassIds) {
        const allForClass = await M.Assignment.find({ classId: cid }).lean();
        await syncClassSubjectSet(cid, allForClass, req.user).catch(e => console.warn('[SubjectSet Sync Warn]:', e.message));
      }

      await logAction(
        req.user._id, req.user.name, req.user.role,
        'Assignments Bulk Saved',
        `${saved.length} section(s) for subject ${subjectId} (replaced ${deleted.deletedCount} old)`,
        'data', 'info', req.ip
      );

      return res.status(201).json({ success: true, count: saved.length, data: saved });
    } else if (classId) {
      // Duplicate subject check (same class + subject)
      const subjectIds = prepared.map(a => a.subjectId);
      const uniqueIds = new Set(subjectIds);
      if (uniqueIds.size !== subjectIds.length)
        return res.status(409).json({ error: 'Duplicate subject detected — each subject must appear only once per class' });

      // Replace: delete old assignments for this class
      const deleted = await M.Assignment.deleteMany({ classId });

      // Insert all new rows in one shot
      const saved = await M.Assignment.insertMany(prepared);
      const affectedClassIds = [...new Set(saved.map(s => s.classId).filter(Boolean))];
      for (const cid of affectedClassIds) {
        const allForClass = await M.Assignment.find({ classId: cid }).lean();
        await syncClassSubjectSet(cid, allForClass, req.user).catch(e => console.warn('[SubjectSet Sync Warn]:', e.message));
      }

      await logAction(
        req.user._id, req.user.name, req.user.role,
        'Assignments Bulk Saved',
        `${saved.length} subject(s) for class ${classId} (replaced ${deleted.deletedCount} old)`,
        'data', 'info', req.ip
      );

      return res.status(201).json({ success: true, count: saved.length, data: saved });
    } else if (teacherId) {
      // Duplicate check: each class section and subject must appear only once for this teacher
      const comboKeys = prepared.map(a => `${a.classId}_${a.subjectId}`);
      const uniqueKeys = new Set(comboKeys);
      if (uniqueKeys.size !== comboKeys.length)
        return res.status(409).json({ error: 'Duplicate assignment detected — each class section and subject must appear only once' });

    if (!req.user?.isSudoAdmin && req.scope?.deptId) {
      if (mongoose.isValidObjectId(teacherId)) {
        const targetTeacher = await M.Teacher.findById(teacherId).select('deptId').lean();
        if (targetTeacher && String(targetTeacher.deptId) !== String(req.scope.deptId)) {
          return res.status(403).json({ error: 'Access denied: teacher is outside your department scope' });
        }
      }
    }
    // Replace: delete old assignments for this teacher
    const deleted = await M.Assignment.deleteMany({ teacherId });

      // Insert all new rows in one shot
      const saved = await M.Assignment.insertMany(prepared);
      const affectedClassIds = [...new Set(saved.map(s => s.classId).filter(Boolean))];
      for (const cid of affectedClassIds) {
        const allForClass = await M.Assignment.find({ classId: cid }).lean();
        await syncClassSubjectSet(cid, allForClass, req.user).catch(e => console.warn('[SubjectSet Sync Warn]:', e.message));
      }

      await logAction(
        req.user._id, req.user.name, req.user.role,
        'Assignments Bulk Saved',
        `${saved.length} teaching allocation(s) for teacher ${teacherId} (replaced ${deleted.deletedCount} old)`,
        'data', 'info', req.ip
      );

      return res.status(201).json({ success: true, count: saved.length, data: saved });
    }
  } catch (err) {
    console.error('Bulk assignment error:', err);
    return next(err);
  }
}));

router.delete('/:id', authMiddleware, validate(S['DELETE /:id']), requirePage('admin', 'delete', { tab: 'struct' }), asyncHandler(async (req, res) => {
  const asgn = await M.Assignment.findById(req.params.id).lean();
  if (asgn) {
    if (!req.user?.isSudoAdmin && req.scope?.deptId && asgn.classId && mongoose.isValidObjectId(asgn.classId)) {
      const clsChk = await M.Class.findById(asgn.classId).select('deptId').lean();
      if (clsChk && String(clsChk.deptId) !== String(req.scope.deptId)) {
        return res.status(403).json({ error: 'Access denied: assignment is outside your department scope' });
      }
    }
    await M.UndoLog.create({
      collectionName: 'assignments',
      label: `Assignment: ${asgn.subjectName || asgn.subjectId || 'Subject'} (${asgn.className || asgn.classId || 'Class'})`,
      snapshot: asgn,
      deletedBy: req.user.name || req.user.username || 'admin',
      expiresAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000)
    }).catch(err => console.warn('[UndoLog Error]:', err.message));
    await M.Assignment.findByIdAndDelete(req.params.id);
    if (asgn.classId) {
      const remaining = await M.Assignment.find({ classId: asgn.classId }).lean();
      await syncClassSubjectSet(asgn.classId, remaining, req.user).catch(e => console.warn('[SubjectSet Sync Warn]:', e.message));
    }
  }
  await logAction(req.user._id, req.user.name, req.user.role, 'Assignment Removed', asgn?.subjectName || req.params.id, 'data', 'warning', req.ip);
  res.json({ deleted: true });
}));

module.exports = router;
