const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const M = require('../models');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/hallShift.schema');
const { isSudo, isSudoAdmin, isPrincipalUser, hasInstitutionReach, isHodUser } = require('../utils/access');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const { acceptHallShift } = require('../services/hallShiftService');
const { matchesUserDept } = require('../utils/leaveAuth');
const { logAction, getNextLogTrackId } = require('../utils/logAction');

function hasInstHallShiftReach(req) {
  if (!req || !req.user) return false;
  return isSudo(req) || isSudoAdmin(req.user) || isPrincipalUser(req.user) || hasInstitutionReach(req.user);
}

function isTtcOrAdmin(req) {
  if (!req.user) return false;
  if (hasInstHallShiftReach(req)) return true;
  if (req.user.isTimeTableCoordinator || isHodUser(req.user) || req.user.isHod || req.user.role === 'hod' || req.user.isAdmin) return true;
  return false;
}

async function getCallerDeptClassIds(user) {
  if (!user) return [];
  const deptOr = [];
  if (user.deptId) deptOr.push({ deptId: user.deptId });
  if (user.deptCode) deptOr.push({ deptCode: user.deptCode });
  if (user.department || user.deptName) deptOr.push({ deptName: user.department || user.deptName });
  if (!deptOr.length) return [];
  const classes = await M.Class.find({ $or: deptOr }).select('_id').lean();
  return classes.map(c => c._id);
}

async function isShiftInCallerDept(req, shift) {
  if (hasInstHallShiftReach(req)) return true;
  if (!shift || !shift.classId) return false;
  const cls = await M.Class.findById(shift.classId).select('deptId deptCode deptName').lean();
  if (!cls) return false;
  return matchesUserDept(req.user, cls);
}

// GET /api/hall-shifts — list hall shifts
router.get('/', authMiddleware, validate(S['GET /']), asyncHandler(async (req, res, next) => {
  try {
    if (!isTtcOrAdmin(req)) return res.status(403).json({ error: 'Access denied' });

    const filter = {};
    if (req.query.status) filter.status = sanitizeToString(req.query.status);
    if (req.query.date) filter.date = sanitizeToString(req.query.date);
    if (req.query.examId) filter.examId = sanitizeToString(req.query.examId);
    if (req.query.classId) filter.classId = sanitizeToString(req.query.classId);

    if (!hasInstHallShiftReach(req)) {
      const deptClassIds = await getCallerDeptClassIds(req.user);
      if (!deptClassIds.length) {
        return res.json({ ok: true, data: [] });
      }
      if (filter.classId) {
        if (!deptClassIds.some(id => String(id) === String(filter.classId))) {
          return res.status(403).json({ error: 'Access denied: Class is outside your department' });
        }
      } else {
        filter.classId = { $in: deptClassIds };
      }
    }

    const shifts = await M.HallShift.find(filter)
      .populate('examId', 'title examType academicYear semester')
      .populate('currentHallId', 'hallNo name capacity')
      .populate('suggestedHalls.hallId', 'hallNo name capacity')
      .sort({ date: 1, createdAt: -1 })
      .lean();

    return res.json({ ok: true, data: shifts });
  } catch (err) {
    return next(err);
  }
}));

// POST /api/hall-shifts/:id/accept — accept a hall shift
router.post('/:id/accept', authMiddleware, validate(S['POST /:id/accept']), asyncHandler(async (req, res, next) => {
  try {
    if (!isTtcOrAdmin(req)) return res.status(403).json({ error: 'Access denied' });

    const shift = await M.HallShift.findById(req.params.id).lean();
    if (!shift) return res.status(404).json({ error: 'Hall shift not found.' });
    if (!(await isShiftInCallerDept(req, shift))) {
      return res.status(403).json({ error: 'Access denied: Hall shift belongs to another department' });
    }

    const actor = req.user.name || req.user.fullName || req.user.username || 'TTC';
    const chosenHallId = req.body.chosenHallId || null;

    const result = await acceptHallShift(req.params.id, actor, chosenHallId, {
      user: req.user,
      ip: req.ip
    });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
}));

// POST /api/hall-shifts/:id/release — release a hall shift
router.post('/:id/release', authMiddleware, validate(S['POST /:id/release']), asyncHandler(async (req, res, next) => {
  try {
    if (!isTtcOrAdmin(req)) return res.status(403).json({ error: 'Access denied' });

    const shift = await M.HallShift.findById(req.params.id);
    if (!shift) return res.status(404).json({ error: 'Hall shift not found.' });
    if (!(await isShiftInCallerDept(req, shift))) {
      return res.status(403).json({ error: 'Access denied: Hall shift belongs to another department' });
    }

    shift.status = 'released';
    await shift.save();

    const nextLogTrackId = await getNextLogTrackId();
    await logAction(
      req.user.trackId || req.user._id,
      req.user.name || req.user.fullName || req.user.username || 'TTC',
      req.user.role || 'teacher',
      'Hall Shift Released',
      `Released hall shift ${shift.trackId || shift._id} for ${shift.date}`,
      'timetable',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'timetable', shiftId: shift._id, date: shift.date, trackId: nextLogTrackId }
    );

    return res.json({ ok: true, message: 'Hall shift released.' });
  } catch (err) {
    return next(err);
  }
}));

module.exports = router;
