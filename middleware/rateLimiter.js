/**
 * middleware/rateLimiter.js
 * 
 * General Per-User / IP Write Rate Limiting & Account Protection (Resolves Checklist N13, B7, L9).
 * - Enforces per-user rate limiters across state-changing write endpoints (POST/PUT/PATCH/DELETE).
 * - Implements strict rate limiting for approvals, exports, uploads, and attendance marking.
 * - Implements per-user password attempt throttling in addition to IP limiting to prevent account lockout abuse.
 */

'use strict';

const rateLimit = require('express-rate-limit');
const cfg = require('../config');
const existingLimiters = require('../utils/rateLimiters');

// High per-IP ceiling before auth for campus Wi-Fi / NAT bursts (M7)
const writeIpCeilingLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // 5 minutes
  max: Math.max(2000, cfg.CAMPUS_PEOPLE * 4), // High NAT backstop per IP; authenticated requests are strictly limited per user via writeRateLimiter
  keyGenerator: (req) => req.ip,
  validate: { keyGeneratorIpFallback: false },
  skip: (req) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return true;
    if (process.env.NODE_ENV === 'development') return true;
    if (process.env.NODE_ENV === 'test' && process.env.DISABLE_RATE_LIMIT_IN_TEST === 'true') return true;
    return false;
  },
  message: {
    error: 'Network write traffic ceiling reached temporarily. Please wait a moment and try again.'
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// General per-user mutating write rate limiter (N13, M7: runs after auth so req.user is populated)
const writeRateLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // 5 minutes
  max: 120, // 120 mutating requests per 5 minutes per user
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  skip: (req) => {
    // Only apply to mutating HTTP methods
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return true;
    if (process.env.NODE_ENV === 'development') return true;
    if (process.env.NODE_ENV === 'test' && process.env.DISABLE_RATE_LIMIT_IN_TEST === 'true') return true;
    return false;
  },
  message: {
    error: 'Too many write requests submitted from this account or IP. Please slow down and try again later.'
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Stricter rate limiter for sensitive approval workflows (N13)
const approvalRateLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 30, // 30 approvals per 5 minutes
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  skip: () => process.env.NODE_ENV === 'development',
  message: {
    error: 'Approval action rate limit exceeded. Please wait a few minutes before submitting further decisions.'
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Stricter rate limiter for heavy data exports (N13)
const exportRateLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 20, // 20 export requests per 5 minutes
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  skip: () => process.env.NODE_ENV === 'development',
  message: {
    error: 'Export rate limit reached. Please wait a few minutes before downloading additional reports.'
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Per-user password attempt throttling to prevent account lockout abuse (B7, L9)
const passwordAttemptLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5, // 5 failed attempts per user identifier within window
  skipSuccessfulRequests: true,
  keyGenerator: (req) => {
    const raw = req.body?.identifier ?? req.body?.username;
    const username = typeof raw === 'string' ? raw.toLowerCase().trim() : '';
    return username || req.ip;
  },
  validate: { keyGeneratorIpFallback: false },
  skip: () => process.env.NODE_ENV === 'development',
  message: {
    error: 'Too many failed login attempts for this user account. Password attempts are throttled. Please try again after 15 minutes.'
  },
  standardHeaders: true,
  legacyHeaders: false,
});

module.exports = {
  ...existingLimiters,
  writeIpCeilingLimiter,
  writeRateLimiter,
  approvalRateLimiter,
  exportRateLimiter,
  passwordAttemptLimiter
};
