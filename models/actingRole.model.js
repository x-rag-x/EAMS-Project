const mongoose = require('mongoose');

const ActingRoleSchema = new mongoose.Schema({
  role: {
    type: String,
    enum: ['advisor', 'hod'],
    required: true, maxlength: 64, trim: true
  },
  key: {
    type: String,
    required: true, maxlength: 64, trim: true // classId for advisor, deptCode for HOD
  },
  holderTrackId: {
    type: String,
    required: true,
    index: true, maxlength: 64, trim: true
  },
  appointedBy: {
    type: String,
    required: true, maxlength: 120, trim: true
  },
  from: {
    type: String,
    required: true, maxlength: 64, trim: true // YYYY-MM-DD (IST)
  },
  to: {
    type: String,
    required: true, maxlength: 64, trim: true // YYYY-MM-DD (IST)
  },
  sourceLeaveId: {
    type: String,
    default: null, maxlength: 64, trim: true
  },
  status: {
    type: String,
    enum: ['pending', 'active', 'ended', 'cancelled'],
    default: 'pending', maxlength: 64, trim: true
  }
}, { timestamps: true });

ActingRoleSchema.index({ holderTrackId: 1, status: 1 });
ActingRoleSchema.index({ role: 1, key: 1, from: 1, to: 1, status: 1 });

module.exports = {
  ActingRole: mongoose.model('ActingRole', ActingRoleSchema)
};
