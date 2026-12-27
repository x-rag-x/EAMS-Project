'use strict';

const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const { registerParamChecks } = require('../middleware/paramChecks');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/timetableRulebook.schema');
const ttAccess = require('../services/ttAccess');
const ttRulebook = require('../services/ttRulebook');
const { actorRole } = require('../utils/access');
const timingSetsService = require('../services/timingSets.service');
const { sendError } = require('../utils/sendError');

const router = express.Router();
registerParamChecks(router);

function sendRouteError(res, err, fallback) {
  const code = (err && Number(err.status) >= 400 && Number(err.status) < 500) ? Number(err.status) : 500;
  return sendError(res, err, code, fallback);
}

function buildActor(req) {
  return {
    trackId: req.user.trackId || '',
    userId: req.user._id ? String(req.user._id) : '',
    username: req.user.username || req.user.email || req.user.trackId || 'user',
    name: req.user.name || req.user.fullName || req.user.username || 'User',
    role: actorRole(req.user) || 'staff',
    ip: req.ip || '',
    sessionId: req.user.sessionId || ''
  };
}

// GET /api/timetable/rulebook — Fetch active rule flags, metadata, and caller permissions
router.get('/', authMiddleware, validate(S['GET /']), asyncHandler(async (req, res) => {
  try {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required (Rule VIEW-1)', code: 'VIEW-1' });
    }
    if (req.user.role === 'student' || req.user.kind === 'student') {
      return res.status(403).json({ error: 'Students cannot access the Timetable Rule Book (Rule VIEW-2)', code: 'VIEW-2' });
    }
    const caller = req.callerContext || await ttAccess.resolveCallerContext(req);
    req.callerContext = caller;

    const [settings, permissions, timingSets] = await Promise.all([
      ttRulebook.getRulebookSettings(),
      ttRulebook.resolveRulebookPermissions(req.user, caller),
      timingSetsService.getTimingSets()
    ]);

    return res.json({
      ok: true,
      message: 'Timetable Rule Book loaded',
      data: {
        ...settings,
        timingSets,
        permissions
      }
    });
  } catch (err) {
    return sendRouteError(res, err, 'Failed to load Timetable Rule Book');
  }
}));

// GET /api/timetable/rulebook/history — Paginated SettingHistory for Rule Book & Workload Policy changes
router.get('/history', authMiddleware, validate(S['GET /history']), asyncHandler(async (req, res) => {
  try {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required (Rule VIEW-1)', code: 'VIEW-1' });
    }
    if (req.user.role === 'student' || req.user.kind === 'student') {
      return res.status(403).json({ error: 'Students cannot access the Timetable Rule Book (Rule VIEW-2)', code: 'VIEW-2' });
    }
    const history = await ttRulebook.getRulebookHistory(req.query);
    return res.json({
      ok: true,
      message: 'Timetable Rule Book history loaded',
      data: history
    });
  } catch (err) {
    return sendRouteError(res, err, 'Failed to load Rule Book change history');
  }
}));

// PUT /api/timetable/rulebook — Update rule toggles with symmetric coupling & audit history
router.put('/', authMiddleware, validate(S['PUT /']), asyncHandler(async (req, res) => {
  try {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required (Rule VIEW-1)', code: 'VIEW-1' });
    }
    if (req.user.role === 'student' || req.user.kind === 'student') {
      return res.status(403).json({ error: 'Students cannot modify Timetable Rule Book settings (Rule VIEW-2)', code: 'VIEW-2' });
    }
    const caller = req.callerContext || await ttAccess.resolveCallerContext(req);
    req.callerContext = caller;

    const canEdit = await ttRulebook.canUserEditRulebook(req.user, caller);
    if (!canEdit) {
      return res.status(403).json({
        error: 'Only Timetable Coordinators, Department HoDs, or Sudo Admins can modify Timetable Rule Book settings.',
        code: 'RULEBOOK_FORBIDDEN'
      });
    }

    const { rules, changedId, nextValue, updatedNote } = req.body || {};
    const result = await ttRulebook.saveRulebookSettings({
      rules: rules || {},
      changedId: changedId || null,
      nextValue,
      updatedNote,
      actor: buildActor(req)
    });

    return res.json({
      ok: true,
      message: result.changed.length > 0
        ? `Saved ${result.changed.length} rule change${result.changed.length === 1 ? '' : 's'}`
        : 'Timetable Rule Book saved',
      data: result
    });
  } catch (err) {
    return sendRouteError(res, err, 'Failed to save Timetable Rule Book settings');
  }
}));

