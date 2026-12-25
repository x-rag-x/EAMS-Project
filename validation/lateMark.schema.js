'use strict';

const { z } = require('zod');
const f = require('./fields');

const token = max => z.string().trim().min(1).max(max).regex(/^[A-Za-z0-9._~+/=-]+$/, 'Invalid code').refine(v => !v.includes('..'), { message: 'Invalid code' });

/** One mark signed by the student's phone while it had no network (services/lateMark.js). */
const packet = z.object({
  mode: z.enum(['qp', 'qr']),
  student: f.ref,
  code: z.string().trim().regex(/^[A-Za-z0-9]{12}$/, 'The code must have 12 characters').optional(),
  sid: token(300).optional(),
  qid: token(300).optional(),
  latitude: z.number().finite().min(-90).max(90).nullable(),
  longitude: z.number().finite().min(-180).max(180).nullable(),
  accuracy: z.number().finite().min(0).max(50000000).nullable(),
  ts: z.number().int().positive(),
  installId: f.ref,
  fingerprintHash: z.string().trim().max(128).regex(/^[a-zA-Z0-9_-]*$/, 'Invalid fingerprint format').optional(),
  signature: z.string().trim().min(64).max(256).regex(/^[a-fA-F0-9]+$/, 'Invalid signature format')
}).strict().refine(p => (p.mode === 'qp' ? Boolean(p.code) : Boolean(p.sid && p.qid)), { message: 'The code is missing' });

module.exports = {
  'POST /': { body: z.object({ packet }).strict() },
  'GET /policy': { query: z.object({}).strict() }
};
