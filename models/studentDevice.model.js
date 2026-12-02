const mongoose = require('mongoose');

/**
 * StudentDevice Schema
 * Tracks hardware browser profiles bound to students for attendance and session trust.
 * Bound via non-extractable WebCrypto ECDSA P-256 key pair in IndexedDB.
 */
const StudentDeviceSchema = new mongoose.Schema({
  deviceTrackId: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    uppercase: true, maxlength: 64
  },
  studentId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Student',
    required: true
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
  status: {
    type: String,
    enum: ['PENDING', 'TRUSTED', 'REVOKED', 'REPLACED', 'FAILED'],
    default: 'PENDING',
    index: true, maxlength: 64, trim: true
  },
  publicKeyJwk: {
    type: mongoose.Schema.Types.Mixed,
    default: null
  },
  keyThumbprint: {
    type: String,
    default: '',
    trim: true, maxlength: 64
  },
  installId: {
    type: String,
    required: true,
    trim: true, maxlength: 64
  },
  fingerprintHash: {
    type: String,
    default: '',
    trim: true, maxlength: 256
  },
  info: {
    ua: { type: String, default: '', maxlength: 2048, trim: true },
    browser: { type: String, default: '', maxlength: 64, trim: true },
    os: { type: String, default: '', maxlength: 64, trim: true },
    osVersion: { type: String, default: '', maxlength: 64, trim: true },
    model: { type: String, default: '', maxlength: 64, trim: true },
    mobile: { type: Boolean, default: false },
    screen: { type: String, default: '', maxlength: 64, trim: true },
    tz: { type: String, default: '', maxlength: 64, trim: true },
    lang: { type: String, default: '', maxlength: 64, trim: true },
    pwa: { type: Boolean, default: false }
  },
  registeredBy: {
    trackId: { type: String, default: '', maxlength: 64, trim: true },
    name: { type: String, default: '', maxlength: 120, trim: true }
  },
  ticketId: {
    type: String,
    default: '',
    trim: true, maxlength: 64
  },
  verifiedAt: {
    type: Date,
    default: null
  },
  lastSeenAt: {
    type: Date,
    default: null
  },
  lastIp: {
    type: String,
    default: '', maxlength: 64, trim: true
  },
  revokedAt: {
    type: Date,
    default: null
  },
  revokedBy: {
    trackId: { type: String, default: '', maxlength: 64, trim: true },
    name: { type: String, default: '', maxlength: 120, trim: true }
  },
  revokeReason: {
    type: String,
    default: '', maxlength: 500, trim: true
  },
  replacedBy: {
    type: String,
    default: '',
    trim: true, maxlength: 120
  }
}, { timestamps: true });

// Partial unique indexes enforcing one active device per student and one student per browser install
StudentDeviceSchema.index(
  { studentId: 1 },
  { unique: true, partialFilterExpression: { status: 'TRUSTED' } }
);

StudentDeviceSchema.index(
  { installId: 1 },
  { unique: true, partialFilterExpression: { status: 'TRUSTED' } }
);

StudentDeviceSchema.index(
  { keyThumbprint: 1 },
  { unique: true, partialFilterExpression: { status: 'TRUSTED', keyThumbprint: { $gt: '' } } }
);
StudentDeviceSchema.index({ keyThumbprint: 1, status: 1 });
StudentDeviceSchema.index({ fingerprintHash: 1, status: 1 });
StudentDeviceSchema.index({ deptId: 1, status: 1 });
StudentDeviceSchema.index({ classId: 1, status: 1 });

module.exports = {
  StudentDevice: mongoose.model('StudentDevice', StudentDeviceSchema),
};
