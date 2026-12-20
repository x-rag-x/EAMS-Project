const M = require('../../models');
const { createTracker } = require('./progress');
const { transition } = require('./stateMachine');
const { postMessage } = require('./messages');
const storage = require('./storage');
const { createBatchFolder, uploadBufferToDrive, isDriveSyncEnabled, DRIVE_DISABLED_MSG } = require('../../utils/googleDrive');
const { logAction } = require('../../utils/logAction');
const { inspectFile, finishChecks, FileSafetyError } = require('./fileSafety');
const { computeAnalysis } = require('./analysis');
const { StateConflictError } = require('./stateMachine');

/**
 * File safety before the row scan. Returns the open checks, or throws (after saving the failed checks).
 */
async function runSafety(batch, buffer, tracker) {
  await tracker.start('safety', 'Checking the file is safe');
  try {
    const { checks } = await inspectFile(buffer, {
      fileName: batch.originalFileName,
      deviceDetails: batch.deviceDetails,
      uploaderName: batch.uploadedBy && batch.uploadedBy.name
    });
    await tracker.done('safety', 'No macros, links or hidden content');
    return checks;
  } catch (err) {
    if (err instanceof FileSafetyError) {
      await M.BulkImportBatch.updateOne({ _id: batch._id }, { $set: { security: { checks: err.checks, scannedAt: new Date() } } }).catch(() => {});
    }
    throw err;
  }
}

/** Scope lock for the row scan: an advisor's import is locked to the class picked at create. */
function lockScope(batch, ctx) {
  const sc = batch.uploadedBy && batch.uploadedBy.scope;
  if (batch.type === 'student' && sc && sc.locked && sc.classId) return { ...(ctx.scope || {}), ...sc };
  return ctx.scope || null;
}

/** Finishes the security checks after the scan; a failed check (scope) stops the batch. */
function finishSafety(batch, checks, safety, scanResult, sizeBytes) {
  const finished = finishChecks(checks, safety, scanResult, batch.uploadedBy && batch.uploadedBy.name, sizeBytes);
  const failed = finished.find(c => c.status === 'fail');
  return { security: { checks: finished, scannedAt: new Date() }, failed };
}

/** Marks a job's batch failed, unless it was stopped (moved off 'processing') meanwhile. */
async function markFailed(batchId, err, stage) {
  const errMsg = String(err?.message || err || 'Operation failed').slice(0, 2000);
  const res = await M.BulkImportBatch.updateOne(
    { _id: batchId, status: { $in: ['processing', 'uploading', 'committing'] } },
    { $set: { status: 'failed', 'progress.error': errMsg } }
  ).catch(err => {
    console.warn('[markFailed updateOne error]:', err.message);
    return null;
  });
  if (!res || !res.modifiedCount) {
    await M.BulkImportBatch.updateOne(
      { _id: batchId, status: { $nin: ['staged', 'committed'] } },
      { $set: { status: 'failed', 'progress.error': errMsg } }
    ).catch(() => null);
  }
  await postMessage(batchId, {
    kind: 'card',
    card: 'error',
    author: 'system',
    payload: { error: errMsg, stage, missingColumns: err.missingColumns || undefined, foundColumns: err.foundColumns || undefined }
  }).catch(() => {});
}

/**
 * Assembles an execution context with complete administrative privileges and identity.
 * If user lacks privilege flags, hydrates from DB Teacher/Student document and resolveAccess.
 */
