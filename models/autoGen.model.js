const mongoose = require('mongoose');
const AutoGenShared = require('../public/js/shared/autogen.shared');

// AutoGenDraft — named snapshot of the development workspace
const AutoGenDraftSchema = new mongoose.Schema({
  trackId:              { type: String, required: true, unique: true, maxlength: 64, trim: true },
  name:                 { type: String, required: true, trim: true, maxlength: 120 },
  batch:                { type: String, required: true, trim: true, maxlength: 64 },
  deptId:               { type: mongoose.Schema.Types.ObjectId, ref: 'Department' },
  deptName:             { type: String, default: '', maxlength: 64, trim: true },
  saturdayMode:         { type: String, enum: ['separate', 'copy_weekday', 'Mode 1', 'Mode 2'], default: 'Mode 1', maxlength: 64, trim: true },
  pinnedWeekday:        { type: String, enum: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', ''], default: '', maxlength: 64, trim: true },
  productionSnapshotAt: { type: Date, default: null },
  contents:             { type: mongoose.Schema.Types.Mixed, default: {} }, // classId -> grid
  status:               { type: String, enum: ['active', 'saved', 'archived'], default: 'active', maxlength: 64, trim: true },
  savedBy:              { type: String, default: '', maxlength: 120, trim: true },
  isAutoGenDraft:       { type: Boolean, default: true },
}, { timestamps: true });

AutoGenDraftSchema.index({ deptId: 1, batch: 1 });
AutoGenDraftSchema.index({ status: 1 });

// AutoGenRun — single run attempt record (supports both legacy and v2 worker pipeline)
const AutoGenClassOptionSchema = new mongoose.Schema({
  option:             { type: Number, enum: [1, 2, 3], required: true },
  legacy:             { type: Boolean, default: false },
  state:              { type: String, enum: ['valid', 'partial', 'identical', 'failed'], default: 'valid', maxlength: 32, trim: true },
  identicalToOption1: { type: Boolean, default: false },
  diversityPct:       { type: Number, default: 0 },
  hardViolationCount: { type: Number, default: 0 },
  unplacedCount:      { type: Number, default: 0 },
  prefScore:          { type: Number, default: 0 },
  changesCount:       { type: Number, default: 0 },
  warnings:           { type: [mongoose.Schema.Types.Mixed], default: [] },
  unplaced:           { type: [mongoose.Schema.Types.Mixed], default: [] },
  diffSummary:        { type: mongoose.Schema.Types.Mixed, default: null },
  grid:               { type: mongoose.Schema.Types.Mixed, default: null },
}, { _id: false });

const AutoGenClassResultSchema = new mongoose.Schema({
  classId:      { type: mongoose.Schema.Types.ObjectId, ref: 'Class', required: true },
  className:    { type: String, default: '', maxlength: 120, trim: true },
  batch:        { type: String, default: '', maxlength: 64, trim: true },
  chosenOption: { type: Number, enum: [1, 2, null], default: null },
  seed:         { type: String, default: '', maxlength: 64, trim: true },
  options:      { type: [AutoGenClassOptionSchema], default: [] },
}, { _id: false });

const AutoGenRunSchema = new mongoose.Schema({
  trackId:        { type: String, required: true, unique: true, maxlength: 64, trim: true },
  draftId:        { type: mongoose.Schema.Types.ObjectId, ref: 'AutoGenDraft' },
  deptId:         { type: mongoose.Schema.Types.ObjectId, ref: 'Department' },
  batch:          { type: String, default: '', maxlength: 64, trim: true },
  mode:           { type: String, enum: ['improve', 'whole_batch', 'single_class', 'fill_gaps', 'repair', 'batch', 'single'], default: 'whole_batch', maxlength: 64, trim: true },
  legacy:         { type: Boolean, default: false },
  legacyMode:     { type: String, default: '', maxlength: 64, trim: true },
  strategy:       { type: String, enum: ['overwrite', 'fix'], default: 'overwrite', maxlength: 64, trim: true },
  staffingMode:   { type: String, enum: ['keep', 'restaff', null], default: null, maxlength: 64, trim: true },
  repairTarget:   { type: mongoose.Schema.Types.Mixed, default: null },
  seed:           { type: String, default: '', maxlength: 64, trim: true },
  scope:          { type: String, enum: ['batch', 'single_class'], default: 'batch', maxlength: 64, trim: true },
  targetClassId:     { type: mongoose.Schema.Types.ObjectId, ref: 'Class', default: null },
  targetClassIds:    [{ type: mongoose.Schema.Types.ObjectId, ref: 'Class' }],
  referenceClassIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Class' }],
  workspaceId:    { type: mongoose.Schema.Types.ObjectId, ref: 'TimetableWorkspace', default: null },
  effort:         { type: String, enum: ['quick', 'standard', 'thorough'], default: 'thorough', maxlength: 64, trim: true },
  saturdayMode:   { type: String, enum: ['separate', 'copy_weekday', 'Mode 1', 'Mode 2'], default: 'Mode 1', maxlength: 64, trim: true },
  timeBudget:     { type: String, enum: [...AutoGenShared.TIME_BUDGETS], default: 'auto', maxlength: 16, trim: true },
  timeBudgetMs:   { type: Number, default: 60000 },
  conditions:     [{ type: String, enum: [...AutoGenShared.ALL_RUN_CONDITION_IDS], maxlength: 32, trim: true }],
  subjectSetConfirmed: { type: Boolean, default: false },
  combinedGroups: { type: mongoose.Schema.Types.Mixed, default: [] },
  pinnedOrder:    [{ type: mongoose.Schema.Types.ObjectId, ref: 'Class' }],
  status:         { type: String, enum: ['pending', 'queued', 'running', 'completed', 'partial', 'stopped', 'failed'], default: 'pending', maxlength: 64, trim: true },
  activeKey:      { type: String, default: null, maxlength: 120, trim: true },
  runnerSlot:     { type: Number, default: null },
  nodeId:         { type: String, default: '', maxlength: 120, trim: true },
  bootId:         { type: String, default: '', maxlength: 64, trim: true },
  seq:            { type: Number, default: 0 },
  heartbeatAt:    { type: Date, default: null },
  queuedAt:       { type: Date, default: null },
  queuePosition:  { type: Number, default: 0 },
  startedAt:      { type: Date, default: null },
  completedAt:    { type: Date, default: null },
  stopRequested:  { type: Boolean, default: false },
  stopRequestedAt:{ type: Date, default: null },
  stoppedBy:      { type: String, default: '', maxlength: 120, trim: true },
  attempts:       { type: Number, default: 0 },
  bestScore:      { type: Number, default: null },
  unplaced:       { type: [mongoose.Schema.Types.Mixed], default: [] },
  proposedMoves:  { type: [mongoose.Schema.Types.Mixed], default: [] },
  rejectedVersions: { type: [mongoose.Schema.Types.Mixed], default: [] },
  topVersions:    { type: [{
    versionIndex: { type: Number, default: 0 },
    seed:         { type: String, maxlength: 64, trim: true },
    settings:     mongoose.Schema.Types.Mixed,
    score:        Number,
    scorecard:    mongoose.Schema.Types.Mixed,
    grid:         mongoose.Schema.Types.Mixed
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'topVersions exceeds max length 2000' } },
  startedBy:       { type: String, required: true, maxlength: 120, trim: true },
  startedByUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  startedByEmail:  { type: String, default: '', maxlength: 200, trim: true },
  baseVersions: {
    type: [{
      classId:         { type: mongoose.Schema.Types.ObjectId, ref: 'Class' },
      className:       { type: String, default: '', maxlength: 120, trim: true },
      draftRevision:   { type: Number, default: 0 },
      prodHeadTrackId: { type: String, default: '', maxlength: 64, trim: true },
    }],
    default: []
  },
  preflightSummary: { type: mongoose.Schema.Types.Mixed, default: null },
  telemetry: {
    phase:          { type: String, enum: ['queued', 'snapshotting', 'fixing', 'placing', 'checking', 'reassigning', 'diversifying', 'finalizing', 'done', 'stopped', 'failed'], default: 'queued', maxlength: 32, trim: true },
    iteration:      { type: Number, default: 0 },
    maxAttempts:    { type: Number, default: 12 },
    bestIteration:  { type: Number, default: 0 },
    bestUnplacedPeriods: { type: Number, default: 0 },
    totalPlaced:    { type: Number, default: 0 },
    totalTarget:    { type: Number, default: 0 },
    hardViolations: { type: Number, default: 0 },
    prefScore:      { type: Number, default: 0 },
    elapsedMs:      { type: Number, default: 0 },
    message:        { type: String, default: '', maxlength: 300, trim: true },
    recentEvents: {
      type: [{
        seq:   Number,
        at:    { type: Date, default: Date.now },
        phase: { type: String, maxlength: 32, trim: true },
        msg:   { type: String, maxlength: 300, trim: true },
      }],
      default: [],
      validate: { validator: v => !Array.isArray(v) || v.length <= 25, message: 'recentEvents exceeds max length 25' }
    }
  },
  classResults: { type: [AutoGenClassResultSchema], default: [] },
  optionWorkspaces: {
    option1WorkspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'TimetableWorkspace', default: null },
    option2WorkspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'TimetableWorkspace', default: null },
    option1TrackId:     { type: String, default: '', maxlength: 64, trim: true },
    option2TrackId:     { type: String, default: '', maxlength: 64, trim: true },
    syncedAt:           { type: Date, default: null }
  },
  applyState: {
    status:       { type: String, enum: ['idle', 'applying', 'applied', 'failed'], default: 'idle', maxlength: 32, trim: true },
    lockToken:    { type: String, default: '', maxlength: 64, trim: true },
    startedAt:    { type: Date, default: null },
    appliedAt:    { type: Date, default: null },
    appliedBy:    { type: String, default: '', maxlength: 120, trim: true },
    checkpointId: { type: String, default: '', maxlength: 64, trim: true },
    appliedRevisions: { type: mongoose.Schema.Types.Mixed, default: null }, // classId -> draft revision right after apply
    error:        { type: String, default: '', maxlength: 500, trim: true },
  },
  notifications: {
    claimedAt:  { type: Date, default: null },
    claimToken: { type: String, default: '', maxlength: 64, trim: true },
    inApp: {
      status:         { type: String, enum: ['pending', 'sent', 'failed'], default: 'pending', maxlength: 24, trim: true },
      sentAt:         { type: Date, default: null },
      notificationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Notification', default: null },
      error:          { type: String, default: '', maxlength: 300, trim: true },
    },
    email: {
      status: { type: String, enum: ['pending', 'sent', 'simulated', 'failed', 'skipped'], default: 'pending', maxlength: 24, trim: true },
      sentAt: { type: Date, default: null },
      to:     { type: String, default: '', maxlength: 200, trim: true },
      error:  { type: String, default: '', maxlength: 300, trim: true },
    }
  },
  log:            { type: [{ at: { type: Date, default: Date.now }, msg: { type: String, maxlength: 500, trim: true } }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'log exceeds max length 2000' } },
}, { timestamps: true });

