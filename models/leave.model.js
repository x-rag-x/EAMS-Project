const mongoose = require('mongoose');

const LeaveRequestSchema = new mongoose.Schema({
  requestId:      { type: String, maxlength: 64, trim: true }, // SLV-YY-NNNNNN (legacy: TR-LEV- / LV- / SA-)
  source:         { type: String, enum: ['portal', 'hostel', 'self_absent', 'advisor', ''], default: '', maxlength: 32, trim: true },
  // Optional: a class rep applying for leave names the classmate who may mark Rep Share attendance on these dates only.
  substituteRepId:      { type: mongoose.Schema.Types.ObjectId, ref: 'Student', default: null },
  substituteRepTrackId: { type: String, default: '', maxlength: 64, trim: true },
  substituteRepName:    { type: String, default: '', maxlength: 120, trim: true },
  studentId:      { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true },
  studentTrackId: { type: String, required: true, maxlength: 64, trim: true },
  studentName:    { type: String, required: true, maxlength: 120, trim: true },
  studentRegNo:   { type: String, required: true, maxlength: 64, trim: true },
  classId:        { type: mongoose.Schema.Types.ObjectId, ref: 'Class', required: true },
  className:      { type: String, required: true, maxlength: 120, trim: true },
  deptId:         { type: mongoose.Schema.Types.ObjectId, ref: 'Department', default: null },
  deptName:       { type: String, default: '', maxlength: 64, trim: true },
  advisorId:      { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', default: null },
  advisorTrackId: { type: String, default: '', maxlength: 64, trim: true },
  advisorName:    { type: String, default: '', maxlength: 120, trim: true },
  category:       { type: String, enum: ['Leave', 'Permission'], default: 'Leave', maxlength: 64, trim: true },
  leaveCategory:  { type: String, enum: ['Personal', 'Medical', 'Family function', 'Emergency', 'Other'], default: 'Personal', maxlength: 64, trim: true },
  leaveType:      { type: String, default: 'Casual Leave', maxlength: 64, trim: true },
  slot:           { type: String, enum: ['Full Day', 'FN', 'AN', 'Custom Periods'], default: 'Full Day', maxlength: 64, trim: true },
  coverage:       { type: String, enum: ['full_day', 'fn', 'an', 'periods'], default: 'full_day', maxlength: 64, trim: true },
  periods:        { type: [Number], default: [] },
  fromDate:       { type: String, required: true, maxlength: 64, trim: true }, // YYYY-MM-DD
  toDate:         { type: String, required: true, maxlength: 64, trim: true }, // YYYY-MM-DD
  dates:          [{ type: String, maxlength: 64, trim: true }],               // Array of 'YYYY-MM-DD'
  daysCount:      { type: Number, required: true }, // e.g. 0.5 for half day, 1, 2, etc.
  reason:         { type: String, required: true, trim: true, maxlength: 500 },
  isEmergency:    { type: Boolean, default: false },
  escalationLevel:{ type: String, enum: ['advisor', 'hod', 'principal'], default: 'advisor', maxlength: 64, trim: true },
  status:         { type: String, enum: ['Pending', 'Approved', 'Rejected', 'Cancelled', 'Returned'], default: 'Pending', maxlength: 64, trim: true },
  advisorStatus:  { type: String, enum: ['Pending', 'Approved', 'Rejected', 'Returned', 'N/A'], default: 'Pending', maxlength: 64, trim: true },
  advisorRemarks: { type: String, default: '', maxlength: 500, trim: true },
  advisorReviewedAt: { type: Date, default: null },
  hodStatus:      { type: String, enum: ['Pending', 'Approved', 'Rejected', 'N/A'], default: 'N/A', maxlength: 64, trim: true },
  hodReviewedBy:  { type: String, default: '', maxlength: 120, trim: true },
  hodReviewedAt:  { type: Date, default: null },
  hodRemarks:     { type: String, default: '', maxlength: 500, trim: true },
  reviewedBy:     { type: String, default: '', maxlength: 120, trim: true },
  reviewedAt:     { type: Date, default: null },
  reviewRemarks:  { type: String, default: '', maxlength: 500, trim: true },
  notificationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Notification', default: null },
  certificate: {
    driveFileId:  { type: String, default: null, maxlength: 64, trim: true },
    webViewLink:  { type: String, default: null, maxlength: 2048, trim: true },
    md5Checksum:  { type: String, default: null, maxlength: 64, trim: true },
    status:       { type: String, enum: ['uploaded', 'to_follow', 'overdue', 'not_required'], default: 'not_required', maxlength: 64, trim: true },
    dueAt:        { type: Date, default: null }
  },
  filedByAdvisor: { type: Boolean, default: false },
  overriddenPeriods: { type: [{
    date:         { type: String, required: true, maxlength: 64, trim: true },
    periodNumber: { type: Number, required: true },
    by:           { type: String, required: true, maxlength: 64, trim: true },
    at:           { type: Date, default: Date.now },
    note:         { type: String, default: '', maxlength: 2000, trim: true }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'overriddenPeriods exceeds max length 200' } },
  history: { type: [{
    action:       { type: String, required: true, maxlength: 64, trim: true },
    actorId:      { type: String, required: true, maxlength: 64, trim: true },
    actorName:    { type: String, default: '', maxlength: 120, trim: true },
    actorRole:    { type: String, default: '', maxlength: 64, trim: true },
    at:           { type: Date, default: Date.now },
    comment:      { type: String, default: '', maxlength: 2000, trim: true }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'history exceeds max length 2000' } }
}, { timestamps: true });

LeaveRequestSchema.index({ requestId: 1 }, { unique: true, sparse: true });
LeaveRequestSchema.index({ studentId: 1, createdAt: -1 });
LeaveRequestSchema.index({ advisorId: 1, status: 1 });
LeaveRequestSchema.index({ deptId: 1, status: 1 });
LeaveRequestSchema.index({ classId: 1, dates: 1, status: 1 });
LeaveRequestSchema.index({ studentTrackId: 1, dates: 1, status: 1 });
LeaveRequestSchema.index({ studentTrackId: 1, fromDate: 1, toDate: 1 });

const TeacherLeaveRequestSchema = new mongoose.Schema({
  requestId:        { type: String, maxlength: 64, trim: true }, // FLV-YY-NNNNNN (legacy: FL-YYYY-NNNNNN)
  teacherId:        { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', required: true },
  teacherTrackId:   { type: String, required: true, maxlength: 64, trim: true },
  teacherName:      { type: String, required: true, maxlength: 120, trim: true },
  employeeNo:       { type: String, default: '', maxlength: 64, trim: true },
  deptId:           { type: mongoose.Schema.Types.ObjectId, ref: 'Department', default: null },
  deptCode:         { type: String, default: '', maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
  deptName:         { type: String, default: '', maxlength: 64, trim: true },
  category:         { type: String, enum: ['Leave', 'Permission', 'On Duty (OD)'], default: 'Leave', maxlength: 64, trim: true },
  leaveType:        { type: String, default: 'Casual Leave', maxlength: 64, trim: true },
  slot:             { type: String, enum: ['Full Day', 'FN', 'AN', 'Custom Hours'], default: 'Full Day', maxlength: 64, trim: true },
  coverage:         { type: String, enum: ['full_day', 'fn', 'an', 'periods'], default: 'full_day', maxlength: 64, trim: true },
  periods:          [{ type: Number }],
  fromDate:         { type: String, required: true, maxlength: 64, trim: true }, // YYYY-MM-DD
  toDate:           { type: String, required: true, maxlength: 64, trim: true }, // YYYY-MM-DD
  dates:            [{ type: String, maxlength: 64, trim: true }],               // Array of 'YYYY-MM-DD'
  daysCount:        { type: Number, required: true },
  balanceBreakdown: {
    leaveType:      { type: String, default: 'Casual Leave', maxlength: 64, trim: true },
    requestedDays:  { type: Number, default: 0 },
    available:      { type: Number, default: 0 },
    coveredByLeave: { type: Number, default: 0 },
    lopDays:        { type: Number, default: 0 }
  },
  reason:           { type: String, required: true, trim: true, maxlength: 500 },
  isEmergency:      { type: Boolean, default: false },
  actingAdvisor: {
    classId:        { type: mongoose.Schema.Types.ObjectId, ref: 'Class', default: null },
    className:      { type: String, default: '', maxlength: 120, trim: true },
    teacherTrackId: { type: String, default: '', maxlength: 64, trim: true },
    teacherName:    { type: String, default: '', maxlength: 120, trim: true }
  },
  actingHod: {
    deptCode:       { type: String, default: '', maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
    teacherTrackId: { type: String, default: '', maxlength: 64, trim: true },
    teacherName:    { type: String, default: '', maxlength: 120, trim: true }
  },
  document: {
    driveFileId:    { type: String, default: null, maxlength: 64, trim: true },
    webViewLink:    { type: String, default: null, maxlength: 2048, trim: true },
    name:           { type: String, default: '', maxlength: 120, trim: true }
  },
  status:           {
    type: String,
    enum: [
      'draft', 'pending_hod', 'pending_principal', 'approved', 'rejected', 'withdrawn', 'cancelled', 'returned',
      'Pending', 'Approved', 'Rejected', 'Cancelled', 'Returned'
    ],
    default: 'Pending', maxlength: 64, trim: true
  },
  escalationLevel:  { type: String, enum: ['hod', 'principal'], default: 'hod', maxlength: 64, trim: true },
  hodStatus:        { type: String, enum: ['Pending', 'Approved', 'Rejected', 'Returned', 'Permitted', 'N/A'], default: 'Pending', maxlength: 64, trim: true },
  hodReviewedBy:    { type: String, default: '', maxlength: 120, trim: true },
  hodReviewedAt:    { type: Date, default: null },
  hodRemarks:       { type: String, default: '', maxlength: 500, trim: true },
  principalStatus:  { type: String, enum: ['Pending', 'Approved', 'Rejected', 'N/A'], default: 'N/A', maxlength: 64, trim: true },
  principalReviewedBy: { type: String, default: '', maxlength: 120, trim: true },
  principalReviewedAt: { type: Date, default: null },
  principalRemarks: { type: String, default: '', maxlength: 500, trim: true },
  substituteTeacherTrackId: { type: String, default: '', maxlength: 64, trim: true },
  substituteTeacherName:    { type: String, default: '', maxlength: 120, trim: true },
  substitutions: { type: [{
    slotTrackId:              { type: String, default: '', maxlength: 64, trim: true }, // FLV-YY-NNNNNN-S01
    date:                     { type: String, required: true, maxlength: 64, trim: true }, // YYYY-MM-DD
    day:                      { type: String, required: true, maxlength: 64, trim: true }, // 'Monday', 'Tuesday', etc.
    periodNumber:             { type: Number, required: true },
    classId:                  { type: mongoose.Schema.Types.ObjectId, ref: 'Class' },
    className:                { type: String, default: '', maxlength: 120, trim: true },
    subjectName:              { type: String, default: '', maxlength: 120, trim: true },
    subjectCode:              { type: String, default: '', maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
    hallNo:                   { type: String, default: '', maxlength: 64, trim: true },
    substituteTeacherId:      { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher' },
    substituteTeacherTrackId: { type: String, required: true, maxlength: 64, trim: true },
    substituteTeacherName:    { type: String, required: true, maxlength: 120, trim: true },
    status:                   {
      type: String,
      enum: ['pending', 'requested', 'accepted', 'rejected', 'confirmed', 'released', 'expired', 'cancelled'],
      default: 'pending', maxlength: 64, trim: true
    },
    assignedBy:               { type: String, enum: ['teacher', 'hod', 'ttc', 'principal', 'admin'], default: 'teacher', maxlength: 120, trim: true },
    isUnresolved:             { type: Boolean, default: false },
    rejectionReason:          { type: String, default: '', maxlength: 500, trim: true },
    notes:                    { type: String, default: '', maxlength: 2000, trim: true }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'substitutions exceeds max length 200' } },
  history: { type: [{
    action:       { type: String, required: true, maxlength: 64, trim: true },
    actorId:      { type: String, required: true, maxlength: 64, trim: true },
    actorName:    { type: String, default: '', maxlength: 120, trim: true },
    actorRole:    { type: String, default: '', maxlength: 64, trim: true },
    at:           { type: Date, default: Date.now },
    comment:      { type: String, default: '', maxlength: 2000, trim: true }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'history exceeds max length 2000' } }
}, { timestamps: true });

TeacherLeaveRequestSchema.index({ requestId: 1 }, { unique: true, sparse: true });
TeacherLeaveRequestSchema.index({ teacherId: 1, createdAt: -1 });
TeacherLeaveRequestSchema.index({ deptId: 1, status: 1 });
TeacherLeaveRequestSchema.index({ dates: 1, status: 1 });
TeacherLeaveRequestSchema.index({ 'substitutions.substituteTeacherTrackId': 1, 'substitutions.date': 1 });

TeacherLeaveRequestSchema.pre('save', async function() {
  if (!this.requestId) {
    const { nextTrackId } = require('../utils/requestIds');
    this.requestId = await nextTrackId('FLV');
  }
  if (Array.isArray(this.substitutions) && this.requestId) {
    this.substitutions.forEach((s, i) => {
      if (s && !s.slotTrackId) {
        s.slotTrackId = `${this.requestId}-S${String(i + 1).padStart(2, '0')}`;
      }
    });
  }
});

const LeaveRequestModel = mongoose.models.LeaveRequest || mongoose.model('LeaveRequest', LeaveRequestSchema);
const TeacherLeaveRequestModel = mongoose.models.TeacherLeaveRequest || mongoose.model('TeacherLeaveRequest', TeacherLeaveRequestSchema);

module.exports = {
  LeaveRequest:        LeaveRequestModel,
  StudentLeaveRequest: LeaveRequestModel,
  StudentLeave:        LeaveRequestModel,
  TeacherLeaveRequest: TeacherLeaveRequestModel,
};