async function buildExecutionContext(user, batch) {
  let effectiveUser = user ? (typeof user.toObject === 'function' ? user.toObject() : { ...user }) : {};

  const trackId = effectiveUser.trackId || batch?.uploadedBy?.trackId;
  const userId = effectiveUser._id || batch?.uploadedBy?.userId;
  const role = effectiveUser.role || batch?.uploadedBy?.role || 'teacher';

  if ((effectiveUser.isSudoAdmin === undefined || !effectiveUser.pageRights) && (trackId || userId)) {
    try {
      const model = role === 'student' ? M.Student : M.Teacher;
      const query = trackId ? { trackId } : { _id: userId };
      const doc = await model.findOne(query).lean();
      if (doc) {
        const { resolveAccess } = require('../../utils/resolveAccess');
        const access = resolveAccess(doc);
        effectiveUser = {
          ...doc,
          ...access,
          ...effectiveUser,
          isSudoAdmin: access.isSudoAdmin,
          isAdmin: access.isAdmin,
          isSuperAdmin: access.isSuperAdmin,
          isSubAdmin: access.isSubAdmin,
          accessRole: access.tier,
          adminFlag: access.adminFlag,
          hasInstitutionReach: access.hasInstitutionReach,
          pageRights: access.pageRights,
          specials: doc.specials || [],
          department: doc.department || effectiveUser.department || batch?.uploadedBy?.deptName,
          deptId: doc.deptId || effectiveUser.deptId || batch?.uploadedBy?.deptId
        };
      }
    } catch (e) {
      console.warn('[BulkPipeline] User hydration notice:', e.message);
    }
  }

  if (!effectiveUser.trackId && batch?.uploadedBy?.trackId) effectiveUser.trackId = batch.uploadedBy.trackId;
  if (!effectiveUser.name && batch?.uploadedBy?.name) effectiveUser.name = batch.uploadedBy.name;
  if (!effectiveUser.role && batch?.uploadedBy?.role) effectiveUser.role = batch.uploadedBy.role;
  if (!effectiveUser.department && batch?.uploadedBy?.deptName) effectiveUser.department = batch.uploadedBy.deptName;
  if (!effectiveUser.deptId && batch?.uploadedBy?.deptId) effectiveUser.deptId = batch.uploadedBy.deptId;

  return {
    user: effectiveUser,
    scope: effectiveUser.scope || batch?.uploadedBy?.scope || null
  };
}

/**
 * Executes the stage pipeline in the background.
 * Non-blocking, writes live progress to DB and event bus.
 */
