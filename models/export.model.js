const mongoose = require('mongoose');

const ExportScheduleSchema = new mongoose.Schema({
  enabled:    { type: Boolean, default: false },
  cadence:    { type: String, enum: ['weekly', 'monthly', 'semester', ''], default: '' },
  dayOfWeek:  { type: Number, min: 0, max: 6, default: 1 },
  dayOfMonth: { type: Number, min: 1, max: 28, default: 1 },
  timeIST:    { type: String, default: '08:00', maxlength: 16, trim: true },
  recipients: { type: [{ type: String, maxlength: 160, trim: true }], default: [] },
  lastRunAt:  { type: Date, default: null },
  nextRunAt:  { type: Date, default: null }
}, { _id: false });

const ExportTemplateSchema = new mongoose.Schema({
  templateName: { type: String, required: true, trim: true, maxlength: 120 },
  userId:       { type: mongoose.Schema.Types.ObjectId, required: true, refPath: 'userModel' },
  userModel:    { type: String, required: true, enum: ['Teacher', 'Student'], maxlength: 64, trim: true },
  role:         { type: String, required: true, enum: ['teacher', 'student', 'admin'], maxlength: 64, trim: true },
  reportType:   { type: String, required: true, maxlength: 64, trim: true },
  config: {
    dateRange: {
      start:  { type: String, default: '', maxlength: 64, trim: true },
      end:    { type: String, default: '', maxlength: 64, trim: true },
      preset: { type: String, default: '', maxlength: 32, trim: true }
    },
    filters: {
      departmentId: { type: String, default: '', maxlength: 120, trim: true },
      deptId:       { type: String, default: '', maxlength: 120, trim: true },
      classId:      { type: String, default: '', maxlength: 120, trim: true },
      subjectId:    { type: String, default: '', maxlength: 120, trim: true },
      studentId:    { type: String, default: '', maxlength: 120, trim: true },
      teacherId:    { type: String, default: '', maxlength: 120, trim: true },
      year:         { type: String, default: '', maxlength: 32, trim: true },
      section:      { type: String, default: '', maxlength: 180, trim: true },
      semester:     { type: String, default: '', maxlength: 32, trim: true },
      batch:        { type: String, default: '', maxlength: 64, trim: true },
      academicYear: { type: String, default: '', maxlength: 32, trim: true },
      date:         { type: String, default: '', maxlength: 32, trim: true },
      month:        { type: String, default: '', maxlength: 16, trim: true }
    },
    format:   { type: String, enum: ['pdf', 'xlsx', 'excel', 'zip'], default: 'pdf', maxlength: 64, trim: true },
    options:  { type: mongoose.Schema.Types.Mixed, default: {} },
    schedule: { type: ExportScheduleSchema, default: null }
  },
  lastUsed:   { type: Date, default: null },
  useCount:   { type: Number, default: 0 },
}, { timestamps: true });

ExportTemplateSchema.index({ userId: 1, templateName: 1 }, { unique: true });
ExportTemplateSchema.index({ userId: 1, lastUsed: -1 });
ExportTemplateSchema.index({ role: 1, reportType: 1 });

const ExportHistorySchema = new mongoose.Schema({
  exportTrackId: { type: String, required: true, unique: true, sparse: true, maxlength: 64, trim: true },
  userId:        { type: mongoose.Schema.Types.ObjectId, required: true, refPath: 'userModel' },
  userModel:     { type: String, required: true, enum: ['Teacher', 'User'], default: 'Teacher', maxlength: 64, trim: true },
  userName:      { type: String, required: true, maxlength: 120, trim: true },
  role:          { type: String, required: true, enum: ['teacher', 'admin'], maxlength: 64, trim: true },
  reportType:    { type: String, required: true, maxlength: 64, trim: true },
  sourcePortal:  { type: String, default: 'export', maxlength: 64, trim: true },
  sourcePage:    { type: String, default: '', maxlength: 120, trim: true },
  fileName:      { type: String, default: '', maxlength: 180, trim: true },
  mimeType:      { type: String, default: '', maxlength: 120, trim: true },
  config: {
    dateRange: {
      from:  { type: String, default: '', maxlength: 64, trim: true },
      to:    { type: String, default: '', maxlength: 64, trim: true },
      start: { type: String, default: '', maxlength: 64, trim: true },
      end:   { type: String, default: '', maxlength: 64, trim: true }
    },
    filters: {
      departmentId: { type: String, default: '', maxlength: 120, trim: true },
      deptId:       { type: String, default: '', maxlength: 120, trim: true },
      classId:      { type: String, default: '', maxlength: 120, trim: true },
      subjectId:    { type: String, default: '', maxlength: 120, trim: true },
      studentId:    { type: String, default: '', maxlength: 120, trim: true },
      teacherId:    { type: String, default: '', maxlength: 120, trim: true },
      year:         { type: String, default: '', maxlength: 32, trim: true },
      section:      { type: String, default: '', maxlength: 180, trim: true },
      semester:     { type: String, default: '', maxlength: 32, trim: true },
      batch:        { type: String, default: '', maxlength: 120, trim: true },
      academicYear: { type: String, default: '', maxlength: 32, trim: true },
      date:         { type: String, default: '', maxlength: 32, trim: true },
      month:        { type: String, default: '', maxlength: 16, trim: true }
    },
    options: { type: mongoose.Schema.Types.Mixed, default: {} }
  },
  payloadSnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
  accessGrant: {
    codeHash:     { type: String, default: '', maxlength: 128, trim: true },
    expiresAt:    { type: Date, default: null },
    usedAt:       { type: Date, default: null },
    emailedAt:    { type: Date, default: null },
    deniedReason: { type: String, default: '', maxlength: 300, trim: true }
  },
  format:        { type: String, enum: ['pdf', 'excel', 'xlsx', 'zip', 'json'], required: true, maxlength: 64, trim: true },
  status:        { type: String, enum: ['draft', 'pending', 'processing', 'completed', 'failed', 'denied'], default: 'pending', maxlength: 64, trim: true },
  fileSize:      { type: Number, default: 0 },
  recordCount:   { type: Number, default: 0 },
  generatedAt:   { type: Date, default: null },
  downloadedAt:  { type: Date, default: null },
  expiresAt:     { type: Date, required: true },
  error:         { type: String, default: '', maxlength: 500, trim: true },
  metadata: {
    ip:          { type: String, default: '', maxlength: 64, trim: true },
    userAgent:   { type: String, default: '', maxlength: 2048, trim: true },
    sessionId:   { type: String, default: '', maxlength: 64, trim: true },
  },
}, { timestamps: true });

ExportHistorySchema.index({ userId: 1, generatedAt: -1 });
ExportHistorySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
ExportHistorySchema.index({ status: 1, createdAt: -1 });
ExportHistorySchema.index({ role: 1, reportType: 1, createdAt: -1 });

module.exports = {
  ExportTemplate: mongoose.model('ExportTemplate', ExportTemplateSchema),
  ExportHistory:  mongoose.model('ExportHistory',  ExportHistorySchema),
};
