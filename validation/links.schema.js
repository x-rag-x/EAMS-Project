'use strict';

const { z } = require('zod');
const MusterRoute = require('../public/js/shared/route.shared');

const KINDS = MusterRoute.recordKinds();
const REF_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

module.exports = {
  'POST /': {
    body: z.object({
      kind: z.enum(KINDS),
      ref: z.string().trim().regex(REF_RE, 'Invalid record reference').refine(v => !v.includes('..'), {
        message: 'Invalid record reference'
      })
    }).strict()
  },
  'GET /:code': {
    params: z.object({
      code: z.string().trim().refine(v => MusterRoute.isRecordCode(v), {
        message: 'Invalid link code'
      })
    }).strict()
  }
};
