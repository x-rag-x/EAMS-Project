const mongoose = require('mongoose');

const ResponsibilitySchema = new mongoose.Schema({
  trackId:              { type: String, required: true, unique: true, maxlength: 64, trim: true },
  name:                 { type: String, required: true, trim: true, maxlength: 120 },
  scope:                { type: String, enum: ['department', 'institute'], default: 'institute', maxlength: 64, trim: true },
  workloadPeriodsPerWeek: { type: Number, required: true, min: 0 },
  deptId:               { type: mongoose.Schema.Types.ObjectId, ref: 'Department', default: null },
  deptName:             { type: String, default: '', maxlength: 64, trim: true },
  assignedTeachers:     [{ type: mongoose.Schema.Types.ObjectId, ref: 'Teacher' }],
  createdBy:            { type: String, default: '', maxlength: 120, trim: true },
}, { timestamps: true });

ResponsibilitySchema.index({ scope: 1 });
ResponsibilitySchema.index({ deptId: 1 });
ResponsibilitySchema.index({ assignedTeachers: 1 });

module.exports = {
  Responsibility: mongoose.model('Responsibility', ResponsibilitySchema),
};
