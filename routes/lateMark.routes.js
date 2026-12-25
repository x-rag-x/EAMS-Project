'use strict';

/**
 * routes/lateMark.routes.js, mounted at /api/late-mark
 * Marks signed on a phone that had no network, handed over by that phone or by a classmate's (v3.11 plan 7).
 * Every rule is in services/lateMark.js. The result is always "waiting for the teacher's check".
 */

const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/lateMark.schema');
const { checkLiveSessionGuard } = require('../middleware/portalGuard');
const { liveSessionMarkIpLimiter, lateMarkLimiter } = require('../utils/rateLimiters');
const lateMark = require('../services/lateMark');

const router = express.Router();

/** Tells the attendance page whether to offer "keep it" and "send through another phone". */
router.get('/policy', authMiddleware, validate(S['GET /policy']), asyncHandler(async (req, res) => {
  const p = await lateMark.policy();
  res.json({ ok: true, data: { on: p.on, minutes: p.minutes } });
}));

router.post('/', authMiddleware, checkLiveSessionGuard, validate(S['POST /']), liveSessionMarkIpLimiter, lateMarkLimiter, asyncHandler(async (req, res) => {
  try {
    res.json(await lateMark.accept(req.body.packet, req));
  } catch (e) {
    if (e instanceof lateMark.LateMarkError) { // its text is written for the student, never a raw server error
      const { status, code, message: reason } = e;
      return res.status(status).json({ error: reason, code });
    }
    throw e;
  }
}));

module.exports = router;
