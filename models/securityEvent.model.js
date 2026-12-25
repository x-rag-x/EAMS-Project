'use strict';

const mongoose = require('mongoose');

/**
 * SecurityEvent: one row for every sign-in, refused sign-in, sign-out, password change or report.
 * LoginHistory keeps a short list per person for the session checks; this is the lasting record that the
 * sign-in security tab searches. Rows are removed by the database at `expireAt`.
 */
const KINDS = ['login', 'login_failed', 'login_blocked', 'logout', 'password_changed', 'reset_requested', 'reset_done', 'unknown_reported'];
const text = (max, extra) => ({ type: String, default: '', maxlength: max, trim: true, ...extra });

const SecurityEventSchema = new mongoose.Schema({
  kind:      { type: String, enum: KINDS, required: true, maxlength: 32, trim: true },
  at:        { type: Date, default: Date.now },
  trackId:   text(64),
  username:  text(120, { lowercase: true }),
  name:      text(120),
  role:      text(32),
  sessionId: text(64),
  reason:    text(64),
  ip:        text(64),
  userAgent: text(2048),
  device: {
    installId: text(100), id: text(100), name: text(150), type: text(32), browser: text(64), os: text(64),
    screen: text(64), timezone: text(64), language: text(64), touch: { type: Boolean, default: null }, cores: { type: Number, default: null }
  },
  location: {
    latitude: { type: Number, default: null }, longitude: { type: Number, default: null },
    accuracy: { type: Number, default: null }, address: text(500)
  },
  newDevice: { type: Boolean, default: false },
  report: {
    of:        { type: mongoose.Schema.Types.ObjectId, ref: 'SecurityEvent', default: null },
    grievance: { type: mongoose.Schema.Types.ObjectId, ref: 'Grievance', default: null },
    ticketNo:  text(16)
  },
  reportedAt: { type: Date, default: null },
  expireAt:   { type: Date, required: true }
}, { versionKey: false });

SecurityEventSchema.index({ trackId: 1, at: -1 });
SecurityEventSchema.index({ kind: 1, at: -1 });
SecurityEventSchema.index({ at: -1 });
SecurityEventSchema.index({ ip: 1, at: -1 });
SecurityEventSchema.index({ 'device.installId': 1, at: -1 });
SecurityEventSchema.index({ sessionId: 1 });
SecurityEventSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

/** One forgot-password request. Only keyed hashes are kept, never the code. */
const PasswordResetSchema = new mongoose.Schema({
  resetId:    { type: String, required: true, unique: true, maxlength: 64 },
  trackId:    { type: String, required: true, maxlength: 64, index: true },
  username:   { type: String, required: true, maxlength: 120, lowercase: true, trim: true },
  role:       { type: String, enum: ['teacher', 'student'], required: true, maxlength: 16 },
  codeHash:   { type: String, required: true, maxlength: 128, select: false },
  tokenHash:  { type: String, default: null, maxlength: 128, select: false },
  tries:      { type: Number, default: 0 },
  stage:      { type: String, enum: ['sent', 'verified', 'used', 'dead'], default: 'sent', maxlength: 16 },
  ip:         text(64),
  codeUntil:  { type: Date, required: true },
  createdAt:  { type: Date, default: Date.now },
  expireAt:   { type: Date, required: true }
}, { versionKey: false });
PasswordResetSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

module.exports = {
  SecurityEvent: mongoose.model('SecurityEvent', SecurityEventSchema),
  PasswordReset: mongoose.model('PasswordReset', PasswordResetSchema),
  SECURITY_EVENT_KINDS: KINDS
};
