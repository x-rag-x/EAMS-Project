'use strict';

const { z } = require('zod');
const f = require('./fields');
const M = require('../models');
const { noControl, optText, optCacheBuster } = require('./attendance.common');

const publicKeyJwkSchema = z.object({
  kty: z.literal('EC'),
  crv: z.literal('P-256'),
  x: noControl(128, 'publicKeyJwk.x'),
  y: noControl(128, 'publicKeyJwk.y'),
  ext: z.boolean().optional(),
  key_ops: z.array(z.string().max(32)).max(8).optional(),
  use: z.string().max(16).optional(),
  alg: z.string().max(32).optional()
}).strict();

const deviceInfoSchema = z.object({
  userAgent: optText(512, 'userAgent').optional(),
  platform: optText(64, 'platform').optional(),
  model: optText(100, 'model').optional(),
  browser: optText(64, 'browser').optional(),
  os: optText(64, 'os').optional(),
  screen: optText(64, 'screen').optional(),
  language: optText(32, 'language').optional(),
  timezone: optText(64, 'timezone').optional(),
  cores: z.coerce.number().int().min(0).max(256).optional(),
  memory: z.coerce.number().min(0).max(1024).optional(),
  touchPoints: z.coerce.number().int().min(0).max(64).optional()
}).passthrough().optional();

const windowDateTime = z.string().trim().refine(
  v => /^\d{4}-\d{2}-\d{2}$/.test(v) || /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?$/.test(v),
  { message: 'Must be a valid date (YYYY-MM-DD) or date and time (YYYY-MM-DDTHH:mm)' }
).refine(v => !Number.isNaN(Date.parse(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(v) ? v + '+05:30' : v)), {
  message: 'Must be a valid calendar date and time'
});

module.exports = {
  'GET /advisor-classes': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /classes/:classId/students': {
    params: z.object({ classId: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /tickets': {
    body: z.object({
      studentId: f.objectId,
      kind: z.enum(['new', 'replacement', 'rebind']).optional()
    }).strict()
  },
  'POST /tickets/:id/cancel': {
    params: z.object({ id: f.ref }).strict()
  },
  'POST /register/key': {
    body: z.object({
      regToken: noControl(2048, 'regToken').optional(),
      publicKeyJwk: publicKeyJwkSchema,
      installId: z.string().trim().regex(/^[A-Za-z0-9_.-]{1,128}$/, 'Invalid installId'),
      fingerprintHash: z.string().trim().max(128).regex(/^[a-zA-Z0-9_-]*$/, 'Invalid fingerprintHash').optional(),
      info: deviceInfoSchema,
      storedKeyThumbprints: z.array(noControl(128, 'thumbprint')).max(10).optional()
    }).strict()
  },
  'GET /register/status': {
    query: z.object({
      regToken: noControl(2048, 'regToken').optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /tickets/:id/verify': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      code: noControl(32, 'code')
    }).strict()
  },
  'POST /queue-request': {
    body: z.object({
      studentId: f.ref,
      reason: f.reason.optional()
    }).strict()
  },
  'GET /windows': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /windows': {
    body: z.object({
      scope: z.enum(['institution', 'all', 'department', 'class']),
      deptId: f.ref.nullable().optional(),
      classId: f.ref.nullable().optional(),
      from: windowDateTime,
      to: windowDateTime,
      note: f.note.optional()
    }).strict()
  },
  'DELETE /windows/:id': {
    params: z.object({ id: f.objectId }).strict()
  },
  'POST /:id/revoke': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({
      reason: f.reason.optional()
    }).strict()
  },
  'GET /': {
    query: z.object({
      studentId: f.ref.optional(),
      deptId: z.union([z.literal('all'), f.ref]).optional(),
      classId: z.union([z.literal('all'), f.ref]).optional(),
      status: z.enum(['TRUSTED', 'REVOKED', 'PENDING', 'REPLACED', 'all']).optional(),
      search: f.search.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /history': {
    query: z.object({
      stage: z.union([z.literal('all'), noControl(32, 'stage')]).optional(),
      kind: z.enum(['new', 'replacement', 'rebind', 'all']).optional(),
      deptId: z.union([z.literal('all'), f.ref]).optional(),
      classId: z.union([z.literal('all'), f.ref]).optional(),
      search: f.search.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /replacement-requests': {
    body: z.object({
      reason: f.enumOf(M.DeviceReplacementRequest, 'reason').optional(),
      note: f.note.optional()
    }).strict()
  },
  'GET /pending': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /replacement-requests': {
    query: z.object({
      status: f.enumOf(M.DeviceReplacementRequest, 'status').optional(),
      type: f.enumOf(M.DeviceReplacementRequest, 'type').optional(),
      deptId: z.union([z.literal('all'), f.ref]).optional(),
      classId: z.union([z.literal('all'), f.ref]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /replacement-requests/:id/forward': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({ note: f.note.optional() }).strict()
  },
  'POST /replacement-requests/:id/issue': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({ note: f.note.optional() }).strict()
  },
  'POST /replacement-requests/:id/reject': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({ note: f.note.optional() }).strict()
  }
};
