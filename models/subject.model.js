const mongoose = require('mongoose');

const SubjectSchema = new mongoose.Schema({
  trackId:     { type: String, trim: true, maxlength: 64 },
  name:        { type: String, required: true, trim: true, maxlength: 120 },
  courseCode:  { type: String, trim: true, default: '', uppercase: true, maxlength: 64, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ }, // e.g. 25CSS301
  code:        { type: String, trim: true, default: '', uppercase: true, maxlength: 64, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ }, // Alias for courseCode
  shortForm:   { type: String, required: true, trim: true, uppercase: true, maxlength: 64 }, // Subject Short Form, e.g. DSA
  shortName:   { type: String, trim: true, default: '', uppercase: true, maxlength: 120 }, // Alias for shortForm
  subjectCode: { type: String, required: true, trim: true, unique: true, sparse: true, uppercase: true, maxlength: 64, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ }, // courseCode + '-' + shortForm (e.g. 25CSS301-DSA)
  credits:     { type: Number, default: 3 },
  type:        { type: String, enum: ['Theory','Lab','Project'], default: 'Theory', maxlength: 64, trim: true },
  deptId:      { type: mongoose.Schema.Types.ObjectId, ref: 'Department' },
  deptName:    { type: String, default: '', maxlength: 64, trim: true },
  deptCode:    { type: String, default: '', maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
  regulation:  { type: String, trim: true, default: '', maxlength: 64 },
  slotsMin:         { type: Number, default: 5 },
  slotsTarget:      { type: Number, default: 5 },
  slotsMax:         { type: Number, default: 7 },
  isBlend:          { type: Boolean, default: false },
  blendTheorySlots: { type: Number, default: 0 },
  blendLabSlots:    { type: Number, default: 0 },
  // PER-11, STF-1: a blend may have a different teacher for its theory part and its lab part.
  theoryTeacherId:  { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', default: null },
  labTeacherId:     { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', default: null },
  blockLength:      { type: Number, default: 1 },
  category:         { type: String, enum: ['important','easy','hard'], default: 'easy', maxlength: 64, trim: true },
  component:        { type: String, enum: ['theory', 'lab', 'both'], default: 'theory', maxlength: 64, trim: true },
  labComponentId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Subject', default: null },
  theoryComponentId:{ type: mongoose.Schema.Types.ObjectId, ref: 'Subject', default: null },
}, { timestamps: true });

SubjectSchema.index({ deptId: 1 });
SubjectSchema.index({ deptId: 1, regulation: 1 });
SubjectSchema.index({ regulation: 1 });
SubjectSchema.index({ courseCode: 1 });
SubjectSchema.index({ code: 1 });
SubjectSchema.index({ shortForm: 1 });
SubjectSchema.index({ shortName: 1 });
SubjectSchema.index({ category: 1 });
SubjectSchema.index({ labComponentId: 1 });
SubjectSchema.index({ theoryComponentId: 1 });

function syncSubjectModelFields(doc, isPartialUpdate = false) {
  if (!doc) return;
  if (!isPartialUpdate || doc.courseCode !== undefined || doc.code !== undefined) {
    var cCode = (doc.courseCode || doc.code || '').trim().toUpperCase();
    doc.courseCode = cCode;
    doc.code = cCode;
  }
  if (!isPartialUpdate || doc.shortForm !== undefined || doc.shortName !== undefined) {
    var sForm = (doc.shortForm || doc.shortName || '').trim().toUpperCase();
    doc.shortForm = sForm;
    doc.shortName = sForm;
  }
  if (doc.courseCode && doc.shortForm) {
    doc.subjectCode = doc.courseCode + '-' + doc.shortForm;
  }

  // Derive component & blockLength (without silently overwriting slot counts or partial updates)
  if (doc.type === 'Lab') {
    doc.blockLength = 3;
    doc.component = 'lab';
  } else if (doc.isBlend && (!isPartialUpdate || doc.type !== undefined)) {
    doc.blendLabSlots = 3;
    doc.component = 'both';
  } else if (!isPartialUpdate && !doc.component) {
    doc.component = 'theory';
  }
}

function validateSubjectFields(doc, isPartialUpdate = false) {
  if (!doc) return;

  // Rule: slotsMin <= slotsTarget <= slotsMax (TIM-3)
  if (typeof doc.slotsMin === 'number' && typeof doc.slotsTarget === 'number') {
    if (doc.slotsMin > doc.slotsTarget) {
      throw new Error(`Invalid slot limits: slotsMin (${doc.slotsMin}) cannot exceed slotsTarget (${doc.slotsTarget})`);
    }
  }
  if (typeof doc.slotsTarget === 'number' && typeof doc.slotsMax === 'number') {
    if (doc.slotsTarget > doc.slotsMax) {
      throw new Error(`Invalid slot limits: slotsTarget (${doc.slotsTarget}) cannot exceed slotsMax (${doc.slotsMax})`);
    }
  }
  if (typeof doc.slotsMin === 'number' && typeof doc.slotsMax === 'number') {
    if (doc.slotsMin > doc.slotsMax) {
      throw new Error(`Invalid slot limits: slotsMin (${doc.slotsMin}) cannot exceed slotsMax (${doc.slotsMax})`);
    }
  }

  // Rule: a Lab has blockLength = 3 and min, target and max are multiples of 3 (PER-3)
  if (doc.type === 'Lab') {
    if ((!isPartialUpdate || doc.blockLength !== undefined) && doc.blockLength !== 3) {
      throw new Error(`A Lab course must have blockLength = 3 (found: ${doc.blockLength})`);
    }
    if (typeof doc.slotsMin === 'number' && doc.slotsMin % 3 !== 0) {
      throw new Error(`Lab course slotsMin (${doc.slotsMin}) must be a multiple of 3`);
    }
    if (typeof doc.slotsTarget === 'number' && doc.slotsTarget % 3 !== 0) {
      throw new Error(`Lab course slotsTarget (${doc.slotsTarget}) must be a multiple of 3`);
    }
    if (typeof doc.slotsMax === 'number' && doc.slotsMax % 3 !== 0) {
      throw new Error(`Lab course slotsMax (${doc.slotsMax}) must be a multiple of 3`);
    }
  }

  // Rule: a blend (Theory/combined record) has blendLabSlots = 3, and min <= blendTheorySlots + 3 <= max (PER-11, STF-1)
  if (doc.isBlend && doc.type !== 'Lab') {
    if ((!isPartialUpdate || doc.blendLabSlots !== undefined) && doc.blendLabSlots !== 3) {
      throw new Error(`A blended course must have blendLabSlots = 3 (found: ${doc.blendLabSlots})`);
    }
    const theorySlots = typeof doc.blendTheorySlots === 'number' ? doc.blendTheorySlots : 0;
    const totalSlots = theorySlots + 3;
    if (typeof doc.slotsMin === 'number' && doc.slotsMin > totalSlots) {
      throw new Error(`Blended course slotsMin (${doc.slotsMin}) exceeds blendTheorySlots + 3 (${totalSlots})`);
    }
    if (typeof doc.slotsMax === 'number' && totalSlots > doc.slotsMax) {
      throw new Error(`Blended course blendTheorySlots + 3 (${totalSlots}) exceeds slotsMax (${doc.slotsMax})`);
    }
  }
}

SubjectSchema.pre('validate', function (next) {
  try {
    syncSubjectModelFields(this);
    validateSubjectFields(this);
    if (typeof next === 'function') next();
  } catch (err) {
    if (typeof next === 'function') return next(err);
    throw err;
  }
});

SubjectSchema.pre('save', function (next) {
  try {
    syncSubjectModelFields(this);
    validateSubjectFields(this);
    if (typeof next === 'function') next();
  } catch (err) {
    if (typeof next === 'function') return next(err);
    throw err;
  }
});

SubjectSchema.pre('findOneAndUpdate', function (next) {
  var update = this.getUpdate();
  if (update) {
    var target = update.$set ? update.$set : update;
    try {
      syncSubjectModelFields(target, true);
      validateSubjectFields(target, true);
      this.setUpdate(update);
    } catch (err) {
      if (typeof next === 'function') return next(err);
      throw err;
    }
  }
  if (typeof next === 'function') next();
});

module.exports = {
  Subject: mongoose.model('Subject', SubjectSchema),
};
