const mongoose = require('mongoose');

/**
 * DeviceReplacementRequest Schema
 * Tracks student requests for device replacement (lost, repaired, reset, new phone)
 * and advisor outside-window requests routed to Department Super Admin.
 */
const DeviceReplacementRequestSchema = new mongoose.Schema({
  requestId: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    uppercase: true, maxlength: 64
  },
  studentId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Student',
    required: true,
    index: true
  },
  studentTrackId: {
    type: String,
    required: true,
    trim: true,
    index: true, maxlength: 64
  },
  deptId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Department',
    required: true,
    index: true
  },
  classId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Class',
    required: true,
    index: true
  },
  type: {
    type: String,
    enum: ['replacement', 'outside_window'],
    default: 'replacement',
    index: true, maxlength: 64, trim: true
  },
  reason: {
    type: String,
    enum: ['lost', 'repaired', 'reset', 'new_phone', 'outside_window', 'other'],
    default: 'new_phone', maxlength: 500, trim: true
  },
  note: {
    type: String,
    trim: true,
    default: '', maxlength: 2000
  },
  status: {
    type: String,
    enum: ['PENDING_ADVISOR', 'FORWARDED_TO_ADMIN', 'APPROVED', 'REJECTED'],
    default: 'PENDING_ADVISOR',
    index: true, maxlength: 64, trim: true
  },
  reviewedByAdvisor: {
    trackId: { type: String, default: '', maxlength: 64, trim: true },
    name: { type: String, default: '', maxlength: 120, trim: true },
    at: { type: Date, default: null },
    note: { type: String, default: '', maxlength: 2000, trim: true }
  },
  reviewedByAdmin: {
    trackId: { type: String, default: '', maxlength: 64, trim: true },
    name: { type: String, default: '', maxlength: 120, trim: true },
    at: { type: Date, default: null },
    note: { type: String, default: '', maxlength: 2000, trim: true }
  },
  ticketId: {
    type: String,
    default: '',
    trim: true, maxlength: 64
  }
}, {
  timestamps: true
});

DeviceReplacementRequestSchema.index({ deptId: 1, status: 1 });
DeviceReplacementRequestSchema.index({ classId: 1, status: 1 });
DeviceReplacementRequestSchema.index({ studentId: 1, status: 1 });

const DeviceReplacementRequest = mongoose.models.DeviceReplacementRequest ||
  mongoose.model('DeviceReplacementRequest', DeviceReplacementRequestSchema);

module.exports = {
  DeviceReplacementRequest,
  DeviceReplacementRequestSchema
};
