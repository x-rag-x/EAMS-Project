const mongoose = require('mongoose');

/**
 * One restore from backup (Bulk imports › Restore from backup, Sudo Admin only).
 * The safety snapshot taken first is stored encrypted in GridFS (bucket 'restoreSnapshots');
 * "Undo this restore" puts it back, once, within 24 hours.
 */
const RestoreRunSchema = new mongoose.Schema({
  runId:      { type: String, required: true, unique: true, trim: true, maxlength: 64 },
  snapshotId: { type: String, default: '', trim: true, maxlength: 64 },
  snapshotFileId: { type: mongoose.Schema.Types.ObjectId, default: null },
  backupId:   { type: String, default: '', trim: true, maxlength: 120 },
  backupMadeAt: { type: Date, default: null },
  by:         { type: String, default: '', trim: true, maxlength: 120 },
  byId:       { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', default: null },
  startedAt:  { type: Date, default: Date.now },
  finishedAt: { type: Date, default: null },
  status:     { type: String, enum: ['running', 'done', 'failed', 'undone'], default: 'running', maxlength: 16, trim: true },
  maintenance: { type: Boolean, default: false },
  collections: { type: [{
    key:      { type: String, maxlength: 64, trim: true },
    label:    { type: String, maxlength: 120, trim: true },
    strategy: { type: String, enum: ['overwrite', 'skip', 'clean'], maxlength: 16, trim: true },
    back:     { type: Number, default: 0 },
    changed:  { type: Number, default: 0 },
    removed:  { type: Number, default: 0 },
    skipped:  { type: Number, default: 0 },
    error:    { type: String, default: '', maxlength: 500, trim: true }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 300, message: 'collections exceeds max length 300' } },
  totals: {
    back:    { type: Number, default: 0 },
    changed: { type: Number, default: 0 },
    removed: { type: Number, default: 0 },
    skipped: { type: Number, default: 0 }
  },
  error:      { type: String, default: '', maxlength: 1000, trim: true },
  undoUntil:  { type: Date, default: null },
  undoneAt:   { type: Date, default: null },
  undoneBy:   { type: String, default: '', trim: true, maxlength: 120 }
}, { timestamps: true });

RestoreRunSchema.index({ startedAt: -1 });

/**
 * One backup archive (written by createFullBackup). Lets the restore screen list Drive backups.
 * Never holds the backup key: that is emailed to the Sudo Admin and locked inside the archive (BACKUP_RECOVERY_KEY).
 * 'completed' means the file is in Drive and can be opened again; anything less is 'failed', with the reason in `error`.
 */
const BackupRecordSchema = new mongoose.Schema({
  backupId:        { type: String, required: true, unique: true, trim: true, maxlength: 120 },
  createdAt:       { type: Date, default: Date.now },
  by:              { type: String, default: '', trim: true, maxlength: 120 },
  kind:            { type: String, enum: ['Manual', 'Nightly', 'Monthly', 'Snapshot', 'Scheduled', 'Safety'], default: 'Manual', maxlength: 16, trim: true },
  type:            { type: String, enum: ['scheduled', 'manual', 'safety'], default: 'manual', maxlength: 16, trim: true },
  status:          { type: String, enum: ['completed', 'failed'], default: 'completed', maxlength: 16, trim: true },
  note:            { type: String, default: '', trim: true, maxlength: 300 },
  sizeMB:          { type: Number, default: 0 },
  totalDocs:       { type: Number, default: 0 },
  collectionsCount: { type: Number, default: 0 },
  schemaVersion:   { type: Number, default: 0 },
  durationMs:      { type: Number, default: 0 },
  verifiedAt:      { type: Date, default: null },
  // The password can be recovered: locked in the archive, or emailed
  recoverable:     { type: Boolean, default: false },
  restoreTestedAt: { type: Date, default: null },
  restoreTestStatus: { type: String, enum: ['passed', 'failed', ''], default: '', maxlength: 16, trim: true },
  restoreTestDetail: { type: String, default: '', trim: true, maxlength: 300 },
  error:           { type: String, default: '', trim: true, maxlength: 500 },
  driveFileId:     { type: String, default: '', trim: true, maxlength: 200 },
  driveUrl:        { type: String, default: '', trim: true, maxlength: 2048 }
});

BackupRecordSchema.index({ createdAt: -1 });

module.exports = {
  RestoreRun: mongoose.model('RestoreRun', RestoreRunSchema),
  BackupRecord: mongoose.model('BackupRecord', BackupRecordSchema)
};
