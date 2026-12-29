'use strict';

/**
 * models/term.model.js
 * The semester history. A term is one batch in one semester; Class, Year.batches, SectionTimetable and
 * StudentAttendance stay as they are, as the live copy of the running term.
 *
 *   Term          one batch, one semester
 *   ClassTerm     one class in one term
 *   TermResult    one student in one term: the final numbers
 *   TermRollover  the switch of one batch to its next semester. Batches that share a maintenance window have one each
 *
 * `termId` in every other collection is Term.trackId (TRM-YY-NNNNNN). Days are college days, YYYY-MM-DD.
 */
const mongoose = require('mongoose');
const { normalizeYearRange, toBatchTrackId } = require('../utils/yearFormat');
const { yearOf, academicYearOf } = require('../utils/semester');
const modelHooks = require('../utils/modelHooks');

const text = (maxlength, extra = {}) => ({ type: String, default: '', maxlength, trim: true, ...extra });
const day = (extra = {}) => text(10, { match: /^(?:|\d{4}-\d{2}-\d{2})$/, ...extra });
const list = (type, max) => ({ type: [type], validate: { validator: v => !Array.isArray(v) || v.length <= max, message: `exceeds max length ${max}` } });

// Class days that were refused before the switch, and until when they can still be marked
const catchUp = { from: day(), to: day(), until: day() };
const TERM_STATUSES = ['planned', 'scheduled', 'active', 'correcting', 'closed'];

const TermSchema = new mongoose.Schema({
  trackId: text(64, { default: undefined }),
  batchTrackId: text(64),
  batch: { type: String, required: true, maxlength: 64, trim: true, set: normalizeYearRange },
  semester: { type: Number, required: true, min: 1, max: 8, validate: Number.isInteger },
  // Worked out from the batch and the semester, never entered
  yearOfStudy: { type: Number, min: 1, max: 4 },
  academicYear: text(64),
  // Copied at the switch: an old semester keeps the minimum it was judged by
  regulation: text(64),
  minAttendance: { type: Number, default: null, min: 0, max: 100 },
  startDate: day({ required: true }),
  endDate: day(), // the day before the next term starts; empty while there is none
  plannedEnd: day(), // the last teaching day; information only
  status: { type: String, enum: TERM_STATUSES, default: 'planned', maxlength: 16 },
  correctionClosesOn: day(),
  catchUp,
  history: list({ _id: false, at: Date, by: text(120), change: text(64), from: text(64), to: text(64), reason: text(500) }, 500)
}, { timestamps: true });

TermSchema.pre('validate', async function () {
  this.batchTrackId = this.batchTrackId || toBatchTrackId(this.batch) || '';
  this.yearOfStudy = yearOf(this.semester);
  this.academicYear = academicYearOf(this.batch, this.semester) || '';
  if (!this.trackId) this.trackId = await modelHooks.nextTrackId('TRM');
});
TermSchema.index({ trackId: 1 }, { unique: true });
TermSchema.index({ batch: 1, semester: 1 }, { unique: true });
// The database itself refuses two running semesters for one batch
TermSchema.index({ batch: 1 }, { unique: true, name: 'one_active_term', partialFilterExpression: { status: 'active' } });

const ClassTermSchema = new mongoose.Schema({
  classId: { type: mongoose.Schema.Types.ObjectId, ref: 'Class', required: true },
  termId: text(64, { required: true, default: undefined }),
  plan: {
    roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'Room', default: null },
    hallNo: text(64),
    repTrackIds: list({ type: String, maxlength: 64, trim: true }, 10)
  },
  subjectSetId: { type: mongoose.Schema.Types.ObjectId, ref: 'SemesterSubjectSet', default: null },
  commitTrackId: text(64),
  attendanceOpen: { type: Boolean, default: true },
  closedReason: text(500),
  catchUp, // a class opened after the switch
  closing: { type: mongoose.Schema.Types.Mixed, default: null } // the copy made at the end of the semester
}, { timestamps: true });
ClassTermSchema.index({ classId: 1, termId: 1 }, { unique: true });
ClassTermSchema.index({ termId: 1 });

const TermResultSchema = new mongoose.Schema({
  termId: text(64, { required: true, default: undefined }),
  studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true },
  studentTrackId: text(64, { required: true, default: undefined }),
  classId: { type: mongoose.Schema.Types.ObjectId, ref: 'Class', default: null },
  className: text(120),
  semester: { type: Number, required: true, min: 1, max: 8 },
  held: { type: Number, default: 0 },
  present: { type: Number, default: 0 },
  correction: { type: Number, default: 0 },
  pct: { type: Number, default: null }, // null: no classes held
  minimum: { type: Number, default: null },
  subjects: list({ _id: false, subjectTrackId: text(64), held: Number, present: Number }, 200),
  trust: { score: { type: Number, default: null }, band: text(16), locked: { type: Boolean, default: false }, lockedUntil: { type: Date, default: null }, lockReason: text(500), lockEventId: text(64) },
  final: { type: Boolean, default: false }
}, { timestamps: true });
TermResultSchema.index({ termId: 1, studentId: 1 }, { unique: true });
TermResultSchema.index({ studentTrackId: 1 });

const TermRolloverSchema = new mongoose.Schema({
  trackId: text(64, { default: undefined }),
  batch: { type: String, required: true, maxlength: 64, trim: true, set: normalizeYearRange },
  fromTermId: text(64), // empty for the first semester of a new batch
  toTermId: text(64, { required: true, default: undefined }),
  semester: { type: Number, required: true, min: 1, max: 8 },
  effectiveDate: day({ required: true }),
  windowTrackId: text(64),
  readiness: { type: mongoose.Schema.Types.Mixed, default: null },
  status: { type: String, enum: ['scheduled', 'running', 'blocked', 'stopped', 'done', 'cancelled', 'undone'], default: 'scheduled', maxlength: 16 },
  open: { type: Boolean, default: true }, // false once it is done, cancelled or undone
  direction: { type: String, enum: ['forward', 'back'], default: 'forward', maxlength: 8 },
  error: text(2000), // why it is blocked or stopped
  notReady: list(text(64), 200), // classes that a forced switch leaves closed
  movingTermIds: list(text(64), 40), // every term that starts in the same window
  scheduledBy: { trackId: text(64), name: text(120) },
  forced: { by: text(120), reason: text(500), at: { type: Date, default: null } },
  undone: { by: text(120), reason: text(500), at: { type: Date, default: null } },
  steps: list({ _id: false, key: text(64), status: text(16), counts: mongoose.Schema.Types.Mixed, error: text(2000), startedAt: Date, finishedAt: Date }, 50)
}, { timestamps: true });
TermRolloverSchema.pre('validate', async function () {
  if (!this.trackId) this.trackId = await modelHooks.nextTrackId('ROL');
});
TermRolloverSchema.index({ trackId: 1 }, { unique: true });
TermRolloverSchema.index({ status: 1, effectiveDate: 1 });
TermRolloverSchema.index({ windowTrackId: 1 });
TermRolloverSchema.index({ batch: 1 }, { unique: true, name: 'one_open_switch', partialFilterExpression: { open: true } });

module.exports = {
  Term: mongoose.model('Term', TermSchema),
  ClassTerm: mongoose.model('ClassTerm', ClassTermSchema),
  TermResult: mongoose.model('TermResult', TermResultSchema),
  TermRollover: mongoose.model('TermRollover', TermRolloverSchema)
};
