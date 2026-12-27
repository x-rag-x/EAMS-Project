const mongoose = require('mongoose');
const { normalizeYearRange, toBatchTrackId } = require('../utils/yearFormat');

// Teacher user schema definition
const TeacherSchema = new mongoose.Schema({
  fullName:     { type: String, required: true, trim: true, maxlength: 120 },
  firstName:    { type: String, default: '', trim: true, maxlength: 120 },
  lastName:     { type: String, trim: true, default: null, maxlength: 120 },
  trackId:      { type: String, required: true, unique: true, trim: true, maxlength: 64 },
  gender:           { type: String, enum: ['female', 'male', 'other', 'unspecified', 'Female', 'Male'], default: 'unspecified', maxlength: 64, trim: true },
  bootstrapPending: { type: Boolean, default: false },
  isDefaultPassword: { type: Boolean, default: false },
  firstBootAt:      { type: Date, default: null },
  employeeNo:   { type: String, default: '', trim: true, maxlength: 64 },
  department:   { type: String, default: '', trim: true, maxlength: 64 },
  deptId:       { type: mongoose.Schema.Types.ObjectId, ref: 'Department', default: null },
  deptCode:     { type: String, default: '', trim: true, uppercase: true, maxlength: 64, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
  designation:  { type: String, default: '', trim: true, maxlength: 120 },
  workloadOverride: {
    minPerWeek: { type: Number, default: null, min: 0, max: 60 },
    maxPerWeek: { type: Number, default: null, min: 0, max: 60 },
    maxPerDay:  { type: Number, default: null, min: 0, max: 12 },
    maxInRow:   { type: Number, default: null, min: 0, max: 12 },
    floorLoad:  { type: Number, default: null, min: 0, max: 60 },
  },
  leaveBalanceOverride: {
    casualLeave:     { type: Number, default: null, min: 0, max: 365 },
    medicalLeave:    { type: Number, default: null, min: 0, max: 365 },
    earnedLeave:     { type: Number, default: null, min: 0, max: 365 },
    remainingLeaves: { type: Number, default: null, min: 0, max: 365 },
    updatedBy:       { type: String, default: '', maxlength: 120, trim: true },
    updatedAt:       { type: Date, default: null }
  },
  displayName:  { type: String, default: '', trim: true, maxlength: 160 },
  email:        { type: String, default: '', lowercase: true, trim: true, set: v => (v ? String(v).replace(/\s+/g, '').toLowerCase() : ''), maxlength: 254, match: /^(?:$|[^\s@]+@[^\s@]+\.[^\s@]+)$/ },
  username:     { type: String, required: true, unique: true, trim: true, lowercase: true, set: v => (v ? String(v).replace(/\s+/g, '').toLowerCase() : ''), maxlength: 120 },
  password:     { type: String, required: true, select: false, maxlength: 256 },

  specials: { type: [{
    option:     { 
      type: String, 
      enum: [
        'isAdmin', 'isPrincipal', 'isHod', 'isClassAdvisor',
        'isTimeTableCoordinator', 'isExamCoordinator', 'isPlacementCoordinator', 'isWarden',
        'HodDeptTrackId', 'ClassAdvisorTrackId', 'TTDeptTrackId',
        'isSecondaryHod', 'isSecondaryTimeTableCoordinator', 'isSecondaryClassAdvisor',
        'SecondaryHodDeptTrackId', 'SecondaryClassAdvisorTrackId', 'SecondaryTTDeptTrackId'
      ], maxlength: 64, trim: true
    },
    key:        { type: String, default: '', trim: true, maxlength: 64 },
    value:      { type: mongoose.Schema.Types.Mixed, default: true },
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'specials exceeds max length 200' } },

  pageRights: {
    type: mongoose.Schema.Types.Mixed,
    default: () => ({ accessRole: 'none', version: 0, grants: [] })
  },

  accessVersion: { type: Number, default: 0 },

  responsibilities: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Responsibility' }],

  strongSubjects: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Subject' }],
  unavailableSlots: { type: [{
    day: { type: String, enum: ['Mon','Tue','Wed','Thu','Fri','Sat'], maxlength: 64, trim: true },
    period: { type: Number },
    setCode: { type: String, default: '', maxlength: 64, trim: true },
    startMin: { type: Number, default: null },
    endMin: { type: Number, default: null },
    reason: { type: String, default: '', maxlength: 500, trim: true },
    status: { type: String, enum: ['pending', 'approved', 'declined'], default: 'pending', maxlength: 64, trim: true },
    hodApproved: { type: Boolean, default: false },
    approvedBy: { type: String, default: '', maxlength: 120, trim: true },
    note: { type: String, default: '', maxlength: 500, trim: true },
    requestedAt: { type: Date, default: null },
    decidedAt: { type: Date, default: null },
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'unavailableSlots exceeds max length 2000' } },

  preferences: {
    defaultAttendanceStatus: { type: String, enum: ['Present', 'Absent', 'Unmarked'], default: 'Present', maxlength: 64, trim: true },
    autoAttendancePrompt: { type: Boolean, default: true },
    promptLeadMinutes: { type: Number, enum: [0, 5, 10], default: 5 },
    defaultLandingPage: { type: String, default: '', maxlength: 64, trim: true },
    profileShortcut: {
      label: { type: String, default: '', maxlength: 20, trim: true },
      page: { type: String, default: '', maxlength: 64, trim: true }
    }
  },

  mustChangePassword: { type: Boolean, default: false },

  passwordHistory: {
    type: [{
      hash:      { type: String, required: true, maxlength: 256 },
      changedAt: { type: Date, default: Date.now }
    }],
    select: false,
    default: [], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'passwordHistory exceeds max length 2000' }
  },

}, { timestamps: true });

TeacherSchema.index({ deptId: 1 });
TeacherSchema.index({ deptCode: 1 });
TeacherSchema.index({ 'specials.option': 1 });
TeacherSchema.index({ 'pageRights.page': 1 });
TeacherSchema.index({ 'pageRights.accessRole': 1 });
TeacherSchema.index({ 'pageRights.scope': 1 });
TeacherSchema.index({ 'pageRights.deptId': 1 });
TeacherSchema.index({ 'pageRights.grants.page': 1 });
TeacherSchema.index({ bootstrapPending: 1 });

// Student user schema definition
const StudentSchema = new mongoose.Schema({
  fullName:     { type: String, required: true, trim: true, maxlength: 120 },
  firstName:    { type: String, default: '', trim: true, maxlength: 120 },
  lastName:     { type: String, trim: true, default: null, maxlength: 120 },
  gender:       {
    type: String,
    enum: ['Male', 'Female', 'Other'],
    default: 'Male',
    set: v => {
      if (!v) return 'Male';
      const s = String(v).trim().toLowerCase();
      if (s === 'female') return 'Female';
      if (s === 'male') return 'Male';
      if (s === 'other') return 'Other';
      return v.charAt(0).toUpperCase() + v.slice(1).toLowerCase();
    }, maxlength: 64, trim: true
  },
  trackId: { type: String, required: true, unique: true, trim: true, maxlength: 64 },
  registerNo:   { type: String, default: '', trim: true, maxlength: 64 },
  rollNo:       { type: String, default: '', trim: true, maxlength: 64 },
  class:        { type: String, default: '', maxlength: 64, trim: true },
  classId:      { type: mongoose.Schema.Types.ObjectId, ref: 'Class' },
  courseType:    { type: String, enum: ['None', 'UG','PG'], default: 'None', maxlength: 64, trim: true},
  branch:       { type: String, enum: ['None', 'M.E','M.TECH','B.E','B.TECH'], default: 'None', maxlength: 120, trim: true },
  department:   { type: String, default: '', maxlength: 64, trim: true },
  deptId:       { type: mongoose.Schema.Types.ObjectId, ref: 'Department', required: true },
  admissionYear: { type: String, default: '', set: v => normalizeYearRange(v), maxlength: 64, trim: true },
  batchTrackId:  { type: String, default: '', trim: true, maxlength: 64 },
  batch:         { type: String, default: '', trim: true, set: v => normalizeYearRange(v), maxlength: 64 },
  // Set when a finished batch is archived and this student stays to clear arrears.
  arrearOf:      { type: String, default: '', trim: true, maxlength: 32 },
  manageId:      { type: mongoose.Schema.Types.ObjectId, ref: 'DataManagement' },
  email:        { type: String, default: '', lowercase: true, trim: true, maxlength: 254, match: /^(?:$|[^\s@]+@[^\s@]+\.[^\s@]+)$/ },
  username:     { type: String, required: true, unique: true, trim: true, lowercase: true, maxlength: 120 },
  password:     { type: String, required: true, select: false, maxlength: 256 },
  isRep:        { type: Boolean, default: false },
  attendancePercentage: { type: Number, default: 100 },
  residency:            {
    type: String,
    enum: ['hostel', 'dayscholar'],
    default: 'dayscholar',
    set: v => (v && String(v).toLowerCase().includes('hostel') ? 'hostel' : (v ? String(v).toLowerCase().trim() : 'dayscholar')), maxlength: 64, trim: true
  },
  admissionType:        {
    type: String,
    enum: ['Regular', 'Lateral Entry'],
    default: 'Regular',
    set: v => {
      if (!v) return 'Regular';
      const s = String(v).trim().toLowerCase();
      if (s.includes('lateral')) return 'Lateral Entry';
      return 'Regular';
    }, maxlength: 64, trim: true
  },
  hostelId:             { type: mongoose.Schema.Types.ObjectId, ref: 'Hostel', default: null },
  blockId:              { type: mongoose.Schema.Types.ObjectId, ref: 'Block', default: null },
  currentAllocationId:  { type: mongoose.Schema.Types.ObjectId, ref: 'HostelAllocation', default: null },
  guardians: { type: [{
    name:       { type: String, trim: true, default: '', maxlength: 120 },
    relation:   { type: String, trim: true, default: '', maxlength: 64 },
    phone:      { type: String, trim: true, default: '', maxlength: 64 },
    isPrimary:  { type: Boolean, default: false },
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'guardians exceeds max length 200' } },
  mustChangePassword:   { type: Boolean, default: true },
  passwordHistory:      { type: [{ hash: { type: String, required: true, maxlength: 256 }, changedAt: { type: Date, default: Date.now } }], select: false, default: [], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'passwordHistory exceeds max length 2000' } },

  // Trust Score cache of ledger
  trust: {
    score:       { type: Number, default: 100, min: 0, max: 100 },
    band:        { type: String, enum: ['normal', 'monitor', 'verify', 'disabled'], default: 'normal', maxlength: 64, trim: true },
    locked:      { type: Boolean, default: false },
    lockedUntil: { type: Date, default: null },
    lockReason:  { type: String, default: '', trim: true, maxlength: 500 },
    lockEventId: { type: String, default: '', trim: true, maxlength: 64 },
    advisorConsent: {
      consented: { type: Boolean, default: false },
      by: {
        trackId: { type: String, default: '', trim: true, maxlength: 64 },
        name:    { type: String, default: '', trim: true, maxlength: 120 },
      },
      note: { type: String, default: '', trim: true, maxlength: 500 },
      at:   { type: Date, default: null },
    },
    updatedAt:   { type: Date, default: Date.now },
  },
}, { timestamps: true });

StudentSchema.pre('save', function (next) {
  if (this.batch) {
    this.batch = normalizeYearRange(this.batch);
    if (!this.batchTrackId || this.isModified('batch')) {
      this.batchTrackId = toBatchTrackId(this.batch) || this.batchTrackId;
    }
  }
  if (this.admissionYear) {
    this.admissionYear = normalizeYearRange(this.admissionYear);
  }
  if (typeof next === 'function') next();
});

StudentSchema.index({ deptId: 1 });
StudentSchema.index({ deptId: 1, classId: 1 });
StudentSchema.index({ deptId: 1, batchTrackId: 1 });
StudentSchema.index({ batch: 1 });
StudentSchema.index({ classId: 1 });
StudentSchema.index({ fullName: 1 });
StudentSchema.index(
  { registerNo: 1 },
  { unique: true, partialFilterExpression: { registerNo: { $type: 'string', $gt: '' } } }
);
StudentSchema.index({ attendancePercentage: 1 });
StudentSchema.index({ 'trust.score': 1 });
StudentSchema.index({ 'trust.lockedUntil': 1 });
StudentSchema.index({ residency: 1 });
StudentSchema.index({ admissionType: 1 });
StudentSchema.index({ gender: 1 });

// Base shadow user schema for session and status tracking
const UserSchema = new mongoose.Schema({
  username:   { type: String, required: true, unique: true, trim: true, lowercase: true, maxlength: 120 },
  role:       { type: String, enum: ['teacher','student'], required: true, maxlength: 64, trim: true },
  trackId:    { type: String,  unique: true, sparse: true, maxlength: 64, trim: true },
  status:     { type: String, enum: ['active', 'inactive', 'locked', 'restricted', 'suspended'], default: 'active', maxlength: 64, trim: true },
  online:     { type: Boolean, default: false },
  failedLogins: { type: Number, default: 0 },
  lockedUntil:  { type: Date, default: null },
  bootstrapPending: { type: Boolean, default: false },
}, { timestamps: true });

module.exports = {
  Teacher: mongoose.model('Teacher', TeacherSchema),
  Student: mongoose.model('Student', StudentSchema),
  User:    mongoose.model('User', UserSchema),
};
