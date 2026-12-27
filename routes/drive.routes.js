'use strict';

/**
 * routes/drive.routes.js
 * Sudo Admin in-app Google Drive & Storage Manager API (/api/drive).
 */

const express = require('express');
const multer = require('multer');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);

const { authMiddleware, requirePage, isSudo } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/drive.schema');
const { logAction, getNextLogTrackId } = require('../utils/logAction');
const { criticalDeleteLimiter } = require('../utils/rateLimiters');
const driveManager = require('../services/driveManager');
const googleOAuthService = require('../services/googleOAuth.service');
const { uploadGate } = require('../utils/uploadGate');

const memUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 } // 50 MB max
});
// Each file is held in memory while it is sent to Google, so only a few run at once
const driveUploadGate = uploadGate({ perUser: 2, total: 3 });

function requireSudoAdmin(req, res, next) {
  if (req.user && req.user.role !== 'student' && isSudo(req)) {
    return next();
  }
  return res.status(403).json({
    error: 'Access denied: Google Drive Manager is strictly restricted to Sudo Admin.'
  });
}

const handle = fn => asyncHandler(async (req, res, next) => {
  try {
    await fn(req, res, next);
  } catch (err) {
    if (err && err.status && err.status >= 400 && err.status < 500) {
      const body = { error: err.message };
      if (err.code) body.code = err.code;
      if (err.featureDisabled) body.featureDisabled = true;
      if (Array.isArray(err.disabledSettings)) body.disabledSettings = err.disabledSettings;
      return res.status(err.status).json(body);
    }
    if (err && err.status === 503) {
      return res.status(503).json({ error: err.expose === true ? err.message : 'Google Drive service is temporarily unavailable.' });
    }
    return next(err);
  }
});

// GET /api/drive/oauth/callback - Browser redirect from Google OAuth2 (authenticated via single-use CSPRNG state + PKCE)
router.get('/oauth/callback', validate(S['GET /oauth/callback']), asyncHandler(async (req, res) => {
  try {
    const result = await googleOAuthService.completeOAuthCallback({
      code: req.query.code ? String(req.query.code) : '',
      state: req.query.state ? String(req.query.state) : '',
      oauthError: req.query.error ? String(req.query.error) : ''
    });

    if (!result.ok) {
      const qs = new URLSearchParams({
        oauth: 'error',
        target: result.target || 'both',
        reason: String(result.reason || 'Google sign-in failed.').slice(0, 180)
      });
      return res.redirect(302, `/control/drive?${qs.toString()}`);
    }

    const trackId = await getNextLogTrackId();
    await logAction(
      result.initiatedByTrackId || 'sudo',
      result.initiatedByName || 'Sudo Admin',
      result.initiatedByRole || 'admin',
      'Google Account Linked',
      `Linked Google account (${result.email || 'unknown'}) for ${result.target}`,
      'security',
      'info',
      req.ip,
      '',
      { trackId, module: 'drive', target: result.target, email: result.email || '' }
    ).catch(() => {});

    const qs = new URLSearchParams({
      oauth: 'connected',
      target: result.target || 'both'
    });
    if (result.email) qs.set('email', result.email);
    return res.redirect(302, `/control/drive?${qs.toString()}`);
  } catch (err) {
    console.warn('[DriveOAuth] Callback error:', err.message);
    return res.redirect(302, '/control/drive?oauth=error&reason=Unable+to+complete+Google+sign-in.+Please+try+again.');
  }
}));

router.use(authMiddleware, requireSudoAdmin);

const view = requirePage('control', 'view', { tab: 'drive' });
const create = requirePage('control', 'create', { tab: 'drive' });
const edit = requirePage('control', 'edit', { tab: 'drive' });
const del = requirePage('control', 'delete', { tab: 'drive' });

// GET /api/drive/auth/status - Safe OAuth status for Drive & Gmail (never returns tokens or secrets)
router.get('/auth/status', view, validate(S['GET /auth/status']), handle(async (req, res) => {
  const force = req.query.refresh === 'true';
  const data = await googleOAuthService.getAuthStatus(req, { force });
  res.json({ ok: true, message: 'Google connection status retrieved', data });
}));

