'use strict';

/**
 * middleware/headerRules.js (IV4-T3)
 *
 * Enforces header hygiene and strict formats across every request:
 *  - X-Request-Id: kept only if /^[A-Za-z0-9_-]{8,64}$/, else regenerated
 *  - Idempotency-Key: <= 128 safe characters (/^[A-Za-z0-9._:-]{1,128}$/)
 *  - User-Agent: capped at 256 characters
 *  - X-Portal, X-Export-Scope, X-Sync-Commit, X-Device-Id, X-Confirm-Id: validated against enums/safe patterns
 */

const crypto = require('crypto');

const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const IDEMPOTENCY_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const CONFIRM_ID_RE = /^[a-f0-9]{24}$/;
const DEVICE_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const VALID_PORTALS = new Set(['teacher', 'teacher.html', 'student', 'admin', 'controller']);
const VALID_EXPORT_SCOPES = new Set(['own', 'department', 'dept', 'college', 'class']);
const VALID_SYNC_COMMIT = new Set(['true', 'false']);

function normalizeRequestId(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return REQUEST_ID_RE.test(s) ? s : crypto.randomBytes(8).toString('hex');
}

function headerRulesMiddleware(req, res, next) {
  if (typeof req.headers['user-agent'] === 'string' && req.headers['user-agent'].length > 256) {
    req.headers['user-agent'] = req.headers['user-agent'].slice(0, 256);
  }

  const idem = req.headers['idempotency-key'];
  if (idem !== undefined) {
    if (Array.isArray(idem) || typeof idem !== 'string' || (idem.trim() && !IDEMPOTENCY_RE.test(idem.trim()))) {
      return res.status(400).json({ error: 'Invalid Idempotency-Key header' });
    }
  }

  const xPortal = req.headers['x-portal'];
  if (xPortal !== undefined) {
    if (Array.isArray(xPortal) || typeof xPortal !== 'string' || !VALID_PORTALS.has(xPortal.trim())) {
      return res.status(400).json({ error: 'Invalid X-Portal header' });
    }
  }

  const xConfirmId = req.headers['x-confirm-id'];
  if (xConfirmId !== undefined && (typeof xConfirmId !== 'string' || !CONFIRM_ID_RE.test(xConfirmId))) {
    return res.status(400).json({ error: 'Invalid X-Confirm-Id header' });
  }

  const xExportScope = req.headers['x-export-scope'];
  if (xExportScope !== undefined) {
    if (Array.isArray(xExportScope) || typeof xExportScope !== 'string' || !VALID_EXPORT_SCOPES.has(xExportScope.trim().toLowerCase())) {
      return res.status(400).json({ error: 'Invalid X-Export-Scope header' });
    }
  }

  const xSyncCommit = req.headers['x-sync-commit'];
  if (xSyncCommit !== undefined) {
    if (Array.isArray(xSyncCommit) || typeof xSyncCommit !== 'string' || !VALID_SYNC_COMMIT.has(xSyncCommit.trim().toLowerCase())) {
      return res.status(400).json({ error: 'Invalid X-Sync-Commit header' });
    }
  }

  const xDeviceId = req.headers['x-device-id'];
  if (xDeviceId !== undefined) {
    if (Array.isArray(xDeviceId) || typeof xDeviceId !== 'string' || (xDeviceId.trim() && !DEVICE_ID_RE.test(xDeviceId.trim()))) {
      return res.status(400).json({ error: 'Invalid X-Device-Id header' });
    }
  }

  next();
}

module.exports = {
  REQUEST_ID_RE,
  IDEMPOTENCY_RE,
  DEVICE_ID_RE,
  normalizeRequestId,
  headerRulesMiddleware
};
