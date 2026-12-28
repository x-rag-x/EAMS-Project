const crypto = require('crypto');
const mongoose = require('mongoose');

/**
 * models/trustDispute.model.js
 * Trust and Attendance Dispute Schema
 * Records student disputes with auto-attached frozen evidence snapshot,
 * teacher statement, advisor review, and department admin decisions.
 */

const TrustDisputeSchema = new mongoose.Schema({
  disputeTrackId: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    maxlength: 64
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
  studentName: { type: String, default: '', maxlength: 120, trim: true },
  regNo: { type: String, default: '', maxlength: 64, trim: true },
  deptId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Department',
    required: true,
    index: true
  },
  deptCode: { type: String, default: '', maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
  classId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Class',
    index: true
  },
  className: { type: String, default: '', maxlength: 120, trim: true },

  // The disputed trust event
  eventId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'TrustEvent',
    default: null,
    index: true
  },
  eventTrackId: { type: String, default: '', maxlength: 64, trim: true },
  eventRefKey: { type: String, default: '', maxlength: 64, trim: true },
  eventType: { type: String, default: '', maxlength: 64, trim: true },
  pointsDeducted: { type: Number, default: 0 },
  eventDate: { type: Date, default: null },

  // Student statement
  reason: {
    type: String,
    required: true,
    trim: true, maxlength: 500
  },

  // Lifecycle status
  status: {
    type: String,
    enum: [
      'PENDING_TEACHER',     // Waiting for teacher statement (optional 48 h)
      'PENDING_ADVISOR',     // Forwarded to Class Advisor
      'PENDING_ADMIN',       // Supported by advisor, waiting for Dept Super Admin / Sudo
      'ACCEPTED',            // Admin accepted, auto-corrections applied
      'REJECTED_BY_ADVISOR', // Advisor rejected
      'REJECTED_BY_ADMIN',   // Super Admin / Sudo rejected
      'WITHDRAWN'            // Student withdrew
    ],
    default: 'PENDING_TEACHER',
    index: true, maxlength: 64, trim: true
  },

  // Frozen Evidence Snapshot
  evidenceSnapshot: {
    attendanceSession: {
      type: new mongoose.Schema({
        sessionTrackId: { type: String, default: '', maxlength: 64, trim: true },
        date:           { type: String, default: '', maxlength: 64, trim: true },
        periodNumber:   { type: Number, default: null },
        className:      { type: String, default: '', maxlength: 120, trim: true },
        subjectName:    { type: String, default: '', maxlength: 120, trim: true }
      }, { _id: false, strict: false }),
      default: null
    },
    teacherVerification: {
      type: new mongoose.Schema({
        result: { type: String, default: '', maxlength: 64, trim: true },
        by:     { type: String, default: '', maxlength: 120, trim: true },
        at:     { type: Date, default: null }
      }, { _id: false, strict: false }),
      default: null
    },
    deviceSnapshot: {
      type: new mongoose.Schema({
        deviceId:     { type: String, default: '', maxlength: 64, trim: true },
        deviceName:   { type: String, default: '', maxlength: 120, trim: true },
        ip:           { type: String, default: '', maxlength: 64, trim: true },
        locationRisk: { type: Number, default: null }
      }, { _id: false, strict: false }),
      default: null
    },
    trustBefore: { type: Number, default: 100 },
    trustAfter: { type: Number, default: 100 },
    riskReasons: { type: [{ type: String, maxlength: 500, trim: true }], default: [] },
    originalTrustEvent: {
      type: new mongoose.Schema({
        eventId: { type: String, default: '', maxlength: 64, trim: true },
        type:    { type: String, default: '', maxlength: 64, trim: true },
        delta:   { type: Number, default: 0 },
        before:  { type: Number, default: null },
        after:   { type: Number, default: null }
      }, { _id: false, strict: false }),
      default: null
    },
    frozenAt: { type: Date, default: Date.now }
  },

  // Teacher involved & optional 48h statement
  teacherInvolved: {
    teacherId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    teacherTrackId: { type: String, default: '', maxlength: 64, trim: true },
    teacherName: { type: String, default: '', maxlength: 120, trim: true },
    statement: { type: String, default: '', maxlength: 2000, trim: true },
    submittedAt: { type: Date, default: null },
    deadline: { type: Date, default: null }
  },

  // Class Advisor review
  advisorReview: {
    advisorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    advisorTrackId: { type: String, default: '', maxlength: 64, trim: true },
    advisorName: { type: String, default: '', maxlength: 120, trim: true },
    action: { type: String, enum: ['SUPPORT', 'REJECT', null], default: null, maxlength: 64, trim: true },
    note: { type: String, default: '', maxlength: 2000, trim: true },
    reviewedAt: { type: Date, default: null }
  },

  // Department Super Admin / Sudo decision
  adminDecision: {
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    decidedByName: { type: String, default: '', maxlength: 120, trim: true },
    decidedByRole: { type: String, default: '', maxlength: 64, trim: true },
    decision: { type: String, enum: ['ACCEPT', 'REJECT', null], default: null, maxlength: 64, trim: true },
    note: { type: String, default: '', maxlength: 2000, trim: true },
    newTrustScoreSet: { type: Number, default: null },
    decidedAt: { type: Date, default: null }
  },

  // Automatic correction transaction results
  resolution: {
    attendanceCorrected: { type: Boolean, default: false },
    trustPointsRestored: { type: Number, default: 0 },
    correctionEventId: { type: mongoose.Schema.Types.ObjectId, ref: 'TrustEvent', default: null },
    lockRemoved: { type: Boolean, default: false },
    adjustmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'AttendanceAdjustment', default: null },
    adjustmentPct: { type: Number, default: 0 },
    grievanceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Grievance', default: null },
    resolvedAt: { type: Date, default: null }
  }
}, { timestamps: true });

TrustDisputeSchema.pre('validate', async function () {
  if (this.disputeTrackId) return;
  try {
    const { nextTrackId } = require('../utils/requestIds');
    this.disputeTrackId = await nextTrackId('DSP');
  } catch (_) {
    const yy = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Kolkata', year: '2-digit' }).format(new Date());
    this.disputeTrackId = `DSP-${yy}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  }
});

TrustDisputeSchema.index({ studentId: 1, eventId: 1 });
TrustDisputeSchema.index({ deptId: 1, status: 1 });
TrustDisputeSchema.index({ classId: 1, status: 1 });
TrustDisputeSchema.index({ createdAt: -1 });

module.exports = {
  TrustDispute: mongoose.model('TrustDispute', TrustDisputeSchema)
};