// PUT /api/drive/auth/mode - Switch between 'same' and 'separate' Google account modes
router.put('/auth/mode', edit, validate(S['PUT /auth/mode']), handle(async (req, res) => {
  await googleOAuthService.setAccountMode(req.body.mode, req.user.name || req.user.trackId);
  const trackId = await getNextLogTrackId();
  await logAction(
    req.user.trackId || req.user._id,
    req.user.name,
    req.user.role,
    'Google Account Mode Changed',
    `Set Google Drive & Mail mode to "${req.body.mode}"`,
    'security',
    'info',
    req.ip,
    req.user.sessionId,
    { trackId, module: 'drive', mode: req.body.mode }
  );
  const data = await googleOAuthService.getAuthStatus(req, { force: true });
  res.json({ ok: true, message: req.body.mode === 'same' ? 'Switched to Same Google Account mode' : 'Switched to Separate Google Accounts mode', data });
}));

// PUT /api/drive/auth/credentials - Save or clear optional DB-encrypted OAuth Client ID & Secret
router.put('/auth/credentials', edit, validate(S['PUT /auth/credentials']), handle(async (req, res) => {
  await googleOAuthService.saveOAuthCredentials(req.body, req.user.name || req.user.trackId);
  const trackId = await getNextLogTrackId();
  await logAction(
    req.user.trackId || req.user._id,
    req.user.name,
    req.user.role,
    req.body.clear ? 'Google OAuth Credentials Cleared' : 'Google OAuth Credentials Updated',
    `${req.body.clear ? 'Reverted' : 'Updated'} OAuth app credentials for "${req.body.target || 'app'}"`,
    'security',
    'warning',
    req.ip,
    req.user.sessionId,
    { trackId, module: 'drive', target: req.body.target || 'app', cleared: Boolean(req.body.clear) }
  );
  const data = await googleOAuthService.getAuthStatus(req, { force: false });
  res.json({ ok: true, message: req.body.clear ? 'Reverted to .env OAuth credentials' : 'OAuth App credentials saved securely', data });
}));

// POST /api/drive/auth/start - Generate single-use PKCE Google sign-in URL
router.post('/auth/start', edit, validate(S['POST /auth/start']), handle(async (req, res) => {
  const result = await googleOAuthService.startOAuthFlow(req, {
    target: req.body.target || 'both',
    syncSenderEmail: req.body.syncSenderEmail !== false
  });
  const trackId = await getNextLogTrackId();
  await logAction(
    req.user.trackId || req.user._id,
    req.user.name,
    req.user.role,
    'Google OAuth Flow Started',
    `Initiated Google sign-in for "${result.target}"`,
    'security',
    'info',
    req.ip,
    req.user.sessionId,
    { trackId, module: 'drive', target: result.target }
  );
  res.json({ ok: true, message: 'Redirecting to Google sign-in', data: result });
}));

// POST /api/drive/auth/disconnect - Revoke and disconnect Drive, Gmail, or both
router.post('/auth/disconnect', edit, validate(S['POST /auth/disconnect']), handle(async (req, res) => {
  const target = req.body.target || 'both';
  await googleOAuthService.disconnectAccount(target, req.user.name || req.user.trackId);
  const trackId = await getNextLogTrackId();
  await logAction(
    req.user.trackId || req.user._id,
    req.user.name,
    req.user.role,
    'Google Account Disconnected',
    `Disconnected Google account for "${target}"`,
    'security',
    'warning',
    req.ip,
    req.user.sessionId,
    { trackId, module: 'drive', target }
  );
  const data = await googleOAuthService.getAuthStatus(req, { force: false });
  res.json({ ok: true, message: 'Google account disconnected', data });
}));

// POST /api/drive/auth/use-env - Clear DB override/disconnect state and use .env credentials
router.post('/auth/use-env', edit, validate(S['POST /auth/use-env']), handle(async (req, res) => {
  const target = req.body.target || 'both';
  await googleOAuthService.useEnvCredentials(target, req.user.name || req.user.trackId);
  const trackId = await getNextLogTrackId();
  await logAction(
    req.user.trackId || req.user._id,
    req.user.name,
    req.user.role,
    'Google Account Reverted to .env',
    `Cleared DB link and restored .env fallback for "${target}"`,
    'security',
    'info',
    req.ip,
    req.user.sessionId,
    { trackId, module: 'drive', target }
  );
  const data = await googleOAuthService.getAuthStatus(req, { force: true });
  res.json({ ok: true, message: 'Switched back to .env credentials', data });
}));

