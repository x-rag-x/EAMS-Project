'use strict';

const { z } = require('zod');
const f = require('./fields');
const { optText, optCacheBuster } = require('./attendance.common');

module.exports = {
  'GET /me': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /pulse': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /timetable': { query: z.object({ classId: f.ref.optional(), date: f.dateYmd.optional(), _t: optCacheBuster }).strict() },
  'GET /dashboard': { query: z.object({ classId: f.ref.optional(), date: f.dateYmd.optional(), _t: optCacheBuster }).strict() },
  'GET /attendance/summary': { query: z.object({ _t: optCacheBuster }).strict() },
  'POST /self-absent': {
    body: z.object({
      date: f.dateYmd.optional(),
      periods: z.array(f.period).min(1).max(20),
      reason: optText(100, 'reason').optional()
    }).strict()
  },
  'GET /self-absent': {
    query: z.object({
      date: f.dateYmd.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'DELETE /self-absent/:id': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({
      periods: z.string().trim().regex(/^[0-9,\s]{1,64}$/, 'Invalid periods filter').optional(),
      _t: optCacheBuster
    }).strict()
  }
};
