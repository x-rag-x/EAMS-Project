'use strict';

/**
 * Archive collections (muster-features Archive §4). Nothing here holds a name or a register number of
 * an archived student: the index keeps keyed tokens only.
 */
const mongoose = require('mongoose');

const { ObjectId, Mixed } = mongoose.Schema.Types;
const text = (max, extra) => Object.assign({ type: String, default: '', maxlength: max, trim: true }, extra);
const date = () => ({ type: Date, default: null });

const StepSchema = new mongoose.Schema({
  key: text(32), state: text(16, { enum: ['todo', 'running', 'done', 'failed'], default: 'todo' }),
  startedAt: date(), endedAt: date(), counts: { type: Mixed, default: null }, errorCode: text(64)
}, { _id: false });

const ArchiveJobSchema = new mongoose.Schema({
  batch: text(32, { required: true }),
  classIds: [{ type: ObjectId, ref: 'Class' }],
  outcomes: {
    type: [new mongoose.Schema({
      studentId: { type: ObjectId, ref: 'Student', required: true },
      outcome: { type: String, enum: ['graduated', 'arrear'], required: true },
      setBy: text(120), setAt: date()
    }, { _id: false })],
    validate: { validator: v => !Array.isArray(v) || v.length <= 20000, message: 'outcomes exceeds max length 20000' }
  },
  readyByHand: { reason: text(300), by: text(120), at: date() },
  status: text(16, { enum: ['draft', 'reviewing', 'ready', 'running', 'failed', 'done', 'undone'], default: 'draft' }),
  dryRun: { counts: { type: Mixed, default: null }, warnings: [{ type: String, maxlength: 64 }], at: date() },
  steps: [StepSchema],
  state: { type: Mixed, default: null },   // checkpoint of a run: file ids and counts, never personal data
  snapshotRef: { fileId: text(128), parts: { type: Mixed, default: null } },
  archiveId: text(32),
  createdBy: text(120), attestedBy: text(120), attestedAt: date()
}, { timestamps: true });
ArchiveJobSchema.index({ batch: 1, status: 1 });

const ArchiveSchema = new mongoose.Schema({
  archiveId: text(32, { required: true, unique: true }),
  kind: text(16, { enum: ['batch', 'grievance'], default: 'batch' }),
  batch: text(32),
  deptCodes: [{ type: String, maxlength: 32 }],
  classesCount: { type: Number, default: 0 },
  graduatesCount: { type: Number, default: 0 },
  arrearsKept: { type: Number, default: 0 },
  records: { type: Number, default: 0 },
  parts: [new mongoose.Schema({
    partNo: { type: Number, required: true }, driveFileId: text(128), fileName: text(128),
    bytes: { type: Number, default: 0 }, sha256: text(64), md5: text(64), keyId: text(32),
    wrappedKey: text(256), headerHmac: text(64),
    chunks: [new mongoose.Schema({ name: text(64), offset: Number, length: Number, records: Number }, { _id: false })],
    uploadedAt: date(), verifiedAt: date()
  }, { _id: false })],
  status: text(24, { enum: ['pending', 'active', 'undone', 'integrity_failed'], default: 'pending' }),
  undoUntil: date(),
  integrity: { lastAt: date(), deepAt: date(), ok: { type: Boolean, default: true }, issues: [{ type: String, maxlength: 200 }] },
  createdBy: text(120)
}, { timestamps: true });
ArchiveSchema.index({ kind: 1, status: 1, createdAt: -1 });

const ArchiveIndexSchema = new mongoose.Schema({
  archiveId: text(32, { required: true }), partNo: { type: Number, default: 1 },
  kind: text(16, { enum: ['student', 'class', 'grievance'], default: 'student' }),
  ref: text(64), chunk: text(64),
  tokens: [{ type: String, maxlength: 64 }]
});
ArchiveIndexSchema.index({ tokens: 1 });
ArchiveIndexSchema.index({ archiveId: 1, kind: 1 });

// Append-only: who opened what, and when.
const ArchiveAccessSchema = new mongoose.Schema({
  at: { type: Date, default: Date.now }, userId: text(64), userName: text(120), sessionId: text(64), ip: text(64),
  action: text(24, { enum: ['unlock', 'lock', 'search', 'list', 'open_student', 'open_class', 'export_pdf', 'restore', 'undo', 'run'] }),
  archiveId: text(32), ref: text(64), resultCount: { type: Number, default: 0 }
});
ArchiveAccessSchema.index({ archiveId: 1, at: -1 });

const VaultSessionSchema = new mongoose.Schema({
  userId: text(64, { required: true }), sessionId: text(64, { required: true }),
  expiresAt: { type: Date, required: true, expires: 0 }
}, { timestamps: true });

const StepUpCodeSchema = new mongoose.Schema({
  userId: text(64, { required: true }), sessionId: text(64, { required: true }), purpose: text(16, { required: true }),
  codeHash: text(64), attempts: { type: Number, default: 0 },
  expiresAt: { type: Date, required: true }, verifiedAt: date(), usedAt: date(),
  createdAt: { type: Date, default: Date.now, expires: 3600 }
});
StepUpCodeSchema.index({ userId: 1, purpose: 1, createdAt: -1 });

// One archive run at a time across the server (A-S9).
const ArchiveLockSchema = new mongoose.Schema({ _id: { type: String }, jobId: text(64), expiresAt: { type: Date, required: true } });

module.exports = {
  ArchiveJob: mongoose.model('ArchiveJob', ArchiveJobSchema),
  Archive: mongoose.model('Archive', ArchiveSchema),
  ArchiveIndex: mongoose.model('ArchiveIndex', ArchiveIndexSchema),
  ArchiveAccess: mongoose.model('ArchiveAccess', ArchiveAccessSchema),
  VaultSession: mongoose.model('VaultSession', VaultSessionSchema),
  StepUpCode: mongoose.model('StepUpCode', StepUpCodeSchema),
  ArchiveLock: mongoose.model('ArchiveLock', ArchiveLockSchema)
};
