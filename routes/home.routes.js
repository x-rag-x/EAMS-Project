'use strict';

/** /api/home: what waits for the signed-in member of staff, for the quick actions on /home (services/homeWork.js). */
const express = require('express');
const rateLimit = require('express-rate-limit');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { authMiddleware, requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/home.schema');
const { homeWork } = require('../services/homeWork');

const readLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  keyGenerator: req => String(req.user._id),
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many requests. Please try again in a minute.', code: 'RATE_LIMITED' },
  standardHeaders: true,
  legacyHeaders: false
});

router.get('/work', authMiddleware, readLimit, validate(S['GET /work']), requireRole('teacher', 'hod', 'principal', 'admin'), asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ ok: true, data: await homeWork(req) });
}));

module.exports = router;
