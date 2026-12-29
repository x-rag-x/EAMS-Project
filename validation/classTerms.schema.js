'use strict';

const { z } = require('zod');
const f = require('./fields');
const { optCacheBuster } = require('./attendance.common');

const id = z.object({ id: f.ref }).strict();
const onlyBuster = z.object({ _t: optCacheBuster }).strict();

module.exports = {
  'GET /': { query: z.object({ deptId: f.objectId.optional(), mine: z.enum(['1']).optional(), _t: optCacheBuster }).strict() },
  'GET /:id/plan': { params: id, query: onlyBuster },
  'PUT /:id/plan': {
    params: id, query: z.object({}).strict(),
    body: z.object({ roomId: z.union([f.objectId, z.literal('')]).optional(), repTrackIds: z.array(f.trackId).max(2).optional() }).strict()
      .refine(b => b.roomId !== undefined || b.repTrackIds !== undefined, 'Choose a hall or class reps')
  }
};
