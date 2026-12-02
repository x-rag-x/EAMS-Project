const mongoose = require('mongoose');

const DesignationRuleSchema = new mongoose.Schema({
  designation: { type: String, required: true, trim: true, maxlength: 120 },
  minPerWeek:  { type: Number, default: 18, min: 0 },
  maxPerWeek:  { type: Number, default: 24, min: 0 },
  maxPerDay:   { type: Number, default: 5, min: 0 },
  maxInRow:    { type: Number, default: 3, min: 0 },
  floorLoad:   { type: Number, default: 10, min: 0 },
  // STF-11: the department's own seniority ranking of this designation (higher = more senior).
  // Empty means the built-in ranking in services/workload.js applies.
  rank:        { type: Number, default: null, min: 0 },
}, { _id: false });

const WorkloadPolicySchema = new mongoose.Schema({
  deptId:           { type: mongoose.Schema.Types.ObjectId, ref: 'Department', required: true },
  deptName:         { type: String, default: '', maxlength: 64, trim: true },
  designationRules: { type: [DesignationRuleSchema], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'designationRules exceeds max length 200' } },
  updatedBy:        { type: String, default: '', maxlength: 64, trim: true },
}, { timestamps: true });

WorkloadPolicySchema.index({ deptId: 1 }, { unique: true });

module.exports = {
  WorkloadPolicy: mongoose.model('WorkloadPolicy', WorkloadPolicySchema),
};
