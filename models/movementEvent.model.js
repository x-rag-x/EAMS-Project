const mongoose = require('mongoose');

const MovementEventSchema = new mongoose.Schema({
  studentTrackId: { type: String, required: true, trim: true, maxlength: 64 },
  leaveId: { type: mongoose.Schema.Types.ObjectId, ref: 'HostelLeave', required: true },
  direction: { type: String, enum: ['out', 'back'], required: true, maxlength: 64, trim: true },
  at: { type: Date, default: Date.now },
  geo: { type: String, enum: ['ok', 'outside', 'denied'], default: 'ok', maxlength: 120, trim: true },
  late: { type: Boolean, default: false },
  lateMinutes: { type: Number, default: 0 },
  deviceId: { type: String, default: '', trim: true, maxlength: 64 },
}, { timestamps: true });

MovementEventSchema.index({ studentTrackId: 1, at: -1 });
MovementEventSchema.index({ leaveId: 1 });

module.exports = {
  MovementEvent: mongoose.model('MovementEvent', MovementEventSchema),
};
