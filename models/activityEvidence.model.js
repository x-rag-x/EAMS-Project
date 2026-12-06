const mongoose = require('mongoose');

const ActivityEvidenceSchema = new mongoose.Schema({
  driveFileId: {
    type: String,
    required: true,
    index: true, maxlength: 64, trim: true
  },
  originalName: {
    type: String,
    required: true, maxlength: 64, trim: true
  },
  mimeType: {
    type: String,
    required: true, maxlength: 64, trim: true
  },
  size: {
    type: Number,
    required: true
  },
  md5Checksum: {
    type: String,
    required: true, maxlength: 64, trim: true
  },
  webViewLink: {
    type: String,
    default: '', maxlength: 2048, trim: true
  },
  storageProvider: {
    type: String,
    enum: ['gdrive', 'local'],
    default: 'local', maxlength: 64, trim: true
  },
  source: {
    type: String,
    enum: ['upload', 'external_link'],
    default: 'upload', maxlength: 32, trim: true
  },
  localPath: {
    type: String,
    default: null, maxlength: 2048, trim: true
  },
  uploadedBy: {
    type: String,
    required: true,
    index: true, maxlength: 120, trim: true
  },
  uploadedAt: {
    type: Date,
    default: Date.now
  },
  requestId: {
    type: String,
    default: null, maxlength: 64, trim: true
  },
  requestType: {
    type: String,
    enum: ['student_leave', 'od', 'faculty_leave'],
    default: 'od', maxlength: 64, trim: true
  },
  verificationStatus: {
    type: String,
    enum: ['pending', 'verified', 'invalid', 'correction'],
    default: 'pending', maxlength: 64, trim: true
  },
  verifiedBy: {
    type: String,
    default: null, maxlength: 120, trim: true
  },
  verifiedAt: {
    type: Date,
    default: null
  },
  comment: {
    type: String,
    default: '', maxlength: 2000, trim: true
  }
}, { timestamps: true });

ActivityEvidenceSchema.index({ md5Checksum: 1 });
ActivityEvidenceSchema.index({ requestId: 1 });
ActivityEvidenceSchema.index({ uploadedBy: 1, uploadedAt: -1 });

module.exports = {
  ActivityEvidence: mongoose.model('ActivityEvidence', ActivityEvidenceSchema)
};
