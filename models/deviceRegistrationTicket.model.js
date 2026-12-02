const mongoose = require('mongoose');

/**
 * DeviceRegistrationTicket Schema
 * Manages the 2-step verification protocol between Class Advisor and Student phone:
 * Advisor issues 12-char credential (10 min expiry, 5 attempts).
 * Student phone claims ticket, submits public key, displays 6-digit code (5 min expiry, 3 attempts).
 * Advisor enters 6-digit code to verify and activate trust.
 * Retained for 90 days (TTL purge).
 */
const DeviceRegistrationTicketSchema = new mongoose.Schema({
  ticketId: {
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
    default: null
  },
  classId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Class',
    default: null
  },
  issuedBy: {
    trackId: { type: String, required: true, maxlength: 64, trim: true },
    name: { type: String, required: true, maxlength: 120, trim: true },
    role: { type: String, default: 'advisor', maxlength: 64, trim: true }
  },
  kind: {
    type: String,
    enum: ['new', 'replacement'],
    default: 'new', maxlength: 64, trim: true
  },
  credentialHash: {
    type: String,
    required: true,
    trim: true,
    index: true, maxlength: 256
  },
  expiresAt: {
    type: Date,
    required: true
  },
  attempts: {
    type: Number,
    default: 0
  },
  maxAttempts: {
    type: Number,
    default: 5
  },
  stage: {
    type: String,
    enum: ['ISSUED', 'CLAIMED', 'CODE_SHOWN', 'VERIFIED', 'EXPIRED', 'LOCKED', 'CANCELLED'],
    default: 'ISSUED',
    index: true, maxlength: 64, trim: true
  },
  claimedFrom: {
    ip: { type: String, default: '', maxlength: 64, trim: true },
    installId: { type: String, default: '', maxlength: 64, trim: true },
    fingerprintHash: { type: String, default: '', maxlength: 256 }
  },
  deviceTrackId: {
    type: String,
    default: '',
    trim: true, maxlength: 64
  },
  verifyCodeHash: {
    type: String,
    default: '',
    trim: true, maxlength: 256
  },
  verifyExpiresAt: {
    type: Date,
    default: null
  },
  verifyAttempts: {
    type: Number,
    default: 0
  },
  verifyMaxAttempts: {
    type: Number,
    default: 3
  },
  usedAt: {
    type: Date,
    default: null
  },
  purgeAt: {
    type: Date,
    default: () => new Date(Date.now() + 90 * 24 * 60 * 60 * 1000)
  }
}, { timestamps: true });

DeviceRegistrationTicketSchema.index({ studentId: 1, stage: 1 });
DeviceRegistrationTicketSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });

module.exports = {
  DeviceRegistrationTicket: mongoose.model('DeviceRegistrationTicket', DeviceRegistrationTicketSchema),
};
