'use strict';

const { z } = require('zod');
const f = require('./fields');
const { optCacheBuster } = require('./attendance.common');

module.exports = {
  'GET /': {
    query: z.object({
      status: z.enum(['open', 'accepted', 'released', 'cancelled', 'expired', 'all']).optional(),
      date: f.dateYmd.optional(),
      examId: f.ref.optional(),
      classId: f.ref.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /:id/accept': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      chosenHallId: f.ref.nullable().optional()
    }).strict()
  },
  'POST /:id/release': {
    params: z.object({ id: f.ref }).strict()
  }
};
