'use strict';

const { z } = require('zod');
const f = require('./fields');
const { optText, optCacheBuster } = require('./attendance.common');

const settingKeyParam = z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Invalid settings key');

module.exports = {
  'GET /public': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /logo/:name': { params: z.object({ name: z.enum(['logo', 'logo2', 'logo3', 'header']) }).strict(), query: z.object({ v: z.string().regex(/^[a-f0-9]{1,40}$/).optional() }).strict() },
  'GET /live-broadcasts': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /version': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /teacher-portal': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /student-portal': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /history': {
    query: z.object({
      page: f.page.optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
      card: optText(64, 'card').optional(),
      date: z.union([f.dateYmd, z.literal('')]).optional(),
      search: f.search.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /': { query: z.object({ _t: optCacheBuster }).strict() },
  'POST /verify-delete-password': {
    body: z.object({ password: f.password }).strict()
  },
  'POST /reset': {
    body: z.object({ password: f.password }).strict()
  },
  'GET /:key': {
    params: z.object({ key: settingKeyParam }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'PUT /': {
    body: z.object({
      key: settingKeyParam.optional(),
      card: optText(64, 'card').optional(),
      value: z.record(z.string().max(64), z.unknown()).optional(),
      settings: z.record(z.string().max(64), z.unknown()).optional()
    }).passthrough()
  },
  'PUT /:key': {
    params: z.object({ key: settingKeyParam }).strict(),
    body: z.record(z.string().max(64), z.unknown())
  }
};