AutoGenRunSchema.index({ deptId: 1, batch: 1, status: 1 });
AutoGenRunSchema.index({ workspaceId: 1, createdAt: -1 });
AutoGenRunSchema.index({ status: 1, nodeId: 1, heartbeatAt: 1 });
AutoGenRunSchema.index(
  { activeKey: 1 },
  { unique: true, partialFilterExpression: { activeKey: { $type: 'string' } } }
);
AutoGenRunSchema.index(
  { runnerSlot: 1 },
  { unique: true, partialFilterExpression: { runnerSlot: { $type: 'number' } } }
);

// HallShift — hall conflict requests raised by exam overlap
const HallShiftSchema = new mongoose.Schema({
  trackId:          { type: String, required: true, unique: true, maxlength: 64, trim: true },
  examId:           { type: mongoose.Schema.Types.ObjectId, ref: 'Exam', required: true },
  date:             { type: String, required: true, maxlength: 64, trim: true },
  session:          { type: String, enum: ['FN', 'AN'], required: true, maxlength: 64, trim: true },
  classId:          { type: mongoose.Schema.Types.ObjectId, ref: 'Class' },
  className:        { type: String, default: '', maxlength: 120, trim: true },
  currentHallId:    { type: mongoose.Schema.Types.ObjectId, ref: 'Room', default: null },
  currentHall:      { type: String, default: '', maxlength: 64, trim: true },
  suggestedHalls:   { type: [{
    hallId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Room' },
    hallName: { type: String, maxlength: 64, trim: true },
    capacity: Number
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'suggestedHalls exceeds max length 200' } },
  status:           { type: String, enum: ['pending', 'accepted', 'released'], default: 'pending', maxlength: 64, trim: true },
  acceptedBy:       { type: String, default: '', maxlength: 120, trim: true },
  acceptedAt:       { type: Date, default: null },
  notifiedTeachers: [{ type: String, maxlength: 120, trim: true }],
  notifiedStudents: [{ type: String, maxlength: 120, trim: true }],
}, { timestamps: true });

HallShiftSchema.index({ examId: 1, date: 1 });
HallShiftSchema.index({ status: 1 });

// AutoGenSession — tracks wizard progress per trackId (normal DB JSON + integrity SHA-256 hash)
const AutoGenSessionSchema = new mongoose.Schema({
  trackId:    { type: String, required: true, unique: true, maxlength: 64, trim: true },
  userId:     { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  deptId:     { type: mongoose.Schema.Types.ObjectId, ref: 'Department', default: null },
  runTrackId: { type: String, default: '', maxlength: 64, trim: true },
  runId:      { type: mongoose.Schema.Types.ObjectId, ref: 'AutoGenRun', default: null },
  stateHash:  { type: String, default: '', maxlength: 128, trim: true },
  step:       { type: Number, default: 1, min: 1, max: 5 },
  state:      { type: mongoose.Schema.Types.Mixed, default: {} },
  status:     { type: String, enum: ['active', 'saved', 'archived'], default: 'active', maxlength: 32, trim: true },
}, { timestamps: true });

AutoGenSessionSchema.index({ userId: 1, updatedAt: -1 });
AutoGenSessionSchema.index({ runTrackId: 1 });

module.exports = {
  AutoGenDraft:   mongoose.model('AutoGenDraft', AutoGenDraftSchema),
  AutoGenRun:     mongoose.model('AutoGenRun', AutoGenRunSchema),
  AutoGenSession: mongoose.model('AutoGenSession', AutoGenSessionSchema),
  HallShift:      mongoose.model('HallShift', HallShiftSchema),
  ...AutoGenShared,
};
