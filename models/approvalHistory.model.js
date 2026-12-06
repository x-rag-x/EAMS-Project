const mongoose = require('mongoose');

const ApprovalHistorySchema = new mongoose.Schema({
  requestId: {
    type: String,
    required: true,
    index: true, maxlength: 64, trim: true
  },
  requestType: {
    type: String,
    enum: ['student_leave', 'od', 'faculty_leave', 'hostel_leave', 'substitution'],
    required: true, maxlength: 64, trim: true
  },
  actorId: {
    type: String,
    required: true, maxlength: 64, trim: true
  },
  actorName: {
    type: String,
    default: '', maxlength: 120, trim: true
  },
  actorRole: {
    type: String,
    required: true, maxlength: 64, trim: true // 'student' | 'advisor' | 'mentor' | 'hod' | 'principal' | 'warden' | 'system'
  },
  acting: {
    type: Boolean,
    default: false
  },
  action: {
    type: String,
    required: true, maxlength: 64, trim: true // 'submit' | 'permit' | 'approve' | 'reject' | 'return' | 'cancel' | 'verify' | 'override' | 'escalate' | 'remind'
  },
  comment: {
    type: String,
    default: '', maxlength: 2000, trim: true
  },
  previousState: {
    type: String,
    default: null, maxlength: 64, trim: true
  },
  newState: {
    type: String,
    default: null, maxlength: 64, trim: true
  },
  requestVersion: {
    type: Number,
    default: 1
  },
  at: {
    type: Date,
    default: Date.now
  },
  ip: {
    type: String,
    default: '', maxlength: 64, trim: true
  }
}, { timestamps: true });

ApprovalHistorySchema.index({ requestId: 1, at: 1 });
ApprovalHistorySchema.index({ actorId: 1, at: -1 });

module.exports = {
  ApprovalHistory: mongoose.model('ApprovalHistory', ApprovalHistorySchema)
};
