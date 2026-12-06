'use strict';

/**
 * middleware/paramChecks.js (EAMS Input Validation Plan, IV1-T3)
 *
 * Centralized router.param() validators for all 29 route parameter names.
 * Rejects malformed, overlong, traversal ('../'), or operator ('{', '$') path
 * parameters with HTTP 400 before any route handler executes.
 */

const { isRealYmdDate } = require('../validation/fields');

const REF_RE = /^(?:[0-9a-fA-F]{24}|[A-Za-z0-9][A-Za-z0-9_-]{2,63})$/;
const INT_RE = /^-?\d{1,6}$/;
const SAFE_CODE_RE = /^[A-Za-z0-9_-]{1,32}$/;
const SAFE_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;

const PARAM_VALIDATORS = {
  // ID-like parameters (18 names -> ref: 24-hex ObjectId or 3-64 char trackId)
  id: (v) => typeof v === 'string' && REF_RE.test(v),
  backupId: (v) => typeof v === 'string' && REF_RE.test(v),
  batchTrackId: (v) => typeof v === 'string' && REF_RE.test(v),
  blockId: (v) => typeof v === 'string' && REF_RE.test(v),
  bookingId: (v) => typeof v === 'string' && REF_RE.test(v),
  classId: (v) => typeof v === 'string' && REF_RE.test(v),
  commentId: (v) => typeof v === 'string' && REF_RE.test(v),
  deptId: (v) => typeof v === 'string' && REF_RE.test(v),
  docId: (v) => typeof v === 'string' && REF_RE.test(v),
  draftId: (v) => typeof v === 'string' && REF_RE.test(v),
  grantId: (v) => typeof v === 'string' && REF_RE.test(v),
  reqId: (v) => typeof v === 'string' && REF_RE.test(v),
  runId: (v) => typeof v === 'string' && REF_RE.test(v),
  semesterTemplateId: (v) => typeof v === 'string' && REF_RE.test(v),
  sessionId: (v) => typeof v === 'string' && REF_RE.test(v),
  sessionTrackId: (v) => typeof v === 'string' && REF_RE.test(v),
  shareId: (v) => typeof v === 'string' && REF_RE.test(v),
  teacherId: (v) => typeof v === 'string' && REF_RE.test(v),
  trackId: (v) => typeof v === 'string' && REF_RE.test(v),
  versionId: (v) => typeof v === 'string' && REF_RE.test(v),
  workspaceId: (v) => typeof v === 'string' && REF_RE.test(v),

  // Calendar date parameter
  date: (v) => isRealYmdDate(v),

  // Integer parameters
  periodIndex: (v) => typeof v === 'string' && /^\d{1,4}$/.test(v),
  floorNum: (v) => typeof v === 'string' && INT_RE.test(v),
  seq: (v) => typeof v === 'string' && /^\d{1,6}$/.test(v),
  rowNumber: (v) => typeof v === 'string' && /^\d{1,6}$/.test(v),

  // Enum / code parameters
  role: (v) => typeof v === 'string' && SAFE_CODE_RE.test(v),
  key: (v) => typeof v === 'string' && SAFE_KEY_RE.test(v),
  type: (v) => typeof v === 'string' && SAFE_CODE_RE.test(v),
  kind: (v) => typeof v === 'string' && SAFE_CODE_RE.test(v),
  decision: (v) => typeof v === 'string' && SAFE_CODE_RE.test(v),
  code: (v) => typeof v === 'string' && SAFE_CODE_RE.test(v)
};

/**
 * Registers router.param() checks on an Express router for all declared parameter names.
 * Optional overrides map { paramName: validatorFn } for route-specific narrowing.
 */
function registerParamChecks(router, overrides = {}) {
  if (!router || typeof router.param !== 'function') return router;
  const rules = { ...PARAM_VALIDATORS, ...overrides };

  for (const [paramName, checkFn] of Object.entries(rules)) {
    router.param(paramName, (req, res, next, val) => {
      if (!checkFn(val)) {
        return res.status(400).json({
          error: 'Invalid input',
          fields: [{ path: `params.${paramName}`, message: `Invalid ${paramName} parameter` }],
          requestId: req.id
        });
      }
      return next();
    });
  }
  return router;
}

module.exports = {
  PARAM_VALIDATORS,
  registerParamChecks
};
