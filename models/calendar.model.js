const mongoose = require('mongoose');

const CalendarDaySchema = new mongoose.Schema({
  CalendarTrackId    : { type: String, required: true, unique: true, maxlength: 64, trim: true},
  date         : { type: Date, required: true, unique: true },
  month        : { type: String, default: '', maxlength: 64, trim: true },
  year         : { type: String, default: '', maxlength: 64, trim: true },
  day          : { type: String, 
    enum: ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'], 
    required: true, maxlength: 64, trim: true },
  details: { type: [{
    year     : { type: String, enum: ['I', 'II', 'III', 'IV'], maxlength: 64, trim: true },
    deptId   : { type: mongoose.Schema.Types.ObjectId, ref: 'Department', default: null },
    deptCode : { type: String, default: '', maxlength: 64, trim: true },
    examTrackId: { type: String, default: '', maxlength: 64, trim: true },
    followsWeekday: { type: String, default: '', maxlength: 32, trim: true },
    dayType  : { type: String, enum: ['working', 'leave', 'holiday', 'exam', 'half-day', 'vacation', 'event', 'assessment'], default: 'working', maxlength: 64, trim: true},
    comments : { type: String, default: '', trim: true, maxlength: 2000 },
    timing   : { start : { type: String, default: '08:30', maxlength: 64, trim: true }, end: { type: String, default: '16:30', maxlength: 64, trim: true }},
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'details exceeds max length 200' } },
  createdBy    : { type: String, default: '', maxlength: 120, trim: true },
  createdAt    : { type: Date, default: Date.now },
  history: { type: [{
    updatedBy    : { type: String, default: '', maxlength: 64, trim: true },
    updatedAt    : { type: Date, default: null},
    field        : { type: String, default: '', maxlength: 64, trim: true },
    oldValue     : { type: String, default: '', maxlength: 2000, trim: true },
    newValue     : { type: String, default: '', maxlength: 2000, trim: true },
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'history exceeds max length 2000' } },
  isFinalized   : { type: Boolean, default: false },
  finalizedBy   : { type: String, default: null, maxlength: 120, trim: true },
  finalizedAt   : { type: Date, default: null },
});

const CalendarDay = mongoose.model('CalendarDay', CalendarDaySchema);

module.exports = {
  CalendarDay,
  AcademicCalendar: CalendarDay,
  Calendar: CalendarDay,
};

