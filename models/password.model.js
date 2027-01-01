const mongoose = require('mongoose');

/**
 * Password Model (Unified Credential Store)
 * Stores hashed credentials for all human identities (students, teachers, admins)
 * in a dedicated collection. Decouples credential authentication from domain models.
 */
const PasswordSchema = new mongoose.Schema({
  trackId: {
    type: String,
    required: true,
    unique: true, maxlength: 64, trim: true,
  },
  username: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true, maxlength: 120,
  },
  hash: {
    type: String,
    required: true, maxlength: 256,
  },
  status: {
    type: String,
    enum: ['active', 'expired', 'reset-required'],
    default: 'active', maxlength: 64, trim: true,
  },
  mustChangePassword: {
    type: Boolean,
    default: false,
  },
  // One-time login password issued right after device registration verification (keeps existing hash intact).
  deviceRegOtpHash: {
    type: String,
    default: '', maxlength: 128,
  },
  deviceRegOtpExpiresAt: {
    type: Date,
    default: null,
  },
  deviceRegOtpAttempts: {
    type: Number,
    default: 0,
  },
  passwordChangedAt: {
    type: Date,
    default: Date.now,
  },
  passwordHistory: { type: [{
    hash: { type: String, required: true, maxlength: 256 },
    changedAt: { type: Date, default: Date.now },
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'passwordHistory exceeds max length 2000' } },
  migratedFrom: {
    type: String,
    enum: ['admin', 'teacher', 'student', null],
    default: null, maxlength: 64, trim: true,
  },
  migratedAt: {
    type: Date,
    default: null,
  },
}, { timestamps: true });

PasswordSchema.index({ status: 1 });

module.exports = {
  Password: mongoose.model('Password', PasswordSchema),
};
