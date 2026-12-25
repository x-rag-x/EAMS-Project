'use strict';

/**
 * Asks for the person's own password before the route runs. Put it after sign-in, rights and validation.
 * The page shows its password box when it reads CONFIRM_PASSWORD (public/js/core/api.js), then sends the request again.
 */
const passwordCheck = require('../services/passwordCheck');
const asyncHandler = require('../utils/asyncHandler');

const confirmPassword = use => asyncHandler(async function confirmPassword(req, res, next) {
  if (await passwordCheck.allowed(req.user, use, req.headers && req.headers['x-confirm-id'])) return next();
  return res.status(403).json({ error: 'Enter your password to continue.', code: 'CONFIRM_PASSWORD', use });
});

module.exports = { confirmPassword };