// PUT /api/drive/auth/sender-email - Update Gmail sender From email address
router.put('/auth/sender-email', edit, validate(S['PUT /auth/sender-email']), handle(async (req, res) => {
  const email = await googleOAuthService.updateSenderEmail(req.body.email, req.user.name || req.user.trackId);
  const trackId = await getNextLogTrackId();
  await logAction(
    req.user.trackId || req.user._id,
    req.user.name,
    req.user.role,
    'Gmail Sender Email Updated',
    `Updated Mail Notifications sender email to ${email}`,
    'system',
    'info',
    req.ip,
    req.user.sessionId,
    { trackId, module: 'drive', senderEmail: email }
  );
  const data = await googleOAuthService.getAuthStatus(req, { force: false });
  res.json({ ok: true, message: `Sender email updated to ${email}`, data });
}));

// GET /api/drive/storage - Storage quota & connected account summary
router.get('/storage', view, validate(S['GET /storage']), handle(async (req, res) => {
  const data = await driveManager.getStorageOverview();
  res.json({ ok: true, message: 'Storage overview retrieved', data });
}));

// GET /api/drive/files - Browse folder contents or search Drive
router.get('/files', view, validate(S['GET /files']), handle(async (req, res) => {
  const { folderId, q, pageToken, pageSize, trashedOnly } = req.query;
  const data = await driveManager.listFolder({
    folderId: folderId || 'root',
    q: q || '',
    pageToken: pageToken || '',
    pageSize: pageSize || 50,
    trashedOnly: trashedOnly === 'true'
  });
  res.json({ ok: true, message: 'Drive items retrieved', data });
}));

// POST /api/drive/folders - Create a new folder
router.post('/folders', create, validate(S['POST /folders']), handle(async (req, res) => {
  const { name, parentId } = req.body;
  const created = await driveManager.createFolder({ name, parentId: parentId || 'root' });
  const trackId = await getNextLogTrackId();
  await logAction(
    req.user.trackId || req.user._id,
    req.user.name,
    req.user.role,
    'Drive Folder Created',
    `Created folder "${created.name}" (${created.id})`,
    'system',
    'info',
    req.ip,
    req.user.sessionId,
    { trackId, module: 'drive', folderId: created.id, parentId: parentId || 'root' }
  );
  res.status(201).json({ ok: true, message: `Folder "${created.name}" created`, data: created });
}));

// PATCH /api/drive/items/:id/rename - Rename a file or folder
router.patch('/items/:id/rename', edit, validate(S['PATCH /items/:id/rename']), handle(async (req, res) => {
  const updated = await driveManager.renameItem({ fileId: req.params.id, name: req.body.name });
  const trackId = await getNextLogTrackId();
  await logAction(
    req.user.trackId || req.user._id,
    req.user.name,
    req.user.role,
    'Drive Item Renamed',
    `Renamed item ${req.params.id} to "${updated.name}"`,
    'system',
    'info',
    req.ip,
    req.user.sessionId,
    { trackId, module: 'drive', fileId: req.params.id, newName: updated.name }
  );
  res.json({ ok: true, message: `Renamed to "${updated.name}"`, data: updated });
}));

// PATCH /api/drive/items/:id/move - Move an item to another folder
router.patch('/items/:id/move', edit, validate(S['PATCH /items/:id/move']), handle(async (req, res) => {
  const updated = await driveManager.moveItem({
    fileId: req.params.id,
    targetParentId: req.body.targetParentId
  });
  const trackId = await getNextLogTrackId();
  await logAction(
    req.user.trackId || req.user._id,
    req.user.name,
    req.user.role,
    'Drive Item Moved',
    `Moved item "${updated.name}" (${req.params.id}) to folder ${req.body.targetParentId}`,
    'system',
    'info',
    req.ip,
    req.user.sessionId,
    { trackId, module: 'drive', fileId: req.params.id, targetParentId: req.body.targetParentId }
  );
  res.json({ ok: true, message: `Moved "${updated.name}"`, data: updated });
}));

