const mongoose = require('mongoose');
const { normalizeYearRange } = require('../utils/yearFormat');

const SubjectEntrySchema = new mongoose.Schema({
  subjectId:         { type: mongoose.Schema.Types.ObjectId, ref: 'Subject', required: true },
  teachingDeptId:    { type: mongoose.Schema.Types.ObjectId, ref: 'Department', default: null },
  teachingDeptName:  { type: String, default: '', maxlength: 64, trim: true },
  slotsMin:          { type: Number, default: 5 },
  slotsTarget:       { type: Number, default: 5 },
  slotsMax:          { type: Number, default: 7 },
  blockLength:       { type: Number, default: 1 },
  isBlend:           { type: Boolean, default: false },
  blendTheorySlots:  { type: Number, default: 0 },
  blendLabSlots:     { type: Number, default: 0 },
  category:          { type: String, enum: ['important', 'easy', 'hard'], default: 'easy', maxlength: 64, trim: true },
  component:         { type: String, enum: ['theory', 'lab', 'both'], default: 'both', maxlength: 64, trim: true },
}, { _id: false });

const CombinedGroupSchema = new mongoose.Schema({
  subjectId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Subject', required: true },
  subjectName: { type: String, default: '', maxlength: 120, trim: true },
  classIds:    [{ type: mongoose.Schema.Types.ObjectId, ref: 'Class' }],
  classNames:  [{ type: String, maxlength: 120, trim: true }],
}, { _id: false });

const ClassOverrideSchema = new mongoose.Schema({
  classId:     { type: mongoose.Schema.Types.ObjectId, ref: 'Class', required: true },
  className:   { type: String, default: '', maxlength: 120, trim: true },
  subjectId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Subject', required: true },
  slotsMin:    { type: Number },
  slotsTarget: { type: Number },
  slotsMax:    { type: Number },
}, { _id: false });

const ApprovalLogEntrySchema = new mongoose.Schema({
  action:    { type: String, required: true, maxlength: 64, trim: true }, // 'Created', 'Submitted', 'HOD_Approved', 'Locked', 'Amended'
  by:        { type: String, default: '', maxlength: 64, trim: true },
  at:        { type: Date, default: Date.now },
  comment:   { type: String, default: '', maxlength: 2000, trim: true },
  amendment: { type: Boolean, default: false },
  reason:    { type: String, default: '', maxlength: 500, trim: true },
}, { _id: false });

const SemesterSubjectSetSchema = new mongoose.Schema({
  trackId:           { type: String, required: true, unique: true, maxlength: 64, trim: true },
  regulation:        { type: String, required: true, trim: true, maxlength: 64 },
  deptId:            { type: mongoose.Schema.Types.ObjectId, ref: 'Department', required: true },
  deptName:          { type: String, default: '', maxlength: 64, trim: true },
  batch:             { type: String, required: true, trim: true, set: v => normalizeYearRange(v), maxlength: 64 },
  year:              { type: String, enum: ['I', 'II', 'III', 'IV'], required: true, maxlength: 64, trim: true },
  semester:          { type: String, enum: ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'], required: true, maxlength: 64, trim: true },
  termId:            { type: String, default: null, maxlength: 64, trim: true },
  classIds:          [{ type: mongoose.Schema.Types.ObjectId, ref: 'Class' }],
  subjects:          { type: [SubjectEntrySchema], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'subjects exceeds max length 200' } },
  perClassOverrides: { type: [ClassOverrideSchema], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'perClassOverrides exceeds max length 2000' } },
  combinedGroups:    { type: [CombinedGroupSchema], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'combinedGroups exceeds max length 200' } },
  status:            { type: String, enum: ['Draft', 'Submitted', 'HOD_Approved', 'Locked'], default: 'Draft', maxlength: 64, trim: true },
  approvalLog:       { type: [ApprovalLogEntrySchema], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'approvalLog exceeds max length 2000' } },
  lockedAt:          { type: Date, default: null },
  lockedBy:          { type: String, default: '', maxlength: 64, trim: true },
  clonedFrom:        { type: mongoose.Schema.Types.ObjectId, ref: 'SemesterSubjectSet', default: null },
  createdBy:         { type: String, default: '', maxlength: 120, trim: true },
}, { timestamps: true });

SemesterSubjectSetSchema.index({ deptId: 1, batch: 1, year: 1, semester: 1 });
// One set per department and term. Sets without a term are checked when they are created.
SemesterSubjectSetSchema.index({ deptId: 1, termId: 1 }, { unique: true, name: 'one_set_per_term', partialFilterExpression: { termId: { $type: 'string' } } });
SemesterSubjectSetSchema.index({ status: 1 });
SemesterSubjectSetSchema.index({ regulation: 1 });

module.exports = {
  SemesterSubjectSet: mongoose.model('SemesterSubjectSet', SemesterSubjectSetSchema),
};
