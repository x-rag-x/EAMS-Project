const mongoose = require('mongoose');

const LiveSessionsAttSchema = new mongoose.Schema({
  sessionTrackId: { type: String, required: true, index: true, maxlength: 64, trim: true },
  liveSessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'LiveSession' },
  studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true },
  studentTrackId: { type: String, required: true, index: true, maxlength: 64, trim: true },
  classId: { type: mongoose.Schema.Types.ObjectId, ref: 'Class', default: null },
  className: { type: String, default: '', maxlength: 120, trim: true },
  studentName: { type: String, default: '', maxlength: 120, trim: true },
  regNo: { type: String, default: '', maxlength: 64, trim: true },

  // QR tracking details
  qrTrackId: { type: String, required: true, maxlength: 64, trim: true },
  qrWindowIndex: { type: Number },
  qrWindowType: { type: String, enum: ['current', 'grace', 'expired', 'invalid'], default: 'current', maxlength: 64, trim: true },
  qrDetails: {
    scannedQrId: { type: String, maxlength: 64, trim: true },
    currentQrId: { type: String, maxlength: 64, trim: true },
    previousQrId: { type: String, maxlength: 64, trim: true },
    windowAgeSec: { type: Number },
    inGracePeriod: { type: Boolean, default: false },
  },

  markedAt: { type: Date, default: Date.now },
  loginTime: { type: Date },

  // Location signals
  latitude: { type: Number },
  longitude: { type: Number },
  locationAccuracy: { type: Number },
  ipAddress: { type: String, default: '', maxlength: 500, trim: true },

  // Device & session binding
  deviceId: { type: String, default: '', maxlength: 64, trim: true },
  deviceSessionId: { type: String, default: '', maxlength: 64, trim: true },
  userAgent: { type: String, default: '', maxlength: 2048, trim: true },

  // Verification status
  status: {
    type: String,
    enum: ['pending', 'completed'],
    default: 'pending',
    index: true, maxlength: 64, trim: true,
  },
  verificationCompletedAt: { type: Date },
  verificationDetails: {
    authOk: { type: Boolean, default: false },
    sessionOk: { type: Boolean, default: false },
    qrOk: { type: Boolean, default: false },
    expiryOk: { type: Boolean, default: false },
    deviceOk: { type: Boolean, default: false },
    deviceRegisteredOk: { type: Boolean, default: false },
    trustOk: { type: Boolean, default: false },
    riskOk: { type: Boolean, default: false },
    duplicateOk: { type: Boolean, default: false },
    locationOk: { type: Boolean, default: false },
    failReason: { type: String, default: '', maxlength: 500, trim: true }
  },

  // Signed on the phone without network and handed over later (services/lateMark.js)
  late: { receivedAt: { type: Date }, sentByName: { type: String, maxlength: 120, trim: true }, sentByTrackId: { type: String, maxlength: 64, trim: true } },

  // Security & Trust Score snapshot - frozen at mark time
  security: {
    deviceTrackId: { type: String, default: '', maxlength: 64, trim: true },
    deviceProofOk: { type: Boolean, default: false },
    trustScoreAtMark: { type: Number, default: 100 },
    deviceScoreAtMark: { type: Number, default: 0 },
    combinedScoreAtMark: { type: Number, default: 50 },
    riskLevelAtMark: { type: String, enum: ['low', 'medium', 'high', 'very_high'], default: 'low', maxlength: 64, trim: true },
    riskReasons: { type: [{ type: String, maxlength: 500, trim: true }], default: [] },
    teacherVerification: {
      required: { type: Boolean, default: false },
      result: { type: String, default: null, maxlength: 64, trim: true }, // 'present' | 'not_in_class' | null
      by: { type: String, default: null, maxlength: 64, trim: true },
      at: { type: Date, default: null }
    }
  }
}, { timestamps: true });

// Prevent duplicate participation record per student per live session
LiveSessionsAttSchema.index({ sessionTrackId: 1, studentId: 1 }, { unique: true });
LiveSessionsAttSchema.index({ sessionTrackId: 1, studentTrackId: 1 });
LiveSessionsAttSchema.index({ sessionTrackId: 1, status: 1 });

module.exports = {
  LiveSessionsAtt: mongoose.model('LiveSessionsAtt', LiveSessionsAttSchema),
};
