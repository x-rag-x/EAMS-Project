const crypto = require('crypto');
const mongoose = require('mongoose');

/**
 * models/deviceShareCase.model.js
 * Anti-proxy and Friend-marking Detection Case Schema
 * Opened automatically when one phone/browser is shared across multiple students
 * (detected at device registration or live attendance).
 */

const DeviceShareCaseSchema = new mongoose.Schema({
  caseId: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    maxlength: 64
  },
  students: { type: [{
    studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true },
    studentTrackId: { type: String, required: true, maxlength: 64, trim: true },
    studentName: { type: String, default: '', maxlength: 120, trim: true },
    regNo: { type: String, default: '', maxlength: 64, trim: true },
    deptId: { type: mongoose.Schema.Types.ObjectId, ref: 'Department' },
    classId: { type: mongoose.Schema.Types.ObjectId, ref: 'Class' },
    className: { type: String, default: '', maxlength: 120, trim: true }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'students exceeds max length 2000' } },
  deptId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Department',
    required: true,
    index: true
  },
  detectedAt: {
    type: Date,
    default: Date.now
  },
  detectionSource: {
    type: String,
    enum: ['REGISTRATION', 'ATTENDANCE'],
    required: true, maxlength: 64, trim: true
  },
  signals: {
    installId: { type: String, default: '', maxlength: 64, trim: true },
    keyThumbprint: { type: String, default: '', maxlength: 64, trim: true },
    fingerprint: { type: String, default: '', maxlength: 64, trim: true },
    ip: { type: String, default: '', maxlength: 64, trim: true },
    sessionTrackId: { type: String, default: '', maxlength: 64, trim: true },
    details: { type: String, default: '', maxlength: 500, trim: true }
  },
  status: {
    type: String,
    enum: ['OPEN', 'CONFIRMED', 'DISMISSED'],
    default: 'OPEN',
    index: true, maxlength: 64, trim: true
  },
  decision: {
    decidedBy: {
      trackId: { type: String, default: '', maxlength: 64, trim: true },
      name: { type: String, default: '', maxlength: 120, trim: true },
      role: { type: String, default: '', maxlength: 64, trim: true }
    },
    note: { type: String, default: '', maxlength: 2000, trim: true },
    decidedAt: { type: Date, default: null }
  },
  actionsApplied: {
    marksTurnedAbsent: { type: Number, default: 0 },
    lockedDays: { type: Number, default: 0 },
    penaltyPct: { type: Number, default: 0 },
    appliedAt: { type: Date, default: null }
  }
}, { timestamps: true });

DeviceShareCaseSchema.pre('validate', async function () {
  if (this.caseId) return;
  try {
    const { nextTrackId } = require('../utils/requestIds');
    this.caseId = await nextTrackId('DSC');
  } catch (_) {
    const yy = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Kolkata', year: '2-digit' }).format(new Date());
    this.caseId = `DSC-${yy}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  }
});

DeviceShareCaseSchema.index({ deptId: 1, status: 1 });
DeviceShareCaseSchema.index({ 'students.studentId': 1, status: 1 });
DeviceShareCaseSchema.index({ createdAt: -1 });

module.exports = {
  DeviceShareCase: mongoose.model('DeviceShareCase', DeviceShareCaseSchema)
};
