const mongoose = require('mongoose');

/**
 * LinkCode Model (URL plan Task 5, dev/plan/ongoing/url-routing/PLAN.md)
 * A short random code that stands for one record in a page address, so an address never carries a
 * database id: /admin/dept/q7m4x2k?pop=sttzg5 -> code q7m4x2k -> { kind: 'department', ref: '<id>' }.
 *
 * A code is an address, not a permission: whoever opens the record still goes through that record's own
 * endpoint and its access checks. The same kind+ref always has the same code, so a link stays stable.
 * Codes are kept (no TTL): shared and bookmarked links must keep working.
 */
const LinkCodeSchema = new mongoose.Schema({
  code: { type: String, required: true, unique: true, minlength: 7, maxlength: 7, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
  kind: { type: String, required: true, trim: true, maxlength: 32 },
  ref:  { type: String, required: true, trim: true, maxlength: 64 },
  createdBy: { type: String, default: '', trim: true, maxlength: 64 }
}, { timestamps: { createdAt: true, updatedAt: false } });

LinkCodeSchema.index({ kind: 1, ref: 1 }, { unique: true });

const LinkCode = mongoose.models.LinkCode || mongoose.model('LinkCode', LinkCodeSchema);

module.exports = { LinkCode };
