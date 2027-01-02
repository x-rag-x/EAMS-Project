const mongoose = require('mongoose');
const { Schema } = mongoose;
const { normalizeYearRange } = require('../utils/yearFormat');

// ── Sub-schemas ──

const PeriodSchema = new Schema({
  periodNumber: Number,
  number:       Number,
  start:        { type: String, maxlength: 64, trim: true },       // '08:30'
  end:          { type: String, maxlength: 64, trim: true },       // '09:15'
  label:        { type: String, maxlength: 120, trim: true },       // 'Period 1'
  isBreak:      { type: Boolean, default: false },
  breakType:    { type: String, default: 'None', maxlength: 64, trim: true },
  type:         { type: String, enum: ['period', 'break', 'lunch', 'tea', 'Interval'], default: 'period', maxlength: 64, trim: true }
}, { _id: false });

const GridSlotSchema = new Schema({
  day:            { type: String, maxlength: 64, trim: true },                                         // 'Monday'
  period:         Number,                                         // 1-9
  assignmentId:   { type: Schema.Types.ObjectId, ref: 'CurriculumAssignment' },
  subject:        { type: String, maxlength: 120, trim: true },
  subjectId:      { type: Schema.Types.ObjectId, ref: 'Subject', default: null },
  teacher:        { type: String, maxlength: 120, trim: true },
  teacherId:      { type: Schema.Types.ObjectId, ref: 'Teacher', default: null },
  teacherTrackId: { type: String, default: '', maxlength: 64, trim: true },
  room:           { type: String, maxlength: 64, trim: true },
  roomId:         { type: Schema.Types.ObjectId, ref: 'Room', default: null },
  kind:           { type: String, enum: ['single', 'double', 'lab', 'combined', 'activity', null], default: null, maxlength: 64, trim: true },
  pinned:         { type: Boolean, default: false },
  part:           { type: String, enum: ['single', 'theory', 'lab', null], default: null, maxlength: 64, trim: true },
  type:           { type: String, default: 'Theory', maxlength: 64, trim: true },
  combinedWith:   [{ type: String, maxlength: 500, trim: true }],
  isLab:          Boolean,
  span:           { type: Number, default: 1 },
  spanRootPeriod:    { type: Number, default: null },
  spanIndex:         { type: Number, default: 0 },
  isSpanContinuation: { type: Boolean, default: false },
  state:          { type: String, maxlength: 64, trim: true },
  activityId:     { type: Schema.Types.ObjectId, ref: 'SpecialActivity', default: null },
  activityLabel:  { type: String, default: '', maxlength: 120, trim: true },
  primaryClassId: { type: Schema.Types.ObjectId, ref: 'Class', default: null },
  primaryClassName: { type: String, default: '', maxlength: 120, trim: true },
  placementReason:   { type: String, default: '', maxlength: 500, trim: true },
  isPinned:          { type: Boolean, default: false },
  generatedBy:       { type: String, default: '', maxlength: 120, trim: true },
  combinedSessionId: { type: String, default: '', maxlength: 64, trim: true }
}, { _id: false });


// ── Core timetable slot record (individual teacher slots) ──

const TimetableSchema = new Schema({
  trackId:       { type: String, required: true, maxlength: 64, trim: true },                 // Teacher track identifier
  teacherName:   { type: String, required: true, maxlength: 120, trim: true },
  classId:       { type: Schema.Types.ObjectId, ref: 'Class', required: true },
  className:     { type: String, required: true, maxlength: 120, trim: true },
  subjectId:     { type: Schema.Types.ObjectId, ref: 'Subject', default: null },
  subjectName:   { type: String, default: '', maxlength: 120, trim: true },
  activityId:    { type: Schema.Types.ObjectId, ref: 'SpecialActivity', default: null },
  activityLabel: { type: String, default: '', maxlength: 120, trim: true },
  day:           { type: String, enum: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], required: true, maxlength: 64, trim: true },
  start:         { type: String, required: true, maxlength: 64, trim: true },                 // '08:30'
  end:           { type: String, required: true, maxlength: 64, trim: true },                 // '09:15'
}, { timestamps: true });


