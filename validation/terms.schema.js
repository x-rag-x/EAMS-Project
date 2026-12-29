'use strict';

const { z } = require('zod');
const f = require('./fields');
const { optCacheBuster } = require('./attendance.common');

const empty = z.object({}).strict();
const dates = {
  startDate: f.dateYmd,
  plannedEnd: z.union([f.dateYmd, z.literal('')]).optional()
};

const id = z.object({ id: f.trackId }).strict();

module.exports = {
  'GET /': { query: z.object({ batch: f.batch.optional(), status: z.enum(['planned', 'scheduled', 'active', 'correcting', 'closed']).optional(), _t: optCacheBuster }).strict() },
  'GET /dates': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /of': { query: z.object({ classId: f.ref, date: f.dateYmd, _t: optCacheBuster }).strict() },
  'POST /': { body: z.object({ batch: f.batch, semester: z.number().int().min(1).max(8), ...dates }).strict() },
  'POST /:id/dates/preview': { params: id, query: empty, body: z.object(dates).strict() },
  'PATCH /:id/dates': { params: id, query: empty, body: z.object({ ...dates, reason: z.string().trim().max(500).optional() }).strict() }
};
