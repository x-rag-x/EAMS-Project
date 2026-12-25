const mongoose = require('mongoose');

const { CATEGORIES: GRIEVANCE_CATEGORIES, STATUSES: GRIEVANCE_STATUSES } = require('../services/grievances/constants');

const CounterSchema = new mongoose.Schema({
  _id: { type: String, required: true }, // Counter sequence identifier (e.g., 'logId', 'exportId')
  seq: { type: Number, default: 0 }
});

const LoginHistorySchema = new mongoose.Schema({
  username:   { type: String, required: true, trim: true, lowercase: true, unique: true, maxlength: 120},
  trackId:    { type: String,  unique: true, sparse: true, maxlength: 64, trim: true },
  role:       { type: String, enum: ['student', 'teacher', 'admin', 'board'], required: true, maxlength: 64, trim: true},
  identityType: { type: String, enum: ['human', 'board'], default: 'human', maxlength: 64, trim: true },
  boardId:    { type: String, default: '', maxlength: 64, trim: true },
  firstLogin: { type: Date },
  lastLogin:  { type: Date },
  totalLogins: { type: Number, default: 0 },
  failedLogins: { type: Number, default: 0 },
  lockedUntil:  { type: Date, default: null },
  history: { type: [{
    sessionId:    { type: String, maxlength: 64, trim: true },
    time:         { type: Date },
    current:      { type: String, enum: ['Logged In', 'Logged Out'], maxlength: 2000, trim: true },
    ip:           { type: String, maxlength: 64, trim: true },
    userAgent:    { type: String, maxlength: 2048, trim: true },
    loginTime:    { type: Date },
    logoutTime:   { type: Date },
    logoutMethod: { type: String, enum: ['manual', 'auto', 'forced', 'admin_reset', 'account_deactivated', 'unknown_report', 'password_change', 'security_lock', null], default: null, maxlength: 64, trim: true },
    deviceType:   { type: String, enum: ['Desktop', 'Mobile', 'Tablet', 'Unknown'], maxlength: 64, trim: true },
    browser:      { type: String, enum: ['Chrome','Firefox','Edge','Safari','Opera','Brave','Other'], maxlength: 64, trim: true },
    os:           { type: String, enum: ['Windows','Linux','MacOS','Android','iOS','Other'], maxlength: 64, trim: true },
    status:       { type: String, enum: ['success', 'failed'], maxlength: 64, trim: true },
    deviceId:        { type: String, default: '', maxlength: 64, trim: true },
    deviceName:      { type: String, default: '', maxlength: 120, trim: true },
    deviceInstallId: { type: String, default: '', maxlength: 64, trim: true },
    deviceInfo:      { type: mongoose.Schema.Types.Mixed, default: null },
    identityType:    { type: String, enum: ['human', 'board'], default: 'human', maxlength: 64, trim: true },
    location: {
      latitude:  { type: Number },
      longitude: { type: Number },
      accuracy:  { type: Number },
      address:   { type: String, default: '', maxlength: 500, trim: true },
    },
    
    authToken:    { type: String, maxlength: 2048, trim: true }, // SHA-256 hash of JWT token
    createdAt:    { type: Date },
    expiresAt:    { type: Date },
    active:       { type: Boolean, default: false },
    lastActivity: { type: Date },
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'history exceeds max length 2000' } },
}, { timestamps: true });

LoginHistorySchema.index({ "history.active": 1, "history.current": 1 });
LoginHistorySchema.index({ trackId: 1, "history.sessionId": 1 });
LoginHistorySchema.index({ "history.sessionId": 1 });

const NotificationSchema = new mongoose.Schema({
  type:          { type: String, enum: ['request','error','info','attendance-alert','leave-request','leave-approval','leave-rejection','trust-dispute','timetable-verification','timetable-conflict','timetable-share','timetable-deploy','timetable-approval','timetable-subjectset-request','timetable-autogen','acting-role-active','substitution-expired','od-reminder','system-alert','leave-status','leave-returned','substitution-request','substitution-accepted','substitution-rejected','substitution-confirmed','substitution-assigned','substitution_cancelled','rep-share','timetable-share-info','timetable-share-done','timetable-access-request'], default: 'request', maxlength: 64, trim: true },
  from:          { type: String, required: true, maxlength: 64, trim: true },
  fromRole:      { type: String, default: 'Teacher', maxlength: 64, trim: true },
  toUserId:      { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
  toTeacherId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', default: null },
  toTeacherTrackId: { type: String, default: '', maxlength: 64, trim: true },
  toTeacherName: { type: String, default: '', maxlength: 120, trim: true },
  toStudentId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Student', default: null },
  toStudentName: { type: String, default: '', maxlength: 64, trim: true },
  toStudentTrackId: { type: String, default: '', maxlength: 64, trim: true },
  leaveRequestId:{ type: mongoose.Schema.Types.ObjectId, ref: 'LeaveRequest', default: null },
  timetableVersionId: { type: mongoose.Schema.Types.ObjectId, ref: 'TimetableVersion', default: null },
  classId:       { type: mongoose.Schema.Types.ObjectId, ref: 'Class', default: null },
  className:     { type: String, default: '', maxlength: 120, trim: true },
  message:       { type: String, required: true, maxlength: 500, trim: true },
  link:          { type: String, default: '', maxlength: 300, trim: true },
  priority:      { type: String, enum: ['Normal','High','Urgent'], default: 'Normal', maxlength: 64, trim: true },
  status:        { type: String, enum: ['Pending','Solved','Cancelled','Delivered','Read'], default: 'Delivered', maxlength: 64, trim: true },
  read:          { type: Boolean, default: false },
  readAt:        { type: Date, default: null },
  deliveredAt:   { type: Date, default: Date.now },
  grievanceId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Grievance', default: null },
  solvedAt:      { type: Date },
  cancelledAt:   { type: Date },
  time:          { type: Date, default: Date.now },
  dedupeKey:     { type: String, default: null, index: true, maxlength: 64, trim: true },
  broadcastCategory:  { type: String, default: '', maxlength: 32, trim: true },
  broadcastStatus:    { type: String, default: '', maxlength: 16, trim: true },
  broadcastEmergency: { type: Boolean, default: false },
}, { timestamps: true });

const GrievanceSchema = new mongoose.Schema({
  ticketNo:       { type: String, maxlength: 16, trim: true },  // no default: the unique index is sparse
  teacherId:      { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  teacherName:    { type: String, default: '', maxlength: 120, trim: true },
  teacherDept:    { type: String, default: '', maxlength: 64, trim: true },
  deptId:         { type: mongoose.Schema.Types.ObjectId, ref: 'Department', default: null },
  studentId:      { type: mongoose.Schema.Types.ObjectId, ref: 'Student', default: null },
  studentName:    { type: String, default: '', maxlength: 120, trim: true },
  studentTrackId: { type: String, default: '', maxlength: 64, trim: true },
  kind:           { type: String, default: 'general', maxlength: 64, trim: true },
  disputeId:      { type: mongoose.Schema.Types.ObjectId, ref: 'TrustDispute', default: null },
  subject:        { type: String, required: true, maxlength: 140, trim: true },
  category:       { type: String, enum: GRIEVANCE_CATEGORIES, default: 'other', maxlength: 64, trim: true },
  detail:         { type: String, required: true, maxlength: 4000, trim: true },
  priority:       { type: String, enum: ['Low', 'Normal', 'High', 'Urgent'], default: 'Normal', maxlength: 64, trim: true },
  status:         { type: String, enum: GRIEVANCE_STATUSES, default: 'new', maxlength: 64, trim: true },
  assigneeId:     { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', default: null },
  watchers:       [{ type: mongoose.Schema.Types.ObjectId, ref: 'Teacher' }],
  link: {
    kind:  { type: String, enum: ['class_session', 'leave', 'od', 'timetable', 'student', null], default: null, maxlength: 32 },
    id:    { type: String, default: '', maxlength: 64, trim: true },
    label: { type: String, default: '', maxlength: 200, trim: true }
  },
  due: {
    replyBy:       { type: Date, default: null },
    resolveBy:     { type: Date, default: null },
    pausedAt:      { type: Date, default: null },
    pausedTotalMs: { type: Number, default: 0 },
    pausedWorkingMs: { type: Number, default: 0 }
  },
  firstReplyAt:   { type: Date, default: null },
  reopenCount:    { type: Number, default: 0 },
  decline: {
    reason: { type: String, enum: ['dup', 'scope', 'policy', 'detail', 'other', null], default: null, maxlength: 16 },
    at:     { type: Date, default: null },
    by:     { type: String, default: '', maxlength: 120, trim: true }
  },
  confirm: {
    askedAt:     { type: Date, default: null },
    confirmedAt: { type: Date, default: null },
    autoCloseAt: { type: Date, default: null }
  },
  resolutionNote: { type: String, default: '', maxlength: 4000, trim: true },
  resolvedBy:     { type: String, default: '', maxlength: 120, trim: true },
  resolvedAt:     { type: Date },
  closedAt:       { type: Date },
  cancelledAt:    { type: Date },
}, { timestamps: true });
GrievanceSchema.index({ ticketNo: 1 }, { unique: true, sparse: true });
GrievanceSchema.index({ deptId: 1, status: 1, createdAt: -1 });
GrievanceSchema.index({ assigneeId: 1, status: 1 });
GrievanceSchema.index({ teacherId: 1, createdAt: -1 });

// The conversation on a ticket. `note` rows are for staff only and are filtered out in the query.
const GrievanceMessageSchema = new mongoose.Schema({
  grievanceId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Grievance', required: true },
  kind:          { type: String, enum: ['reply', 'note', 'event'], required: true, maxlength: 16 },
  authorId:      { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', default: null },
  authorModel:   { type: String, enum: ['Teacher', 'System'], default: 'Teacher', maxlength: 16 },
  authorName:    { type: String, default: '', maxlength: 120, trim: true },
  authorRoleKey: { type: String, enum: ['sudo', 'prin', 'adm', 'hod', 'tt', 'fac', 'sys'], default: 'fac', maxlength: 8 },
  body:          { type: String, default: '', maxlength: 4000, trim: true },
  event: {
    type: { type: String, default: '', maxlength: 32 },
    from: { type: String, default: '', maxlength: 120 },
    to:   { type: String, default: '', maxlength: 120 }
  },
  attachments: [{
    _id:    false,
    fileId: { type: String, required: true, maxlength: 128 },
    name:   { type: String, required: true, maxlength: 120 },
    size:   { type: Number, default: 0 },
    mime:   { type: String, default: '', maxlength: 64 }
  }]
}, { timestamps: true });
GrievanceMessageSchema.index({ grievanceId: 1, createdAt: 1 });

const LogSchema = new mongoose.Schema({
  logTrackId:            { type: String, unique: true, sparse: true, maxlength: 64, trim: true },
  userName:              { type: String, required: true, maxlength: 120, trim: true },
  role:                  { type: String, default: 'admin', maxlength: 64, trim: true },
  trackId:               { type: String, default: '', maxlength: 64, trim: true },
  action:                { type: String, required: true, maxlength: 64, trim: true },
  details:               { type: String, default: '', maxlength: 500, trim: true },
  category:              { type: String, default: 'general', maxlength: 64, trim: true },
  severity:              { type: String, default: 'info', maxlength: 64, trim: true },
  ip:                    { type: String, default: '', maxlength: 64, trim: true },
  sessionId:             { type: String, default: '', index: true, maxlength: 64, trim: true },
  location: {
    latitude:  { type: Number, default: null },
    longitude: { type: Number, default: null },
    accuracy:  { type: Number, default: null },
    address:   { type: String, default: '', maxlength: 500, trim: true },
  },
  deviceId:              { type: String, default: '', index: true, maxlength: 64, trim: true },
  deviceName:            { type: String, default: '', maxlength: 120, trim: true },
  deviceInstallId:       { type: String, default: '', maxlength: 64, trim: true },
  deviceInfo:            { type: mongoose.Schema.Types.Mixed, default: null },
  module:                { type: String, default: 'system', maxlength: 64, trim: true },
  subType:               { type: String, default: 'action', maxlength: 64, trim: true },
  actingWithAdminRights: { type: Boolean, default: false },
  encryptedPayload:      { type: String, default: '', maxlength: 524288 },
  changes: {
    before: { type: mongoose.Schema.Types.Mixed, default: null },
    after:  { type: mongoose.Schema.Types.Mixed, default: null },
  },
  attendanceSummary: {
    studentTrackId: { type: String, maxlength: 64, trim: true },
    studentName:    { type: String, maxlength: 120, trim: true },
    date:           { type: String, maxlength: 64, trim: true },
    classId:        { type: String, maxlength: 64, trim: true },
    periods: { type: [{
      periodNumber:   { type: Number },
      subjectTrackId: { type: String, maxlength: 64, trim: true },
      subjectName:    { type: String, maxlength: 120, trim: true },
      status:         { type: String, maxlength: 64, trim: true },
      markedBy:       { type: String, maxlength: 120, trim: true },
      markedAt:       { type: Date },
    }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'periods exceeds max length 200' } },
  },
  attendanceClassDaily: {
    classId:        { type: String, index: true, maxlength: 64, trim: true },
    className:      { type: String, default: '', maxlength: 120, trim: true },
    date:           { type: String, index: true, maxlength: 64, trim: true },
    periods: { type: [{
      periodNumber:    { type: Number },
      subjectTrackId:  { type: String, maxlength: 64, trim: true },
      subjectName:     { type: String, maxlength: 120, trim: true },
      teacherTrackId:  { type: String, maxlength: 64, trim: true },
      teacherName:     { type: String, maxlength: 120, trim: true },
      teacherSessionId:{ type: String, maxlength: 64, trim: true },
      method:          { type: String, default: 'Manual', maxlength: 64, trim: true },
      topic:           { type: String, default: '', maxlength: 120, trim: true },
      markedAt:        { type: Date },
      stats: {
        total:   { type: Number, default: 0 },
        present: { type: Number, default: 0 },
        absent:  { type: Number, default: 0 },
        od:      { type: Number, default: 0 }
      },
      records: { type: [{
        studentTrackId: { type: String, maxlength: 64, trim: true },
        regNo:          { type: String, maxlength: 64, trim: true },
        name:           { type: String, maxlength: 120, trim: true },
        status:         { type: String, maxlength: 64, trim: true }
      }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'records exceeds max length 2000' } },
      history: { type: [{
        action:          { type: String, maxlength: 64, trim: true },
        teacherTrackId:  { type: String, maxlength: 64, trim: true },
        teacherName:     { type: String, maxlength: 120, trim: true },
        teacherSessionId:{ type: String, maxlength: 64, trim: true },
        method:          { type: String, maxlength: 64, trim: true },
        changedAt:       { type: Date },
        summary:         { type: String, maxlength: 500, trim: true }
      }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'history exceeds max length 2000' } }
    }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'periods exceeds max length 200' } }
  },
  time: { type: Date, default: Date.now },
}, { timestamps: true });

LogSchema.index({ createdAt: -1 });
LogSchema.index({ module: 1, subType: 1, createdAt: -1 });
LogSchema.index({ 'attendanceSummary.studentTrackId': 1, 'attendanceSummary.date': 1 });
LogSchema.index({ 'attendanceClassDaily.classId': 1, 'attendanceClassDaily.date': 1 });

const crypto = require('crypto');

const LiveSessionSchema = new mongoose.Schema({
  trackId:        { type: String, default: () => 'TR_LS_' + crypto.randomBytes(6).toString('hex').toUpperCase(), maxlength: 64, trim: true },
  teacherId:      { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher' },
  teacherTrackId: { type: String, default: '', maxlength: 64, trim: true },
  classId:        { type: mongoose.Schema.Types.ObjectId, ref: 'Class', required: true },
  combinedClassIds: { type: [mongoose.Schema.Types.ObjectId], ref: 'Class', default: [] },
  subjectId:      { type: mongoose.Schema.Types.ObjectId, ref: 'Subject', required: true },
  roomId:         { type: mongoose.Schema.Types.ObjectId, ref: 'Room', default: null },
  showOnBoard:    { type: Boolean, default: false },
  boardPushedAt:  { type: Date, default: null },
  date:           { type: String, required: true, maxlength: 64, trim: true },
  passcode:       { type: String, default: null, maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
  attendanceMode: { type: String, enum: ['code', 'qr'], default: 'code', maxlength: 64, trim: true },
  qrSecret:       { type: String, default: '', maxlength: 2048, trim: true },
  qrIntervalSec:  { type: Number, default: 20 },
  expiresAt:      { type: Date, required: true },
  active:         { type: Boolean, default: true },
  autoClosedByMaintenance: { type: Boolean, default: false },
  maintenanceWindowTrackId: { type: String, default: '', maxlength: 64, trim: true },
  latitude:       { type: Number, default: null },
  longitude:      { type: Number, default: null },
  maxRadiusMeters:{ type: Number, default: 200 },
  markedStudents: { type: [{
    studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Student' },
    classId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Class', default: null },
    regNo:     { type: String, maxlength: 64, trim: true },
    time:      { type: Date, default: Date.now },
    ip:        { type: String, maxlength: 64, trim: true },
    deviceId:  { type: String, default: '', maxlength: 64, trim: true },
    idempotencyKey: { type: String, default: null, maxlength: 64, trim: true },
    source:    { type: String, enum: ['code', 'qr', 'passcode'], default: 'code', maxlength: 64, trim: true },
    status:    { type: String, enum: ['pending', 'completed'], default: 'completed', maxlength: 64, trim: true },
    security: {
      deviceTrackId: { type: String, default: '', maxlength: 64, trim: true },
      deviceProofOk: { type: Boolean, default: false },
      trustScoreAtMark: { type: Number, default: 100 },
      deviceScoreAtMark: { type: Number, default: 0 },
      combinedScoreAtMark: { type: Number, default: 50 },
      riskLevelAtMark: { type: String, enum: ['low', 'medium', 'high', 'very_high'], default: 'low', maxlength: 64, trim: true },
      riskReasons: { type: [{ type: String, maxlength: 500, trim: true }], default: [] },
      teacherVerification: {
        required: { type: Boolean, default: false },
        result: { type: String, default: null, maxlength: 64, trim: true },
        by: { type: String, default: null, maxlength: 64, trim: true },
        at: { type: Date, default: null }
      }
    }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'markedStudents exceeds max length 2000' } }
}, { timestamps: true });
// Every open student page asks for its class's live session, and every scan finds its session by trackId
LiveSessionSchema.index({ classId: 1, active: 1 });
LiveSessionSchema.index({ combinedClassIds: 1, active: 1 });
LiveSessionSchema.index({ trackId: 1 });


const { LoginSession } = require('./loginSession.model');

module.exports = {
  Counter:      mongoose.model('Counter',      CounterSchema),
  LoginHistory: mongoose.model('LoginHistory', LoginHistorySchema),
  LoginSession: LoginSession,
  Notification: mongoose.model('Notification', NotificationSchema),
  Grievance:    mongoose.model('Grievance',    GrievanceSchema),
  GrievanceMessage: mongoose.model('GrievanceMessage', GrievanceMessageSchema),
  Log:          mongoose.model('Log',          LogSchema),
  LiveSession:  mongoose.model('LiveSession',  LiveSessionSchema),
};
