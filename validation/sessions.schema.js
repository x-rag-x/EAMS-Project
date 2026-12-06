'use strict';

const { z } = require('zod');
const f = require('../validation/fields');

const noControl = (maxLen, label) => z.string().max(maxLen, `${label} must be at most ${maxLen} characters`)
  .refine(v => !/[\u0000-\u001F\u007F]/.test(v), { message: `${label} contains control characters` });

module.exports = {
  'POST /start': {
    body: z.object({
      sessionId: f.ref,
      lat: z.coerce.number().min(-90).max(90).nullable().optional(),
      lng: z.coerce.number().min(-180).max(180).nullable().optional(),
      geo: noControl(32, 'geo').nullable().optional()
    }).strict()
  },
  'GET /today': {
    query: z.object({}).strict()
  },
  'POST /report-problem': {
    body: z.object({
      sessionId: f.ref.optional(),
      reason: f.reason.optional(),
      note: f.note.optional()
    }).strict()
  },
  'GET /:id': {
    params: z.object({ id: f.ref }).strict()
  }
};
