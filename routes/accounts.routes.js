'use strict';

/**
 * Accounts: the people list and the account popup of Executive Roles & Access (v3.11 plan 6). Mounted at /api/accounts.
 * Same right as the tab itself: the admin page, roles tab. rightsOn() decides per account; the page shows what it returns.
 */
const express = require('express');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const asyncHandler = require('../utils/asyncHandler');
const { authMiddleware, logsAdminOnly } = require('../middleware/auth');
const { requirePage, assertInScope } = require('../middleware/pageAccess');
const { checkLogsPortalGuard } = require('../middleware/portalGuard');
const { validate } = require('../middleware/validate');
const { confirmPassword } = require('../middleware/confirmPassword');
const { studentAccessLimiter, studentResetLimiter } = require('../utils/rateLimiters');
const S = require('../validation/accounts.schema');
const directory = require('../services/accounts/directory');
const change = require('../services/accounts/change');

const TAB = { tab: 'roles' };
const seeTab = [authMiddleware, requirePage('admin', 'view', TAB)];
const NOT_FOUND = { error: 'That account was not found', code: 'NOT_FOUND' };

/** Loads the account into req.account, or answers 404 for one the caller may not see. */
const load = asyncHandler(async (req, res, next) => {
  const doc = await directory.find(req.params.kind, req.params.id);
  if (!doc) return res.status(404).json(NOT_FOUND);
  const can = directory.rightsOn(req, req.params.kind, doc);
  if (!can.view) return res.status(404).json(NOT_FOUND);
  req.account = { kind: req.params.kind, doc, can };
  next();
});
const need = right => (req, res, next) => {
  const { can } = req.account;
  if (can[right]) return next();
  const error = can.self ? 'You cannot change your own account here. Use My Profile.'
    : can.admin ? 'Only a Sudo Admin can change this account' : 'You do not have the right to do this';
  return res.status(403).json({ error, code: 'FORBIDDEN' });
};
const answer = (res, out, message) => (out.refused
  ? res.status(out.status).json({ error: out.error, code: out.code })
  : res.json({ ok: true, message, data: out }));

router.get('/', ...seeTab, validate(S['GET /']), asyncHandler(async (req, res) => {
  res.json({ ok: true, data: await directory.list(req, req.query) });
}));

router.get('/classes', ...seeTab, validate(S['GET /classes']), asyncHandler(async (req, res) => {
  if (!assertInScope(req, req.query.deptId)) return res.status(404).json({ error: 'That department was not found' });
  res.json({ ok: true, data: await directory.classChoices(req.query.deptId) });
}));

router.get('/:kind/:id', ...seeTab, validate(S['GET /:kind/:id']), load, asyncHandler(async (req, res) => {
  res.json({ ok: true, data: await directory.read(req, req.account.kind, req.account.doc) });
}));

// The last entries of one account: only for people who may open the Logs page.
router.get('/:kind/:id/logs', ...seeTab, validate(S['GET /:kind/:id/logs']), checkLogsPortalGuard, logsAdminOnly, load, asyncHandler(async (req, res) => {
  res.json({ ok: true, data: await directory.recentLogs(req.account.doc) });
}));

router.put('/:kind/:id', ...seeTab, validate(S['PUT /:kind/:id']), load, need('edit'), asyncHandler(async (req, res) => {
  const { kind, doc, can } = req.account;
  answer(res, await change.edit(req, kind, doc, req.body, can), 'Account updated');
}));

router.post('/:kind/:id/access', ...seeTab, studentAccessLimiter, validate(S['POST /:kind/:id/access']), load, need('pause'), asyncHandler(async (req, res) => {
  const { kind, doc } = req.account;
  answer(res, await change.setAccess(req, kind, doc, req.body.op, req.body.reason || ''), 'Account updated');
}));

router.post('/:kind/:id/remove-pages', ...seeTab, studentAccessLimiter, validate(S['POST /:kind/:id/remove-pages']), load, need('grants'), confirmPassword('roles'), asyncHandler(async (req, res) => {
  answer(res, await change.removePages(req, req.account.doc, req.body.reason || ''), 'Page access taken away');
}));

router.post('/:kind/:id/password', ...seeTab, studentResetLimiter, validate(S['POST /:kind/:id/password']), load, need('password'), asyncHandler(async (req, res) => {
  const { kind, doc } = req.account;
  answer(res, await change.resetPassword(req, kind, doc), 'One-time password made');
}));

router.post('/:kind/:id/end-sessions', ...seeTab, studentAccessLimiter, validate(S['POST /:kind/:id/end-sessions']), load, need('sessions'), asyncHandler(async (req, res) => {
  const { kind, doc } = req.account;
  answer(res, await change.endSessions(req, kind, doc), 'Sessions ended');
}));

module.exports = router;
