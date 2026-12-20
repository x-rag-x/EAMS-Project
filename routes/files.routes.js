const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const mongoose = require('mongoose');
const { authMiddleware } = require('../middleware/auth');
const { uploadFor, inspectUploadedFile } = require('../utils/uploadPolicy');
const { validate } = require('../middleware/validate');
const S = require('../validation/files.schema');
const { isSudoAdmin, isPrincipalUser, hasInstitutionReach } = require('../utils/access');
const { canView: canViewBatchAccess, isSudoCaller } = require('../services/bulk/access');
const { matchesUserDept } = require('../utils/leaveAuth');
const { canUploadCertificate } = require('../utils/odTimeline');
const { getTodayIST } = require('../middleware/scope');
const { uploadEvidenceFile, importFromDriveLink, getFileStream, sanitizeMimeType } = require('../utils/driveStore');
const { getSettings } = require('../utils/settingsCache');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const M = require('../models');
const { sendError } = require('../utils/sendError');
const { fileUploadLimiter, fileStreamLimiter } = require('../utils/rateLimiters');

async function verifyRequestUploadAccess(user, requestId, requestType) {
  if (!requestId) return { ok: true, normalizedType: requestType || 'od' };
  const normalizedType = requestType === 'leave' ? 'student_leave' : (requestType || 'od');
  const idQuery = {
    $or: [
      { requestId },
      { trackId: requestId },
      ...(mongoose.isValidObjectId(requestId) ? [{ _id: requestId }] : [])
    ]
  };
  let doc = null;
  if (normalizedType === 'od') {
    doc = await M.ODRequest.findOne(idQuery).lean();
  } else if (normalizedType === 'student_leave') {
    doc = await M.StudentLeaveRequest.findOne(idQuery).lean();
  } else if (normalizedType === 'faculty_leave') {
    doc = await M.LeaveRequest.findOne(idQuery).lean();
  } else {
    return { ok: false, status: 400, error: 'Unsupported requestType for file attachment' };
  }

  if (!doc) {
    return { ok: false, status: 404, error: 'Referenced request not found' };
  }

  const isInst = isSudoAdmin(user) || isSudoCaller(user) || isPrincipalUser(user) || hasInstitutionReach(user);
  const isOwner = Boolean(
    (doc.studentTrackId && user.trackId && doc.studentTrackId === user.trackId) ||
    (doc.studentId && user._id && String(doc.studentId) === String(user._id)) ||
    (doc.teacherTrackId && user.trackId && doc.teacherTrackId === user.trackId) ||
    (doc.teacherId && user._id && String(doc.teacherId) === String(user._id))
  );
  const isReviewer = Boolean(
    user.role !== 'student' && (
      (doc.advisorTrackId && user.trackId && doc.advisorTrackId === user.trackId) ||
      (doc.mentorTrackId && user.trackId && doc.mentorTrackId === user.trackId) ||
      ((user.isHod || user.role === 'hod' || user.isAdmin || user.role === 'admin') && matchesUserDept(user, doc))
    )
  );

  if (!isInst && !isOwner && !isReviewer) {
    return { ok: false, status: 403, error: 'You do not have permission to attach files to this request' };
  }

  if (normalizedType === 'od' && user.role === 'student' && !isInst && !canUploadCertificate(doc, getTodayIST())) {
    return { ok: false, status: 409, error: 'Files can be added to an OD request only at the Outcome step.' };
  }

  return { ok: true, doc, normalizedType };
}

// Strict sandbox CSP and nosniff header for all /api/files endpoints
router.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});

// Strict regex pattern for backup ZIP archives: backup_<batch>_<timestamp>.zip
const BACKUP_FILENAME_REGEX = /^backup_[A-Za-z0-9_-]+\.zip$/;


/**
 * Checks if the authenticated caller has permission to view/download a batch archive
 */
