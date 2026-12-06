'use strict';

const { z } = require('zod');
const f = require('./fields');

const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;

const noControl = (maxLen, label = 'Value') =>
  z.string().trim().min(1, `${label} is required`).max(maxLen, `${label} must be at most ${maxLen} characters`)
    .refine(v => !CONTROL_CHARS_RE.test(v), { message: `${label} contains control characters` });

const optText = (maxLen, label = 'Text') =>
  z.string().max(maxLen, `${label} must be at most ${maxLen} characters`)
    .refine(v => !CONTROL_CHARS_RE.test(v), { message: `${label} contains control characters` });

const classOrNameRef = z.string().trim().min(1, 'Identifier is required').max(64, 'Identifier must be at most 64 characters')
  .refine(v => !/\.\.|[\u0000-\u001F\u007F${}<>!;\\\/]/.test(v), { message: 'Invalid identifier' });

const deviceId = z.string().trim().regex(/^[A-Za-z0-9_.:-]{1,150}$/, 'Invalid deviceId')
  .refine(v => !v.includes('..'), { message: 'Invalid deviceId' });

const optLat = z.coerce.number().finite().min(-90).max(90).nullable().optional();
const optLng = z.coerce.number().finite().min(-180).max(180).nullable().optional();
const optAcc = z.coerce.number().finite().min(0).max(50000000).nullable().optional();

const optCacheBuster = z.string().regex(/^[A-Za-z0-9_.-]{1,32}$/, 'Invalid cache buster').optional();

const deviceProof = z.object({
  signature: z.string().trim().min(1).max(256).regex(/^[a-fA-F0-9]+$/, 'Invalid signature format').optional(),
  ts: z.coerce.number().int().positive().optional(),
  installId: f.ref.optional(),
  fingerprintHash: z.string().trim().max(128).regex(/^[a-zA-Z0-9_-]*$/, 'Invalid fingerprint format').optional(),
  deviceTrackId: f.ref.optional()
}).strict().nullable().optional();

module.exports = {
  noControl,
  optText,
  classOrNameRef,
  deviceId,
  optLat,
  optLng,
  optAcc,
  optCacheBuster,
  deviceProof
};
