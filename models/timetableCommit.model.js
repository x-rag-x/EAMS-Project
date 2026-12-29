const mongoose = require('mongoose');
const { Schema } = mongoose;

/**
 * Grid slot sub-schema matching timetable grid structure
 */
const GridSlotSchema = new Schema({
  day:               { type: String, required: true, maxlength: 64, trim: true },
  period:            { type: Number, required: true },
  span:              { type: Number, default: 1 },
  subject:           { type: String, default: '', maxlength: 120, trim: true },
  subjectId:         { type: Schema.Types.ObjectId, ref: 'Subject', default: null },
  subjectCode:       { type: String, default: '', maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
  teacher:           { type: String, default: '', maxlength: 120, trim: true },
  teacherId:         { type: Schema.Types.ObjectId, ref: 'Teacher', default: null },
  teacherTrackId:    { type: String, default: '', maxlength: 64, trim: true },
  room:              { type: String, default: '', maxlength: 64, trim: true },
  roomId:            { type: Schema.Types.ObjectId, ref: 'Room', default: null },
  isLab:             { type: Boolean, default: false },
  note:              { type: String, default: '', maxlength: 2000, trim: true },
  state:             { type: String, default: '', maxlength: 64, trim: true },
  activityId:        { type: Schema.Types.ObjectId, ref: 'SpecialActivity', default: null },
  activityLabel:     { type: String, default: '', maxlength: 120, trim: true },
  combinedGroupId:   { type: Schema.Types.ObjectId, default: null },
  reservedForDeptId: { type: Schema.Types.ObjectId, ref: 'Department', default: null },
  reservedLabel:     { type: String, default: '', maxlength: 120, trim: true }
}, { _id: false });

// ── TimetableCommit: Production History Header ──
const TimetableCommitSchema = new Schema({
  trackId:       { type: String, required: true, unique: true, trim: true, maxlength: 64 }, // e.g. TT-2026-000042
  seq:           { type: Number, required: true },
  type:          { type: String, enum: ['workspace', 'hotfix', 'revert', 'baseline', 'import'], default: 'workspace', maxlength: 64, trim: true },
  workspaceId:   { type: Schema.Types.ObjectId, ref: 'TimetableWorkspace', default: null },
  workspaceName: { type: String, default: '', maxlength: 120, trim: true },
  classIds:      [{ type: Schema.Types.ObjectId, ref: 'Class' }],
  classNames:    [{ type: String, maxlength: 120, trim: true }],
  message:       { type: String, required: true, trim: true, maxlength: 500 },
  notes:         { type: String, default: '', trim: true, maxlength: 2000 },
  author: {
    id:          { type: Schema.Types.ObjectId, ref: 'User', default: null },
    name:        { type: String, default: '', maxlength: 120, trim: true },
    trackId:     { type: String, default: '', maxlength: 64, trim: true }
  },
  approver: {
    id:          { type: Schema.Types.ObjectId, ref: 'User', default: null },
    name:        { type: String, default: '', maxlength: 120, trim: true },
    trackId:     { type: String, default: '', maxlength: 64, trim: true },
    at:          { type: Date, default: null },
    comment:     { type: String, default: '', maxlength: 2000, trim: true }
  },
  goLiveAt:              { type: Date, default: null },
  effectiveDate:         { type: Date, default: null },
  effectiveDateKey:      { type: String, default: '', maxlength: 64, trim: true },
  termId:                { type: String, default: null, maxlength: 64, trim: true },
  forNewTerm:            { type: Boolean, default: false }, // goes live with the semester switch only
  needsNewEffectiveDate: { type: Boolean, default: false },
  lateApprovalAt:        { type: Date, default: null },
  lateApprovalReason:    { type: String, default: '', maxlength: 500, trim: true },
  committedAt:           { type: Date, default: null },
  committedBy: {
    id:                  { type: Schema.Types.ObjectId, ref: 'User', default: null },
    name:                { type: String, default: '', maxlength: 120, trim: true },
    trackId:             { type: String, default: '', maxlength: 64, trim: true }
  },
  viewRun: {
    status:              { type: String, enum: ['none', 'scheduled', 'completed', 'cancelled'], default: 'none', maxlength: 64, trim: true },
    scheduledAt:         { type: Date, default: null },
    completedAt:         { type: Date, default: null },
    perClass: { type: [{
      classId:           { type: Schema.Types.ObjectId, ref: 'Class' },
      className:         { type: String, default: '', maxlength: 120, trim: true },
      timingSetCode:     { type: String, default: 'SET_1', maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
      breakLabel:        { type: String, default: '', maxlength: 120, trim: true },
      breakStartMin:     { type: Number, default: 600 },
      scheduledAt:       { type: Date, default: null },
      status:            { type: String, enum: ['scheduled', 'completed', 'cancelled'], default: 'scheduled', maxlength: 64, trim: true },
      completedAt:       { type: Date, default: null }
    }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'perClass exceeds max length 2000' } }
  },
  windowBooking: {
    open:                { type: Boolean, default: false },
    openedAt:            { type: Date, default: null },
    allowedFrom:         { type: Date, default: null },
    allowedUntil:        { type: Date, default: null },
    status:              { type: String, enum: ['closed', 'unbooked', 'booked', 'cancelled'], default: 'closed', maxlength: 64, trim: true },
    windowId:            { type: Schema.Types.ObjectId, default: null }
  },
  addedCombinedClassIds: [{ type: Schema.Types.ObjectId, ref: 'Class' }],
  approvals:     { type: [{
    deptId:              { type: Schema.Types.ObjectId, ref: 'Department', default: null },
    deptName:            { type: String, default: '', maxlength: 64, trim: true },
    hodId:               { type: Schema.Types.ObjectId, ref: 'Teacher', default: null },
    hodName:             { type: String, default: '', maxlength: 120, trim: true },
    status:              { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending', maxlength: 64, trim: true },
    decidedAt:           { type: Date, default: null },
    decidedById:         { type: Schema.Types.ObjectId, ref: 'User', default: null },
    decidedByName:       { type: String, default: '', maxlength: 120, trim: true },
    comment:             { type: String, default: '', maxlength: 2000, trim: true },
    reminderCount:       { type: Number, default: 0 },
    lastRemindedDateKey: { type: String, default: '', maxlength: 64, trim: true },
    lastRemindedAt:      { type: Date, default: null }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'approvals exceeds max length 200' } },
  notified:      { type: [{
    deptId:     { type: Schema.Types.ObjectId, ref: 'Department', default: null },
    deptName:   { type: String, default: '', maxlength: 64, trim: true },
    hodId:      { type: Schema.Types.ObjectId, ref: 'Teacher', default: null },
    hodName:    { type: String, default: '', maxlength: 120, trim: true },
    notifiedAt: { type: Date, default: null },
    reason:     { type: String, default: 'combined-section', maxlength: 500, trim: true }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'notified exceeds max length 2000' } },
  classes:       [{ type: Schema.Types.Mixed }],
  checks:        [{ type: Schema.Types.Mixed }],
  resolution:    { type: String, enum: ['none', 'merged', 'keep-mine'], default: 'none', maxlength: 64, trim: true },
  status: {
    type: String,
    enum: [
      'pending_approval',
      'approved',
      'committed',
      'rejected',
      'withdrawn',
      'deploying',
      'deployed',
      'deployed_with_warnings',
      'failed'
    ],
    default: 'pending_approval', maxlength: 64, trim: true
  },
  deployRunId:   { type: Schema.Types.ObjectId, ref: 'DeployRun', default: null }
}, { timestamps: true });

TimetableCommitSchema.index({ seq: -1 });
TimetableCommitSchema.index({ status: 1 });
TimetableCommitSchema.index({ classIds: 1 });
TimetableCommitSchema.index({ createdAt: -1 });

// ── TimetableCommitClass: Production History Payload (Per Class) ──
const TimetableCommitClassSchema = new Schema({
  commitTrackId: { type: String, required: true, trim: true, maxlength: 64 },
  classId:       { type: Schema.Types.ObjectId, ref: 'Class', required: true },
  className:     { type: String, default: '', maxlength: 120, trim: true },
  deptId:        { type: Schema.Types.ObjectId, ref: 'Department', default: null },
  termId:        { type: String, default: null, maxlength: 64, trim: true },
  version:       { type: Number, required: true, default: 1 },
  parentTrackId: { type: String, default: null, maxlength: 64, trim: true },
  draftTrackId:  { type: String, default: null, maxlength: 64, trim: true }, // the Development draft it came from (TR-DDTT-xxxx)
  prodTrackId:   { type: String, default: null, maxlength: 64, trim: true }, // the class's Production id once live (TR-PTT-xxxx)
  baseTrackId:   { type: String, default: null, maxlength: 64, trim: true },
  baseSeq:       { type: Number, default: 0 },
  headSeq:       { type: Number, default: 0 },
  changedSlots:  [{ type: Schema.Types.Mixed }],
  grid:          { type: [GridSlotSchema], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'grid exceeds max length 2000' } },
  diff: {
    added:       { type: Number, default: 0 },
    modified:    { type: Number, default: 0 },
    removed:     { type: Number, default: 0 },
    unchanged:   { type: Number, default: 0 }
  }
}, { timestamps: true });

TimetableCommitClassSchema.index({ commitTrackId: 1, classId: 1 }, { unique: true });
TimetableCommitClassSchema.index({ classId: 1, version: -1 });

// ── DeployRun: Pipeline Execution Record ──
const DeployStageSchema = new Schema({
  key:        { type: Number, required: true }, // to 7
  label:      { type: String, required: true, maxlength: 120, trim: true },
  status:     { type: String, enum: ['pending', 'running', 'success', 'warning', 'failed', 'skipped'], default: 'pending', maxlength: 64, trim: true },
  startedAt:  { type: Date, default: null },
  finishedAt: { type: Date, default: null },
  counts:     { type: Schema.Types.Mixed, default: {} },
  error:      { type: String, default: null, maxlength: 500, trim: true },
  retryable:  { type: Boolean, default: false }
}, { _id: false });

const DeployRunSchema = new Schema({
  commitTrackId: { type: String, required: true, trim: true, maxlength: 64 },
  startedBy: {
    id:          { type: Schema.Types.ObjectId, ref: 'User', default: null },
    name:        { type: String, default: '', maxlength: 120, trim: true },
    trackId:     { type: String, default: '', maxlength: 64, trim: true }
  },
  startedAt:     { type: Date, default: Date.now },
  finishedAt:    { type: Date, default: null },
  status: {
    type: String,
    enum: ['running', 'success', 'success_with_warnings', 'failed'],
    default: 'running', maxlength: 64, trim: true
  },
  stages: { type: [DeployStageSchema], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'stages exceeds max length 2000' } },
  report: {
    assignments: {
      created:   { type: Number, default: 0 },
      updated:   { type: Number, default: 0 },
      repointed: { type: Number, default: 0 },
      removed:   { type: Number, default: 0 },
      orphans:   [{ type: String, maxlength: 500, trim: true }]
    },
    boards: {
      rooms:     { type: Number, default: 0 },
      pushed:    { type: Number, default: 0 },
      failed:    { type: Number, default: 0 }
    },
    notifications: {
      teachers:       { type: Number, default: 0 },
      students:       { type: Number, default: 0 },
      hods:           { type: Number, default: 0 },
      supportingHods: { type: Number, default: 0 }
    },
    cache: {
      invalidated: { type: Boolean, default: false }
    }
  }
}, { timestamps: true });

DeployRunSchema.index({ commitTrackId: 1 });
DeployRunSchema.index({ startedAt: -1 });

const TimetableCommit = mongoose.model('TimetableCommit', TimetableCommitSchema);
const TimetableCommitClass = mongoose.model('TimetableCommitClass', TimetableCommitClassSchema);
const DeployRun = mongoose.model('DeployRun', DeployRunSchema);

module.exports = {
  TimetableCommit,
  TimetableCommitClass,
  DeployRun
};
