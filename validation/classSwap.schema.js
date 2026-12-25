'use strict';

const { z } = require('zod');
const f = require('./fields');
const { optCacheBuster } = require('./attendance.common');

const lesson = z.object({ date: f.dateYmd, classId: f.objectId, period: f.period }).strict();
const one = z.object({ id: f.objectId }).strict();
const nothing = z.object({}).strict();
const why = z.object({ reason: f.reason }).strict();

module.exports = {
  'GET /mine': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /classes': { query: z.object({ with: f.trackId, date: f.dateYmd, classId: f.objectId, period: f.period, _t: optCacheBuster }).strict() },
  'POST /': { body: z.object({ with: f.trackId, give: lesson, take: lesson, reason: f.reason }).strict() },
  'POST /:id/accept': { params: one, body: nothing },
  'POST /:id/withdraw': { params: one, body: nothing },
  'POST /:id/decline': { params: one, body: why },
  'POST /:id/cancel': { params: one, body: why }
};