async function runStageJob(batchId, user, reqMeta = {}) {
  const tracker = createTracker(batchId, 'stage');

  try {
    const batch = await M.BulkImportBatch.findById(batchId);
    if (!batch) throw new Error('Batch not found');

    // Receive file
    await tracker.start('receive', 'File received on server');
    let buffer = null;
    if (batch.fileRef && batch.fileRef.gridFsId) {
      buffer = await storage.get(batch.fileRef.gridFsId);
    } else if (batch.fileBufferBase64) {
      buffer = Buffer.from(batch.fileBufferBase64, 'base64');
    }

    if (!buffer || !buffer.length) {
      throw new Error('Spreadsheet file payload is empty or could not be loaded');
    }
    await tracker.done('receive', `${(buffer.length / (1024 * 1024)).toFixed(2)} MB loaded`);
    const safetyChecks = await runSafety(batch, buffer, tracker);

    // Parallel Google Drive upload (failures are non-fatal warnings)
    await tracker.start('drive', 'Creating Google Drive folder & archiving sheet');
    const drivePromise = (async () => {
      const driveMeta = {
        folderId: '',
        folderName: '',
        folderUrl: '',
        fileId: '',
        fileUrl: '',
        status: 'pending',
        uploadedAt: null,
        error: ''
      };

      try {
        if (!(await isDriveSyncEnabled())) {
          driveMeta.status = 'skipped';
          driveMeta.error = DRIVE_DISABLED_MSG;
          await tracker.warn('drive', DRIVE_DISABLED_MSG);
          return driveMeta;
        }
        const folderName = `${batch.batchTrackId}_${batch.type.toUpperCase()}`;
        const driveFolder = await createBatchFolder(folderName);
        if (driveFolder && driveFolder.folderId) {
          driveMeta.folderId = driveFolder.folderId;
          driveMeta.folderName = driveFolder.folderName;
          driveMeta.folderUrl = driveFolder.folderUrl;

          const driveFile = await uploadBufferToDrive(
            buffer,
            batch.originalFileName || `${batch.batchTrackId}.xlsx`,
            batch.mimeType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            driveFolder.folderId
          );

          if (driveFile && driveFile.fileId) {
            driveMeta.fileId = driveFile.fileId;
            driveMeta.fileUrl = driveFile.driveUrl;
            driveMeta.status = 'uploaded';
            driveMeta.uploadedAt = new Date();
            await tracker.done('drive', `Archived in folder ${driveFolder.folderName}`);
          } else {
            driveMeta.status = 'file_failed';
            await tracker.warn('drive', 'Drive file upload could not be verified');
          }
        } else {
          driveMeta.status = 'folder_failed';
          await tracker.warn('drive', 'Google Drive folder could not be created');
        }
      } catch (gErr) {
        console.warn('[BulkPipeline] Google Drive upload warning:', gErr.message);
        driveMeta.status = 'error';
        driveMeta.error = gErr.message;
        await tracker.warn('drive', `Google Drive notice: ${gErr.message}`);
      }
      return driveMeta;
    })();

    // Read spreadsheet
    await tracker.start('read', 'Parsing spreadsheet rows and headers');
    const { scanAndValidateWorkbook } = require('./scan');

    // Validate rows against reference collections
    await tracker.start('validate', 'Validating constraints, foreign keys, and formats');
    const fakeReq = await buildExecutionContext(user, batch);
    fakeReq.scope = lockScope(batch, fakeReq);
    const safety = { formulaCount: 0, formulaRows: [] };
    const scanResult = await scanAndValidateWorkbook(batch.type, buffer, fakeReq, {
      safety,
      onProgress: ({ processed, total, eligible, skipped }) => {
        const pct = total ? Math.round((processed / total) * 100) : 0;
        tracker.tick('validate', pct, `${processed} / ${total} · ${eligible} ready · ${skipped} skipped`, {
          processed,
          total,
          eligible,
          skipped
        });
      }
    });
    await tracker.done('read', `Found ${scanResult.totalRows} total data rows`);
    await tracker.done('validate', `${scanResult.eligibleRows.length} eligible, ${scanResult.skippedRows.length} skipped`);

    const { security, failed: safetyFail } = finishSafety(batch, safetyChecks, safety, scanResult, buffer.length);
    if (safetyFail) {
      await M.BulkImportBatch.updateOne({ _id: batch._id }, { $set: { security } }).catch(() => {});
      throw new Error(safetyFail.detail);
    }
    const analysis = computeAnalysis({ type: batch.type, eligibleRows: scanResult.eligibleRows, skippedRows: scanResult.skippedRows });

    // Wait for drive upload to finish or settle
    const driveMeta = await drivePromise;

    // Save to EAMS
    await tracker.start('save', 'Persisting staged records to database');
    const isAutoVerified = ['dept', 'class', 'subject'].includes(batch.type);
    const verifiedCount = isAutoVerified ? scanResult.eligibleRows.length : 0;

    const updatedBatch = await M.BulkImportBatch.findOneAndUpdate(
      { _id: batch._id, status: 'processing' },
      {
        $set: {
          totalRows: scanResult.totalRows,
          eligibleCount: scanResult.eligibleRows.length,
          skippedCount: scanResult.skippedRows.length,
          verifiedCount,
          eligibleRows: scanResult.eligibleRows,
          skippedRows: scanResult.skippedRows,
          drive: driveMeta,
          security,
          analysis
        }
      },
      { returnDocument: 'after' }
    );
    if (!updatedBatch) return null; // stopped while the job ran
    // Transition state from processing -> staged
    await transition(updatedBatch, 'staged', {
      user,
      from: ['processing', 'uploading'],
      details: {
        totalRows: scanResult.totalRows,
        eligible: scanResult.eligibleRows.length,
        skipped: scanResult.skippedRows.length
      }
    });

    await tracker.done('save', `${scanResult.eligibleRows.length} ready for review`);

    // Post Summary card to transcript
    await postMessage(batch._id, {
      kind: 'card',
      card: 'summary',
      author: 'system',
      payload: {
        eligibleCount: scanResult.eligibleRows.length,
        skippedCount: scanResult.skippedRows.length,
        totalRows: scanResult.totalRows,
        driveFolder: driveMeta.folderName,
        driveUrl: driveMeta.folderUrl
      }
    });

    // Audit log
    logAction(
      user.trackId || user._id,
      user.name,
      user.role,
      'BULK_IMPORT_STAGED',
      `Bulk ${batch.type.toUpperCase()} import staged: ${scanResult.eligibleRows.length} eligible, ${scanResult.skippedRows.length} skipped (${batch.batchTrackId})`,
      'data',
      'info',
      reqMeta.ip || '127.0.0.1',
      reqMeta.sessionId || '',
      {
        module: 'admin',
        subType: 'bulk-import',
        batchTrackId: batch.batchTrackId,
        type: batch.type,
        total: scanResult.totalRows,
        eligible: scanResult.eligibleRows.length,
        skipped: scanResult.skippedRows.length,
        driveFolder: driveMeta.folderName,
        driveUrl: driveMeta.folderUrl
      }
    );

    return updatedBatch;
  } catch (err) {
    if (err instanceof StateConflictError) {
      // Stopped by the uploader while the job ran (processing -> draft); nothing to fail.
      return null;
    }
    console.error('[BulkPipeline Stage Error]:', err);
    const activePhase = tracker.getState().phase || 'validate';
    await tracker.fail(activePhase, err);

    await markFailed(batchId, err, 'stage');

    throw err;
  }
}

