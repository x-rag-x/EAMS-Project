const mongoose = require('mongoose');

const RetroStudentEntrySchema = new mongoose.Schema({
  studentId:      { type: mongoose.Schema.Types.ObjectId, ref: 'Student', default: null },
  studentTrackId: { type: String, required: true, maxlength: 64, trim: true },
  studentName:    { type: String, default: '', maxlength: 120, trim: true },
  registerNo:     { type: String, default: '', maxlength: 64, trim: true },
  classId:        { type: String, default: '', maxlength: 64, trim: true },
  className:      { type: String, default: '', maxlength: 120, trim: true },
  deptCode:       { type: String, default: '', maxlength: 64, trim: true }
}, { _id: false });

const RetroCreditDetailSchema = new mongoose.Schema({
  studentTrackId:       { type: String, required: true, maxlength: 64, trim: true },
  studentName:          { type: String, default: '', maxlength: 120, trim: true },
  periodsConverted:     { type: Number, default: 0 },
  entitlementsUpserted: { type: Number, default: 0 },
  newOverallPercentage: { type: Number, default: null }
}, { _id: false });

const OdRetroClaimSchema = new mongoose.Schema({
  claimId:           { type: String, unique: true, required: true, maxlength: 64, trim: true }, // TR-RETRO-xxxxxx
  claimType:         { type: String, enum: ['OD', 'MEDICAL'], default: 'OD', maxlength: 32, trim: true },
  title:             { type: String, required: true, maxlength: 160, trim: true },
  organizerOrDoctor: { type: String, default: '', maxlength: 160, trim: true },
  remarks:           { type: String, default: '', maxlength: 1000, trim: true },
  evidenceUrl:       { type: String, default: '', maxlength: 2048, trim: true },
  startDate:         { type: String, required: true, maxlength: 16, trim: true }, // YYYY-MM-DD
  endDate:           { type: String, required: true, maxlength: 16, trim: true }, // YYYY-MM-DD
  dates:             { type: [String], default: [] },
  periodNumbers:     { type: [Number], default: [] }, // Empty = all periods
  deptCode:          { type: String, default: '', maxlength: 64, trim: true },
  classId:           { type: String, default: '', maxlength: 64, trim: true },
  className:         { type: String, default: '', maxlength: 120, trim: true },
  students: {
    type: [RetroStudentEntrySchema],
    validate: {
      validator: v => Array.isArray(v) && v.length >= 1 && v.length <= 150,
      message: 'students must contain between 1 and 150 entries'
    }
  },
  submittedBy: {
    trackId: { type: String, required: true, maxlength: 64, trim: true },
    name:    { type: String, default: '', maxlength: 120, trim: true },
    role:    { type: String, default: 'student', maxlength: 64, trim: true }
  },
  status: {
    type: String,
    enum: ['pending', 'approved', 'rejected', 'cancelled'],
    default: 'pending',
    maxlength: 32,
    trim: true
  },
  reviewedBy: {
    trackId: { type: String, default: '', maxlength: 64, trim: true },
    name:    { type: String, default: '', maxlength: 120, trim: true },
    role:    { type: String, default: '', maxlength: 64, trim: true },
    at:      { type: Date, default: null },
    remarks: { type: String, default: '', maxlength: 1000, trim: true }
  },
  creditSummary: {
    studentsCredited:     { type: Number, default: 0 },
    periodsConverted:     { type: Number, default: 0 },
    affectedSubjects:     { type: [String], default: [] },
    entitlementsUpserted: { type: Number, default: 0 },
    details:              { type: [RetroCreditDetailSchema], default: [] },
    creditedAt:           { type: Date, default: null }
  }
}, { timestamps: true });

OdRetroClaimSchema.index({ deptCode: 1, status: 1, createdAt: -1 });
OdRetroClaimSchema.index({ 'students.studentTrackId': 1, createdAt: -1 });
OdRetroClaimSchema.index({ 'submittedBy.trackId': 1, createdAt: -1 });
OdRetroClaimSchema.index({ status: 1, createdAt: -1 });

const OdRetroClaim = mongoose.models.OdRetroClaim || mongoose.model('OdRetroClaim', OdRetroClaimSchema);

module.exports = { OdRetroClaim };
