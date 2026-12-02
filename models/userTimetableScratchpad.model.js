const mongoose = require('mongoose');
const { Schema } = mongoose;

const ScratchpadNoteSchema = new Schema({
  id:        { type: String, required: true, maxlength: 64, trim: true },
  title:     { type: String, default: '', maxlength: 1000, trim: true },
  content:   { type: String, default: '', maxlength: 10000, trim: true },
  isOpen:    { type: Boolean, default: true },
  closedAt:  { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
}, { _id: false });

const StashSlotSchema = new Schema({
  id:             { type: String, required: true, maxlength: 64, trim: true },
  subject:        { type: String, default: '', maxlength: 1000, trim: true },
  subjectCode:    { type: String, default: '', maxlength: 1000, trim: true },
  subjectId:      { type: Schema.Types.Mixed, default: '' },
  teacher:        { type: String, default: '', maxlength: 1000, trim: true },
  teacherId:      { type: Schema.Types.Mixed, default: '' },
  teacherTrackId: { type: String, default: '', maxlength: 1000, trim: true },
  room:           { type: String, default: '', maxlength: 1000, trim: true },
  roomId:         { type: Schema.Types.Mixed, default: '' },
  type:           { type: String, default: '', maxlength: 1000, trim: true },
  kind:           { type: String, default: '', maxlength: 1000, trim: true },
  part:           { type: String, default: '', maxlength: 1000, trim: true },
  duration:       { type: Schema.Types.Mixed, default: 1 },
  isLab:          { type: Schema.Types.Mixed, default: false },
  sourceSection:  { type: String, default: '', maxlength: 1000, trim: true },
  sourceDay:      { type: String, default: '', maxlength: 1000, trim: true },
  sourcePeriod:   { type: String, default: '', maxlength: 1000, trim: true },
  comment:        { type: String, default: '', maxlength: 10000, trim: true },
  savedAt:        { type: Date, default: Date.now },
  updatedAt:      { type: Date, default: Date.now }
}, { _id: false });

const ClipboardSlotSchema = new Schema({
  id:             { type: String, required: true, maxlength: 64, trim: true },
  subject:        { type: String, default: '', maxlength: 1000, trim: true },
  subjectCode:    { type: String, default: '', maxlength: 1000, trim: true },
  subjectId:      { type: Schema.Types.Mixed, default: '' },
  teacher:        { type: String, default: '', maxlength: 1000, trim: true },
  teacherId:      { type: Schema.Types.Mixed, default: '' },
  teacherTrackId: { type: String, default: '', maxlength: 1000, trim: true },
  room:           { type: String, default: '', maxlength: 1000, trim: true },
  roomId:         { type: Schema.Types.Mixed, default: '' },
  type:           { type: String, default: '', maxlength: 1000, trim: true },
  kind:           { type: String, default: '', maxlength: 1000, trim: true },
  part:           { type: String, default: '', maxlength: 1000, trim: true },
  duration:       { type: Schema.Types.Mixed, default: 1 },
  isLab:          { type: Schema.Types.Mixed, default: false },
  sourceSection:  { type: String, default: '', maxlength: 1000, trim: true },
  sourceDay:      { type: String, default: '', maxlength: 1000, trim: true },
  sourcePeriod:   { type: String, default: '', maxlength: 1000, trim: true },
  comment:        { type: String, default: '', maxlength: 10000, trim: true },
  copiedAt:       { type: Date, default: Date.now },
  updatedAt:      { type: Date, default: Date.now }
}, { _id: false });

const ScratchpadDeletionMarkerSchema = new Schema({
  id:        { type: String, required: true, maxlength: 64, trim: true },
  scope:     { type: String, enum: ['notes', 'savedSlots', 'clipboardHistory'], required: true, maxlength: 64, trim: true },
  deletedAt: { type: Date, required: true }
}, { _id: false });

const UserTimetableScratchpadSchema = new Schema({
  userId:           { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true, index: true },
  notes:            { type: [ScratchpadNoteSchema], default: [], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'notes exceeds max length 200' } },
  savedSlots:       { type: [StashSlotSchema], default: [], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'savedSlots exceeds max length 2000' } },
  clipboardHistory: { type: [ClipboardSlotSchema], default: [], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'clipboardHistory exceeds max length 2000' } },
  deletedMarkers:   { type: [ScratchpadDeletionMarkerSchema], default: [], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'deletedMarkers exceeds max length 200' } },
  activeNoteId:     { type: String, default: '', maxlength: 2000, trim: true },
  lastSync:         { type: Date, default: Date.now }
}, { timestamps: true });

const ScratchpadShareSchema = new Schema({
  ownerId:         { type: Schema.Types.ObjectId, required: true, index: true },
  ownerName:       { type: String, default: '', maxlength: 120, trim: true },
  recipientId:     { type: Schema.Types.ObjectId, required: true, index: true },
  recipientUserId: { type: Schema.Types.ObjectId, default: null, index: true },
  recipientName:   { type: String, default: '', maxlength: 120, trim: true },
  recipientRole:   { type: String, default: '', maxlength: 64, trim: true },
  level:           { type: String, enum: ['view', 'edit'], default: 'view', maxlength: 64, trim: true },
  scopeType:       { type: String, enum: ['tabs', 'note'], required: true, maxlength: 64, trim: true },
  tabs:            [{ type: String, enum: ['notes', 'stash', 'clipboard'], maxlength: 500, trim: true }],
  noteId:          { type: String, default: '', maxlength: 2000, trim: true },
  status:          { type: String, enum: ['active', 'revoked'], default: 'active', index: true, maxlength: 64, trim: true },
  revokedAt:       { type: Date, default: null },
  createdBy:       { type: Schema.Types.ObjectId, default: null }
}, { timestamps: true });

ScratchpadShareSchema.index({ ownerId: 1, status: 1 });
ScratchpadShareSchema.index({ recipientId: 1, status: 1 });
ScratchpadShareSchema.index({ recipientUserId: 1, status: 1 });

module.exports = {
  UserTimetableScratchpad: mongoose.model('UserTimetableScratchpad', UserTimetableScratchpadSchema),
  ScratchpadShare: mongoose.model('ScratchpadShare', ScratchpadShareSchema)
};
