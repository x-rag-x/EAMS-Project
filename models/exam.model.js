const mongoose = require('mongoose');
const { normalizeYearRange } = require('../utils/yearFormat');

const ExamSessionSchema = new mongoose.Schema({
  date:           { type: String, required: true, maxlength: 64, trim: true }, // 'YYYY-MM-DD'
  session:        { type: String, enum: ['FN', 'AN'], default: 'FN', maxlength: 64, trim: true },
  subjectId:      { type: mongoose.Schema.Types.ObjectId, ref: 'Subject', default: null },
  subjectName:    { type: String, default: '', maxlength: 120, trim: true },
  halls:          [{ type: mongoose.Schema.Types.ObjectId, ref: 'Room' }],
  hallNames:      [{ type: String, maxlength: 64, trim: true }],
  calendarMarkId: { type: String, default: '', maxlength: 64, trim: true },
  timing:         {
    start: { type: String, default: '09:30', maxlength: 64, trim: true },
    end:   { type: String, default: '12:30', maxlength: 64, trim: true }
  }
}, { _id: false });

const ExamSchema = new mongoose.Schema({
  ExamTrackId:  { type: String, required: true, unique: true, maxlength: 64, trim: true },
  batch:        { type: String, required: true, trim: true, set: v => normalizeYearRange(v), maxlength: 64 },
  academicYear: { type: String, default: '', trim: true, set: v => normalizeYearRange(v), maxlength: 64 },
  year:         { type: String, default: 'I', maxlength: 64, trim: true },
  semester:     { type: String, enum: ['I','II','III','IV', 'V', 'VI', 'VII', 'VIII'], required: true, maxlength: 64, trim: true },
  termId:       { type: String, default: null, maxlength: 64, trim: true },
  deptId:       { type: mongoose.Schema.Types.ObjectId, ref: 'Department', default: null },
  deptName:     { type: String, default: '', maxlength: 64, trim: true },
  classIds:     [{ type: mongoose.Schema.Types.ObjectId, ref: 'Class' }],
  isCommonExam: { type: Boolean, default: false },
  examType:     { type: String, enum: ['Internal 1','Internal 2','Practicals','Semester'], required: true, maxlength: 64, trim: true },
  title:        { type: String, required: true, trim: true, maxlength: 120 },
  sessions:     { type: [ExamSessionSchema], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'sessions exceeds max length 200' } },
  Dates:        { type: [{ type: String, maxlength: 64, trim: true }], default: [] },
  timing:       {
    start: { type: String, default: '09:30', maxlength: 64, trim: true },
    end:   { type: String, default: '12:30', maxlength: 64, trim: true }
  },
  notes:        { type: String, default: '', maxlength: 2000, trim: true },
  status:       { type: String, enum: ['upcoming','ongoing','completed','cancelled'], default: 'upcoming', maxlength: 64, trim: true },
  createdBy:    { type: String, default: '', maxlength: 120, trim: true },
  history: { type: [{
    updatedBy: { type: String, default: '', maxlength: 64, trim: true },
    updatedAt: { type: Date, default: null },
    field:     { type: String, default: '', maxlength: 64, trim: true },
    oldValue:  { type: String, default: '', maxlength: 2000, trim: true },
    newValue:  { type: String, default: '', maxlength: 2000, trim: true },
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'history exceeds max length 2000' } },
  isFinalized:  { type: Boolean, default: false },
  finalizedBy:  { type: String, default: null, maxlength: 120, trim: true },
  finalizedAt:  { type: Date, default: null },
  cancelledBy:  { type: String, default: '', maxlength: 120, trim: true },
  cancelledAt:  { type: Date, default: null },
  cancelReason: { type: String, default: '', maxlength: 500, trim: true },
}, { timestamps: true });

ExamSchema.index({ deptId: 1 });
ExamSchema.index({ batch: 1 });
ExamSchema.index({ semester: 1 });
ExamSchema.index({ Dates: 1 });
ExamSchema.index({ status: 1 });
ExamSchema.index({ 'sessions.date': 1 });

function syncExamDatesAndStatus(doc) {
  if (!doc) return;
  // If sessions provided, sync Dates from sessions
  if (Array.isArray(doc.sessions) && doc.sessions.length > 0) {
    const rawDates = doc.sessions.map(s => s && s.date ? String(s.date).split('T')[0] : '').filter(Boolean);
    doc.Dates = Array.from(new Set(rawDates)).sort();
  } else if (Array.isArray(doc.Dates) && doc.Dates.length > 0) {
    // If Dates provided without sessions, create default session entries
    const defTiming = doc.timing || { start: '09:30', end: '12:30' };
    doc.sessions = doc.Dates.map(d => ({
      date: String(d).split('T')[0],
      session: 'FN',
      timing: defTiming,
      halls: [],
      hallNames: []
    }));
  }

  // Derive status unless explicitly cancelled
  if (doc.cancelledAt || doc.status === 'cancelled') {
    doc.status = 'cancelled';
    return;
  }
  const dates = Array.isArray(doc.Dates) ? doc.Dates.filter(Boolean).sort() : [];
  if (!dates.length) {
    doc.status = 'upcoming';
    return;
  }
  const todayStr = new Date().toISOString().slice(0, 10);
  const minDate = dates[0];
  const maxDate = dates[dates.length - 1];
  if (todayStr < minDate) {
    doc.status = 'upcoming';
  } else if (todayStr > maxDate) {
    doc.status = 'completed';
  } else {
    doc.status = 'ongoing';
  }
}

ExamSchema.pre('validate', function () {
  syncExamDatesAndStatus(this);
});

ExamSchema.pre('save', function () {
  syncExamDatesAndStatus(this);
});

module.exports = {
  Exam: mongoose.model('Exam', ExamSchema),
};
