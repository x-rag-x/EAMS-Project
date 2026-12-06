const mongoose = require('mongoose');

const AlertSchema = new mongoose.Schema({
  alertKey: {
    type: String,
    required: true,
    unique: true, maxlength: 64, trim: true
  },
  ruleId: {
    type: String,
    enum: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'A10', 'A11', 'A12'],
    required: true, maxlength: 2000, trim: true
  },
  title: {
    type: String,
    required: true, maxlength: 120, trim: true
  },
  message: {
    type: String,
    required: true, maxlength: 500, trim: true
  },
  severity: {
    type: String,
    enum: ['critical', 'warning', 'info'],
    default: 'warning', maxlength: 64, trim: true
  },
  deptCode: {
    type: String,
    default: null,
    index: true, maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/
  },
  classId: {
    type: String,
    default: null, maxlength: 64, trim: true
  },
  sessionId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'ClassSession',
    default: null
  },
  audience: [{
    type: String,
    enum: ['teacher', 'hod', 'principal', 'advisor', 'warden', 'ttc'], maxlength: 500, trim: true
  }],
  status: {
    type: String,
    enum: ['active', 'acknowledged', 'snoozed', 'resolved'],
    default: 'active',
    index: true, maxlength: 64, trim: true
  },
  acknowledgedBy: {
    trackId: { type: String, maxlength: 64, trim: true },
    name:    { type: String, maxlength: 120, trim: true },
    at:      Date
  },
  snoozedUntil: {
    type: Date,
    default: null
  },
  resolvedAt: {
    type: Date,
    default: null
  },
  autoResolved: {
    type: Boolean,
    default: false
  },
  context: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
  }
}, { timestamps: true });

AlertSchema.index({ status: 1, severity: 1, createdAt: -1 });
AlertSchema.index({ deptCode: 1, status: 1 });

module.exports = {
  Alert: mongoose.model('Alert', AlertSchema)
};
