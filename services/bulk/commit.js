const crypto = require('crypto');
const path = require('path');
const JSZip = require('jszip');
const bcrypt = require('@node-rs/bcrypt');
const M = require('../../models');
const cfg = require('../../config');
const countService = require('../countService');
const { createTracker } = require('./progress');
const { transition } = require('./stateMachine');
const { postMessage } = require('./messages');
const storage = require('./storage');
const { uploadBulkBackupZip } = require('../../utils/driveStore');
const { normalizeYearRange, toBatchTrackId, buildStudentTrackId, buildTeacherTrackId } = require('../../utils/yearFormat');
const { sanitizeFullName, splitFirstLastName } = require('../../utils/nameFormat');
const { logAction } = require('../../utils/logAction');
const { placeInBatch } = require('../terms/batches');

const packArchive = zip => zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });

const recordsWithoutPasswords = batch => (batch.eligibleRows || []).map(r => {
  const rec = { ...(r.data || {}) };
  delete rec.password;
  return rec;
});

/** A new archive holding the uploaded file, or a note in its place when the file has first passwords in it. */
async function startArchive(batch) {
  const zip = new JSZip();
  let upload = null;
  if (batch.fileRef && batch.fileRef.gridFsId) {
    upload = await storage.get(batch.fileRef.gridFsId).catch(() => null);
  } else if (batch.fileBufferBase64) {
    upload = Buffer.from(batch.fileBufferBase64, 'base64');
  }
  if (!upload) return zip;

  if (batch.type === 'student' || batch.type === 'teacher') {
    zip.file('original_upload_redacted.txt', 'Original spreadsheet omitted from backup archive to prevent retaining plaintext initial passwords. See uploaded_user_details.json for redacted record details.\n');
  } else {
    zip.file(path.basename(String(batch.originalFileName || 'original_upload.xlsx')).replace(/[^A-Za-z0-9._-]/g, '_') || 'original_upload.xlsx', upload);
  }
  return zip;
}

/**
 * Resumable commit job: commits eligible records to live DB, builds archive with
 * redacted passwords, uploads backup to Google Drive, and purges credentials.
 */