/**
 * Re-scans an existing staged batch against latest database state
 */
async function runRescanJob(batchId, user, reqMeta = {}) {
  const tracker = createTracker(batchId, 'rescan');

  try {
    const batch = await M.BulkImportBatch.findById(batchId);
    if (!batch) throw new Error('Batch not found');

    if (batch.status !== 'processing') {
      await transition(batch, 'processing', {
        user,
        from: ['staged', 'skipped_resolved']
      });

      await postMessage(batchId, {
        kind: 'card',
        card: 'progress',
        author: 'system',
        payload: { jobKind: 'rescan' }
      });
    }

    await tracker.start('read', 'Loading workbook from storage');
    let buffer = null;
    if (batch.fileRef && batch.fileRef.gridFsId) {
      buffer = await storage.get(batch.fileRef.gridFsId);
    } else if (batch.fileBufferBase64) {
      buffer = Buffer.from(batch.fileBufferBase64, 'base64');
    }

    if (!buffer || !buffer.length) {
      throw new Error('Spreadsheet file payload is not available for rescan');
    }
    const safetyChecks = await runSafety(batch, buffer, tracker);
    await tracker.done('read', 'Loaded workbook');

    await tracker.start('validate', 'Re-validating all rows against updated reference collections');
    const { scanAndValidateWorkbook } = require('./scan');

    const fakeReq = await buildExecutionContext(user, batch);
    fakeReq.scope = lockScope(batch, fakeReq);
    const safety = { formulaCount: 0, formulaRows: [] };
    const scanResult = await scanAndValidateWorkbook(batch.type, buffer, fakeReq, {
      safety,
      onProgress: ({ processed, total, eligible, skipped }) => {
        const pct = total ? Math.round((processed / total) * 100) : 0;
        tracker.tick('validate', pct, `Rescanning: ${processed} / ${total}`, {
          processed,
          total,
          eligible,
          skipped
        });
      }
    });
    await tracker.done('validate', `Rescan: ${scanResult.eligibleRows.length} eligible, ${scanResult.skippedRows.length} skipped`);

    const { security, failed: safetyFail } = finishSafety(batch, safetyChecks, safety, scanResult, buffer.length);
    if (safetyFail) {
      await M.BulkImportBatch.updateOne({ _id: batch._id }, { $set: { security } }).catch(() => {});
      throw new Error(safetyFail.detail);
    }
    await tracker.start('save', 'Merging previous verification history');

    // Preserve previously verified rows
    const prevVerifiedMap = new Map();
    for (const r of (batch.eligibleRows || [])) {
      if (r.isVerified) {
        prevVerifiedMap.set(r.rowNumber, r);
      }
    }

    const mergedEligible = scanResult.eligibleRows.map(newRow => {
      const prev = prevVerifiedMap.get(newRow.rowNumber);
      if (prev) {
        return {
          ...newRow,
          isVerified: true,
          verifiedAt: prev.verifiedAt,
          verifiedBy: prev.verifiedBy,
          emailSent: prev.emailSent,
          emailSentAt: prev.emailSentAt,
          emailRecipient: prev.emailRecipient,
          devBypass: prev.devBypass,
          verifiedById: prev.verifiedById,
          edits: prev.edits,
          mailStatus: prev.mailStatus,
          mailQueuedAt: prev.mailQueuedAt,
          pendingSecret: prev.pendingSecret,
          notes: prev.notes || newRow.notes
        };
      }
      return newRow;
    });

    const isAutoVerified = ['dept', 'class', 'subject'].includes(batch.type);
    const verifiedCount = isAutoVerified
      ? mergedEligible.length
      : mergedEligible.filter(r => r.isVerified).length;

    const updatedBatch = await M.BulkImportBatch.findOneAndUpdate(
      { _id: batch._id, status: 'processing' },
      {
        $set: {
          totalRows: scanResult.totalRows,
          eligibleCount: mergedEligible.length,
          skippedCount: scanResult.skippedRows.length,
          verifiedCount,
          eligibleRows: mergedEligible,
          skippedRows: scanResult.skippedRows,
          security,
          analysis: computeAnalysis({ type: batch.type, eligibleRows: mergedEligible, skippedRows: scanResult.skippedRows })
        }
      },
      { returnDocument: 'after' }
    );
    if (!updatedBatch) return null; // stopped while the job ran
    await transition(updatedBatch, 'staged', {
      user,
      from: ['processing'],
      details: {
        rescan: true,
        totalRows: scanResult.totalRows,
        eligible: mergedEligible.length,
        skipped: scanResult.skippedRows.length
      }
    });

    await tracker.done('save', 'Rescan successfully updated batch');

    await postMessage(batch._id, {
      kind: 'card',
      card: 'summary',
      author: 'system',
      payload: {
        eligibleCount: mergedEligible.length,
        skippedCount: scanResult.skippedRows.length,
        totalRows: scanResult.totalRows,
        rescanned: true
      }
    });

    logAction(
      user.trackId || user._id,
      user.name,
      user.role,
      'BULK_IMPORT_RESCANNED',
      `Bulk ${batch.type.toUpperCase()} import rescanned: ${mergedEligible.length} eligible, ${scanResult.skippedRows.length} skipped (${batch.batchTrackId})`,
      'data',
      'info',
      reqMeta.ip || '127.0.0.1',
      reqMeta.sessionId || '',
      {
        module: 'admin',
        subType: 'bulk-import',
        batchTrackId: batch.batchTrackId,
        type: batch.type,
        total: scanResult.totalRows,
        eligible: mergedEligible.length,
        skipped: scanResult.skippedRows.length
      }
    );

    return updatedBatch;
  } catch (err) {
    if (err instanceof StateConflictError) {
      // Stopped by the uploader while the job ran (processing -> draft); nothing to fail.
      return null;
    }
    console.error('[BulkPipeline Rescan Error]:', err);
    const activePhase = tracker.getState().phase || 'validate';
    await tracker.fail(activePhase, err);

    await markFailed(batchId, err, 'rescan');

    throw err;
  }
}

module.exports = {
  runStageJob,
  runRescanJob
};
