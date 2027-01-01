'use strict';

const { z } = require('zod');
const f = require('./fields');
const {
  noControl,
  optText,
  optLat,
  optLng,
  optAcc,
  optCacheBuster,
  deviceProof
} = require('./attendance.common');

const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;

const loginPassword = z.string()
  .min(1, 'Password is required')
  .max(256, 'Password must not exceed 256 characters')
  .refine(v => !CONTROL_CHARS_RE.test(v), { message: 'Password contains invalid control characters' })
  .refine(v => Buffer.byteLength(v, 'utf8') <= 72, { message: 'Password must not exceed 72 UTF-8 bytes' });

const deviceContextSchema = z.object({
  deviceId: optText(150, 'deviceId').optional(),
  installId: optText(150, 'installId').optional(),
  deviceInstallId: optText(150, 'deviceInstallId').optional(),
  deviceName: optText(150, 'deviceName').optional(),
  deviceType: optText(50, 'deviceType').optional(),
  browser: optText(64, 'browser').optional(),
  os: optText(64, 'os').optional(),
  platform: optText(64, 'platform').optional(),
  userAgent: optText(1000, 'userAgent').optional(),
  screen: optText(64, 'screen').optional()
}).passthrough().nullable().optional();

const loginLocationSchema = z.object({
  latitude: optLat,
  longitude: optLng,
  accuracy: optAcc,
  ageMs: z.coerce.number().finite().nullable().optional(),
  source: optText(64, 'source').optional()
}).passthrough().nullable().optional();

module.exports = {
  'POST /maintenance-check': {
    body: z.object({
      identifier: noControl(100, 'identifier').optional(),
      username: noControl(100, 'username').optional()
    }).strict().refine(b => Boolean(b.identifier || b.username), {
      message: 'Username or identifier is required'
    })
  },
  'POST /login': {
    body: z.object({
      identifier: noControl(100, 'identifier').optional(),
      username: noControl(100, 'username').optional(),
      password: loginPassword,
      role: z.enum(['', 'student', 'teacher', 'admin', 'sudo', 'hod', 'hostel', 'warden']).optional(),
      device: deviceContextSchema,
      location: loginLocationSchema,
      locationError: optText(200, 'locationError').nullable().optional(),
      deviceProof
    }).strict().refine(b => Boolean(b.identifier || b.username), {
      message: 'Username or identifier is required'
    })
  },
  'GET /dev-users': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /dev-login': {
    body: z.object({
      identifier: noControl(100, 'identifier').optional(),
      username: noControl(100, 'username').optional(),
      role: z.enum(['', 'student', 'teacher', 'admin', 'sudo', 'hod', 'hostel', 'warden']).optional(),
      device: deviceContextSchema,
      location: loginLocationSchema,
      locationError: optText(200, 'locationError').nullable().optional()
    }).strict().refine(b => Boolean(b.identifier || b.username), {
      message: 'Username or identifier is required'
    })
  },
  'POST /logout': {
    body: z.object({
      method: z.enum(['auto', 'manual', 'forced', 'account_deactivated']).optional()
    }).strict()
  },
  'GET /device-challenge': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /refresh': {
    body: z.object({
      deviceTrackId: f.ref.optional(),
      studentTrackId: f.ref.optional(),
      nonce: z.string().trim().regex(/^[a-fA-F0-9]+\.\d+\.[a-fA-F0-9]+$/, 'Invalid challenge nonce').max(256),
      signature: z.string().trim().regex(/^[a-fA-F0-9]{128}$/, 'Invalid P-256 signature')
    }).strict()
  },
  'GET /access': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /ping': {
    body: z.object({
      active: z.boolean().optional()
    }).strict()
  },
  'POST /change-password': {
    body: z.object({
      currentPassword: loginPassword,
      newPassword: f.password
    }).strict()
  },
  'POST /force-change-password': {
    body: z.object({
      currentPassword: loginPassword.optional(),
      newPassword: f.password
    }).strict()
  },
  'POST /verify-password': {
    body: z.object({
      password: loginPassword
    }).strict()
  },
  'POST /confirm-password': {
    body: z.object({
      password: loginPassword,
      use: z.enum(['once', 'roles'])
    }).strict()
  },
  'GET /check': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /login-history': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /logout-all': {
    query: z.object({}).strict()
  }
};