// POST /api/timetable/rulebook/reset — Restore default Rule Book flags (TTC / HoD / Sudo only)
router.post('/reset', authMiddleware, validate(S['POST /reset']), asyncHandler(async (req, res) => {
  try {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required (Rule VIEW-1)', code: 'VIEW-1' });
    }
    if (req.user.role === 'student' || req.user.kind === 'student') {
      return res.status(403).json({ error: 'Students cannot reset Timetable Rule Book settings (Rule VIEW-2)', code: 'VIEW-2' });
    }
    const caller = req.callerContext || await ttAccess.resolveCallerContext(req);
    req.callerContext = caller;

    const canEdit = await ttRulebook.canUserEditRulebook(req.user, caller);
    if (!canEdit) {
      return res.status(403).json({
        error: 'Only Timetable Coordinators, Department HoDs, or Sudo Admins can reset Timetable Rule Book settings.',
        code: 'RULEBOOK_FORBIDDEN'
      });
    }

    const result = await ttRulebook.resetRulebookSettings({
      actor: buildActor(req),
      reason: req.body && req.body.reason ? req.body.reason : ''
    });

    return res.json({
      ok: true,
      message: 'Timetable Rule Book restored to factory defaults',
      data: result
    });
  } catch (err) {
    return sendRouteError(res, err, 'Failed to reset Timetable Rule Book settings');
  }
}));

// PUT /api/timetable/rulebook/timing-sets — Save editable institutional Bell Timing Sets
router.put('/timing-sets', authMiddleware, validate(S['PUT /timing-sets']), asyncHandler(async (req, res) => {
  try {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required (Rule VIEW-1)', code: 'VIEW-1' });
    }
    if (req.user.role === 'student' || req.user.kind === 'student') {
      return res.status(403).json({ error: 'Students cannot modify Bell Timing Sets (Rule VIEW-2)', code: 'VIEW-2' });
    }
    const caller = req.callerContext || await ttAccess.resolveCallerContext(req);
    req.callerContext = caller;

    const canEdit = await ttRulebook.canUserEditRulebook(req.user, caller);
    if (!canEdit) {
      return res.status(403).json({
        error: 'Only Timetable Coordinators, Department HoDs, or Sudo Admins can modify Bell Timing Sets.',
        code: 'RULEBOOK_FORBIDDEN'
      });
    }

    const result = await timingSetsService.saveTimingSets({
      sets: req.body.timingSets,
      actor: buildActor(req)
    });

    return res.json({
      ok: true,
      message: `Saved ${result.timingSets.length} Bell Timing Set${result.timingSets.length === 1 ? '' : 's'}`,
      data: result
    });
  } catch (err) {
    return sendRouteError(res, err, 'Failed to save Bell Timing Sets');
  }
}));

// POST /api/timetable/rulebook/timing-sets/reset — Restore default Bell Timing Sets
router.post('/timing-sets/reset', authMiddleware, validate(S['POST /timing-sets/reset']), asyncHandler(async (req, res) => {
  try {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required (Rule VIEW-1)', code: 'VIEW-1' });
    }
    if (req.user.role === 'student' || req.user.kind === 'student') {
      return res.status(403).json({ error: 'Students cannot reset Bell Timing Sets (Rule VIEW-2)', code: 'VIEW-2' });
    }
    const caller = req.callerContext || await ttAccess.resolveCallerContext(req);
    req.callerContext = caller;

    const canEdit = await ttRulebook.canUserEditRulebook(req.user, caller);
    if (!canEdit) {
      return res.status(403).json({
        error: 'Only Timetable Coordinators, Department HoDs, or Sudo Admins can reset Bell Timing Sets.',
        code: 'RULEBOOK_FORBIDDEN'
      });
    }

    const result = await timingSetsService.resetTimingSets({
      actor: buildActor(req)
    });

    return res.json({
      ok: true,
      message: 'Bell Timing Sets restored to defaults',
      data: result
    });
  } catch (err) {
    return sendRouteError(res, err, 'Failed to reset Bell Timing Sets');
  }
}));

module.exports = router;
