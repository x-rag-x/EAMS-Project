const mongoose = require('mongoose');
const { normalizeYearRange } = require('../utils/yearFormat');
const { timingSetCodeForYear } = require('../utils/timingSet');

const ClassSchema = new mongoose.Schema({
  trackId: { type: String, trim: true, maxlength: 64 },
  name: { type: String, required: true, trim: true, maxlength: 120 },
  deptId: { type: mongoose.Schema.Types.ObjectId, ref: 'Department', required: true },
  deptName: { type: String, required: true, maxlength: 64, trim: true },
  deptCode: { type: String, required: true, maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
  year: { type: String, required: true, maxlength: 64, trim: true },
  batch: { type: String, required: true, trim: true, set: v => normalizeYearRange(v), maxlength: 64 },
  section: { type: String, default: '', trim: true, maxlength: 120 },
  sem: { type: String, required: true, maxlength: 64, trim: true },
  // A finished batch's class stays, flagged: hidden from dropdowns, still listed in Classes (Archive).
  status: { type: String, enum: ['active', 'archived'], default: 'active', maxlength: 16 },
  archiveId: { type: String, default: '', maxlength: 32, trim: true },
  archivedAt: { type: Date, default: null },
  archiveLock: { type: String, default: null, maxlength: 64 },
  timingSetCode: { type: String, enum: ['SET_1', 'SET_2', null], default: null, maxlength: 64, trim: true },
  roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'Room', default: null },
  hallNo: { type: String, default: '', trim: true, maxlength: 64 },
  advisorTeacherId: { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', default: null },
  advisorTeacherName: { type: String, default: '', maxlength: 120, trim: true },
  advisorTeacherTrackId: { type: String, default: '', maxlength: 64, trim: true },
  secondaryAdvisorTeacherId: { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', default: null },
  secondaryAdvisorTeacherName: { type: String, default: '', maxlength: 120, trim: true },
  secondaryAdvisorTeacherTrackId: { type: String, default: '', maxlength: 64, trim: true },
  classRepresentatives: { type: [{
    studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Student' },
    studentTrackId: { type: String, default: '', trim: true, maxlength: 64 },
    studentName: { type: String, default: '', trim: true, maxlength: 120 },
    registerNo: { type: String, default: '', trim: true, maxlength: 64 },
    rollNo: { type: String, default: '', trim: true, maxlength: 64 },
    isPrimary: { type: Boolean, default: false }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'classRepresentatives exceeds max length 2000' } },
  repTrackId: { type: String, default: '', trim: true, maxlength: 64 },
  repTrackIds: [{ type: String, default: '', trim: true, maxlength: 64 }],
  rep1TrackId: { type: String, default: '', trim: true, maxlength: 64 },
  rep2TrackId: { type: String, default: '', trim: true, maxlength: 64 },
  representative1Id: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', default: null },
  representative1Name: { type: String, default: '', maxlength: 120, trim: true },
  representative1TrackId: { type: String, default: '', maxlength: 64, trim: true },
  representative1RegisterNo: { type: String, default: '', maxlength: 64, trim: true },
  representative2Id: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', default: null },
  representative2Name: { type: String, default: '', maxlength: 120, trim: true },
  representative2TrackId: { type: String, default: '', maxlength: 64, trim: true },
  representative2RegisterNo: { type: String, default: '', maxlength: 64, trim: true },
}, { timestamps: true });

ClassSchema.pre('save', function (next) {
  if (this.name) this.name = String(this.name).trim().replace(/\s+/g, ' ');
  if (this.batch) this.batch = normalizeYearRange(this.batch);
  if (!this.section && this.name) {
    const m = this.name.match(/(?:SEC\s*|[- ])([A-Za-z0-9]{1,3})$/i);
    if (m) this.section = m[1].toUpperCase();
  }
  if (typeof next === 'function') next();
});

// TIM-1: a class follows exactly one timing set. A new class gets it from its year (I and IV: Set 1,
// II and III: Set 2) unless one is given; an unrecognised year leaves it empty for the admin.
ClassSchema.pre('validate', function (next) {
  if (this.name) this.name = String(this.name).trim().replace(/\s+/g, ' ');
  if (!this.timingSetCode) {
    const code = timingSetCodeForYear(this.year);
    if (code) this.timingSetCode = code;
  }
  if (typeof next === 'function') next();
});

ClassSchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });
ClassSchema.index({ deptId: 1 });
ClassSchema.index({ deptId: 1, batch: 1 });
ClassSchema.index({ roomId: 1 });
ClassSchema.index({ repTrackId: 1 });
ClassSchema.index({ repTrackIds: 1 });

module.exports = {
  Class: mongoose.model('Class', ClassSchema),
};
