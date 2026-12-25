const mongoose = require('mongoose');

/**
 * LinkCode Model (URL plan Task 5, dev/plan/ongoing/url-routing/PLAN.md)
 * A short readable code (or slug) that stands for one record in a page address, so an address never carries a
 * database id: /admin/class/cse?pop=edit-dept -> code cse -> { kind: 'department', ref: '<id>' }.
 *
 * Old random 7-char codes are retained in legacyCodes when upgraded so bookmarked links keep resolving.
 * A code is an address, not a permission: whoever opens the record still goes through that record's own
 * endpoint and its access checks. The same kind+ref always has the same code, so a link stays stable.
 * Codes are kept (no TTL): shared and bookmarked links must keep working.
 */
const LinkCodeSchema = new mongoose.Schema({
  code: { type: String, required: true, unique: true, minlength: 1, maxlength: 64, trim: true, lowercase: true, match: /^[a-z0-9][a-z0-9-]{0,63}$/ },
  legacyCodes: { type: [String], default: [], index: true },
  kind: { type: String, required: true, trim: true, maxlength: 32 },
  ref:  { type: String, required: true, trim: true, maxlength: 64 },
  createdBy: { type: String, default: '', trim: true, maxlength: 64 }
}, { timestamps: { createdAt: true, updatedAt: false } });

LinkCodeSchema.index({ kind: 1, ref: 1 }, { unique: true });

const LinkCode = mongoose.models.LinkCode || mongoose.model('LinkCode', LinkCodeSchema);

module.exports = { LinkCode };
