const mongoose = require('mongoose');

const ClassSessionSchema = new mongoose.Schema({
  date: {
    type: String,
    required: true, // YYYY-MM-DD in IST
    index: true, maxlength: 64, trim: true
  },
  classId: {
    type: String,
    required: true,
    index: true, maxlength: 64, trim: true
  },
  className: {
    type: String,
    default: '', maxlength: 120, trim: true
  },
  deptCode: {
    type: String,
    required: true,
    uppercase: true,
    index: true, maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/
  },
  year: {
    type: mongoose.Schema.Types.Mixed,
    default: 1
  },
  section: {
    type: String,
    default: 'A', maxlength: 120, trim: true
  },
  periodNumber: {
    type: Number,
    required: true,
    index: true
  },
  span: {
    type: Number,
    default: 1
  },
  start: {
    type: String,
    required: true, maxlength: 64, trim: true // HH:MM
  },
  end: {
    type: String,
    required: true, maxlength: 64, trim: true // HH:MM
  },
  timingSetId: {
    type: String,
    default: null, maxlength: 64, trim: true
  },
  slotType: {
    type: String,
    enum: ['theory', 'lab', 'library', 'sports', 'training', 'seminar', 'exam'],
    default: 'theory', maxlength: 64, trim: true
  },
  subjectId: {
    type: String,
    default: null, maxlength: 64, trim: true
  },
  subjectName: {
    type: String,
    default: '', maxlength: 120, trim: true
  },
  room: {
    type: String,
    default: '', maxlength: 64, trim: true
  },
  scheduledTeacher: {
    trackId: { type: String, default: '', maxlength: 64, trim: true },
    name:    { type: String, default: '', maxlength: 120, trim: true }
  },
  actualTeacher: {
    trackId: { type: String, default: null, maxlength: 64, trim: true },
    name:    { type: String, default: null, maxlength: 120, trim: true }
  },
  slotKey: {
    type: String,
    default: '', maxlength: 64, trim: true
  },
  slotHash: {
    type: String,
    default: '', maxlength: 256
  },
  timetableTrackId: {
    type: String,
    default: '', maxlength: 64, trim: true
  },
  timetableVersion: {
    type: Number,
    default: 1
  },
  productionVersionId: {
    type: String,
    default: null, maxlength: 120, trim: true
  },
  roomId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Room',
    default: null
  },
  timetableDrift: {
    type: Boolean,
    default: false
  },
  source: {
    type: String,
    enum: ['timetable', 'substitution', 'extra'],
    default: 'timetable', maxlength: 64, trim: true
  },
  status: {
    type: String,
    enum: ['scheduled', 'cancelled', 'holiday', 'exam'],
    default: 'scheduled', maxlength: 64, trim: true
  },
  startClass: {
    at:  { type: Date, default: null },
    geo: { type: String, enum: ['ok', 'outside', 'denied'], default: null, maxlength: 120, trim: true }
  },
  attendance: {
    savedAt:           { type: Date, default: null },
    savedBy:           { type: String, default: null, maxlength: 120, trim: true },
    lastEditedAt:      { type: Date, default: null },
    lastEditedBy:      { type: String, default: null, maxlength: 120, trim: true },
    minutesAfterStart: { type: Number, default: null },
    onTime:            { type: Boolean, default: null },
    present:           { type: Number, default: 0 },
    absent:            { type: Number, default: 0 },
    od:                { type: Number, default: 0 },
    leave:             { type: Number, default: 0 },
    hostelLeave:       { type: Number, default: 0 },
    total:             { type: Number, default: 0 }
  },
  leavePendingPrincipal: {
    type: Boolean,
    default: false
  },
  notes: { type: [{
    by:   { type: String, maxlength: 64, trim: true },
    text: { type: String, maxlength: 2000, trim: true },
    at:   { type: Date, default: Date.now }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'notes exceeds max length 200' } },
  flags: {
    type: [{ type: String, maxlength: 500, trim: true }],
    default: []
  }
}, { timestamps: true });

// Invariant unique index & query optimization indexes
ClassSessionSchema.index({ date: 1, classId: 1, periodNumber: 1 }, { unique: true });
ClassSessionSchema.index({ date: 1, deptCode: 1, periodNumber: 1 });
ClassSessionSchema.index({ date: 1, 'actualTeacher.trackId': 1 });
ClassSessionSchema.index({ date: 1, 'scheduledTeacher.trackId': 1 });

module.exports = {
  ClassSession: mongoose.model('ClassSession', ClassSessionSchema)
};