async function runCommitJob(batchId, user, reqMeta = {}) {
  const tracker = createTracker(batchId, 'commit');

  try {
    const batch = await M.BulkImportBatch.findById(batchId);
    if (!batch) throw new Error('Batch not found');

    // Commit records to Live Collections
    await tracker.start('rows', 'Saving records to database');

    const eligibleRows = batch.eligibleRows || [];
    const rowsToCommit = eligibleRows.filter(r => !r.committed && !r.returned && (['dept', 'class', 'subject'].includes(batch.type) || r.isVerified));
    const allDepts = await M.Department.find({}).lean();

    const typeMap = { student: 'students', teacher: 'teachers', dept: 'departments', class: 'classes', subject: 'subjects' };
    const ent = typeMap[batch.type];
    const previouslyCommittedCount = eligibleRows.filter(r => r.committed).length;
    let newlyAddedCount = 0;
    let syncedCount = 0;
    let dirtyCommittedRows = false;
    const commitErrors = [];

    const flushCountDelta = async () => {
      const delta = newlyAddedCount - syncedCount;
      if (delta > 0 && ent) {
        syncedCount += delta;
        await Promise.resolve(countService.modifyCount && countService.modifyCount(ent, delta)).catch(() => {});
        if (ent === 'teachers') {
          await Promise.resolve(countService.modifyCount && countService.modifyCount('activeTeachers', delta)).catch(() => {});
        }
      }
    };

    try {
      for (let i = 0; i < rowsToCommit.length; i++) {
        const entry = rowsToCommit[i];
        const data = entry.data || {};

        try {
          if (batch.type === 'student') {
          const defaultPassword = data.password || cfg.STUDENT_PASSWORD || `${crypto.randomBytes(9).toString('base64url')}!Aa1`;
          const hash = await bcrypt.hash(defaultPassword, cfg.BCRYPT_ROUNDS);
          const generatedTrackId = (data.trackId && !data.trackId.startsWith('TRSTU_') && !data.trackId.startsWith('STU'))
            ? data.trackId
            : buildStudentTrackId(data.registerNo, data.deptId || data.department, data.batch, data.academicYear, allDepts);

          const normBatch = normalizeYearRange(data.batch);
          const normAcadYear = normalizeYearRange(data.academicYear);
          const cls = await M.Class.findOne({ name: data.class }).lean();

          const cleanFullName = sanitizeFullName(data.fullName);
          const split = splitFirstLastName(cleanFullName);
          const firstName = data.firstName ? sanitizeFullName(data.firstName) : split.firstName;
          const lastName = (data.lastName !== undefined && data.lastName !== null && data.lastName !== '')
            ? sanitizeFullName(data.lastName)
            : (split.lastName || null);

          // Atomic row creation with rollback compensation on error
          let createdStudent = null;
          try {
            createdStudent = await M.Student.create({
              fullName: cleanFullName,
              firstName,
              lastName,
              registerNo: data.registerNo,
              rollNo: data.rollNo || '',
              gender: data.gender,
              batch: normBatch,
              batchTrackId: toBatchTrackId(normBatch),
              admissionYear: normAcadYear,
              academicYear: normAcadYear,
              courseType: data.courseType,
              branch: data.branch,
              department: data.department,
              deptId: data.deptId,
              class: data.class,
              classId: cls ? cls._id : null,
              residency: data.residency ? (String(data.residency).toLowerCase().includes('hostel') ? 'hostel' : 'dayscholar') : 'dayscholar',
              admissionType: data.admissionType ? (String(data.admissionType).toLowerCase().includes('lateral') ? 'Lateral Entry' : 'Regular') : 'Regular',
              email: data.email,
              username: data.username,
              password: hash,
              trackId: generatedTrackId,
              mustChangePassword: true
            });

            const existingUser = await M.User.findOne({ username: data.username }).lean();
            if (existingUser && existingUser.trackId && existingUser.trackId !== generatedTrackId) {
              throw new Error(`Username "${data.username}" is already assigned to ${existingUser.role} (${existingUser.trackId}).`);
            }

            await M.User.findOneAndUpdate(
              { username: data.username },
              {
                $set: { status: 'active' },
                $setOnInsert: { username: data.username, role: 'student', trackId: generatedTrackId }
              },
              { upsert: true }
            );
          } catch (createErr) {
            if (createdStudent && createdStudent._id) {
              await M.Student.deleteOne({ _id: createdStudent._id }).catch(() => {});
            }
            throw createErr;
          }

          entry.committed = true;
          entry.committedAt = new Date();
          newlyAddedCount++;
          dirtyCommittedRows = true;
        } else if (batch.type === 'teacher') {
          const defaultPassword = data.password || cfg.TEACHER_PASSWORD || `${crypto.randomBytes(9).toString('base64url')}!Aa1`;
          const hash = await bcrypt.hash(defaultPassword, cfg.BCRYPT_ROUNDS);
          const generatedTrackId = buildTeacherTrackId(data.employeeNo);

          const cleanFullName = sanitizeFullName(data.fullName);
          const split = splitFirstLastName(cleanFullName);
          const firstName = data.firstName ? sanitizeFullName(data.firstName) : split.firstName;
          const lastName = (data.lastName !== undefined && data.lastName !== null && data.lastName !== '')
            ? sanitizeFullName(data.lastName)
            : (split.lastName || null);

          let createdTeacher = null;
          try {
            createdTeacher = await M.Teacher.create({
              fullName: cleanFullName,
              firstName,
              lastName,
              employeeNo: data.employeeNo,
              department: data.department,
              deptId: data.deptId,
              deptCode: data.deptCode,
              designation: data.designation,
              username: data.username,
              password: hash,
              email: data.email || '',
              gender: data.gender || 'unspecified',
              trackId: generatedTrackId,
              mustChangePassword: true
            });

            const existingUser = await M.User.findOne({ username: data.username }).lean();
            if (existingUser && existingUser.trackId && existingUser.trackId !== generatedTrackId) {
              throw new Error(`Username "${data.username}" is already assigned to ${existingUser.role} (${existingUser.trackId}).`);
            }

            await M.User.findOneAndUpdate(
              { username: data.username },
              {
                $set: { status: 'active' },
                $setOnInsert: { username: data.username, role: 'teacher', trackId: generatedTrackId }
              },
              { upsert: true }
            );
          } catch (tErr) {
            if (createdTeacher && createdTeacher._id) {
              await M.Teacher.deleteOne({ _id: createdTeacher._id }).catch(() => {});
            }
            throw tErr;
          }

          entry.committed = true;
          entry.committedAt = new Date();
          newlyAddedCount++;
          dirtyCommittedRows = true;
        } else if (batch.type === 'dept') {
          const codeUpper = String(data.code || '').trim().toUpperCase();
          await M.Department.create({
            name: data.name,
            code: codeUpper,
            twoLetterCode: data.twoLetterCode ? String(data.twoLetterCode).trim().toLowerCase() : '',
            threeLetterCode: data.threeLetterCode || codeUpper,
            number: data.number || '',
            category: (data.category && (String(data.category).toLowerCase().includes('serv') || String(data.category).toLowerCase().includes('supp'))) ? 'supporting' : 'programme'
          });
          entry.committed = true;
          entry.committedAt = new Date();
          newlyAddedCount++;
          dirtyCommittedRows = true;
        } else if (batch.type === 'class') {
          // A10: Robust semester & hall mapping
          const place = await placeInBatch(data.batch, { year: data.year, sem: data.sem || data.semester });
          await M.Class.create({
            name: data.name,
            deptId: data.deptId,
            deptName: data.deptName,
            deptCode: data.deptCode,
            year: place ? place.year : data.year,
            sem: place ? place.sem : data.sem || data.semester || 'I',
            hallNo: data.hallNo || data.hall || '',
            roomId: data.roomId || null,
            batch: normalizeYearRange(data.batch)
          });
          entry.committed = true;
          entry.committedAt = new Date();
          newlyAddedCount++;
          dirtyCommittedRows = true;
        } else if (batch.type === 'subject') {
          const courseCode = String(data.courseCode || data.code || '').trim().toUpperCase();
          const shortForm = String(data.shortForm || data.shortName || '').trim().toUpperCase();
          const subjectCode = data.subjectCode || (shortForm ? `${courseCode}-${shortForm}` : courseCode);
          const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const deptRef = data.deptId
            ? await M.Department.findById(data.deptId).lean()
            : (data.deptCode || data.deptName
              ? await M.Department.findOne({
                $or: [
                  ...(data.deptCode ? [{ code: { $regex: `^${escapeRe(data.deptCode)}$`, $options: 'i' } }] : []),
                  ...(data.deptName ? [{ name: { $regex: `^${escapeRe(data.deptName)}$`, $options: 'i' } }] : [])
                ]
              }).lean()
              : null);
          if (!deptRef) {
            throw new Error(`Department "${data.deptName || data.deptCode || '(missing)'}" does not exist`);
          }
          const dupSubj = await M.Subject.findOne({
            $or: [
              { subjectCode: { $regex: `^${escapeRe(subjectCode)}$`, $options: 'i' } },
              { code: { $regex: `^${escapeRe(courseCode)}$`, $options: 'i' } },
              { courseCode: { $regex: `^${escapeRe(courseCode)}$`, $options: 'i' } }
            ]
          }).lean();
          if (dupSubj) {
            throw new Error(`Subject code "${courseCode}" already exists (${dupSubj.name})`);
          }
          await M.Subject.create({
            name: data.name,
            code: data.code,
            courseCode,
            shortForm,
            shortName: data.shortName || shortForm,
            subjectCode,
            credits: data.credits,
            type: data.type,
            regulation: data.regulation || '',
            blockLength: data.blockLength || (data.type === 'Lab' ? 3 : 1),
            slotsMin: data.slotsMin !== undefined ? data.slotsMin : (data.type === 'Lab' ? 3 : 1),
            slotsTarget: data.slotsTarget !== undefined ? data.slotsTarget : 3,
            slotsMax: data.slotsMax !== undefined ? data.slotsMax : (data.type === 'Lab' ? 3 : 6),
            component: data.component || (data.type === 'Lab' ? 'lab' : 'theory'),
            deptId: deptRef._id,
            deptName: deptRef.name,
            deptCode: deptRef.code
          });
          entry.committed = true;
          entry.committedAt = new Date();
          newlyAddedCount++;
          dirtyCommittedRows = true;
        }
      } catch (rowErr) {
        entry.commitError = rowErr.message;
        commitErrors.push({ rowNumber: entry.rowNumber, error: rowErr.message });
      }

      // Live progress updates
      if ((i + 1) % 25 === 0 || i === rowsToCommit.length - 1) {
        const pct = rowsToCommit.length ? Math.round(((i + 1) / rowsToCommit.length) * 100) : 100;
        await tracker.tick('rows', pct, `${i + 1} / ${rowsToCommit.length} records committed`, {
          committed: previouslyCommittedCount + newlyAddedCount
        });
        await M.BulkImportBatch.updateOne(
          { _id: batchId },
          { $set: { eligibleRows: batch.eligibleRows } }
        ).catch(() => {});
        dirtyCommittedRows = false;
        await flushCountDelta();
      }
      }
    } finally {
      if (dirtyCommittedRows) {
        await M.BulkImportBatch.updateOne(
          { _id: batchId },
          { $set: { eligibleRows: batch.eligibleRows } }
        ).catch(() => {});
      }
      await flushCountDelta();
    }

    const addedCount = previouslyCommittedCount + newlyAddedCount;
    await tracker.done('rows', `Committed ${addedCount} records successfully`);

    // Build ZIP Archive (Passwords redacted per A2)
    await tracker.start('zip', 'Compiling archive and scrubbing credentials');
    const zip = await startArchive(batch);

    zip.file('uploaded_user_details.json', JSON.stringify({
      batchTrackId: batch.batchTrackId,
      importType: batch.type,
      totalUploaded: batch.totalRows,
      eligibleCount: batch.eligibleCount,
      verifiedCount: batch.verifiedCount,
      records: recordsWithoutPasswords(batch)
    }, null, 2));

    zip.file('device_details.json', JSON.stringify({
      uploader: batch.uploadedBy,
      device: batch.deviceDetails,
      approverDevice: {
        approverName: user.name || 'Sudo Admin',
        approverIp: reqMeta.ip || '127.0.0.1',
        approverUserAgent: reqMeta.userAgent || ''
      }
    }, null, 2));

    zip.file('verification_logs.json', JSON.stringify({
      verificationAudit: batch.verificationAudit,
      individualRows: (batch.eligibleRows || []).map(r => ({
        rowNumber: r.rowNumber,
        isVerified: r.isVerified,
        verifiedAt: r.verifiedAt,
        verifiedBy: r.verifiedBy,
        emailSent: r.emailSent,
        emailSentAt: r.emailSentAt,
        emailRecipient: r.emailRecipient
      }))
    }, null, 2));

    const zipBuffer = await packArchive(zip);

    await tracker.done('zip', `${(zipBuffer.length / 1024).toFixed(1)} KB backup package ready`);

    // Backup to Google Drive (Resilient fallback: Drive failure does not block DB commit - A4)
    await tracker.start('backup', 'Uploading backup archive to Google Drive');
    let backupMeta = {
      driveFileId: '',
      driveWebViewLink: '',
      localPath: '',
      zipSize: zipBuffer.length,
      md5: '',
      archivedAt: null,
      status: 'pending'
    };

    try {
      const backupResult = await uploadBulkBackupZip({
        buffer: zipBuffer,
        zipFileName: `BULK_ARCHIVE_${batch.batchTrackId}.zip`,
        batchTrackId: batch.batchTrackId,
        type: batch.type,
        uploaderTrackId: batch.uploadedBy?.trackId || 'ADMIN',
        uploadedBy: batch.uploadedBy?.trackId || 'ADMIN'
      });

      if (backupResult && backupResult.driveDisabled) {
        backupMeta = {
          driveFileId: '',
          driveWebViewLink: '',
          localPath: '',
          zipSize: zipBuffer.length,
          md5: backupResult.md5Checksum || '',
          archivedAt: new Date(),
          status: 'skipped',
          error: backupResult.error || 'Google Drive Sync is turned off in Settings › Google Drive Sync.'
        };
        await tracker.warn('backup', backupMeta.error);
      } else {
        const ok = Boolean(backupResult && backupResult.webViewLink);
        backupMeta = {
          driveFileId: ok ? backupResult.driveFileId : '',
          driveWebViewLink: backupResult.webViewLink || backupResult.driveWebViewLink || '',
          localPath: backupResult.localPath || '',
          zipSize: backupResult.size || backupResult.zipSize || zipBuffer.length,
          md5: backupResult.md5Checksum || backupResult.md5 || '',
          archivedAt: new Date(),
          status: ok ? 'done' : 'failed',
          error: ok ? '' : 'Google Drive upload failed'
        };

        if (ok) {
          await tracker.done('backup', 'Backup securely archived to Google Drive');
        } else {
          await tracker.warn('backup', 'Google Drive backup upload failed — Retry Backup available');
        }
      }
    } catch (bErr) {
      console.warn('[BulkCommit Backup Notice]: Google Drive backup warning:', bErr.message);
      backupMeta.status = 'failed';
      backupMeta.error = bErr.message;
      await tracker.warn('backup', `Google Drive backup failed (${bErr.message}) — Retry Backup available`);
    }

    // Purge plaintext passwords from MongoDB storage (A2, F-06)
    await M.BulkImportBatch.updateOne(
      { _id: batch._id },
      {
        $unset: {
          'eligibleRows.$[].data.password': '',
          'skippedRows.$[].data.password': '',
          'eligibleRows.$[].fromReview': '',
          'skippedRows.$[].fixedData': ''
        }
      }
    );
    for (const r of (batch.eligibleRows || [])) {
      if (r.data) delete r.data.password;
      if (r.fromReview) delete r.fromReview;
    }
    for (const r of (batch.skippedRows || [])) {
      if (r.data) delete r.data.password;
      if (r.fixedData) delete r.fixedData;
    }

    batch.backup = backupMeta;
    const prevFa = batch.finalApproval && typeof batch.finalApproval.toObject === 'function'
      ? batch.finalApproval.toObject()
      : (batch.finalApproval || {});
    batch.finalApproval = {
      ...prevFa,
      approved: true,
      approvedBy: user.name || prevFa.approvedBy || 'Sudo Admin',
      approvedAt: prevFa.approvedAt || new Date(),
      notes: reqMeta.notes || prevFa.notes || 'Final approval and commit executed'
    };

    await batch.save();

    // CAS Transition to committed
    await transition(batch, 'committed', {
      user,
      from: ['committing', 'pending_final_approval', 'verified_all']
    });
    batch.status = 'committed';

    // Post completion card to transcript
    const fa = batch.finalApproval || {};
    const returnedRows = (batch.eligibleRows || []).filter(r => r.returned)
      .map(r => ({ rowNumber: r.rowNumber, name: (r.data && (r.data.fullName || r.data.name)) || '' }));
    await postMessage(batch._id, {
      kind: 'card',
      card: 'complete',
      author: 'system',
      payload: {
        addedCount,
        backupStatus: backupMeta.status,
        driveUrl: backupMeta.driveWebViewLink,
        returnedRows,
        rejectedEdits: (fa.rejectedEdits || []).length,
        reason: fa.reason || '',
        editsApplied: (batch.eligibleRows || []).filter(r => !r.returned).reduce((n, r) => n + ((r.edits || []).length), 0)
      }
    });

    // "When I finalize this import": send the waiting login emails now
    if (batch.mail && batch.mail.onFinalize) {
      setImmediate(async () => {
        try {
          const { sendWaiting } = require('./mail');
          const { postEvent } = require('./messages');
          const r = await sendWaiting(batch._id, { portalUrl: reqMeta.portalUrl || '' });
          await postEvent(batch._id, null, `${r.sent} login email${r.sent === 1 ? '' : 's'} sent after finalizing${r.failed ? ` · ${r.failed} could not be sent` : ''}`, { ev: 'mail', tone: r.failed ? 'amber' : '' });
        } catch (e) {
          console.warn('[BulkCommit] onFinalize mail failed:', e.message);
        }
      });
    }

    // Audit log
    logAction(
      user.trackId || user._id,
      user.name,
      user.role,
      `Bulk ${batch.type.toUpperCase()} Import Completed`,
      `${addedCount} records committed to live database. Google Drive backup ${backupMeta.status}.`,
      'data',
      'info',
      reqMeta.ip || '127.0.0.1',
      reqMeta.sessionId || '',
      {
        module: 'admin',
        subType: 'bulk-import',
        batchTrackId: batch.batchTrackId,
        driveBackupId: backupMeta.driveFileId
      }
    );

    return {
      ok: true,
      addedCount,
      commitErrors,
      backup: backupMeta
    };
  } catch (err) {
    console.error('[BulkCommit Error]:', err);
    const activePhase = tracker.getState().phase || 'rows';
    await tracker.fail(activePhase, err);
    const errMsg = String(err?.message || err || 'Commit failed').slice(0, 2000);

    await M.BulkImportBatch.updateOne(
      { _id: batchId },
      {
        $set: {
          status: 'failed',
          'progress.error': errMsg
        }
      }
    ).catch(() => {});

    await postMessage(batchId, {
      kind: 'card',
      card: 'error',
      author: 'system',
      payload: {
        error: errMsg,
        stage: 'commit'
      }
    }).catch(() => {});

    throw err;
  }
}

