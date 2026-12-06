'use strict';

/**
 * /api/archive (muster-features Archive §7). Sudo Admins only: everyone else gets 404, so the
 * response says nothing about what exists (A-S1).
 */
const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const { authMiddleware, requirePage, isSudo } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/archive.schema');
const { getSettings } = require('../utils/settingsCache');
const { missingSettings } = require('../services/archive/crypto');
const { createDrive } = require('../services/archive/drive');
const stepUp = require('../services/archive/stepUp');

const sudoOnly = (req, res, next) => (req.user && req.user.role !== 'student' && isSudo(req)
  ? next()
  : res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' }));
const view = requirePage('control', 'view', { tab: 'archive' });
const edit = requirePage('control', 'edit', { tab: 'archive' });
// The shared module guard lets admins through, and every archive user is one: the switch is read here.
const isOn = async () => (await getSettings(['models'])).models?.modelArchive === true;
const moduleOn = asyncHandler(async (req, res, next) => {
  if (await isOn()) return next();
  res.status(403).json({ error: 'The Archive module is switched off in Settings', code: 'MODULE_OFF' });
});

router.use(authMiddleware, sudoOnly);

/** Answers service errors in the API contract; their messages are fixed sentences. */
const handle = fn => asyncHandler(async (req, res, next) => {
  try {
    await fn(req, res, next);
  } catch (err) {
    if (err && err.publicMessage && err.status) return res.status(err.status).json({ error: err.publicMessage, code: err.code, requestId: req.requestId });
    return next(err);
  }
});

const userOf = req => ({
  id: String(req.user._id), sessionId: String(req.user.sessionId || ''), trackId: req.user.trackId,
  email: req.user.email, name: req.user.name, ip: req.ip
});

router.get('/status', view, validate(S['GET /status']), handle(async (req, res) => {
  const missing = [...missingSettings(), ...createDrive().missing().filter(n => n !== 'GDRIVE_ARCHIVE_FOLDER_ID')];
  if (!String(process.env.BACKUP_ENCRYPTION_KEY || '').trim()) missing.push('BACKUP_ENCRYPTION_KEY');
  const on = await isOn();
  res.json({ ok: true, data: { ready: on && !missing.length, moduleOn: on, missing } });
}));

router.post('/step-up/start', edit, validate(S['POST /step-up/start']), moduleOn, handle(async (req, res) => {
  res.json({ ok: true, data: await stepUp.start(userOf(req), req.body.purpose) });
}));

router.post('/step-up/verify', edit, validate(S['POST /step-up/verify']), moduleOn, handle(async (req, res) => {
  const { purpose, password, code } = req.body;
  res.json({ ok: true, data: await stepUp.verify(userOf(req), purpose, password, code) });
}));

// The vault first: its paths begin with a fixed word, the others take an id.
router.use(require('./archive.vault.routes')({ view, edit, moduleOn, handle, userOf }));
router.use(require('./archive.jobs.routes')({ view, edit, moduleOn, handle, userOf }));

module.exports = router;
