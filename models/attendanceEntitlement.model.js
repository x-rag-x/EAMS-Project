const mongoose = require('mongoose');

const AttendanceEntitlementSchema = new mongoose.Schema({
  studentTrackId: {
    type: String,
    required: true,
    index: true, maxlength: 64, trim: true
  },
  classId: {
    type: String,
    required: true,
    index: true, maxlength: 64, trim: true
  },
  date: {
    type: String,
    required: true, // YYYY-MM-DD (IST)
    index: true, maxlength: 64, trim: true
  },
  periodNumbers: {
    type: [Number],
    default: [] // Empty means all periods for the date
  },
  countsAs: {
    type: String,
    enum: ['present', 'absent'],
    required: true, maxlength: 64, trim: true
  },
  reason: {
    type: String,
    enum: ['od', 'leave'],
    required: true, maxlength: 500, trim: true
  },
  locked: {
    type: Boolean,
    default: true
  },
  pending: {
    type: Boolean,
    default: false
  },
  sourceType: {
    type: String,
    enum: ['OD_REQUEST', 'LEAVE_REQUEST', 'HOSTEL_LEAVE', 'EVENT'],
    required: true, maxlength: 64, trim: true
  },
  sourceId: {
    type: String,
    required: true, maxlength: 64, trim: true
  },
  sourcePart: {
    type: String,
    default: '', maxlength: 64, trim: true
  },
  label: {
    type: String,
    default: '', maxlength: 120, trim: true
  },
  status: {
    type: String,
    enum: ['active', 'cancelled', 'rejected'],
    default: 'active', maxlength: 64, trim: true
  }
}, { timestamps: true });

AttendanceEntitlementSchema.index({ classId: 1, date: 1, status: 1 });
AttendanceEntitlementSchema.index({ studentTrackId: 1, date: 1, status: 1 });
AttendanceEntitlementSchema.index({ sourceId: 1 });
AttendanceEntitlementSchema.index({ studentTrackId: 1, sourceId: 1, date: 1 });

module.exports = {
  AttendanceEntitlement: mongoose.model('AttendanceEntitlement', AttendanceEntitlementSchema)
};
