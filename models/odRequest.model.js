const mongoose = require('mongoose');

function needsMentor() {
  return this.coverage !== 'none';
}

const ODRequestSchema = new mongoose.Schema({
  requestId:          { type: String, unique: true, required: true, maxlength: 64, trim: true }, // TR-OD-00000
  trackId:            { type: String, unique: true, sparse: true, maxlength: 64, trim: true },   // Alias / unique trackId
  eventId:            { type: mongoose.Schema.Types.ObjectId, ref: 'AcademicEvent', default: null },
  eventDetails: {
    name:             { type: String, required: true, trim: true, maxlength: 120 },
    organizer:        { type: String, required: true, trim: true, maxlength: 120 },
    type:             { type: String, default: 'Technical', maxlength: 64, trim: true },
    subType:          { type: String, default: 'Hackathon', maxlength: 64, trim: true },
    level:            { type: String, default: 'Inter-Collegiate', maxlength: 64, trim: true },
    mode:             { type: String, enum: ['Offline', 'Online', 'Hybrid'], default: 'Offline', maxlength: 64, trim: true },
    hostCollege:      { type: String, default: '', maxlength: 64, trim: true },
    city:             { type: String, default: '', maxlength: 120, trim: true },
    venue:            { type: String, default: '', maxlength: 120, trim: true },
    websiteUrl:       { type: String, default: '', maxlength: 2048, trim: true },
    startDate:        { type: String, required: true, maxlength: 64, trim: true }, // YYYY-MM-DD
    endDate:          { type: String, required: true, maxlength: 64, trim: true }, // YYYY-MM-DD
    description:      { type: String, default: '', maxlength: 2000, trim: true }
  },
  studentId:          { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true },
  studentTrackId:     { type: String, required: true, maxlength: 64, trim: true },
  studentName:        { type: String, required: true, maxlength: 120, trim: true },
  studentRegNo:       { type: String, required: true, maxlength: 64, trim: true },
  classId:            { type: mongoose.Schema.Types.ObjectId, ref: 'Class', required: true },
  className:          { type: String, required: true, maxlength: 120, trim: true },
  deptId:             { type: mongoose.Schema.Types.ObjectId, ref: 'Department', default: null },
  deptCode:           { type: String, default: '', maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
  year:               { type: Number, default: 1 },
  section:            { type: String, default: 'A', maxlength: 120, trim: true },
  advisorTrackId:     { type: String, default: '', maxlength: 64, trim: true },
  advisorName:        { type: String, default: '', maxlength: 120, trim: true },
  // An event logged without on-duty leave (coverage 'none') has no mentor to approve it
  mentorTrackId:      { type: String, required: needsMentor, maxlength: 64, trim: true }, // EAMS faculty trackId
  mentorName:         { type: String, required: needsMentor, maxlength: 120, trim: true },
  // Optional: a class rep applying for OD names the classmate who may mark Rep Share attendance on these dates only.
  substituteRepId:      { type: mongoose.Schema.Types.ObjectId, ref: 'Student', default: null },
  substituteRepTrackId: { type: String, default: '', maxlength: 64, trim: true },
  substituteRepName:    { type: String, default: '', maxlength: 120, trim: true },
  mentorDept:         { type: String, default: '', maxlength: 64, trim: true },
  coverage:           { type: String, enum: ['full_day', 'fn', 'an', 'periods', 'none'], default: 'full_day', maxlength: 64, trim: true },
  periods:            { type: [Number], default: [] },
  dates:              [{ type: String, required: true, maxlength: 64, trim: true }], // Array of YYYY-MM-DD
  daysCount:          { type: Number, required: true },
  isGroupOD:          { type: Boolean, default: false },
  groupFacultyTrackId:{ type: String, default: null, maxlength: 64, trim: true },
  evidenceAtRequest:  { type: [{
    driveFileId:      { type: String, default: '', maxlength: 64, trim: true },
    webViewLink:      { type: String, default: '', maxlength: 2048, trim: true },
    md5Checksum:      { type: String, default: '', maxlength: 64, trim: true },
    fileName:         { type: String, default: '', maxlength: 120, trim: true },
    type:             { type: String, enum: ['event_proof', 'registration_proof', 'invitation', 'certificate', 'other'], default: 'event_proof', maxlength: 64, trim: true }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'evidenceAtRequest exceeds max length 200' } },
  requestPrincipal:   { type: Boolean, default: false },
  status: {
    type: String,
    enum: [
      'pending',
      'approved',
      'rejected',
      'returned',
      'awaiting_outcome',
      'evidence_overdue',
      'completed',
      'cancelled'
    ],
    default: 'pending', maxlength: 64, trim: true
  },
  currentStage: {
    type: String,
    enum: ['mentor', 'advisor', 'hod', 'principal', 'completed', 'rejected'],
    default: 'mentor', maxlength: 64, trim: true
  },
  approvalChain: { type: [{
    stage:            { type: String, required: true, maxlength: 64, trim: true },
    approverTrackId:  { type: String, required: true, maxlength: 64, trim: true },
    approverName:     { type: String, default: '', maxlength: 120, trim: true },
    approverRole:     { type: String, default: '', maxlength: 64, trim: true },
    status:           { type: String, enum: ['approved', 'rejected', 'returned', 'skipped_merged'], default: 'approved', maxlength: 64, trim: true },
    decidedAt:        { type: Date, default: Date.now },
    remarks:          { type: String, default: '', maxlength: 500, trim: true }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'approvalChain exceeds max length 200' } },
  outcome: {
    primaryOutcome:   {
      type: String,
      enum: [
        'Participated',
        'Shortlisted',
        'Finalist',
        'Runner-Up',
        'Winner',
        'Presented',
        'Published',
        'Selected',
        'Certified',
        null
      ],
      default: null, maxlength: 120, trim: true
    },
    submittedAt:      { type: Date, default: null },
    dueAt:            { type: Date, default: null },
    reminderSentAt:   { type: Date, default: null },
    evidence: {
      driveFileId:    { type: String, default: null, maxlength: 64, trim: true },
      webViewLink:    { type: String, default: null, maxlength: 2048, trim: true },
      md5Checksum:    { type: String, default: null, maxlength: 64, trim: true },
      fileName:       { type: String, default: null, maxlength: 120, trim: true },
      mimeType:       { type: String, default: null, maxlength: 64, trim: true },
      sizeBytes:      { type: Number, default: 0 }
    }
  },
  verification: {
    status:           { type: String, enum: ['pending', 'verified', 'invalid', 'needs_correction'], default: 'pending', maxlength: 64, trim: true },
    verifiedByTrackId:{ type: String, default: null, maxlength: 64, trim: true },
    verifiedByName:   { type: String, default: null, maxlength: 120, trim: true },
    verifiedByRole:   { type: String, default: null, maxlength: 64, trim: true },
    verifiedAt:       { type: Date, default: null },
    comment:          { type: String, default: '', maxlength: 2000, trim: true },
    duplicateFlag:    { type: String, default: null, maxlength: 64, trim: true }
  },
  partialRejections: { type: [{
    dates:            [{ type: String, maxlength: 64, trim: true }],
    periods:          [{ type: Number }],
    rejectedBy:       { type: String, required: true, maxlength: 120, trim: true },
    rejectedAt:       { type: Date, default: Date.now },
    reason:           { type: String, required: true, maxlength: 500, trim: true }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'partialRejections exceeds max length 200' } },
  history: { type: [{
    action:           { type: String, required: true, maxlength: 64, trim: true },
    actorId:          { type: String, required: true, maxlength: 64, trim: true },
    actorName:        { type: String, default: '', maxlength: 120, trim: true },
    actorRole:        { type: String, default: '', maxlength: 64, trim: true },
    at:               { type: Date, default: Date.now },
    comment:          { type: String, default: '', maxlength: 2000, trim: true }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'history exceeds max length 2000' } }
}, { timestamps: true });

ODRequestSchema.pre('save', function () {
  if (!this.trackId && this.requestId) {
    this.trackId = this.requestId;
  }
});

ODRequestSchema.pre('validate', function () {
  if (!this.trackId && this.requestId) {
    this.trackId = this.requestId;
  }
});

ODRequestSchema.index({ studentTrackId: 1, createdAt: -1 });
ODRequestSchema.index({ classId: 1, status: 1 });
ODRequestSchema.index({ deptCode: 1, status: 1 });
ODRequestSchema.index({ currentStage: 1, status: 1 });
ODRequestSchema.index({ dates: 1, studentTrackId: 1 });
ODRequestSchema.index({ eventId: 1 });
ODRequestSchema.index({ status: 1, currentStage: 1, deptCode: 1 });
ODRequestSchema.index({ dates: 1, deptCode: 1 });

const ODRequestModel = mongoose.models.ODRequest || mongoose.model('ODRequest', ODRequestSchema);

// ── Group OD Invite Model (Teacher -> Student Head -> Members -> OD Request) ──
const GroupODInviteSchema = new mongoose.Schema({
  inviteId:           { type: String, unique: true, required: true, maxlength: 64, trim: true }, // TR-GOD-00000
  facultyTrackId:     { type: String, required: true, maxlength: 64, trim: true },
  facultyName:        { type: String, required: true, maxlength: 120, trim: true },
  teamHeadTrackId:    { type: String, required: true, maxlength: 64, trim: true },
  teamHeadName:       { type: String, required: true, maxlength: 120, trim: true },
  teamHeadRegNo:      { type: String, default: '', maxlength: 64, trim: true },
  teamHeadDept:       { type: String, default: '', maxlength: 64, trim: true },
  teamHeadClass:      { type: String, default: '', maxlength: 120, trim: true },
  status: {
    type: String,
    enum: ['invited', 'submitted_by_student', 'finalizing', 'completed', 'cancelled'],
    default: 'invited', maxlength: 64, trim: true
  },
  eventDetails: {
    name:             { type: String, default: '', maxlength: 120, trim: true },
    organizer:        { type: String, default: '', maxlength: 120, trim: true },
    type:             { type: String, default: 'Technical', maxlength: 64, trim: true },
    subType:          { type: String, default: 'Symposium', maxlength: 64, trim: true },
    level:            { type: String, default: 'Inter-Collegiate', maxlength: 64, trim: true },
    mode:             { type: String, default: 'Offline', maxlength: 64, trim: true },
    hostCollege:      { type: String, default: '', maxlength: 64, trim: true },
    city:             { type: String, default: '', maxlength: 120, trim: true },
    venue:            { type: String, default: '', maxlength: 120, trim: true },
    startDate:        { type: String, default: '', maxlength: 64, trim: true },
    endDate:          { type: String, default: '', maxlength: 64, trim: true },
    description:      { type: String, default: '', maxlength: 2000, trim: true }
  },
  members: { type: [{
    studentTrackId:   { type: String, required: true, maxlength: 64, trim: true },
    studentName:      { type: String, default: '', maxlength: 120, trim: true },
    studentRegNo:     { type: String, default: '', maxlength: 64, trim: true },
    className:        { type: String, default: '', maxlength: 120, trim: true },
    deptCode:         { type: String, default: '', maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'members exceeds max length 200' } },
  notes:              { type: String, default: '', maxlength: 2000, trim: true },
  submittedAt:        { type: Date, default: null }
}, { timestamps: true });

GroupODInviteSchema.index({ teamHeadTrackId: 1, status: 1 });
GroupODInviteSchema.index({ facultyTrackId: 1, status: 1 });

const GroupODInviteModel = mongoose.models.GroupODInvite || mongoose.model('GroupODInvite', GroupODInviteSchema);

module.exports = {
  ODRequest: ODRequestModel,
  GroupODInvite: GroupODInviteModel
};
