'use strict';

/** Sign-in security tab of the logs page. Sudo Admin only. Mounted at /api/logs/security. */
const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const { authMiddleware } = require('../middleware/auth');
const { checkLogsPortalGuard } = require('../middleware/portalGuard');
const { validate } = require('../middleware/validate');
const { isSudo } = require('../utils/access');
const { logAction } = require('../utils/logAction');
const S = require('../validation/securityLogs.schema');
const lookup = require('../services/security/lookup');

const router = express.Router();
const sudoOnly = (req, res, next) => (isSudo(req) ? next() : res.status(403).json({ error: 'Only a Sudo Admin can see sign-in security', code: 'FORBIDDEN' }));

router.get('/', authMiddleware, checkLogsPortalGuard, sudoOnly, validate(S['GET /']), asyncHandler(async (req, res) => {
  res.json({ ok: true, data: await lookup.list(req.query) });
}));

router.get('/counts', authMiddleware, checkLogsPortalGuard, sudoOnly, validate(S['GET /counts']), asyncHandler(async (req, res) => {
  res.json({ ok: true, data: await lookup.counts() });
}));

router.get('/:id', authMiddleware, checkLogsPortalGuard, sudoOnly, validate(S['GET /:id']), asyncHandler(async (req, res) => {
  const data = await lookup.detail(req.params.id);
  if (!data) return res.status(404).json({ error: 'That record was not found' });
  // Opening someone's sign-in details is itself written to the log.
  logAction({
    req, action: 'Sign-in Record Opened', category: 'security', severity: 'info', module: 'system', subType: 'security',
    details: `Opened the sign-in record of ${data.event.username || 'an unknown name'} (${data.event.kind})`
  }).catch(() => {});
  res.json({ ok: true, data });
}));

module.exports = router;
