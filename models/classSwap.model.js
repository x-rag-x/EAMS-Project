'use strict';

const mongoose = require('mongoose');

const text = max => ({ type: String, default: '', maxlength: max, trim: true });
const person = { teacherId: { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', required: true }, trackId: { type: String, required: true, maxlength: 64 }, name: text(120) };
const lesson = {
  date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  classId: { type: mongoose.Schema.Types.ObjectId, ref: 'Class', required: true },
  className: text(120), deptId: { type: mongoose.Schema.Types.ObjectId, ref: 'Department', default: null },
  subject: text(120), room: text(64), start: text(5), end: text(5),
  periods: { type: [Number], required: true },
  starts: { type: [Number], required: true } // first period of each timetable entry: a double can be one entry
};

/** Two teachers take each other's class once. Final when the colleague accepts; the HOD can cancel it before it begins. */
const ClassSwapSchema = new mongoose.Schema({
  requester: person,
  colleague: person,
  give: lesson, // the requester's class
  take: lesson, // the colleague's class
  reason: text(500),
  status: { type: String, enum: ['pending', 'applying', 'accepted', 'declined', 'withdrawn', 'expired', 'cancelled'], default: 'pending' },
  answer: text(500),
  decidedAt: { type: Date, default: null },
  cancelledBy: { trackId: text(64), name: text(120) }
}, { timestamps: true });

ClassSwapSchema.index({ 'requester.trackId': 1, status: 1 });
ClassSwapSchema.index({ 'colleague.trackId': 1, status: 1 });
// One open request for a class at a time
ClassSwapSchema.index({ 'requester.trackId': 1, 'give.classId': 1, 'give.date': 1, 'give.start': 1 }, { unique: true, partialFilterExpression: { status: 'pending' } });

module.exports = { ClassSwap: mongoose.model('ClassSwap', ClassSwapSchema) };
