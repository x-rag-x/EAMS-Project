'use strict';

const mongoose = require('mongoose');
const { Schema } = mongoose;

const ExportCounterSchema = new Schema({
  _id: { type: String, required: true, trim: true, maxlength: 64 },
  seq: { type: Number, default: 0 },
}, { collection: 'export_counters' });

const TimetableExportSchema = new Schema({
  trackId:       { type: String, required: true, unique: true, index: true, trim: true, maxlength: 64 },
  kind:          { type: String, enum: ['class', 'faculty', 'room'], default: 'class', trim: true, maxlength: 32 },
  classId:       { type: String, default: '', trim: true, maxlength: 64 },
  section:       { type: String, default: '', trim: true, maxlength: 120 },
  title:         { type: String, default: '', trim: true, maxlength: 160 },
  copy:          { type: String, enum: ['sharable', 'executive'], required: true, trim: true, maxlength: 32 },
  format:        { type: String, enum: ['xlsx', 'pdf'], required: true, trim: true, maxlength: 16 },
  status:        { type: String, enum: ['draft', 'published'], default: 'draft', trim: true, maxlength: 32 },
  draftRef:      { type: String, default: '', trim: true, maxlength: 64 },
  effectiveDate: { type: String, default: '', trim: true, maxlength: 64 },
  slotCount:     { type: Number, default: 0, min: 0, max: 100000 },
  exportedBy: {
    id:      { type: String, default: '', trim: true, maxlength: 64 },
    trackId: { type: String, default: '', trim: true, maxlength: 64 },
    name:    { type: String, default: '', trim: true, maxlength: 120 },
    role:    { type: String, default: '', trim: true, maxlength: 64 },
  },
}, {
  timestamps: { createdAt: 'exportedAt', updatedAt: false },
  collection: 'timetable_exports',
});

TimetableExportSchema.index({ exportedAt: -1 });
TimetableExportSchema.index({ 'exportedBy.id': 1, exportedAt: -1 });
TimetableExportSchema.index({ classId: 1, exportedAt: -1 });
TimetableExportSchema.index({ kind: 1, copy: 1, format: 1, exportedAt: -1 });

module.exports = {
  ExportCounter: mongoose.models.ExportCounter || mongoose.model('ExportCounter', ExportCounterSchema),
  TimetableExport: mongoose.models.TimetableExport || mongoose.model('TimetableExport', TimetableExportSchema),
};
