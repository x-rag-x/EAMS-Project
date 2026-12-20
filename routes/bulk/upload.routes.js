const express = require('express');
const asyncHandler = require('../../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../../middleware/paramChecks');
registerParamChecks(router);
const path = require('path');
const M = require('../../models');
const { authMiddleware, requirePage } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const S = require('../../validation/bulk.schema');
const { loadBatch, requireBulk } = require('../../services/bulk/access');
const { transition } = require('../../services/bulk/stateMachine');
const { postMessage } = require('../../services/bulk/messages');
const { runStageJob, runRescanJob } = require('../../services/bulk/pipeline');
const { runCommitJob } = require('../../services/bulk/commit');
const storage = require('../../services/bulk/storage');

const { uploadFor, inspectUploadedFile } = require('../../utils/uploadPolicy');

const upload = uploadFor('xlsx', { maxMB: 10 });

function validateFile(file) {
  const checked = inspectUploadedFile(file, 'xlsx', { allowCsv: true });
  if (!checked.ok) {
    const err = new Error(checked.error);
    err.status = 400;
    throw err;
  }
  return checked;
}

// ── UPLOAD FILE & START BACKGROUND STAGE JOB ──
router.post(
  '/batches/:id/upload',
  authMiddleware,
  validate(S['POST /batches/:id/upload']),
  requireBulk('create'),
  loadBatch('ownerOrSudo'),
  upload.single('file'),
  asyncHandler(async (req, res, next) => {
    try {
      validateFile(req.file);

      // Guard transition from draft -> uploading
      req.batch = await transition(req.batch._id, 'uploading', {
        from: ['draft'],
        user: req.user
      });

      try {
        // Persist buffer to MongoDB GridFS
        const fileRef = await storage.put(req.file.buffer, req.file.originalname, {
          batchId: req.batch._id,
          uploaderId: req.user._id,
          mimetype: req.file.mimetype
        });

        const updateFields = {
          fileRef,
          originalFileName: req.file.originalname,
          mimeType: req.file.mimetype,
          // Keep base64 temporarily until migration
          fileBufferBase64: req.file.buffer.toString('base64')
        };
        if (req.scope) {
          updateFields['uploadedBy.scope'] = req.scope;
        }

        await M.BulkImportBatch.updateOne(
          { _id: req.batch._id },
          {
            $set: updateFields
          }
        );

        // Append file card to transcript
        await postMessage(req.batch._id, {
          kind: 'card',
          card: 'file',
          author: 'user',
          actor: req.user,
          payload: {
            name: req.file.originalname,
            size: req.file.size
          }
        });

        // Append progress card to transcript
        await postMessage(req.batch._id, {
          kind: 'card',
          card: 'progress',
          author: 'system',
          payload: { jobKind: 'stage' }
        });

        // Transition uploading -> processing
        req.batch = await transition(req.batch._id, 'processing', {
          from: ['uploading'],
          user: req.user
        });
      } catch (innerErr) {
        // Reset state back to draft so upload is retryable
        try {
          await transition(req.batch._id, 'draft', {
            from: ['uploading'],
            user: req.user,
            details: { error: innerErr.message }
          });
        } catch (_) {}
        throw innerErr;
      }

      // Return 202 Accepted immediately
      res.status(202).json({
        ok: true,
        status: 'processing',
        batchId: req.batch._id
      });

      // Launch async stage job in background
      setImmediate(() => {
        runStageJob(req.batch._id, req.user, {
          ip: req.ip,
          sessionId: req.user.sessionId
        }).catch(err => {
          console.error('[Async runStageJob Failed]:', err?.message || err);
        });
      });
    } catch (err) {
      console.error('[BulkUpload Error]:', err);
      return next(err);
    }
  })
);

// ── RETRY FAILED JOB (STAGE OR COMMIT) ──
router.post('/batches/:id/retry', authMiddleware, validate(S['POST /batches/:id/retry']), requireBulk('create'), loadBatch('ownerOrSudo'), asyncHandler(async (req, res, next) => {
  try {
    const batch = req.batch;
    if (batch.status !== 'failed') {
      return res.status(409).json({ error: `Cannot retry batch in status "${batch.status}" — only failed batches can be retried.` });
    }

    const jobKind = batch.progress?.jobKind || 'stage';
    const targetStatus = jobKind === 'commit' ? 'committing' : 'processing';

    await transition(batch._id, targetStatus, {
      from: ['failed'],
      user: req.user
    });

    await postMessage(batch._id, {
      kind: 'card',
      card: 'progress',
      author: 'system',
      payload: { jobKind, isRetry: true }
    });

    res.status(202).json({ ok: true, status: targetStatus });

    setImmediate(() => {
      const meta = { ip: req.ip, sessionId: req.user.sessionId };
      const jobPromise = jobKind === 'commit'
        ? runCommitJob(batch._id, req.user, meta)
        : runStageJob(batch._id, req.user, meta);

      jobPromise.catch(err => {
        console.error(`[Async retry ${jobKind} job Failed]:`, err?.message || err);
      });
    });
  } catch (err) {
    return next(err);
  }
}));

