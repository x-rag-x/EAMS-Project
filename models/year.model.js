const mongoose = require('mongoose');
const { normalizeYearRange, toBatchTrackId } = require('../utils/yearFormat');

const YearSchema = new mongoose.Schema({
  academicYear : { type: String, required: true, unique: true, trim: true, set: v => normalizeYearRange(v), maxlength: 64 },
  batches: { type: [{
    batchTrackId : { type: String, required: true, trim: true, maxlength: 64 },
    batch        : { type: String, required: true, trim: true, set: v => normalizeYearRange(v), maxlength: 64 },
    currentYear  : { type: String, enum: ['I', 'II', 'III', 'IV'], required: true, maxlength: 64, trim: true },
    currentSem   : { type: String, enum: ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'], required: true, maxlength: 64, trim: true },
    regulation   : { type: String, trim: true, default: '', maxlength: 64 }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'batches exceeds max length 200' } },
  regulations: { type: [{
    code          : { type: String, required: true, trim: true, maxlength: 64, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
    name          : { type: String, default: '', trim: true, maxlength: 120 },
    year          : { type: String, trim: true, maxlength: 64 },
    isDefault     : { type: Boolean, default: false },
    minAttendance : { type: Number, default: 75 }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'regulations exceeds max length 200' } },
  semesterDates: { type: [{
    year         : { type: String, enum: ['I', 'II', 'III', 'IV'], required: true, maxlength: 64, trim: true },
    semester     : { type: String, enum: ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'], required: true, maxlength: 64, trim: true },
    startDate    : { type: Date, default: null },
    endDate      : { type: Date, default: null }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'semesterDates exceeds max length 200' } },
  createdBy    : { type: String, default: '', maxlength: 120, trim: true },
  createdAt    : { type: Date, default: Date.now },
  history: { type: [{
    field        : { type: String, default: '', maxlength: 64, trim: true },
    oldValue     : { type: String, default: '', maxlength: 2000, trim: true },
    newValue     : { type: String, default: '', maxlength: 2000, trim: true },
    updatedBy    : { type: String, default: '', maxlength: 64, trim: true },
    updatedAt    : { type: Date, default: null }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'history exceeds max length 2000' } },
  isCurrent    : { type: Boolean, default: false },
  effectiveFrom: { type: String, default: '', maxlength: 10, match: /^(?:$|\d{4}-\d{2}-\d{2})$/ }, // the day it becomes the current year
  hidden       : { type: Boolean, default: false } // a year with semesters cannot be deleted
});

YearSchema.pre('save', function (next) {
  if (this.academicYear) this.academicYear = normalizeYearRange(this.academicYear);
  if (Array.isArray(this.batches)) {
    this.batches.forEach(b => {
      if (b && b.batch) {
        b.batch = normalizeYearRange(b.batch);
        if (!b.batchTrackId) b.batchTrackId = toBatchTrackId(b.batch);
      }
    });
  }
  if (typeof next === 'function') next();
});

module.exports = {
  Year: mongoose.model('Year', YearSchema),
};
