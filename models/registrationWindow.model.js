const mongoose = require('mongoose');

/**
 * RegistrationWindow Schema
 * Controls time-boxed windows during which Class Advisors can generate device registration tickets.
 * Created per department or per class by Super Admin or Sudo Admin.
 */
const RegistrationWindowSchema = new mongoose.Schema({
  windowTrackId: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    uppercase: true, maxlength: 64
  },
  scope: {
    type: String,
    enum: ['department', 'class'],
    required: true,
    index: true, maxlength: 64, trim: true
  },
  deptId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Department',
    default: null,
    index: true
  },
  classId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Class',
    default: null,
    index: true
  },
  from: {
    type: Date,
    required: true
  },
  to: {
    type: Date,
    required: true
  },
  createdBy: {
    trackId: { type: String, default: '', maxlength: 64, trim: true },
    name: { type: String, default: '', maxlength: 120, trim: true }
  },
  note: {
    type: String,
    default: '',
    trim: true, maxlength: 2000
  },
  active: {
    type: Boolean,
    default: true,
    index: true
  }
}, { timestamps: true });

RegistrationWindowSchema.index({ deptId: 1, from: 1, to: 1 });
RegistrationWindowSchema.index({ classId: 1, from: 1, to: 1 });

module.exports = {
  RegistrationWindow: mongoose.model('RegistrationWindow', RegistrationWindowSchema),
};