// ── RESCAN BATCH ──
router.post('/batches/:id/rescan', authMiddleware, validate(S['POST /batches/:id/rescan']), requireBulk('create'), loadBatch('ownerOrSudo'), asyncHandler(async (req, res, next) => {
  try {
    const batch = req.batch;
    if (!['staged', 'skipped_resolved'].includes(batch.status)) {
      return res.status(409).json({ error: `Cannot rescan batch in status "${batch.status}"` });
    }

    // F-31: Atomically claim the rescan job BEFORE returning 202 to reject duplicate clicks with 409
    req.batch = await transition(batch._id, 'processing', {
      from: ['staged', 'skipped_resolved'],
      user: req.user
    });

    await postMessage(batch._id, {
      kind: 'card',
      card: 'progress',
      author: 'system',
      payload: { jobKind: 'rescan' }
    });

    res.status(202).json({ ok: true, status: 'processing' });

    setImmediate(() => {
      runRescanJob(batch._id, req.user, {
        ip: req.ip,
        sessionId: req.user.sessionId
      }).catch(err => {
        console.error('[Async runRescanJob Uncaught]:', err);
      });
    });
  } catch (err) {
    return next(err);
  }
}));

// ── RETRY DRIVE UPLOAD ONLY ──
router.post('/batches/:id/retry-drive', authMiddleware, validate(S['POST /batches/:id/retry-drive']), requireBulk('create'), loadBatch('ownerOrSudo'), asyncHandler(async (req, res, next) => {
  try {
    const batch = req.batch;
    const { createBatchFolder, uploadBufferToDrive, isDriveSyncEnabled, makeDriveDisabledError } = require('../../utils/googleDrive');
    if (!(await isDriveSyncEnabled())) {
      const dErr = makeDriveDisabledError();
      return res.status(403).json({
        error: dErr.message,
        code: dErr.code,
        featureDisabled: true,
        disabledSettings: dErr.disabledSettings
      });
    }
    let buffer = null;
    if (batch.fileRef && batch.fileRef.gridFsId) {
      buffer = await storage.get(batch.fileRef.gridFsId);
    } else if (batch.fileBufferBase64) {
      buffer = Buffer.from(batch.fileBufferBase64, 'base64');
    }
    if (!buffer) return res.status(400).json({ error: 'Spreadsheet buffer not available' });

    const folderName = `${batch.batchTrackId}_${batch.type.toUpperCase()}`;
    const driveFolder = await createBatchFolder(folderName);
    if (!driveFolder || !driveFolder.folderId) {
      return res.status(driveFolder?.disabled ? 403 : 502).json({
        error: driveFolder?.error || 'Could not create Google Drive folder.',
        ...(driveFolder?.disabled ? { code: 'DRIVE_SYNC_DISABLED', featureDisabled: true, disabledSettings: [{ key: 'driveSync.enabled', label: 'Enable Google Drive Sync (driveSync.enabled)' }] } : {})
      });
    }
    const driveFile = await uploadBufferToDrive(
      buffer,
      batch.originalFileName || `${batch.batchTrackId}.xlsx`,
      batch.mimeType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      driveFolder.folderId
    );
    if (!driveFile || !driveFile.fileId) {
      return res.status(driveFile?.disabled ? 403 : 502).json({
        error: driveFile?.error || 'Could not upload spreadsheet to Google Drive.',
        ...(driveFile?.disabled ? { code: 'DRIVE_SYNC_DISABLED', featureDisabled: true, disabledSettings: [{ key: 'driveSync.enabled', label: 'Enable Google Drive Sync (driveSync.enabled)' }] } : {})
      });
    }

    batch.drive = {
      folderId: driveFolder.folderId,
      folderName: driveFolder.folderName,
      folderUrl: driveFolder.folderUrl,
      fileId: driveFile.fileId,
      fileUrl: driveFile.driveUrl,
      status: 'uploaded',
      uploadedAt: new Date(),
      error: ''
    };
    await batch.save();

    res.json({ ok: true, drive: batch.drive });
  } catch (err) {
    return next(err);
  }
}));

// ── DEPRECATED / LEGACY BLOCKING STAGE WRAPPER (FOR OLD UI) ──
router.post('/stage', authMiddleware, requireBulk('create'), upload.single('file'), validate(S['POST /stage']), asyncHandler(async (req, res, next) => {
  try {
    validateFile(req.file);
    const type = req.body.type || 'dept';
    if (type === 'dept' && !(req.user && req.user.isSudoAdmin)) {
      return res.status(403).json({ error: 'Only Sudo Admin can import departments' });
    }

    // Create draft
    const batchTrackId = require('./batches.routes').generateBatchTrackId();
    const batch = await M.BulkImportBatch.create({
      batchTrackId,
      title: `${type.toUpperCase()} Import · Legacy`,
      type,
      status: 'uploading',
      originalFileName: req.file.originalname,
      mimeType: req.file.mimetype,
      fileBufferBase64: req.file.buffer.toString('base64'),
      uploadedBy: {
        userId:   req.user._id,
        trackId:  req.user.trackId || '',
        name:     req.user.name || 'User',
        role:     req.user.role || 'teacher',
        deptId:   req.user.deptId || null,
        deptName: req.user.deptName || ''
      },
      deviceDetails: {
        ip: req.ip || '',
        userAgent: req.headers['user-agent'] || '',
        sessionId: req.user.sessionId || ''
      }
    });

    const fileRef = await storage.put(req.file.buffer, req.file.originalname, {
      batchId: batch._id,
      uploaderId: req.user._id
    });
    batch.fileRef = fileRef;
    batch.status = 'processing';
    await batch.save();

    // Run synchronous stage for legacy client
    const updated = await runStageJob(batch._id, req.user, { ip: req.ip, sessionId: req.user.sessionId });

    res.json({
      ok: true,
      batchId: updated._id,
      batchTrackId: updated.batchTrackId,
      type: updated.type,
      totalRows: updated.totalRows,
      eligibleCount: updated.eligibleCount,
      skippedCount: updated.skippedCount,
      driveFolder: updated.drive?.folderName,
      driveUrl: updated.drive?.folderUrl
    });
  } catch (err) {
    console.error('[Legacy /stage Error]:', err);
    return next(err);
  }
}));

module.exports = router;
