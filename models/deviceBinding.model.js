const mongoose = require('mongoose');

const DeviceBindingSchema = new mongoose.Schema({
  studentTrackId: { type: String, required: true, trim: true, maxlength: 64 },
  deviceId: { type: String, required: true, trim: true, maxlength: 64 },
  label: { type: String, default: 'Mobile Device', trim: true, maxlength: 120 },
  boundAt: { type: Date, default: Date.now },
  approvedBy: { type: String, default: null, trim: true, maxlength: 120 }, // Warden trackId
  active: { type: Boolean, default: true },
}, { timestamps: true });

DeviceBindingSchema.index({ studentTrackId: 1, active: 1 });
DeviceBindingSchema.index({ deviceId: 1 });

module.exports = {
  DeviceBinding: mongoose.model('DeviceBinding', DeviceBindingSchema),
};