/**
 * Retries Google Drive backup ZIP upload only
 */
async function retryBackupOnly(batchId, user) {
  const batch = await M.BulkImportBatch.findById(batchId);
  if (!batch) throw new Error('Batch not found');
  if (batch.status !== 'committed') {
    throw new Error('Only committed batches can retry backup archive');
  }

  const zip = await startArchive(batch);

  zip.file('uploaded_user_details.json', JSON.stringify({
    batchTrackId: batch.batchTrackId,
    importType: batch.type,
    records: recordsWithoutPasswords(batch)
  }, null, 2));

  const zipBuffer = await packArchive(zip);

  const backupResult = await uploadBulkBackupZip({
    buffer: zipBuffer,
    zipFileName: `BULK_ARCHIVE_${batch.batchTrackId}.zip`,
    batchTrackId: batch.batchTrackId,
    type: batch.type,
    uploaderTrackId: batch.uploadedBy?.trackId || 'ADMIN',
    uploadedBy: batch.uploadedBy?.trackId || 'ADMIN'
  });

  if (backupResult && backupResult.driveDisabled) {
    batch.backup = {
      driveFileId: '',
      driveWebViewLink: '',
      localPath: '',
      zipSize: zipBuffer.length,
      md5: backupResult.md5Checksum || '',
      archivedAt: new Date(),
      status: 'skipped',
      error: backupResult.error || 'Google Drive Sync is turned off in Settings › Google Drive Sync.'
    };
    await batch.save();
    return Object.assign({}, batch.backup, { driveDisabled: true, code: 'DRIVE_SYNC_DISABLED' });
  }

  const ok = Boolean(backupResult && backupResult.webViewLink);
  batch.backup = {
    driveFileId: ok ? backupResult.driveFileId : '',
    driveWebViewLink: backupResult.webViewLink || backupResult.driveWebViewLink || '',
    localPath: backupResult.localPath || '',
    zipSize: backupResult.size || backupResult.zipSize || zipBuffer.length,
    md5: backupResult.md5Checksum || backupResult.md5 || '',
    archivedAt: new Date(),
    status: ok ? 'done' : 'failed',
    error: ok ? '' : 'Google Drive upload failed'
  };

  await batch.save();
  return batch.backup;
}

module.exports = {
  runCommitJob,
  retryBackupOnly
};
