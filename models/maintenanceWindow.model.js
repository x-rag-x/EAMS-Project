/**
 * models/maintenanceWindow.model.js
 *
 * MaintenanceWindow represents a booked downtime/maintenance window for applying a committed
 * timetable push (Phase 11: Rules PUB-23, PUB-24, PUB-25).
 *
 * Requirements:
 * - Start between 18:00 the day before effective date and 07:15 on the effective date.
 * - Maximum duration: 60 minutes.
 * - Windows never overlap anywhere across the institution (enforced via transaction and overlap query).
 * - Institution timezone: defaults to 'Asia/Kolkata' (PUB-25), read once from settings, never taken from browser.
 * - Coordinator who booked the window gets automatic maintenance access rights (PUB-23).
 * - Sudo admin is notified and can adjust/reschedule the window.
 */

const mongoose = require('mongoose');
const { Schema } = mongoose;

const MaintenanceWindowSchema = new Schema({
  trackId: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    index: true, maxlength: 64
  },
  commitTrackId: {
    type: String,
    required: true,
    trim: true,
    index: true, maxlength: 64
  },
  commitId: {
    type: Schema.Types.ObjectId,
    ref: 'TimetableCommit',
    required: true,
    index: true
  },
  workspaceId: {
    type: Schema.Types.ObjectId,
    ref: 'TimetableWorkspace',
    default: null
  },
  classIds: [{
    type: Schema.Types.ObjectId,
    ref: 'Class'
  }],
  classNames: [{
    type: String,
    trim: true, maxlength: 120
  }],
  departmentId: {
    type: Schema.Types.ObjectId,
    ref: 'Department',
    default: null
  },
  effectiveDate: {
    type: Date,
    required: true
  },
  effectiveDateKey: {
    type: String,
    required: true,
    trim: true, maxlength: 64
  },
  startTime: {
    type: Date,
    required: true,
    index: true
  },
  endTime: {
    type: Date,
    required: true,
    index: true
  },
  runFinishedAt: {
    type: Date,
    default: null
  },
  hasOpenErrors: {
    type: Boolean,
    default: false
  },
  openErrors: {
    type: String,
    default: '',
    maxlength: 2000,
    trim: true
  },
  failedCommitTrackId: {
    type: String,
    default: '',
    maxlength: 64,
    trim: true
  },
  forceEditAllowedUntil: {
    type: Date,
    default: null
  },
  durationMinutes: {
    type: Number,
    required: true,
    min: 1,
    max: 60,
    default: 30
  },
  timeZone: {
    type: String,
    default: 'Asia/Kolkata',
    trim: true, maxlength: 64
  },
  status: {
    type: String,
    enum: ['scheduled', 'active', 'completed', 'cancelled', 'ended_early', 'failed'],
    default: 'scheduled',
    index: true, maxlength: 64, trim: true
  },
  coordinatorId: {
    type: Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  coordinatorName: {
    type: String,
    default: '', maxlength: 120, trim: true
  },
  allowedUsers: [{
    type: Schema.Types.ObjectId,
    ref: 'User'
  }],
  changedByAdmin: {
    adminId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    adminName: { type: String, default: '', maxlength: 120, trim: true },
    changedAt: { type: Date, default: null },
    previousStartTime: { type: Date, default: null },
    previousEndTime: { type: Date, default: null },
    reason: { type: String, default: '', maxlength: 500, trim: true }
  },
  endedEarly: {
    endedAt: { type: Date, default: null },
    endedBy: {
      id: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      name: { type: String, default: '', maxlength: 120, trim: true },
      role: { type: String, default: '', maxlength: 64, trim: true }
    },
    reason: { type: String, default: '', maxlength: 500, trim: true }
  },
  history: { type: [{
    action: {
      type: String,
      enum: ['booked', 'rescheduled', 'started', 'completed', 'ended_early', 'cancelled'],
      required: true, maxlength: 64, trim: true
    },
    performedBy: {
      id: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      name: { type: String, default: '', maxlength: 120, trim: true },
      role: { type: String, default: '', maxlength: 64, trim: true }
    },
    performedAt: { type: Date, default: Date.now },
    previousStartTime: { type: Date, default: null },
    previousEndTime: { type: Date, default: null },
    reason: { type: String, default: '', maxlength: 500, trim: true }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'history exceeds max length 2000' } }
}, {
  timestamps: true
});

MaintenanceWindowSchema.index({ startTime: 1, endTime: 1, status: 1 });
MaintenanceWindowSchema.index({ commitTrackId: 1, status: 1 });

const MaintenanceWindow = mongoose.models.MaintenanceWindow || mongoose.model('MaintenanceWindow', MaintenanceWindowSchema);

module.exports = { MaintenanceWindow };
