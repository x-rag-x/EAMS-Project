const mongoose = require('mongoose');

// ── RollCall (Nightly roll-call session per block) ─
const RollCallSchema = new mongoose.Schema({
  date: { type: String, required: true, trim: true, maxlength: 64 }, // 'YYYY-MM-DD'
  blockId: { type: mongoose.Schema.Types.ObjectId, ref: 'Block', required: true },
  opensAt: { type: String, default: '21:00', maxlength: 64, trim: true }, // HH:mm
  closesAt: { type: String, default: '21:45', maxlength: 64, trim: true }, // HH:mm
  verifyBy: { type: String, default: '22:15', maxlength: 120, trim: true }, // HH:mm
  status: { type: String, enum: ['scheduled', 'open', 'closed', 'verified'], default: 'scheduled', maxlength: 64, trim: true },
  openedBy: { type: String, default: null, trim: true, maxlength: 120 }, // Warden trackId
  openedAt: { type: Date, default: null },
  closedBy: { type: String, default: null, trim: true, maxlength: 64 },
  closedAt: { type: Date, default: null },
  verifiedBy: { type: String, default: null, trim: true, maxlength: 120 },
  verifiedAt: { type: Date, default: null },
  qrSecret: { type: String, required: true, select: false, maxlength: 2048, trim: true }, // Secret seed for HMAC 15s rotating tokens; server-side only
  spotCheckList: { type: [{ type: String, maxlength: 500, trim: true }], default: [] }, // Array of studentTrackIds selected for random spot-check
  counts: {
    total: { type: Number, default: 0 },
    present: { type: Number, default: 0 },
    late: { type: Number, default: 0 },
    leave: { type: Number, default: 0 },
    medical: { type: Number, default: 0 },
    excused: { type: Number, default: 0 },
    absent: { type: Number, default: 0 },
    unmarked: { type: Number, default: 0 },
  },
}, { timestamps: true });

RollCallSchema.index({ date: 1, blockId: 1 }, { unique: true });
RollCallSchema.index({ status: 1 });

// ── HostelAttendance (Resident roll-call record) ───
const AttendanceHistorySchema = new mongoose.Schema({
  prevStatus: { type: String, required: true, maxlength: 64, trim: true },
  newStatus: { type: String, required: true, maxlength: 64, trim: true },
  method: { type: String, required: true, maxlength: 64, trim: true },
  by: { type: String, required: true, maxlength: 64, trim: true },
  at: { type: Date, default: Date.now },
  note: { type: String, default: '', maxlength: 2000, trim: true },
}, { _id: false });

const HostelAttendanceSchema = new mongoose.Schema({
  rollCallId: { type: mongoose.Schema.Types.ObjectId, ref: 'RollCall', required: true },
  date: { type: String, required: true, trim: true, maxlength: 64 }, // 'YYYY-MM-DD'
  blockId: { type: mongoose.Schema.Types.ObjectId, ref: 'Block', required: true },
  roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'HostelRoom', default: null },
  studentTrackId: { type: String, required: true, trim: true, maxlength: 64 },
  status: {
    type: String,
    enum: [
      'Present',
      'Late',
      'On leave',
      'Overdue',
      'Medical',
      'Excused',
      'Absent (unverified)',
      'Absent (confirmed)',
    ],
    default: 'Absent (unverified)', maxlength: 64, trim: true,
  },
  method: {
    type: String,
    enum: ['qr', 'warden', 'auto-leave', 'auto-medical', 'auto-od', 'system'],
    default: 'system', maxlength: 64, trim: true,
  },
  markedBy: { type: String, default: 'system', trim: true, maxlength: 120 },
  markedAt: { type: Date, default: Date.now },
  lateMinutes: { type: Number, default: 0 },
  note: { type: String, default: '', trim: true, maxlength: 2000 },
  locked: { type: Boolean, default: false }, // true for auto-leave / medical / OD
  isSpotCheck: { type: Boolean, default: false },
  spotCheckVerified: { type: Boolean, default: false },
  parentCall: {
    status: { type: String, enum: ['none', 'pending', 'consent', 'refused', 'unreachable'], default: 'none', maxlength: 64, trim: true },
    number: { type: String, default: '', maxlength: 64, trim: true },
    calledAt: { type: Date, default: null },
    by: { type: String, default: '', maxlength: 64, trim: true },
    note: { type: String, default: '', maxlength: 2000, trim: true },
  },
  history: { type: [AttendanceHistorySchema], default: [], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'history exceeds max length 2000' } },
}, { timestamps: true });

HostelAttendanceSchema.index({ studentTrackId: 1, date: 1 }, { unique: true });
HostelAttendanceSchema.index({ rollCallId: 1, status: 1 });
HostelAttendanceSchema.index({ blockId: 1, date: 1 });

module.exports = {
  RollCall: mongoose.model('RollCall', RollCallSchema),
  HostelAttendance: mongoose.model('HostelAttendance', HostelAttendanceSchema),
};
