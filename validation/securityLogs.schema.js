'use strict';

const { z } = require('zod');
const f = require('./fields');
const { optCacheBuster } = require('./attendance.common');

const KINDS = ['login', 'login_failed', 'login_blocked', 'logout', 'password_changed', 'reset_requested', 'reset_done', 'unknown_reported'];

module.exports = {
  'GET /': {
    query: z.object({
      kind: z.enum(KINDS).optional(),
      role: z.enum(['teacher', 'student']).optional(),
      only: z.enum(['reported', 'new_device']).optional(),
      from: f.dateYmd.optional(),
      to: f.dateYmd.optional(),
      q: f.search.optional(),
      trackId: f.ref.optional(),
      before: z.string().datetime().optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /counts': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /:id': { params: z.object({ id: f.objectId }).strict(), query: z.object({ _t: optCacheBuster }).strict() }
};
