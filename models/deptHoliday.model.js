const mongoose = require('mongoose');

/**
 * A day off or half-day for one department. The college calendar (CalendarDay) covers the whole college.
 * Read it through services/deptHolidays.js, which lays it over the college calendar.
 */
const DeptHolidaySchema = new mongoose.Schema({
  date:     { type: String, required: true, maxlength: 10, trim: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // IST
  deptCode: { type: String, required: true, uppercase: true, maxlength: 64, trim: true, match: /^[A-Za-z0-9._:/ -]+$/ },
  dayType:  { type: String, enum: ['holiday', 'half-day', 'leave'], default: 'holiday', maxlength: 64, trim: true },
  comments: { type: String, default: '', maxlength: 2000, trim: true },
  declaredBy: {
    trackId: { type: String, default: '', maxlength: 64, trim: true },
    name:    { type: String, default: '', maxlength: 120, trim: true }
  }
}, { timestamps: true });

DeptHolidaySchema.index({ date: 1, deptCode: 1 }, { unique: true });

module.exports = {
  DeptHoliday: mongoose.model('DeptHoliday', DeptHolidaySchema)
};
