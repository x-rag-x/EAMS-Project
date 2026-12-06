'use strict';

const { z } = require('zod');
const { noControl, optCacheBuster } = require('./attendance.common');

const isoDateStr = z.string().trim().min(4).max(64).refine(
  v => !/[\u0000-\u001F\u007F]/.test(v) && !Number.isNaN(Date.parse(v)),
  { message: 'Invalid date/time' }
);

const roleEnum = z.enum(['student', 'teacher', 'admin', 'subadmin', 'superadmin', 'hod', 'advisor', 'warden']);
const trackIdParam = z.string().trim().regex(/^SMW-[A-Za-z0-9-]{3,40}$/, 'Invalid window trackId');
const staffTrackParam = z.string().trim().regex(/^[A-Za-z0-9_-]{2,64}$/, 'Invalid staff trackId');

module.exports = {
  'GET /public-status': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /special-users': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /staff-search': {
    query: z.object({
      q: z.string().trim().max(80).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /special-users': {
    body: z.object({
      trackId: staffTrackParam
    }).strict()
  },
  'DELETE /special-users/:trackId': {
    params: z.object({ trackId: staffTrackParam }).strict()
  },
  'GET /diagnostics': {
    query: z.object({
      windowEnd: isoDateStr.optional(),
      roles: z.string().trim().max(200).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /notify-live-attendance': {
    body: z.object({}).strict().optional()
  },
  'POST /retry-mail': {
    body: z.object({}).strict().optional()
  },
  'GET /slots': {
    query: z.object({
      weekStart: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /schedule': {
    body: z.object({
      startTime: isoDateStr,
      endTime: isoDateStr,
      durationMinutes: z.coerce.number().int().min(1).max(10080).optional(),
      durationPreset: z.enum(['1h', '2h', '4h', 'overnight', 'custom']).optional(),
      headsUpMinutes: z.coerce.number().int().refine(v => [15, 30, 60].includes(v), { message: 'Heads-up must be 15, 30, or 60 minutes' }).optional(),
      freezeMinutes: z.coerce.number().int().min(5).max(30).optional(),
      signOutMinutes: z.coerce.number().int().refine(v => [2, 5, 10].includes(v), { message: 'Sign-out lead must be 2, 5, or 10 minutes' }).optional(),
      affectedRoles: z.array(roleEnum).max(16).optional(),
      message: noControl(500, 'message', { allowNewlines: true }).optional()
    }).strict()
  },
  'PUT /schedule/:trackId': {
    params: z.object({ trackId: trackIdParam }).strict(),
    body: z.object({
      startTime: isoDateStr.optional(),
      endTime: isoDateStr.optional(),
      durationMinutes: z.coerce.number().int().min(1).max(10080).optional(),
      durationPreset: z.enum(['1h', '2h', '4h', 'overnight', 'custom']).optional(),
      headsUpMinutes: z.coerce.number().int().refine(v => [15, 30, 60].includes(v), { message: 'Heads-up must be 15, 30, or 60 minutes' }).optional(),
      freezeMinutes: z.coerce.number().int().min(5).max(30).optional(),
      signOutMinutes: z.coerce.number().int().refine(v => [2, 5, 10].includes(v), { message: 'Sign-out lead must be 2, 5, or 10 minutes' }).optional(),
      affectedRoles: z.array(roleEnum).max(16).optional(),
      message: noControl(500, 'message', { allowNewlines: true }).optional()
    }).strict()
  },
  'DELETE /schedule/:trackId': {
    params: z.object({ trackId: trackIdParam }).strict()
  },
  'GET /activity-log': {
    query: z.object({
      limit: z.coerce.number().int().min(1).max(50).optional(),
      _t: optCacheBuster
    }).strict()
  }
};