function canUserViewBatch(user, batch) {
  if (!user) return false;
  if (isSudoCaller(user) || isSudoAdmin(user)) return true;
  if (!batch) return false;
  if (canViewBatchAccess(user, batch)) return true;
  if (user.trackId && batch.uploadedBy?.trackId && user.trackId === batch.uploadedBy.trackId) return true;
  if (Array.isArray(user.allowedBatches) && batch.batchTrackId && user.allowedBatches.includes(batch.batchTrackId)) return true;
  return false;
}

const upload = uploadFor('evidence', { maxMB: 10 });

/**
 * POST /api/files — Upload evidence file
 */
router.post('/', authMiddleware, fileUploadLimiter, upload.single('file'), validate(S['POST /']), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    const settings = await getSettings(['evidence']);
    const evSettings = settings.evidence || {};
    const maxMB = Math.min(10, Number(evSettings.maxMB) || 5);
    const allowedTypes = Array.isArray(evSettings.types) ? evSettings.types : ['pdf', 'jpg', 'png'];

    // Check size limit
    if (req.file.size > maxMB * 1024 * 1024) {
      return res.status(400).json({
        error: `File size exceeds the allowed limit of ${maxMB} MB`
      });
    }

    const checked = inspectUploadedFile(req.file, 'evidence', { allowedTypes });
    if (!checked.ok) {
      return res.status(400).json({ error: checked.error });
    }

    const requestId = sanitizeToString(req.body?.requestId);
    const rawRequestType = sanitizeToString(req.body?.requestType) || 'od';
    const accessCheck = await verifyRequestUploadAccess(req.user, requestId, rawRequestType);
    if (!accessCheck.ok) {
      return res.status(accessCheck.status).json({ error: accessCheck.error });
    }

    const result = await uploadEvidenceFile({
      buffer: req.file.buffer,
      originalName: checked.safeDisplayName,
      mimeType: checked.mimeType,
      uploadedBy: req.user.trackId || String(req.user._id),
      requestId,
      requestType: accessCheck.normalizedType
    });

    const warnings = [result.duplicateWarning, result.warning].filter(Boolean);
    return res.status(201).json({
      ok: true,
      message: result.driveDisabled
        ? 'File saved locally (Google Drive Sync is turned off in Settings › Google Drive Sync).'
        : 'File uploaded successfully',
      driveDisabled: Boolean(result.driveDisabled),
      file: {
        driveFileId: result.evidence.driveFileId,
        name: result.evidence.originalName,
        size: result.evidence.size,
        mimeType: result.evidence.mimeType,
        webViewLink: result.evidence.webViewLink,
        uploadedAt: result.evidence.uploadedAt
      },
      warning: warnings.length ? warnings.join(' ') : null
    });
  } catch (err) {
    return sendError(res, err, 500, 'File upload failed');
  }
});

/**
 * POST /api/files/from-drive-link — Link external Google Drive document
 */
router.post('/from-drive-link', authMiddleware, validate(S['POST /from-drive-link']), fileUploadLimiter, asyncHandler(async (req, res, next) => {
  try {
    const settings = await getSettings(['evidence']);
    const evSettings = settings?.evidence || {};
    if (evSettings.allowDriveLinks !== true) {
      return res.status(403).json({ error: 'External Google Drive link imports are disabled by system policy' });
    }

    const driveLink = sanitizeToString(req.body.driveLink);
    const requestId = sanitizeToString(req.body.requestId);
    const rawRequestType = sanitizeToString(req.body.requestType) || 'od';

    if (!driveLink) {
      return res.status(400).json({ error: 'driveLink is required' });
    }

    const accessCheck = await verifyRequestUploadAccess(req.user, requestId, rawRequestType);
    if (!accessCheck.ok) {
      return res.status(accessCheck.status).json({ error: accessCheck.error });
    }

    const result = await importFromDriveLink({
      driveLink,
      uploadedBy: req.user.trackId || String(req.user._id),
      requestId,
      requestType: accessCheck.normalizedType
    });

    return res.status(201).json({
      ok: true,
      message: 'Drive link validated and registered',
      file: {
        driveFileId: result.evidence.driveFileId,
        name: result.evidence.originalName,
        webViewLink: result.evidence.webViewLink
      }
    });
  } catch (err) {
    console.error('[Drive Link Error]:', err);
    return next(err);
  }
}));

