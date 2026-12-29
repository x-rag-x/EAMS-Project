'use strict';

const { z } = require('zod');
const f = require('./fields');
const { optCacheBuster } = require('./attendance.common');

const empty = z.object({}).strict();
const id = z.object({ id: f.trackId }).strict();
const reason = z.string().trim().min(3).max(500);
const plannedEnd = z.union([f.dateYmd, z.literal('')]).optional();
const window = { windowStart: z.string().datetime({ offset: true }), minutes: z.number().int().min(30).max(720) };
const choice = { batches: z.array(f.batch).min(1).max(8), startDate: f.dateYmd, plannedEnd };

module.exports = {
  'GET /': { query: z.object({ batch: f.batch.optional(), open: z.enum(['1']).optional(), _t: optCacheBuster }).strict() },
  'GET /:id': { params: id, query: z.object({ _t: optCacheBuster }).strict() },
  'GET /:id/readiness': { params: id, query: z.object({ _t: optCacheBuster }).strict() },
  'POST /preview': { body: z.object(choice).strict() },
  'POST /': { body: z.object({ ...choice, ...window }).strict() },
  'PATCH /:id': { params: id, query: empty, body: z.object({ startDate: f.dateYmd.optional(), plannedEnd, ...window }).strict() },
  'POST /:id/cancel': { params: id, query: empty, body: z.object({ reason: z.string().trim().max(500).optional() }).strict() },
  'POST /:id/force': { params: id, query: empty, body: z.object({ reason }).strict() },
  'POST /:id/resume': { params: id, query: empty, body: empty },
  'POST /:id/undo': { params: id, query: empty, body: z.object({ reason }).strict() }
};
