'use strict';
const mongoose = require('mongoose');

const text = max => ({ type: String, default: '', maxlength: max, trim: true });

// One row per kind of error, counted. No person, no address codes, no typed text. Gone 30 days after it was last seen.
const ErrorReportSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true, maxlength: 64 },
  kind: { type: String, enum: ['crash', 'page'], required: true },
  message: text(200),
  where: text(160),   // file and line
  page: text(60),     // first page it was seen on, e.g. /teacher/attendance
  count: { type: Number, default: 0 },
  today: { day: text(10), count: { type: Number, default: 0 } },
  firstAt: { type: Date, default: Date.now },
  lastAt: { type: Date, default: Date.now, expires: 30 * 24 * 60 * 60 },
  told: { type: Boolean, default: false } // a crash is told to the Sudo Admins after the restart
});

module.exports = { ErrorReport: mongoose.model('ErrorReport', ErrorReportSchema) };