// ── Production section timetable (slots as Mixed object) ──

const SectionTimetableSchema = new Schema({
  classId:     { type: Schema.Types.ObjectId, ref: 'Class', required: true, unique: true },
  className:   { type: String, maxlength: 120, trim: true },
  deptId:      { type: Schema.Types.ObjectId, ref: 'Department' },
  deptName:    { type: String, maxlength: 64, trim: true },
  slots:       { type: Schema.Types.Mixed, default: {} },
  updatedBy:   { type: String, maxlength: 64, trim: true },
  headTrackId: { type: String, default: null, maxlength: 64, trim: true },
  prodTrackId: { type: String, default: null, maxlength: 64, trim: true }, // e.g. TR-PTT-0001, given when a push goes live
  headSeq:     { type: Number, default: 0 },
  headVersion: { type: Number, default: 1 },
  deployedAt:  { type: Date, default: null },
}, { timestamps: true });


// ── Timing set definitions ──

const TimingSetSchema = new Schema({
  code:              { type: String, maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },                           // 'SET_1'
  name:              { type: String, maxlength: 120, trim: true },                           // 'Timing Set 1 (Years I & IV)'
  applicableYears:   [{ type: Schema.Types.Mixed }],             // ['1', '4', 'I', 'IV']
  periods:           { type: [PeriodSchema], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'periods exceeds max length 200' } },
  morningBreakAfter: Number,
  lunchAfter:        Number,
  teaBreakAfter:     Number,
  isDefault:         { type: Boolean, default: false },
}, { timestamps: true });


// ── Building schema (campus building hierarchy) ──

