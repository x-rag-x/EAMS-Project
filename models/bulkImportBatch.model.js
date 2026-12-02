const mongoose = require('mongoose');

const BulkImportBatchSchema = new mongoose.Schema({
  batchTrackId: { type: String, required: true, unique: true, trim: true, maxlength: 64 },
  title:        { type: String, default: '', trim: true, maxlength: 120 },
  type: {
    type: String,
    required: true,
    enum: ['dept', 'teacher', 'class', 'subject', 'student'], maxlength: 64, trim: true
  },
  parentBatchId: { type: mongoose.Schema.Types.ObjectId, ref: 'BulkImportBatch', default: null },
  archivedBy:    [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],

  lastMessageAt:      { type: Date, default: Date.now },
  lastMessagePreview: { type: String, default: '', maxlength: 500, trim: true },
  messageSeq:         { type: Number, default: 0 },
  seenBy: { type: [{
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    seq:    { type: Number, default: 0 }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'seenBy exceeds max length 200' } },

  originalFileName: { type: String, default: '', maxlength: 64, trim: true },
  fileBufferBase64: { type: String, default: '', maxlength: 524288 },
  fileRef: {
    gridFsId: { type: mongoose.Schema.Types.ObjectId, default: null },
    size:     { type: Number, default: 0 },
    sha256:   { type: String, default: '', maxlength: 64, trim: true }
  },
  mimeType: { type: String, default: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', maxlength: 128, trim: true },

  uploadedBy: {
    userId:   { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    trackId:  { type: String, default: '', maxlength: 64, trim: true },
    name:     { type: String, default: '', maxlength: 120, trim: true },
    role:     { type: String, default: '', maxlength: 64, trim: true },
    deptId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Department', default: null },
    deptName: { type: String, default: '', maxlength: 64, trim: true },
    scope:    { type: mongoose.Schema.Types.Mixed, default: null }
  },

  // 'approval': goes through Sudo Admin approval and final approval (class advisors, page-grant holders).
  // 'direct': a Sudo Admin's own import, which skips both approval steps (today's flow).
  flow: { type: String, enum: ['approval', 'direct'], default: 'approval', maxlength: 16, trim: true },

  // People the owner shared this import with (Teacher ids, same as uploadedBy.userId).
  // perm 'verify' may approve their assigned rows and chat; 'chat' may read and chat.
  shares: { type: [{
    userId:  { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', required: true },
    name:    { type: String, default: '', maxlength: 120, trim: true },
    role:    { type: String, default: '', maxlength: 64, trim: true },
    perm:    { type: String, enum: ['verify', 'chat'], default: 'chat', maxlength: 64, trim: true },
    addedBy: { type: String, default: '', maxlength: 120, trim: true },
    addedAt: { type: Date, default: Date.now }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'shares exceeds max length 200' } },
  // Row ranges per verifier (inclusive sheet row numbers). Rows not covered belong to the owner.
  assignments: { type: [{
    userId:  { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', required: true },
    fromRow: { type: Number, required: true },
    toRow:   { type: Number, required: true }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'assignments exceeds max length 200' } },
  deviceDetails: {
    ip:         { type: String, default: '', maxlength: 64, trim: true },
    userAgent:  { type: String, default: '', maxlength: 2048, trim: true },
    sessionId:  { type: String, default: '', maxlength: 64, trim: true },
    uploadedAt: { type: Date, default: Date.now }
  },

  status: {
    type: String,
    enum: [
      'draft',                   // Created empty chat with selected type
      'uploading',               // File receiving
      'processing',              // Parse & validation job running
      'staged',                  // Uploaded and parsed; waiting to resolve skipped logs
      'skipped_resolved',        // All skipped items acknowledged with Done
      'pending_sudo_initial',    // Forwarded to sudo admin for initial approval
      'sudo_initial_approved',   // Sudo admin approved initial request; verification open
      'verifying',               // In progress: individual student/teacher verifications
      'verified_all',            // 100% of eligible rows verified
      'pending_final_approval',  // Submitted for final admin/sudo approval
      'committing',              // Background commit job running
      'committed',               // Committed to live DB and backed up
      'rejected',                // Rejected by admin
      'failed',                  // Stage/rescan/commit job failed, retryable
      'cancelled'                // Cancelled by uploader
    ],
    default: 'draft', maxlength: 64, trim: true
  },

  progress: {
    jobKind:  { type: String, default: '', maxlength: 64, trim: true }, // 'stage' | 'rescan' | 'commit' | 'backup'
    phase:    { type: String, default: '', maxlength: 64, trim: true },
    percent:  { type: Number, default: 0 },
    phases: { type: [{
      key:        { type: String, maxlength: 64, trim: true },
      label:      { type: String, maxlength: 120, trim: true },
      status:     { type: String, default: 'pending', maxlength: 64, trim: true }, // 'pending' | 'running' | 'done' | 'warn' | 'error'
      percent:    { type: Number, default: 0 },
      detail:     { type: String, default: '', maxlength: 2048, trim: true },
      startedAt:  { type: Date, default: null },
      finishedAt: { type: Date, default: null }
    }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'phases exceeds max length 200' } },
    counters: {
      total:     { type: Number, default: 0 },
      processed: { type: Number, default: 0 },
      eligible:  { type: Number, default: 0 },
      skipped:   { type: Number, default: 0 },
      committed: { type: Number, default: 0 }
    },
    heartbeatAt: { type: Date, default: null },
    error:       { type: String, default: '', maxlength: 2048, trim: true }
  },

  rejection: {
    by:     { type: String, default: '', maxlength: 64, trim: true },
    at:     { type: Date, default: null },
    reason: { type: String, default: '', maxlength: 500, trim: true },
    stage:  { type: String, default: '', maxlength: 64, trim: true }
  },

  totalRows:     { type: Number, default: 0 },
  eligibleCount: { type: Number, default: 0 },
  skippedCount:  { type: Number, default: 0 },
  verifiedCount: { type: Number, default: 0 },

  // Staged data rows waiting for verification
  eligibleRows: { type: [{
    rowNumber:      { type: Number, required: true },
    data:           { type: mongoose.Schema.Types.Mixed, default: {} },
    isVerified:     { type: Boolean, default: false },
    verifiedAt:     { type: Date, default: null },
    verifiedBy:     { type: String, default: '', maxlength: 120, trim: true },
    emailSent:      { type: Boolean, default: false },
    emailSentAt:    { type: Date, default: null },
    emailRecipient: { type: String, default: '', maxlength: 254, trim: true, lowercase: true, match: /^(?:$|[^\s@]+@[^\s@]+\.[^\s@]+)$/ },
    devBypass:      { type: Boolean, default: false },
    notes:          { type: String, default: '', maxlength: 2000, trim: true },
    committed:      { type: Boolean, default: false },
    committedAt:    { type: Date, default: null },
    commitError:    { type: String, default: '', maxlength: 500, trim: true },
    // Who approved the row (Teacher id). verifiedBy keeps the display name (old batches store only the name).
    verifiedById:   { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', default: null },
    // Every field change, from review fixes ('review') and the row editor ('verify').
    edits: { type: [{
      field:  { type: String, required: true, maxlength: 64, trim: true },
      from:   { type: String, default: '', maxlength: 500 },
      to:     { type: String, default: '', maxlength: 500 },
      byId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', default: null },
      byName: { type: String, default: '', maxlength: 120, trim: true },
      stage:  { type: String, enum: ['review', 'verify'], default: 'verify', maxlength: 16, trim: true },
      at:     { type: Date, default: Date.now }
    }], validate: { validator: v => !Array.isArray(v) || v.length <= 100, message: 'edits exceeds max length 100' } },
    // Login email: 'none' (not approved yet), 'sent', 'queued' (mail is off), 'failed' (simulated or error; retry from the queue)
    mailStatus:     { type: String, enum: ['none', 'sent', 'queued', 'failed'], default: 'none', maxlength: 16, trim: true },
    mailQueuedAt:   { type: Date, default: null },
    // AES-256-GCM (BULK_SECRET_KEY) temporary password while the login email waits. Never returned; wiped after sending.
    pendingSecret:  { type: String, default: '', maxlength: 512 },
    // Original skipped row when this row became ready by accepting a review fix (kept for Undo).
    fromReview:     { type: mongoose.Schema.Types.Mixed, default: null },
    // Rejected at final approval: not created, returned to the advisor with the reason.
    returned:       { type: Boolean, default: false },
    returnReason:   { type: String, default: '', maxlength: 500, trim: true }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'eligibleRows exceeds max length 2000' } },

  // Skipped / error rows that require Done acknowledgement
  skippedRows: { type: [{
    rowNumber: { type: Number, required: true },
    name:      { type: String, default: '', maxlength: 120, trim: true },
    issues:    [{ type: String, maxlength: 500, trim: true }],
    data:      { type: mongoose.Schema.Types.Mixed, default: {} },
    isDone:    { type: Boolean, default: false },
    isResolved: { type: Boolean, default: false },
    doneAt:    { type: Date, default: null },
    // 'duplicate' | 'outside_scope' | 'fixable' | 'invalid'
    kind:      { type: String, default: 'invalid', maxlength: 32, trim: true },
    // Suggested fix for a 'fixable' row; fixedData is the ready row once the fix is applied.
    fix: {
      field: { type: String, default: '', maxlength: 64, trim: true },
      from:  { type: String, default: '', maxlength: 500 },
      to:    { type: String, default: '', maxlength: 500 }
    },
    fixedData: { type: mongoose.Schema.Types.Mixed, default: null }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'skippedRows exceeds max length 2000' } },

  // Initial Sudo Admin review
  sudoInitialApproval: {
    approved:   { type: Boolean, default: false },
    approvedBy: { type: String, default: '', maxlength: 120, trim: true },
    approvedAt: { type: Date, default: null },
    notes:      { type: String, default: '', maxlength: 2000, trim: true }
  },

  // Final Admin / Sudo review before commit
  finalApproval: {
    approved:      { type: Boolean, default: false },
    approvedBy:    { type: String, default: '', maxlength: 120, trim: true },
    approvedAt:    { type: Date, default: null },
    notes:         { type: String, default: '', maxlength: 2000, trim: true },
    rejectedRows:  [{ type: Number }],
    rejectedEdits: [{ type: String, maxlength: 64, trim: true }],
    reason:        { type: String, default: '', maxlength: 500, trim: true }
  },

  // Sudo Admin sent the import back (approval -> Fixing problems, or final -> Verifying)
  sentBack: {
    by:     { type: String, default: '', maxlength: 120, trim: true },
    byId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', default: null },
    at:     { type: Date, default: null },
    reason: { type: String, default: '', maxlength: 500, trim: true },
    stage:  { type: String, default: '', maxlength: 64, trim: true }
  },

  // File safety checks (services/bulk/fileSafety.js)
  security: {
    checks: { type: [{
      key:    { type: String, maxlength: 32, trim: true },
      label:  { type: String, maxlength: 120, trim: true },
      status: { type: String, enum: ['ok', 'fixed', 'fail'], default: 'ok', maxlength: 16, trim: true },
      detail: { type: String, default: '', maxlength: 500, trim: true }
    }], validate: { validator: v => !Array.isArray(v) || v.length <= 20, message: 'security.checks exceeds max length 20' } },
    scannedAt: { type: Date, default: null }
  },

  // What's in the file (services/bulk/analysis.js), shown on the approval report
  analysis: { type: mongoose.Schema.Types.Mixed, default: null },

  // Login emails while mail is off
  mail: {
    queuedNotifiedAt: { type: Date, default: null },
    sendAt:           { type: Date, default: null },
    onFinalize:       { type: Boolean, default: false },
    scheduledBy:      { type: String, default: '', maxlength: 120, trim: true },
    scheduledAt:      { type: Date, default: null },
    keptBy:           { type: String, default: '', maxlength: 120, trim: true },
    keptAt:           { type: Date, default: null },
    sentCount:        { type: Number, default: 0 }
  },

  // Verification logs (for 24h limit & audit tracking)
  verificationAudit: { type: [{
    rowNumber:  Number,
    entityName: { type: String, maxlength: 120, trim: true },
    identifier: { type: String, maxlength: 120, trim: true },
    email:      { type: String, maxlength: 254, trim: true, lowercase: true, match: /^(?:$|[^\s@]+@[^\s@]+\.[^\s@]+)$/ },
    verifiedBy: { type: String, maxlength: 120, trim: true },
    verifiedAt: { type: Date, default: Date.now },
    ip:         { type: String, maxlength: 64, trim: true },
    userAgent:  { type: String, maxlength: 2048, trim: true }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'verificationAudit exceeds max length 2000' } },

  // Google Drive initial folder & sheet upload details
  drive: {
    folderId:   { type: String, default: '', maxlength: 64, trim: true },
    folderName: { type: String, default: '', maxlength: 120, trim: true },
    folderUrl:  { type: String, default: '', maxlength: 2048, trim: true },
    fileId:     { type: String, default: '', maxlength: 64, trim: true },
    fileUrl:    { type: String, default: '', maxlength: 2048, trim: true },
    status:     { type: String, default: 'pending', maxlength: 64, trim: true },
    uploadedAt: { type: Date, default: null },
    error:      { type: String, default: '', maxlength: 500, trim: true }
  },

  // Google Drive & Local ZIP Backup details
  backup: {
    driveFileId:      { type: String, default: '', maxlength: 64, trim: true },
    driveWebViewLink: { type: String, default: '', maxlength: 2048, trim: true },
    localPath:        { type: String, default: '', maxlength: 2048, trim: true },
    zipSize:          { type: Number, default: 0 },
    md5:              { type: String, default: '', maxlength: 64, trim: true },
    archivedAt:       { type: Date, default: null },
    status:           { type: String, default: 'pending', enum: ['pending', 'done', 'failed'], maxlength: 64, trim: true }
  },

  // State roadmap log
  roadmap: { type: [{
    stage:     { type: String, required: true, maxlength: 64, trim: true },
    status:    { type: String, required: true, maxlength: 64, trim: true },
    timestamp: { type: Date, default: Date.now },
    user:      { type: String, default: '', maxlength: 120, trim: true },
    details:   { type: mongoose.Schema.Types.Mixed, default: {} }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'roadmap exceeds max length 200' } }
}, { timestamps: true });

BulkImportBatchSchema.index({ status: 1 });
BulkImportBatchSchema.index({ 'uploadedBy.userId': 1 });
BulkImportBatchSchema.index({ createdAt: -1 });
BulkImportBatchSchema.index({ 'uploadedBy.userId': 1, lastMessageAt: -1 });
BulkImportBatchSchema.index({ status: 1, lastMessageAt: -1 });
BulkImportBatchSchema.index({ 'verificationAudit.verifiedAt': -1 });
BulkImportBatchSchema.index({ 'shares.userId': 1, lastMessageAt: -1 });
BulkImportBatchSchema.index({ 'eligibleRows.mailStatus': 1 });
BulkImportBatchSchema.index({ 'mail.sendAt': 1 });

const BulkChatMessageSchema = new mongoose.Schema({
  batchId: { type: mongoose.Schema.Types.ObjectId, ref: 'BulkImportBatch', required: true, index: true },
  seq:     { type: Number, required: true },
  author:  { type: String, enum: ['system', 'user'], default: 'system', maxlength: 120, trim: true },
  kind:    { type: String, enum: ['card', 'event', 'text'], default: 'card', maxlength: 64, trim: true },
  card:    { type: String, default: '', maxlength: 64, trim: true },
  payload: { type: mongoose.Schema.Types.Mixed, default: {} },
  actor: {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    name:   { type: String, default: '', maxlength: 120, trim: true },
    role:   { type: String, default: '', maxlength: 64, trim: true }
  },
  createdAt: { type: Date, default: Date.now }
}, { timestamps: true });

BulkChatMessageSchema.index({ batchId: 1, seq: 1 }, { unique: true });

module.exports = {
  BulkImportBatch: mongoose.model('BulkImportBatch', BulkImportBatchSchema),
  BulkChatMessage: mongoose.model('BulkChatMessage', BulkChatMessageSchema)
};
