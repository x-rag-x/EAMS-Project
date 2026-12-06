const mongoose = require('mongoose');

/**
 * Student import window (Bulk imports). A Sudo Admin opens one window a year with dates;
 * class advisors can start student imports only while it is open.
 * jobs/importWindow.js moves 'scheduled' -> 'open' -> 'closed' on the dates.
 */
const ImportWindowSchema = new mongoose.Schema({
  year:     { type: Number, required: true, min: 2000, max: 2200 },
  opensAt:  { type: Date, required: true },
  closesAt: { type: Date, required: true },
  roles: {
    type: [{ type: String, enum: ['classAdvisor', 'secondaryClassAdvisor'], maxlength: 32, trim: true }],
    default: ['classAdvisor', 'secondaryClassAdvisor']
  },
  // Empty = every department
  deptIds:  [{ type: mongoose.Schema.Types.ObjectId, ref: 'Department' }],
  types:    { type: [{ type: String, enum: ['student'], maxlength: 16, trim: true }], default: ['student'] },
  status:   { type: String, enum: ['scheduled', 'open', 'closed'], default: 'scheduled', maxlength: 16, trim: true },
  createdBy:  { type: String, default: '', maxlength: 120, trim: true },
  createdById: { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', default: null },
  closedBy:   { type: String, default: '', maxlength: 120, trim: true },
  closedAt:   { type: Date, default: null },
  remindersSentAt: { type: Date, default: null },
  history: { type: [{
    action: { type: String, maxlength: 32, trim: true },
    by:     { type: String, maxlength: 120, trim: true },
    at:     { type: Date, default: Date.now },
    detail: { type: String, default: '', maxlength: 300, trim: true }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'history exceeds max length 200' } }
}, { timestamps: true });

ImportWindowSchema.index({ status: 1, opensAt: 1 });
ImportWindowSchema.index({ year: -1 });

module.exports = {
  ImportWindow: mongoose.model('ImportWindow', ImportWindowSchema)
};
