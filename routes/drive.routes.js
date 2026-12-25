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

router.use(authMiddleware, requireSudoAdmin);

const view = requirePage('control', 'view', { tab: 'drive' });
const create = requirePage('control', 'create', { tab: 'drive' });
const edit = requirePage('control', 'edit', { tab: 'drive' });
const del = requirePage('control', 'delete', { tab: 'drive' });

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
