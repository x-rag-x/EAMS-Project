const mongoose = require('mongoose');
const { Schema } = mongoose;

const MxmSlotDataSchema = new Schema({
  subject:        { type: String, default: '', maxlength: 160, trim: true },
  subjectId:      { type: Schema.Types.ObjectId, ref: 'Subject', default: null },
  subjectCode:    { type: String, default: '', maxlength: 64, trim: true },
  teacher:        { type: String, default: '', maxlength: 160, trim: true },
  teacherId:      { type: Schema.Types.ObjectId, ref: 'Teacher', default: null },
  teacherTrackId: { type: String, default: '', maxlength: 64, trim: true },
  hall:           { type: String, default: '', maxlength: 64, trim: true },
  roomId:         { type: Schema.Types.ObjectId, ref: 'Room', default: null },
  kind:              { type: String, default: 'single', maxlength: 32, trim: true },
  type:              { type: String, default: '', maxlength: 32, trim: true },
  span:              { type: Number, default: 1, min: 1, max: 6 },
  isLab:             { type: Boolean, default: false },
  combinedWith:      { type: [{ type: String, maxlength: 120, trim: true }], default: [] },
  combinedGroupId:   { type: String, default: '', maxlength: 120, trim: true },
  combinedSessionId: { type: String, default: '', maxlength: 120, trim: true },
  primaryClassId:    { type: String, default: '', maxlength: 64, trim: true },
  primaryClassName:  { type: String, default: '', maxlength: 120, trim: true },
  note:              { type: String, default: '', maxlength: 500, trim: true }
}, { _id: false });

const MxmSubSchema = new Schema({
  fromName:    { type: String, default: '', maxlength: 160, trim: true },
  fromTrackId: { type: String, default: '', maxlength: 64, trim: true },
  fromId:      { type: Schema.Types.ObjectId, ref: 'Teacher', default: null },
  toName:      { type: String, default: '', maxlength: 160, trim: true },
  toTrackId:   { type: String, default: '', maxlength: 64, trim: true },
  toId:        { type: Schema.Types.ObjectId, ref: 'Teacher', default: null },
  status:      { type: String, enum: ['', 'pending', 'approved', 'cancelled', 'needs_sub'], default: '', maxlength: 32 },
  periodOnly:  { type: Boolean, default: false }, // the cover is for this period, not for the whole double or lab
  reason:      { type: String, default: '', maxlength: 500, trim: true }
}, { _id: false });

const MxmExamOverlaySchema = new Schema({
  examId:      { type: Schema.Types.ObjectId, ref: 'Exam', default: null },
  examTrackId: { type: String, default: '', maxlength: 64, trim: true },
  title:       { type: String, default: '', maxlength: 160, trim: true },
  examType:    { type: String, default: '', maxlength: 64, trim: true },
  hall:        { type: String, default: '', maxlength: 120, trim: true },
  invigilator: { type: String, default: '', maxlength: 120, trim: true },
  start:       { type: String, default: '', maxlength: 16, trim: true },
  end:         { type: String, default: '', maxlength: 16, trim: true }
}, { _id: false });

const MxmSlotSchema = new Schema({
  period:                    { type: Number, required: true, min: 1, max: 20 },
  kind:                      { type: String, enum: ['single', 'double', 'lab', 'combined', 'activity', 'event', 'free', 'exam', null], default: 'single', maxlength: 32 },
  span:                      { type: Number, default: 1, min: 1, max: 6 },
  spanRootPeriod:            { type: Number, default: null },
  isSpanContinuation:        { type: Boolean, default: false },
  base:                      { type: MxmSlotDataSchema, default: () => ({}) },
  now:                       { type: MxmSlotDataSchema, default: () => ({}) },
  state:                     { type: String, enum: ['same', 'edited', 'sub', 'cancelled', 'added', 'exam'], default: 'same', maxlength: 32 },
  sub:                       { type: MxmSubSchema, default: () => ({}) },
  exam:                      { type: MxmExamOverlaySchema, default: null },
  templateChangedUnderneath: { type: Boolean, default: false },
  updatedAt:                 { type: Date, default: null },
  updatedBy:                 { type: String, default: '', maxlength: 120, trim: true }
}, { _id: false });

const MxmAttentionItemSchema = new Schema({
  kind:    { type: String, enum: ['no_teacher', 'exam_overlap', 'template_changed'], required: true, maxlength: 32 },
  period:  { type: Number, default: null },
  title:   { type: String, default: '', maxlength: 160, trim: true },
  message: { type: String, default: '', maxlength: 500, trim: true }
}, { _id: false });

