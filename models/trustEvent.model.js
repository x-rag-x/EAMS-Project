const crypto = require('crypto');
const mongoose = require('mongoose');

/**
 * models/trustEvent.model.js
 * Immutable append-only ledger for Student Trust Score changes
 * Every score mutation writes a TrustEvent with a unique refKey for idempotency.
 * Schema pre-hooks strictly reject updates or deletions.
 */

const TrustEventSchema = new mongoose.Schema({
  eventId: {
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
  type: {
    type: String,
    required: true,
    enum: [
      'INITIAL',
      'UNINFORMED_ABSENCE',
      'FREQUENT_ABSENCE',
      'TEACHER_DENIED',
      'DEVICE_SHARED',
      'ADMIN_ADJUST',
      'ADMIN_RESET',
      'LEAVE_APPROVED_REVERSAL',
      'DISPUTE_ACCEPTED_CORRECTION',
      'LOCK',
      'UNLOCK'
    ], maxlength: 64, trim: true
  },
  delta: {
    type: Number,
    required: true,
    default: 0
  },
  before: {
    type: Number,
    required: true,
    min: 0,
    max: 100
  },
  after: {
    type: Number,
    required: true,
    min: 0,
    max: 100
  },
  refKey: {
    type: String,
    required: true,
    trim: true, maxlength: 64
  },
  refs: {
    sessionTrackId:   { type: String, default: null, trim: true, maxlength: 64 },
    date:             { type: String, default: null, trim: true, maxlength: 64 },
    disputeId:        { type: String, default: null, trim: true, maxlength: 64 },
    caseId:           { type: String, default: null, trim: true, maxlength: 64 },
    reversesEventId:  { type: String, default: null, trim: true, maxlength: 64 }
  },
  reason: {
    type: String,
    default: '',
    trim: true, maxlength: 500
  },
  actor: {
    type: mongoose.Schema.Types.Mixed,
    default: 'system' // can be 'system' or { trackId, name, role }
  },
  at: {
    type: Date,
    default: Date.now,
    immutable: true
  }
}, {
  timestamps: { createdAt: 'at', updatedAt: false }
});

TrustEventSchema.pre('validate', async function () {
  if (this.eventId) return;
  try {
    const { nextTrackId } = require('../utils/requestIds');
    this.eventId = await nextTrackId('TEV');
  } catch (_) {
    const yy = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Kolkata', year: '2-digit' }).format(new Date());
    this.eventId = `TEV-${yy}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  }
});

// Idempotency compound unique index: one event per refKey per student
TrustEventSchema.index({ studentId: 1, refKey: 1 }, { unique: true });
TrustEventSchema.index({ studentTrackId: 1, at: -1 });
TrustEventSchema.index({ type: 1, at: -1 });

// Immutability hooks: prevent any modifications or deletions on ledger records
const blockMutation = function (next) {
  const err = new Error('TrustEvent records are immutable ledger entries and cannot be updated or deleted.');
  err.code = 'IMMUTABLE_RECORD';
  return next(err);
};

TrustEventSchema.pre('updateOne', blockMutation);
TrustEventSchema.pre('updateMany', blockMutation);
TrustEventSchema.pre('findOneAndUpdate', blockMutation);
TrustEventSchema.pre('deleteOne', blockMutation);
TrustEventSchema.pre('deleteMany', blockMutation);
TrustEventSchema.pre('findOneAndDelete', blockMutation);
TrustEventSchema.pre('findOneAndRemove', blockMutation);

module.exports = {
  TrustEvent: mongoose.model('TrustEvent', TrustEventSchema)
};