// PATCH /api/drive/items/:id/trash - Move to trash or restore
router.patch('/items/:id/trash', del, validate(S['PATCH /items/:id/trash']), handle(async (req, res) => {
  const updated = await driveManager.setTrashed({ fileId: req.params.id, trashed: req.body.trashed });
  const trackId = await getNextLogTrackId();
  await logAction(
    req.user.trackId || req.user._id,
    req.user.name,
    req.user.role,
    req.body.trashed ? 'Drive Item Trashed' : 'Drive Item Restored',
    `${req.body.trashed ? 'Trashed' : 'Restored'} "${updated.name}" (${req.params.id})`,
    'system',
    'warning',
    req.ip,
    req.user.sessionId,
    { trackId, module: 'drive', fileId: req.params.id, trashed: req.body.trashed }
  );
  res.json({
    ok: true,
    message: req.body.trashed ? `Moved "${updated.name}" to Trash` : `Restored "${updated.name}"`,
    data: updated
  });
}));

// DELETE /api/drive/items/:id - Permanently delete an item
router.delete('/items/:id', del, criticalDeleteLimiter, validate(S['DELETE /items/:id']), handle(async (req, res) => {
  const result = await driveManager.deletePermanent({ fileId: req.params.id });
  const trackId = await getNextLogTrackId();
  await logAction(
    req.user.trackId || req.user._id,
    req.user.name,
    req.user.role,
    'Drive Item Deleted Permanently',
    `Permanently deleted Drive item ${req.params.id}`,
    'system',
    'warning',
    req.ip,
    req.user.sessionId,
    { trackId, module: 'drive', fileId: req.params.id }
  );
  res.json({ ok: true, message: 'Item permanently deleted from Google Drive', data: result });
}));

// POST /api/drive/upload - Upload a file directly to a Drive folder
router.post('/upload', create, driveUploadGate, memUpload.single('file'), validate(S['POST /upload']), handle(async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file attached for upload.' });
  }
  const uploaded = await driveManager.uploadFile({
    buffer: req.file.buffer,
    fileName: req.file.originalname,
    mimeType: req.file.mimetype,
    parentId: req.body.parentId || 'root'
  });
  const trackId = await getNextLogTrackId();
  await logAction(
    req.user.trackId || req.user._id,
    req.user.name,
    req.user.role,
    'Drive File Uploaded',
    `Uploaded "${uploaded.name}" (${uploaded.id})`,
    'system',
    'info',
    req.ip,
    req.user.sessionId,
    { trackId, module: 'drive', fileId: uploaded.id, parentId: req.body.parentId || 'root' }
  );
  res.status(201).json({ ok: true, message: `Uploaded "${uploaded.name}"`, data: uploaded });
}));

// GET /api/drive/items/:id/download - Download a file from Google Drive
router.get('/items/:id/download', view, validate(S['GET /items/:id/download']), handle(async (req, res) => {
  const { buffer, name, mimeType } = await driveManager.downloadFile({ fileId: req.params.id });
  const safeName = String(name || 'download').replace(/["\r\n\\]/g, '_');
  res.setHeader('Content-Type', mimeType || 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  res.setHeader('Content-Length', String(buffer.length));
  res.send(buffer);
}));

// GET /api/drive/assignments - View app folder assignments (DB Settings + .env fallback)
router.get('/assignments', view, validate(S['GET /assignments']), handle(async (req, res) => {
  const data = await driveManager.getAssignments();
  res.json({ ok: true, message: 'Drive folder assignments retrieved', data });
}));

// PUT /api/drive/assignments - Assign/edit app folder IDs in DB Settings (instant runtime effect)
router.put('/assignments', edit, validate(S['PUT /assignments']), handle(async (req, res) => {
  const data = await driveManager.updateAssignments(req.body, req.user.name || req.user.trackId);
  const trackId = await getNextLogTrackId();
  await logAction(
    req.user.trackId || req.user._id,
    req.user.name,
    req.user.role,
    'Drive Folder Assignments Updated',
    `Updated app Drive folder assignments: ${Object.keys(req.body).join(', ')}`,
    'system',
    'info',
    req.ip,
    req.user.sessionId,
    { trackId, module: 'drive', updatedFields: Object.keys(req.body) }
  );
  res.json({ ok: true, message: 'Drive folder assignments saved and applied immediately', data });
}));

module.exports = router;
