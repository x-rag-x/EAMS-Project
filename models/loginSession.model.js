const mongoose = require('mongoose');


const LoginSessionSchema = new mongoose.Schema({
  trackId:         { type: String, required: true, trim: true, index: true, maxlength: 64 },
  username:        { type: String, trim: true, lowercase: true, index: true, maxlength: 120 },
  sessionId:       { type: String, required: true, unique: true, maxlength: 64, trim: true },
  role:            { type: String, enum: ['student', 'teacher', 'admin', 'board'], required: true, maxlength: 64, trim: true },
  identityType:    { type: String, enum: ['human', 'board'], default: 'human', maxlength: 64, trim: true },
  sessionClass:    { type: String, enum: ['staff', 'student', 'student-device', 'board'], default: 'staff', maxlength: 64, trim: true },
  deviceTrackId:   { type: String, default: '', maxlength: 64, trim: true },
  deviceId:        { type: String, default: '', maxlength: 64, trim: true },
  deviceInstallId: { type: String, default: '', maxlength: 64, trim: true },
  deviceName:      { type: String, default: '', maxlength: 120, trim: true },
  deviceInfo:      { type: mongoose.Schema.Types.Mixed, default: null },
  ip:              { type: String, default: '', maxlength: 64, trim: true },
  ua:              { type: String, default: '', maxlength: 2048, trim: true },
  userAgent:       { type: String, default: '', maxlength: 2048, trim: true },
  location: {
    latitude:  { type: Number, default: null },
    longitude: { type: Number, default: null },
    accuracy:  { type: Number, default: null },
    address:   { type: String, default: '', maxlength: 500, trim: true },
  },
  createdAt:    { type: Date, default: Date.now },
  loginTime:    { type: Date, default: Date.now },
  lastActivity: { type: Date, default: Date.now, index: true },
  expiresAt:    { type: Date, required: true },
  active:       { type: Boolean, default: true, index: true },
  logoutAt:     { type: Date, default: null },
  logoutMethod: { type: String, enum: ['manual', 'auto', 'forced', 'admin_reset', 'account_deactivated', 'unknown_report', 'password_change', 'security_lock', null], default: null, maxlength: 64, trim: true },
  refreshHash:  { type: String, default: null, maxlength: 256 },
  authToken:    { type: String, default: null, maxlength: 2048, trim: true },
}, { timestamps: true });

// Compound indexes for session queries and monitor sweeps
LoginSessionSchema.index({ trackId: 1, active: 1 });
LoginSessionSchema.index({ username: 1, active: 1 });
LoginSessionSchema.index({ active: 1, role: 1, lastActivity: 1 });

// TTL index: Mongo automatically removes expired session documents after expiresAt
LoginSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const LoginSession = mongoose.model('LoginSession', LoginSessionSchema);

module.exports = {
  LoginSession,
  ActiveSession: LoginSession,
};
