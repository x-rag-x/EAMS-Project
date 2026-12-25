'use strict';

const mongoose = require('mongoose');
const { Schema } = mongoose;

const SessionMaterialSchema = new Schema({
  trackId:             { type: String, required: true, unique: true, trim: true, maxlength: 64 },
  ownerTeacherTrackId: { type: String, required: true, index: true, trim: true, maxlength: 64 },
  ownerTeacherName:    { type: String, default: '', trim: true, maxlength: 120 },
  deptCode:            { type: String, default: '', uppercase: true, trim: true, maxlength: 64 },
  subjectCode:         { type: String, default: '', uppercase: true, trim: true, maxlength: 64 },
  title:               { type: String, required: true, trim: true, maxlength: 180 },
  kind:                { type: String, enum: ['pdf', 'ppt', 'video', 'image', 'link'], required: true, index: true },
  originalFilename:    { type: String, default: '', trim: true, maxlength: 260 },
  storedFilename:      { type: String, default: '', trim: true, maxlength: 260 },
  previewFilename:     { type: String, default: '', trim: true, maxlength: 260 },
  gridFsId:            { type: Schema.Types.ObjectId, default: null },
  previewGridFsId:     { type: Schema.Types.ObjectId, default: null },
  mimeType:            { type: String, default: '', trim: true, maxlength: 120 },
  sizeBytes:           { type: Number, default: 0, min: 0 },
  sha256:              { type: String, default: '', index: true, trim: true, maxlength: 128 },
  externalUrl:         { type: String, default: '', trim: true, maxlength: 2048 },
  embedUrl:            { type: String, default: '', trim: true, maxlength: 2048 },
  embeddable:          { type: Boolean, default: true },
  pageCount:           { type: Number, default: null },
  processingStatus:    { type: String, enum: ['ready', 'processing', 'failed'], default: 'ready' },
  processingNote:      { type: String, default: '', trim: true, maxlength: 300 }
}, { timestamps: true });

SessionMaterialSchema.index({ ownerTeacherTrackId: 1, createdAt: -1 });
SessionMaterialSchema.index({ ownerTeacherTrackId: 1, sha256: 1 });

const SlotMaterialLinkSchema = new Schema({
  sessionId:         { type: Schema.Types.ObjectId, ref: 'ClassSession', required: true, index: true },
  date:              { type: String, required: true, index: true, trim: true, maxlength: 32 }, // YYYY-MM-DD (IST)
  periodNumber:      { type: Number, required: true, min: 1, max: 16 },
  classId:           { type: String, required: true, index: true, trim: true, maxlength: 64 },
  className:         { type: String, default: '', trim: true, maxlength: 120 },
  room:              { type: String, default: '', trim: true, maxlength: 64 },
  subjectCode:       { type: String, default: '', trim: true, maxlength: 64 },
  subjectName:       { type: String, default: '', trim: true, maxlength: 120 },
  materialId:        { type: Schema.Types.ObjectId, ref: 'SessionMaterial', required: true, index: true },
  order:             { type: Number, default: 0 },
  visibility:        { type: String, enum: ['board_only', 'class_students'], default: 'board_only' },
  autoDisplay:       { type: Boolean, default: false }, // opens on the board by itself when the class starts; one file per class
  autoDoneAt:        { type: Date, default: null },     // was stopped, replaced, or attendance was taken: it does not open by itself again
  attachedByTrackId: { type: String, required: true, trim: true, maxlength: 64 },
  attachedAt:        { type: Date, default: Date.now }
}, { timestamps: true });

SlotMaterialLinkSchema.index({ sessionId: 1, materialId: 1 }, { unique: true });
SlotMaterialLinkSchema.index({ date: 1, classId: 1, visibility: 1 });

// What the teacher plans for one class: topic and private notes. A double or a lab, and back-to-back
// periods of one class, share the plan stored on their first period's session.
const SlotPlanSchema = new Schema({
  sessionId:        { type: Schema.Types.ObjectId, ref: 'ClassSession', required: true, unique: true },
  date:             { type: String, required: true, trim: true, maxlength: 32 }, // YYYY-MM-DD (IST)
  periodNumber:     { type: Number, required: true, min: 1, max: 16 },
  classId:          { type: String, required: true, trim: true, maxlength: 64 },
  topic:            { type: String, default: '', trim: true, maxlength: 120 }, // same limit as the attendance topic
  notes:            { type: String, default: '', trim: true, maxlength: 2000 },
  updatedByTrackId: { type: String, required: true, trim: true, maxlength: 64 }
}, { timestamps: true });

SlotPlanSchema.index({ classId: 1, date: 1 });

const SessionMaterial = mongoose.model('SessionMaterial', SessionMaterialSchema);
const SlotMaterialLink = mongoose.model('SlotMaterialLink', SlotMaterialLinkSchema);
const SlotPlan = mongoose.model('SlotPlan', SlotPlanSchema);

module.exports = {
  SessionMaterial,
  SlotMaterialLink,
  SlotPlan
};
