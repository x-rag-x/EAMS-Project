const mongoose = require('mongoose');

const DepartmentSchema = new mongoose.Schema({
  trackId: { type: String, trim: true, maxlength: 64 },
  name:            { type: String, required: true, unique: true, trim: true, maxlength: 120 },
  code:            { type: String, required: true, unique: true, trim: true, uppercase: true, maxlength: 64, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
  number:          { type: String, default: '', trim: true, maxlength: 64 },         // 3-digit register code e.g. "104"
  twoLetterCode:   { type: String, default: '', trim: true, lowercase: true, maxlength: 64, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ }, // e.g. "cs"
  threeLetterCode: { type: String, default: '', trim: true, uppercase: true, maxlength: 64, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ }, // e.g. "CSE"
  hodId:   { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  hodName: { type: String, default: '', maxlength: 120, trim: true },
  secondaryHodId:   { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  secondaryHodName: { type: String, default: '', maxlength: 120, trim: true },
  category: { type: String, enum: ['programme', 'supporting'], default: 'programme', trim: true, maxlength: 64 },
  fixedActivities: { type: [{
    code:             { type: String, trim: true, required: true, maxlength: 64, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
    name:             { type: String, trim: true, required: true, maxlength: 120 },
    defaultTeacherId: { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', default: null },
    defaultRoomId:    { type: mongoose.Schema.Types.ObjectId, ref: 'Room', default: null },
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'fixedActivities exceeds max length 200' } },
  courseType:   { type: String, enum: ['UG','PG','None'], default: 'None', maxlength: 64, trim: true },
  branch:       { type: String, enum: ['M.E','M.TECH','B.E','B.TECH','None','N/A'], default: 'None', maxlength: 120, trim: true },
  icon:         { type: String, default: 'building2', trim: true, maxlength: 2048 },
  // Bulk imports: lets this department's class advisors start student imports
  // for the classes they advise. Set by a Sudo Admin in Admin > Executive Access >
  // Manage Privileges. Off by default.
  bulkAdvisorAccess: {
    enabled:   { type: Boolean, default: false },
    updatedBy: { type: String, default: '', maxlength: 64, trim: true },
    updatedAt: { type: Date, default: null }
  },
}, { timestamps: true });

DepartmentSchema.pre('save', function () {
  if (!this.threeLetterCode && this.code) {
    this.threeLetterCode = this.code.toUpperCase();
  }
});

DepartmentSchema.index({ category: 1 });
DepartmentSchema.index(
  { twoLetterCode: 1 },
  { unique: true, partialFilterExpression: { twoLetterCode: { $type: 'string', $gt: '' } } }
);

module.exports = {
  Department: mongoose.model('Department', DepartmentSchema),
};
