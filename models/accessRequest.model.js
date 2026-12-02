const mongoose = require('mongoose');

/**
 * AccessRequest Model
 * Formal approval workflow for sub-admin privileges requested by Super Admins or Staff.
 */
const GrantItemSchema = new mongoose.Schema({
  grantId:   { type: String, trim: true, maxlength: 64 },
  page:      { type: String, required: true, trim: true, maxlength: 64 },
  scope:     { type: String, enum: ['institution', 'department', 'class'], default: 'department', maxlength: 64, trim: true },
  deptId:    { type: mongoose.Schema.Types.ObjectId, ref: 'Department', default: null },
  deptName:  { type: String, default: '', trim: true, maxlength: 64 },
  actions:   { type: [{ type: String, maxlength: 64, trim: true }], default: ['view'] },
  tabs:      { type: [{ type: String, maxlength: 500, trim: true }], default: [] },
  validFrom: { type: Date, default: Date.now },
  validTo:   { type: Date, required: true },
  enabled:   { type: Boolean, default: true }
}, { _id: true });

const AccessRequestSchema = new mongoose.Schema({
  requestId: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    index: true, maxlength: 64
  },
  forTeacherId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Teacher',
    required: true,
    index: true
  },
  forTeacherTrackId: {
    type: String,
    required: true,
    trim: true, maxlength: 64
  },
  forTeacherName: {
    type: String,
    required: true,
    trim: true, maxlength: 120
  },
  deptId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Department',
    default: null,
    index: true
  },
  deptName: {
    type: String,
    default: '',
    trim: true, maxlength: 64
  },
  requestedBy: {
    teacherId: { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', required: true },
    trackId:   { type: String, required: true, trim: true, maxlength: 64 },
    name:      { type: String, required: true, trim: true, maxlength: 120 },
    role:      { type: String, enum: ['superAdmin', 'sudoAdmin', 'teacher'], default: 'teacher', maxlength: 64, trim: true }
  },
  pages: {
    type: [{ type: String, maxlength: 500, trim: true }],
    default: []
  },
  grants: {
    type: [GrantItemSchema],
    default: [], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'grants exceeds max length 200' }
  },
  reason: {
    type: String,
    required: true,
    trim: true, maxlength: 500
  },
  hodApproval: {
    status: {
      type: String,
      enum: ['pending', 'approved', 'denied', 'skipped'],
      default: 'pending', maxlength: 64, trim: true
    },
    decidedBy: {
      teacherId: { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', default: null },
      trackId:   { type: String, default: '', trim: true, maxlength: 64 },
      name:      { type: String, default: '', trim: true, maxlength: 120 }
    },
    decidedAt: {
      type: Date,
      default: null
    },
    decisionNote: {
      type: String,
      default: '',
      trim: true, maxlength: 2000
    }
  },
  status: {
    type: String,
    enum: ['pending', 'pending_hod', 'pending_sudo', 'approved', 'approved_with_changes', 'denied', 'denied_by_hod', 'withdrawn', 'expired'],
    default: 'pending_hod',
    index: true, maxlength: 64, trim: true
  },
  decidedBy: {
    teacherId: { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', default: null },
    trackId:   { type: String, default: '', trim: true, maxlength: 64 },
    name:      { type: String, default: '', trim: true, maxlength: 120 }
  },
  decidedAt: {
    type: Date,
    default: null
  },
  decisionNote: {
    type: String,
    default: '',
    trim: true, maxlength: 2000
  },
  approvedGrants: {
    type: [GrantItemSchema],
    default: [], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'approvedGrants exceeds max length 200' }
  }
}, { timestamps: true });

// Query indexes
AccessRequestSchema.index({ status: 1, createdAt: -1 });
AccessRequestSchema.index({ deptId: 1, status: 1 });
AccessRequestSchema.index({ 'hodApproval.status': 1 });
AccessRequestSchema.index({ deptId: 1, 'hodApproval.status': 1 });
AccessRequestSchema.index({ 'requestedBy.trackId': 1, status: 1 });
AccessRequestSchema.index({ forTeacherId: 1, status: 1 });

const AccessRequest = mongoose.model('AccessRequest', AccessRequestSchema);

module.exports = {
  AccessRequest
};