/**
 * GET /api/files/:id — Secure permission-checked file streaming & bulk backup download
 */
router.get('/:id', authMiddleware, validate(S['GET /:id']), fileStreamLimiter, async (req, res) => {
  try {
    const fileId = sanitizeToString(req.params.id);

    if (!fileId) {
      return res.status(400).json({ error: 'File identifier is required' });
    }

    // Reject any path traversal characters in the requested file identifier
    if (fileId.includes('..') || fileId.includes('/') || fileId.includes('\\')) {
      return res.status(400).json({ error: 'Invalid file identifier' });
    }

    const isBackupRequest = fileId.startsWith('backup_') || fileId.endsWith('.zip');

    if (isBackupRequest) {
      // Accept only strict backup archive filename format
      if (!BACKUP_FILENAME_REGEX.test(fileId)) {
        return res.status(400).json({
          error: 'Invalid backup file format. Expected backup_<batch>_<timestamp>.zip'
        });
      }

      // Extract batch identifier from backup_<batch>_<timestamp>.zip
      const match = fileId.match(/^backup_(.+)_\d+\.zip$/) || fileId.match(/^backup_(.+)\.zip$/);
      const batchIdentifier = match ? match[1] : null;

      let batch = null;
      if (M.BulkImportBatch && mongoose.connection && mongoose.connection.readyState === 1) {
        try {
          const baseName = fileId.replace(/\.zip$/i, '');
          const orConditions = [
            { 'backup.driveFileId': baseName },
            { 'backup.driveFileId': fileId }
          ];
          if (batchIdentifier) {
            orConditions.push({ batchTrackId: batchIdentifier });
            if (mongoose.Types.ObjectId.isValid(batchIdentifier)) {
              orConditions.push({ _id: batchIdentifier });
            }
          }
          batch = await M.BulkImportBatch.findOne({ $or: orConditions }).lean();
        } catch (dbErr) {
          console.warn('[Files Route] BulkImportBatch lookup failed:', dbErr.message);
        }
      }

      if (!batch && req.batch) {
        batch = req.batch;
      }

      // Verify caller may see that batch
      if (batch) {
        if (!canUserViewBatch(req.user, batch)) {
          return res.status(403).json({ error: 'You do not have permission to view or download this batch backup' });
        }
        if (batch.backup && batch.backup.driveWebViewLink) {
          return res.redirect(batch.backup.driveWebViewLink);
        }
      } else {
        const isSudo = isSudoCaller(req.user) || isSudoAdmin(req.user);
        const userAllowed = Array.isArray(req.user.allowedBatches) && batchIdentifier && req.user.allowedBatches.includes(batchIdentifier);
        const userOwnsBatch = batchIdentifier && (req.user.batch === batchIdentifier || req.user.batchTrackId === batchIdentifier);

        if (!isSudo && !userAllowed && !userOwnsBatch) {
          return res.status(403).json({ error: 'You do not have permission to view or download this batch backup' });
        }
      }

      return res.status(404).json({ error: 'Backup archive stored in Google Drive. Check batch details in Bulk Import.' });
    }

    // Evidence file streaming branch
    const evidence = await M.ActivityEvidence.findOne({ driveFileId: fileId }).lean();

    if (!evidence) {
      return res.status(404).json({ error: 'File not found' });
    }

    // M20: Never proxy/stream external pasted Drive links through server credentials
    if (evidence.source === 'external_link') {
      return res.status(403).json({ error: 'External Drive links are not streamed through server storage' });
    }

    // Permission check (M19): uploader, institution-tier managers, or dept-matched approvers/sub-admins only
    const isOwner = Boolean(
      (evidence.uploadedBy && req.user.trackId && evidence.uploadedBy === req.user.trackId) ||
      (evidence.uploadedBy && req.user._id && evidence.uploadedBy === String(req.user._id))
    );
    const isAdminOrPrincipal = isSudoAdmin(req.user) || isSudoCaller(req.user) || isPrincipalUser(req.user) || hasInstitutionReach(req.user);

    let isAuthorizedApprover = false;
    if (!isOwner && !isAdminOrPrincipal && req.user.role !== 'student') {
      const canActAsDeptManager = Boolean(req.user.isHod || req.user.role === 'hod' || req.user.isAdmin || req.user.role === 'admin');
      if (evidence.requestId) {
        if (evidence.requestType === 'od') {
          const od = await M.ODRequest.findOne({ $or: [{ requestId: evidence.requestId }, { _id: mongoose.isValidObjectId(evidence.requestId) ? evidence.requestId : undefined }].filter(Boolean) }).lean();
          if (od) {
            const isAdvisor = req.user.trackId && od.advisorTrackId === req.user.trackId;
            const isMentor = req.user.trackId && od.mentorTrackId === req.user.trackId;
            const isDeptMgr = canActAsDeptManager && matchesUserDept(req.user, od);
            if (isAdvisor || isMentor || isDeptMgr) isAuthorizedApprover = true;
          }
        } else if (evidence.requestType === 'student_leave') {
          const leave = await M.StudentLeaveRequest.findOne({ $or: [{ requestId: evidence.requestId }, { _id: mongoose.isValidObjectId(evidence.requestId) ? evidence.requestId : undefined }].filter(Boolean) }).lean();
          if (leave) {
            const isAdvisor = req.user.trackId && leave.advisorTrackId === req.user.trackId;
            const isDeptMgr = canActAsDeptManager && matchesUserDept(req.user, leave);
            if (isAdvisor || isDeptMgr) isAuthorizedApprover = true;
          }
        } else if (evidence.requestType === 'faculty_leave') {
          const fLeave = await M.LeaveRequest.findOne({ $or: [{ requestId: evidence.requestId }, { _id: mongoose.isValidObjectId(evidence.requestId) ? evidence.requestId : undefined }].filter(Boolean) }).lean();
          if (fLeave) {
            const isApplicant = req.user.trackId && fLeave.teacherTrackId === req.user.trackId;
            const isDeptMgr = canActAsDeptManager && matchesUserDept(req.user, fLeave);
            if (isApplicant || isDeptMgr) isAuthorizedApprover = true;
          }
        }
      } else if (evidence.uploadedBy) {
        // Direct uploader check for student's advisor or same-department HOD/sub-admin
        const student = await M.Student.findOne({ $or: [{ trackId: evidence.uploadedBy }, { _id: mongoose.isValidObjectId(evidence.uploadedBy) ? evidence.uploadedBy : undefined }].filter(Boolean) }).lean();
        if (student) {
          if (canActAsDeptManager && matchesUserDept(req.user, student)) {
            isAuthorizedApprover = true;
          }
          if (student.classId) {
            const cls = await M.Class.findById(student.classId).select('advisorTeacherTrackId secondaryAdvisorTeacherTrackId deptId').lean();
            if (cls && req.user.trackId && (cls.advisorTeacherTrackId === req.user.trackId || cls.secondaryAdvisorTeacherTrackId === req.user.trackId)) {
              isAuthorizedApprover = true;
            }
          }
        }
      }
    }

    if (!isOwner && !isAdminOrPrincipal && !isAuthorizedApprover) {
      return res.status(403).json({ error: 'You do not have permission to view this file' });
    }

    const fileStreamObj = await getFileStream(fileId);
    const safeMime = sanitizeMimeType(fileStreamObj.mimeType);

    res.setHeader('Content-Type', safeMime);
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(fileStreamObj.originalName)}"`);
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (fileStreamObj.size) {
      res.setHeader('Content-Length', fileStreamObj.size);
    }

    fileStreamObj.stream.pipe(res);
  } catch (err) {
    return sendError(res, err, 500, 'Error streaming file');
  }
});

module.exports = router;
