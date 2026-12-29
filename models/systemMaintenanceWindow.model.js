'use strict';

const mongoose = require('mongoose');
const { Schema } = mongoose;

/**
 * Scheduled system maintenance windows planned from Control Panel -> Maintenance Mode.
 * Unlike Timetable MaintenanceWindow (which deploys TimetableCommits), these windows
 * automatically enable and disable global settings.maintenance at their start/end times
 * and enforce pre-window heads-up / pause / sign-out steps.
 */
const SystemMaintenanceWindowSchema = new Schema({
  trackId: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    index: true,
    maxlength: 64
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
  durationMinutes: {
    type: Number,
    required: true,
    min: 1,
    max: 10080
  },
  durationPreset: {
    type: String,
    enum: ['1h', '2h', '4h', 'overnight', 'custom'],
    default: '2h',
    trim: true,
    maxlength: 24
  },
  headsUpMinutes: {
    type: Number,
    enum: [15, 30, 60],
    default: 30
  },
  freezeMinutes: {
    type: Number,
    default: 15,
    min: 5,
    max: 30
  },
  signOutMinutes: {
    type: Number,
    enum: [2, 5, 10],
    default: 5
  },
  specialUsers: {
    type: [{
      userId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      teacherId: { type: Schema.Types.ObjectId, ref: 'Teacher', default: null },
      trackId: { type: String, required: true, maxlength: 64, trim: true },
      name: { type: String, default: '', maxlength: 120, trim: true },
      designation: { type: String, default: '', maxlength: 120, trim: true },
      deptCode: { type: String, default: '', maxlength: 40, trim: true }
    }],
    default: []
  },
  originalEndTime: { type: Date, default: null },
  extendedTo: { type: Date, default: null },
  extendedByMinutes: { type: Number, default: 0 },
  extendedAt: { type: Date, default: null },
  affectedRoles: [{
    type: String,
    trim: true,
    maxlength: 32
  }],
  message: {
    type: String,
    default: 'System is under scheduled maintenance. Please try again later.',
    trim: true,
    maxlength: 500
  },
  // A semester switch: nobody but a sudo admin may be signed in, people with special access included
  sudoOnly: { type: Boolean, default: false },
  status: {
    type: String,
    enum: ['scheduled', 'active', 'completed', 'cancelled'],
    default: 'scheduled',
    index: true,
    trim: true,
    maxlength: 32
  },
  createdBy: {
    userId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    name: { type: String, default: '', maxlength: 120, trim: true },
    trackId: { type: String, default: '', maxlength: 64, trim: true },
    role: { type: String, default: '', maxlength: 64, trim: true }
  },
  preNoticeSentAt: { type: Date, default: null },
  freezeTriggeredAt: { type: Date, default: null },
  signOutTriggeredAt: { type: Date, default: null },
  freezeFlags: {
    autoClosedAttendanceCount: { type: Number, default: 0 },
    autoClosedJobCount: { type: Number, default: 0 },
    signOutCount: { type: Number, default: 0 },
    signedOutAt: { type: Date, default: null }
  },
  startedAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
  postBackOnlineUntil: { type: Date, default: null },
  completedReason: { type: String, default: '', maxlength: 120, trim: true },
  cancelledAt: { type: Date, default: null },
  cancelledBy: {
    userId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    name: { type: String, default: '', maxlength: 120, trim: true },
    trackId: { type: String, default: '', maxlength: 64, trim: true },
    role: { type: String, default: '', maxlength: 64, trim: true }
  }
}, {
  timestamps: true
});

SystemMaintenanceWindowSchema.index({ status: 1, startTime: 1, endTime: 1 });

const SystemMaintenanceWindow =
  mongoose.models.SystemMaintenanceWindow ||
  mongoose.model('SystemMaintenanceWindow', SystemMaintenanceWindowSchema);

module.exports = { SystemMaintenanceWindow };