const BuildingSchema = new Schema({
  name:      { type: String, required: true, trim: true, maxlength: 120 },
  subName:   { type: String, trim: true, default: '', maxlength: 120 },
  code:      { type: String, required: true, trim: true, uppercase: true, maxlength: 64, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
  type:      { type: String, enum: ['Academic', 'Laboratory', 'Administrative', 'Hostel', 'Sports', 'Other'], default: 'Academic', maxlength: 64, trim: true },
  campus:    { type: String, trim: true, default: 'Main Campus', maxlength: 64 },
  floors:    { type: Number, default: 1, min: 1, max: 50 },
  ip:        { type: String, trim: true, default: '', maxlength: 64 },
  status:    { type: String, enum: ['Active', 'Inactive'], default: 'Active', maxlength: 64, trim: true },
  latitude:  { type: Number, min: -90, max: 90 },
  longitude: { type: Number, min: -180, max: 180 },
}, { timestamps: true });

BuildingSchema.index({ code: 1, campus: 1 }, { unique: true });


// ── Room schema (campus room management & capacity validation) ──

const RoomSchema = new Schema({
  hallNo:           { type: String, required: true, trim: true, maxlength: 64 },
  name:             { type: String, trim: true, default: '', maxlength: 120 },
  category:         { type: String, enum: ['Room', 'Hall', 'Lab'], default: 'Room', maxlength: 64, trim: true },
  type:             { type: String, enum: ['Theory', 'Lab', 'Seminar', 'Workshop', 'Other'], default: 'Theory', maxlength: 64, trim: true },
  capacity:         { type: Number, required: true, min: 1, max: 2000 },
  buildingId:       { type: Schema.Types.ObjectId, ref: 'Building' },
  buildingName:     { type: String, default: '', maxlength: 120, trim: true },
  floor:            { type: Number, default: 0, min: 0, max: 50 },
  status:           { type: String, enum: ['Available', 'Reserved', 'Maintenance', 'Temporarily Unavailable', 'Inactive'], default: 'Available', maxlength: 64, trim: true },
  deptId:           { type: Schema.Types.ObjectId, ref: 'Department' },
  deptName:         { type: String, default: '', maxlength: 64, trim: true },
  ipAddress:        { type: String, trim: true, default: '', maxlength: 500 },
  wifiSpeed:        { type: String, trim: true, default: '150 Mbps', maxlength: 64 },
  mobileSpeed:      { type: String, trim: true, default: '5G', maxlength: 64 },
  incharge:         {
    name:  { type: String, default: '', maxlength: 120, trim: true },
    email: { type: String, default: '', maxlength: 254, trim: true, lowercase: true, match: /^(?:$|[^\s@]+@[^\s@]+\.[^\s@]+)$/ },
    phone: { type: String, default: '', maxlength: 64, trim: true },
  },
  workstationsCount:{ type: Number, default: 0 },
  labStatus:        { type: String, enum: ['Available', 'In-Use', 'Maintenance'], default: 'Available', maxlength: 64, trim: true },
  bookings:         { type: [{
    bookingId: { type: String, required: true, maxlength: 64, trim: true },
    title:     { type: String, required: true, maxlength: 120, trim: true },
    organizer: { type: String, default: '', maxlength: 120, trim: true },
    date:      { type: Date, required: true },
    startTime: { type: String, required: true, maxlength: 64, trim: true },
    endTime:   { type: String, required: true, maxlength: 64, trim: true },
    status:    { type: String, enum: ['Confirmed', 'Pending', 'Cancelled'], default: 'Confirmed', maxlength: 64, trim: true },
    notes:     { type: String, default: '', maxlength: 2000, trim: true },
    bookedBy:  { type: String, default: '', maxlength: 120, trim: true },
    bookedAt:  { type: Date, default: Date.now }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'bookings exceeds max length 2000' } },
  latitude:         { type: Number, min: -90, max: 90 },
  longitude:        { type: Number, min: -180, max: 180 },
  locationAccuracy: { type: Number, min: 0 },
  geofenceRadius:   { type: Number, default: 50, min: 5, max: 1000 },
  capacityHistory:  { type: [{
    oldCapacity: Number,
    newCapacity: Number,
    changedBy:   { type: String, maxlength: 120, trim: true },
    changedAt:   { type: Date, default: Date.now },
    reason:      { type: String, maxlength: 500, trim: true },
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'capacityHistory exceeds max length 2000' } },
  statusHistory:    { type: [{
    oldStatus: { type: String, maxlength: 64, trim: true },
    newStatus: { type: String, maxlength: 64, trim: true },
    changedBy: { type: String, maxlength: 120, trim: true },
    changedAt: { type: Date, default: Date.now },
    reason:    { type: String, maxlength: 500, trim: true },
    affectedSlots: Number,
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'statusHistory exceeds max length 2000' } },
}, { timestamps: true });

RoomSchema.index({ buildingId: 1, floor: 1, hallNo: 1 }, { unique: true });
RoomSchema.index({ status: 1 });
RoomSchema.index({ type: 1 });
RoomSchema.index({ capacity: 1 });
RoomSchema.index({ buildingId: 1 });
RoomSchema.index({ deptId: 1 });


// ── SmartBoard schema (board registry - physical layer) ──

const SmartBoardSchema = new Schema({
  boardName:       { type: String, required: true, trim: true, maxlength: 120 },
  deviceId:        { type: String, required: true, unique: true, trim: true, maxlength: 64 },
  buildingId:      { type: Schema.Types.ObjectId, ref: 'Building' },
  roomId:          { type: Schema.Types.ObjectId, ref: 'Room' },
  lastRoomId:      { type: Schema.Types.ObjectId, ref: 'Room', default: null },
  status:          { type: String, enum: ['Awaiting', 'Active', 'Inactive', 'Maintenance', 'Disabled'], default: 'Active', maxlength: 64, trim: true },
  firmwareVersion: { type: String, default: '', maxlength: 64, trim: true },
  registeredAt:    { type: Date, default: Date.now },
  registeredBy:    { type: String, maxlength: 64, trim: true },
  assignmentHistory: { type: [{
    roomId:     Schema.Types.ObjectId,
    roomHallNo: { type: String, maxlength: 64, trim: true },
    assignedBy: { type: String, maxlength: 120, trim: true },
    assignedAt: { type: Date, default: Date.now },
    removedAt:  Date,
    reason:     { type: String, maxlength: 500, trim: true },
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'assignmentHistory exceeds max length 2000' } },
  // ── Plan 2: Board Integration Fields ──
  boardApiKey:     { type: String, default: '', maxlength: 64, trim: true, select: false }, // Deprecated plaintext field (kept select:false for migration compatibility)
  boardApiKeyHash: { type: String, default: '', maxlength: 128, trim: true, select: false }, // HMAC-SHA256 hash of device key (L4)
  connectionStatus: { type: String, enum: ['Connected', 'Disconnected', 'Reconnecting', 'Unauthorized', 'Maintenance'], default: 'Disconnected', maxlength: 64, trim: true },
  currentIp:       { type: String, default: '', maxlength: 64, trim: true },
  ipType:          { type: String, enum: ['IPv4', 'IPv6', ''], default: '', maxlength: 64, trim: true },
  networkStatus:   { type: String, enum: ['online', 'offline', 'degraded', ''], default: 'offline', maxlength: 64, trim: true },
  lastConnectedAt: Date,
  lastSeenAt:      Date,
  lastHeartbeatAt: Date,
  ipHistory: { type: [{
    ip:         { type: String, maxlength: 64, trim: true },
    ipType:     { type: String, maxlength: 64, trim: true },
    detectedAt: { type: Date, default: Date.now },
    userAgent:  { type: String, maxlength: 2048, trim: true },
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'ipHistory exceeds max length 2000' } },
  telemetry: {
    screenWidth:      { type: Number, min: 0, max: 16384 },
    screenHeight:     { type: Number, min: 0, max: 16384 },
    viewportWidth:    { type: Number, min: 0, max: 16384 },
    viewportHeight:   { type: Number, min: 0, max: 16384 },
    devicePixelRatio: { type: Number, min: 0.1, max: 16 },
    userAgent:        { type: String, default: '', maxlength: 256, trim: true },
    uptimeSeconds:    { type: Number, min: 0, max: 315360000 }
  },
  pairingCode: { type: String, trim: true, default: '', maxlength: 64, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
  pairingCodeExpiresAt: { type: Date, default: null },
}, { timestamps: true });

SmartBoardSchema.index({ roomId: 1 });
SmartBoardSchema.index({ connectionStatus: 1 });
SmartBoardSchema.index({ boardApiKey: 1 });
SmartBoardSchema.index({ pairingCode: 1 });


// ── Curriculum assignment (subject → teacher → class mapping for auto-generation) ──

const CurriculumAssignmentSchema = new Schema({
  classId:          { type: Schema.Types.ObjectId, ref: 'Class', required: true },
  subjectId:        { type: Schema.Types.ObjectId, ref: 'Subject' },
  subjectShortName: { type: String, maxlength: 120, trim: true },
  staffId:          { type: Schema.Types.ObjectId, ref: 'User' },
  staffName:        { type: String, maxlength: 120, trim: true },
  credits:          Number,
  periodsPerWeek:   { type: Number, min: 1 },
  preferredPeriods: [Number],
  roomPreference:   { type: String, maxlength: 64, trim: true },
  component:        { type: String, enum: ['theory', 'lab', 'both'], default: 'both', maxlength: 64, trim: true },
  reason:           { type: String, default: '', maxlength: 500, trim: true },
}, { timestamps: true });


// ── Semester template (master grid per class — draft/published/archived) ──

const SemesterTemplateSchema = new Schema({
  classId:      { type: Schema.Types.ObjectId, ref: 'Class', required: true },
  timingSetId:  { type: Schema.Types.ObjectId, ref: 'TimingSet' },
  academicYear: { type: String, trim: true, set: v => normalizeYearRange(v), maxlength: 64 },
  semester:     { type: String, maxlength: 64, trim: true },
  status:       { type: String, enum: ['draft', 'pending_approval', 'approved', 'published', 'archived'], default: 'draft', maxlength: 64, trim: true },
  grid:         { type: [GridSlotSchema], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'grid exceeds max length 2000' } },
  version:      { type: Number, default: 1 },
  versionName:  { type: String, default: '', maxlength: 64, trim: true },
  publishedAt:  Date,
  publishedBy:  { type: String, maxlength: 120, trim: true },
}, { timestamps: true });

SemesterTemplateSchema.index({ classId: 1, academicYear: 1, semester: 1, status: 1 });


// ── Week instance (per-week snapshot of a semester template) ──

const WeekInstanceSchema = new Schema({
  semesterTemplateId: { type: Schema.Types.ObjectId, ref: 'SemesterTemplate', required: true },
  weekStartDate:      Date,
  status:             { type: String, enum: ['Generated', 'Modified', 'Published', 'Locked'], default: 'Generated', maxlength: 64, trim: true },
  modifiedSlots:      { type: [GridSlotSchema], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'modifiedSlots exceeds max length 2000' } },
}, { timestamps: true });


// ── Day-level overrides (cancel, substitute, room change, holiday) ──

const OverrideSchema = new Schema({
  date:         Date,
  classId:      { type: Schema.Types.ObjectId, ref: 'Class' },
  period:       Number,
  periodNumber: Number,
  type:         { type: String, enum: ['cancelled', 'substitute', 'room_change', 'holiday'], required: true, maxlength: 64, trim: true },
  originalSlot: Schema.Types.Mixed,
  newSlot:      Schema.Types.Mixed,
  reason:       { type: String, maxlength: 500, trim: true },
  approvedBy:   { type: String, maxlength: 120, trim: true },
  requestId:    { type: String, maxlength: 64, trim: true },
  source: {
    type:      { type: String, enum: ['FACULTY_LEAVE', 'EMERGENCY', 'HOD_ASSIGN', 'MANUAL', 'SWAP', 'EVENT'], default: 'MANUAL', maxlength: 64, trim: true },
    requestId: { type: String, default: '', maxlength: 64, trim: true }
  },
  status: {
    type: String,
    enum: ['tentative', 'confirmed', 'released', 'cancelled'],
    default: 'confirmed', maxlength: 64, trim: true
  },
  assignedBy: {
    trackId: { type: String, default: '', maxlength: 64, trim: true },
    role:    { type: String, enum: ['teacher', 'hod', 'ttc', 'principal', 'admin'], default: 'admin', maxlength: 64, trim: true }
  },
  originalTeacher: {
    trackId: { type: String, default: '', maxlength: 64, trim: true },
    name:    { type: String, default: '', maxlength: 120, trim: true }
  },
  substituteTeacher: {
    trackId: { type: String, default: '', maxlength: 64, trim: true },
    name:    { type: String, default: '', maxlength: 120, trim: true }
  }
}, { timestamps: true });

OverrideSchema.index({ classId: 1, date: 1, period: 1 });
OverrideSchema.index({ status: 1, date: 1 });
OverrideSchema.index({ 'substituteTeacher.trackId': 1, date: 1 });


// ── Version history & verification (development drafts and production snapshots) ──

const TimetableVersionSchema = new Schema({
  semesterTemplateId:  { type: Schema.Types.ObjectId, ref: 'SemesterTemplate' },
  classId:             { type: Schema.Types.ObjectId, ref: 'Class' },
  className:           { type: String, default: '', maxlength: 120, trim: true },
  type:                { type: String, enum: ['development', 'production'], default: 'development', maxlength: 64, trim: true },
  version:             { type: Number, default: 1 },
  versionName:         { type: String, default: '', maxlength: 64, trim: true },
  label:               { type: String, maxlength: 120, trim: true },
  changeSummary:       { type: String, maxlength: 500, trim: true },
  snapshot:            Schema.Types.Mixed,
  status:              { type: String, enum: ['draft', 'pending_approval', 'approved', 'published', 'rejected', 'archived', 'withdrawn'], default: 'draft', maxlength: 64, trim: true },
  publishedBy:         { type: String, maxlength: 120, trim: true },
  publishedAt:         Date,
  savedBy:             { type: String, maxlength: 120, trim: true },
  savedByTeacherId:    { type: Schema.Types.ObjectId, ref: 'Teacher' },
  savedByTrackId:      { type: String, maxlength: 64, trim: true },
  commitTrackId:       { type: String, default: '', maxlength: 64, trim: true },
  effectiveDate:       { type: Date, default: null },
  effectiveDateKey:    { type: String, default: '', maxlength: 64, trim: true },
  termId:              { type: String, default: null, maxlength: 64, trim: true },
  sourceDevVersion:    { type: Number, default: 1 },
  approvingHods:       [{
    hodId:             { type: Schema.Types.ObjectId, ref: 'Teacher' },
    hodName:           { type: String, default: '', maxlength: 120, trim: true },
    deptName:          { type: String, default: '', maxlength: 64, trim: true },
    decidedAt:         { type: Date, default: null }
  }],
  verificationStatus:  { type: String, enum: ['none', 'pending', 'approved', 'rejected', 'withdrawn'], default: 'none', maxlength: 64, trim: true },
  verificationRequest: {
    requestedBy:          { type: String, maxlength: 120, trim: true },
    requestedByTeacherId: { type: Schema.Types.ObjectId, ref: 'Teacher' },
    requestedByTrackId:   { type: String, maxlength: 64, trim: true },
    requestedByEmail:     { type: String, maxlength: 254, trim: true, lowercase: true, match: /^(?:$|[^\s@]+@[^\s@]+\.[^\s@]+)$/ },
    requestedByRole:      { type: String, maxlength: 64, trim: true },
    requestedAt:          Date,
    notes:                { type: String, maxlength: 2000, trim: true },
    hodId:                { type: Schema.Types.ObjectId, ref: 'User' },
    hodName:              { type: String, maxlength: 120, trim: true },
    approvedBy:           { type: String, maxlength: 120, trim: true },
    approvedAt:           Date,
    comment:              { type: String, maxlength: 2000, trim: true },
    withdrawnBy:          { type: String, maxlength: 120, trim: true },
    withdrawnByTeacherId: { type: Schema.Types.ObjectId, ref: 'Teacher' },
    withdrawnByTrackId:   { type: String, maxlength: 64, trim: true },
    withdrawnAt:          Date,
    withdrawnReason:      { type: String, maxlength: 500, trim: true }
  },
}, { timestamps: true });

TimetableVersionSchema.index({ classId: 1, type: 1, version: -1 });
TimetableVersionSchema.index({ status: 1 });
TimetableVersionSchema.index({ verificationStatus: 1 });


// ── Substitution requests (teacher leave substitution workflow) ──

const SubstitutionRequestSchema = new Schema({
  leaveRequestId:      { type: String, maxlength: 64, trim: true },
  teacherId:           { type: String, maxlength: 64, trim: true },
  teacherName:         { type: String, maxlength: 120, trim: true },
  date:                Date,
  affectedSlots:       [Schema.Types.Mixed],
  candidateSubstitutes: [Schema.Types.Mixed],
  assignedSubstitutes:  [Schema.Types.Mixed],
  status:              { type: String, enum: ['pending', 'approved', 'rejected', 'cancelled'], default: 'pending', maxlength: 64, trim: true },
  approvedBy:          { type: String, maxlength: 120, trim: true },
  reason:              { type: String, maxlength: 500, trim: true },
}, { timestamps: true });


// ── Layout presets (saved scheduling configurations) ──

const LayoutPresetSchema = new Schema({
  name:              { type: String, required: true, trim: true, maxlength: 120 },
  description:       { type: String, maxlength: 2000, trim: true },
  workingDays:       [{ type: String, maxlength: 64, trim: true }],
  defaultLabDuration: { type: Number, default: 3 },
  defaultRoomType:   { type: String, maxlength: 64, trim: true },
  timingSet:         { type: String, maxlength: 64, trim: true },
  preferredSubjects: [{ type: String, maxlength: 120, trim: true }],
  grid:              { type: [GridSlotSchema], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'grid exceeds max length 2000' } },
  isStructuralTemplate: { type: Boolean, default: false },
  createdBy:         { type: String, maxlength: 120, trim: true },
  version:           { type: Number, default: 1 },
}, { timestamps: true });


// ── Day instances (resolved authoritative per-date daily schedule) ──

const DayInstanceSchema = new Schema({
  classId:             { type: Schema.Types.ObjectId, ref: 'Class', required: true },
  date:                { type: String, required: true, maxlength: 64, trim: true }, // 'YYYY-MM-DD'
  day:                 { type: String, required: true, maxlength: 64, trim: true },
  semesterTemplateId:  { type: Schema.Types.ObjectId, ref: 'SemesterTemplate' },
  weekInstanceId:      { type: Schema.Types.ObjectId, ref: 'WeekInstance' },
  isHoliday:           { type: Boolean, default: false },
  holidayReason:       { type: String, default: '', maxlength: 500, trim: true },
  timetableTrackId:    { type: String, default: null, maxlength: 64, trim: true },
  slots: { type: [{
    period:                   Number,
    span:                     { type: Number, default: 1 },
    subject:                  { type: String, maxlength: 120, trim: true },
    subjectCode:              { type: String, maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
    teacher:                  { type: String, maxlength: 120, trim: true },
    teacherId:                { type: Schema.Types.ObjectId, ref: 'Teacher' },
    teacherTrackId:           { type: String, maxlength: 64, trim: true },
    room:                     { type: String, maxlength: 64, trim: true },
    roomId:                   { type: Schema.Types.ObjectId, ref: 'Room' },
    isLab:                    Boolean,
    isCancelled:              Boolean,
    isSubstituted:            Boolean,
    substituteTeacher:        { type: String, maxlength: 120, trim: true },
    substituteTeacherTrackId: { type: String, maxlength: 64, trim: true },
    overrideId:               { type: Schema.Types.ObjectId, ref: 'Override' },
    activityId:               { type: Schema.Types.ObjectId, ref: 'SpecialActivity', default: null },
    activityLabel:            { type: String, default: '', maxlength: 120, trim: true },
    note:                     { type: String, maxlength: 2000, trim: true }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'slots exceeds max length 2000' } },
  resolvedAt:          { type: Date, default: Date.now },
  resolvedBy:          { type: String, maxlength: 120, trim: true }
}, { timestamps: true });
DayInstanceSchema.index({ classId: 1, date: 1 }, { unique: true });


// ── Exports ──

const OverrideModel = mongoose.model('Override', OverrideSchema);

module.exports = {
  Timetable:              mongoose.model('Timetable', TimetableSchema),
  SectionTimetable:       mongoose.model('SectionTimetable', SectionTimetableSchema),
  TimingSet:              mongoose.model('TimingSet', TimingSetSchema),
  Building:               mongoose.model('Building', BuildingSchema),
  Room:                   mongoose.model('Room', RoomSchema),
  SmartBoard:             mongoose.model('SmartBoard', SmartBoardSchema),
  CurriculumAssignment:   mongoose.model('CurriculumAssignment', CurriculumAssignmentSchema),
  SemesterTemplate:       mongoose.model('SemesterTemplate', SemesterTemplateSchema),
  WeekInstance:           mongoose.model('WeekInstance', WeekInstanceSchema),
  Override:               OverrideModel,
  TimetableDayOverride:   OverrideModel,
  TimetableVersion:       mongoose.model('TimetableVersion', TimetableVersionSchema),
  SubstitutionRequest:    mongoose.model('SubstitutionRequest', SubstitutionRequestSchema),
  LayoutPreset:           mongoose.model('LayoutPreset', LayoutPresetSchema),
  DayInstance:            mongoose.model('DayInstance', DayInstanceSchema),
};