const MxmDaySchema = new Schema({
  trackId:   { type: String, required: true, unique: true, maxlength: 64, trim: true },
  classId:   { type: Schema.Types.ObjectId, ref: 'Class', required: true },
  className: { type: String, default: '', maxlength: 120, trim: true },
  deptId:    { type: Schema.Types.ObjectId, ref: 'Department', default: null },
  deptCode:  { type: String, default: '', maxlength: 32, trim: true },
  date:      { type: String, required: true, maxlength: 16, trim: true }, // YYYY-MM-DD
  month:     { type: String, required: true, maxlength: 16, trim: true }, // YYYY-MM
  env:       { type: String, enum: ['production', 'development'], default: 'development', maxlength: 24 },
  dayType:   { type: String, enum: ['working', 'half', 'leave', 'exam'], default: 'working', maxlength: 24 },
  saturdayMode:     { type: String, enum: ['', 'Mode 1', 'Mode 2'], default: '', maxlength: 16 },
  saturdayDayOrder: { type: String, enum: ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'], default: '', maxlength: 16 },
  source: {
    kind:      { type: String, enum: ['dev', 'prod'], default: 'dev', maxlength: 16 },
    versionId: { type: String, default: '', maxlength: 64, trim: true },
    label:     { type: String, default: '', maxlength: 120, trim: true },
    draftSeq:  { type: Number, default: 0 }
  },
  slots: {
    type: [MxmSlotSchema],
    validate: { validator: v => !Array.isArray(v) || v.length <= 40, message: 'slots exceeds max length 40' }
  },
  notes:           { type: String, default: '', maxlength: 500, trim: true },
  rev:             { type: Number, default: 1 },
  needsAttention:  { type: Boolean, default: false },
  attentionItems:  { type: [MxmAttentionItemSchema], default: [] },
  updatedBy:       { type: String, default: '', maxlength: 120, trim: true },
  updatedById:     { type: Schema.Types.ObjectId, ref: 'Teacher', default: null },
  updatedAt:       { type: Date, default: Date.now }
}, { timestamps: true });

MxmDaySchema.index({ classId: 1, date: 1, env: 1 }, { unique: true });
MxmDaySchema.index({ deptId: 1, month: 1, env: 1 });
MxmDaySchema.index({ classId: 1, month: 1, env: 1 });

const MxmOpSchema = new Schema({
  trackId:   { type: String, required: true, unique: true, maxlength: 64, trim: true },
  dayId:     { type: Schema.Types.ObjectId, ref: 'MxmDay', default: null },
  classId:   { type: Schema.Types.ObjectId, ref: 'Class', required: true },
  className: { type: String, default: '', maxlength: 120, trim: true },
  date:      { type: String, required: true, maxlength: 16, trim: true },
  env:       { type: String, enum: ['production', 'development'], required: true, maxlength: 24 },
  period:    { type: Number, default: null },
  action:    {
    type: String,
    enum: ['create', 'edit_slot', 'substitute', 'change_hall', 'swap', 'cancel', 'undo_cancel', 'add_slot', 'reset_slot', 'reset_day', 'reset_week', 'reset_month', 'prepare_month', 'restore', 'keep_mine', 'take_template', 'set_saturday_mode'],
    required: true,
    maxlength: 32
  },
  summary: { type: String, default: '', maxlength: 300, trim: true },
  before:  { type: Schema.Types.Mixed, default: null },
  after:   { type: Schema.Types.Mixed, default: null },
  who:     { type: String, default: '', maxlength: 120, trim: true },
  whoRole: { type: String, default: '', maxlength: 64, trim: true },
  whoId:   { type: Schema.Types.ObjectId, ref: 'Teacher', default: null },
  when:    { type: Date, default: Date.now }
}, { timestamps: true });

MxmOpSchema.index({ classId: 1, date: 1, env: 1, when: -1 });

const MxmVersionSchema = new Schema({
  trackId:       { type: String, required: true, unique: true, maxlength: 64, trim: true },
  dayId:         { type: Schema.Types.ObjectId, ref: 'MxmDay', default: null },
  classId:       { type: Schema.Types.ObjectId, ref: 'Class', required: true },
  date:          { type: String, required: true, maxlength: 16, trim: true },
  env:           { type: String, enum: ['production', 'development'], required: true, maxlength: 24 },
  versionNumber: { type: Number, required: true, min: 1 },
  trigger:       { type: String, enum: ['auto', '15min', 'edit', 'reset', 'restore'], default: 'edit', maxlength: 24 },
  summary:       { type: String, default: '', maxlength: 300, trim: true },
  diffText:      { type: String, default: '', maxlength: 500, trim: true },
  authorName:    { type: String, default: '', maxlength: 120, trim: true },
  authorRole:    { type: String, default: '', maxlength: 64, trim: true },
  snapshot:      { type: Schema.Types.Mixed, default: {} },
  bucketKey:     { type: String, default: '', maxlength: 32, trim: true }
}, { timestamps: true });

MxmVersionSchema.index({ classId: 1, date: 1, env: 1, versionNumber: -1 });

const MxmMonthStateSchema = new Schema({
  trackId:      { type: String, required: true, unique: true, maxlength: 64, trim: true },
  classId:      { type: Schema.Types.ObjectId, ref: 'Class', required: true },
  deptId:       { type: Schema.Types.ObjectId, ref: 'Department', default: null },
  month:        { type: String, required: true, maxlength: 16, trim: true },
  env:          { type: String, enum: ['production', 'development'], default: 'development', maxlength: 24 },
  status:       { type: String, enum: ['not_filled', 'draft', 'published'], default: 'not_filled', maxlength: 24 },
  autoFilledAt: { type: Date, default: null },
  publishedAt:  { type: Date, default: null },
  updatedBy:    { type: String, default: '', maxlength: 120, trim: true },
  updatedById:  { type: Schema.Types.ObjectId, ref: 'Teacher', default: null }
}, { timestamps: true });

MxmMonthStateSchema.index({ classId: 1, month: 1, env: 1 }, { unique: true });
MxmMonthStateSchema.index({ classId: 1, month: 1, status: 1, publishedAt: -1 });

module.exports = {
  MxmDay: mongoose.model('MxmDay', MxmDaySchema),
  MxmOp: mongoose.model('MxmOp', MxmOpSchema),
  MxmVersion: mongoose.model('MxmVersion', MxmVersionSchema),
  MxmMonthState: mongoose.model('MxmMonthState', MxmMonthStateSchema)
};
