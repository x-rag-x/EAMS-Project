'use strict';

const { z } = require('zod');
const f = require('./fields');
const { noControl, optText, optCacheBuster } = require('./attendance.common');
const { PURPOSES } = require('../services/archive/stepUp');

const noQuery = { query: z.object({ _t: optCacheBuster }).strict() };
const stepUpId = z.string().regex(/^[a-f0-9]{24}$/, 'Expected a step-up id');
const batch = noControl(32, 'batch');
const jobParams = z.object({ id: f.objectId }).strict();
const archiveParams = z.object({ trackId: z.string().regex(/^(?:MSTR-(?:ARC|GRV)-\d{4,}|(?:ARB|ARG)-\d{2}-\d{6,})$/, 'Expected an archive id') }).strict();
const recordParams = z.object({ trackId: archiveParams.shape.trackId, docId: f.objectId }).strict();
const page = z.coerce.number().int().min(1).max(1000).optional();

const emptyBody = { body: z.object({}).strict() };
const job = Object.assign({ params: jobParams }, noQuery);

module.exports = {
  'GET /status': noQuery,
  'GET /batches': noQuery,
  'GET /': noQuery,
  'POST /step-up/start': { body: z.object({ purpose: z.enum(PURPOSES) }).strict() },
  'POST /step-up/verify': {
    body: z.object({
      purpose: z.enum(PURPOSES),
      password: z.string().min(1).max(128),
      code: z.string().regex(/^\d{6}$/, 'Expected 6 digits')
    }).strict()
  },
  'POST /jobs': { body: z.object({ batch, readyReason: optText(300, 'readyReason').optional() }).strict() },
  'GET /jobs/:id': job,
  'GET /jobs/:id/progress': job,
  'PATCH /jobs/:id/students': {
    params: jobParams,
    body: z.object({
      set: z.array(z.object({ studentId: f.objectId, outcome: z.enum(['graduated', 'arrear']) }).strict()).min(1).max(500)
    }).strict()
  },
  'POST /jobs/:id/arrear-import': { params: jobParams, body: z.object({ registerNos: z.array(noControl(32, 'registerNo')).min(1).max(5000) }).strict() },
  'POST /jobs/:id/review': Object.assign({ params: jobParams }, emptyBody),
  'POST /jobs/:id/run': { params: jobParams, body: z.object({ stepUpId, typedBatch: batch, attest: z.boolean() }).strict() },
  'GET /:trackId/receipt.pdf': Object.assign({ params: archiveParams }, noQuery),
  'POST /:trackId/undo': { params: archiveParams, body: z.object({ stepUpId }).strict() },
  'GET /vault/status': noQuery,
  'POST /vault/unlock': { body: z.object({ stepUpId }).strict() },
  'POST /vault/lock': emptyBody,
  'GET /vault/search': { query: z.object({ q: noControl(80, 'q'), _t: optCacheBuster }).strict() },
  'GET /vault/:trackId/students': { params: archiveParams, query: z.object({ page, _t: optCacheBuster }).strict() },
  'GET /vault/:trackId/classes': Object.assign({ params: archiveParams }, noQuery),
  'GET /vault/:trackId/students/:docId': Object.assign({ params: recordParams }, noQuery),
  'GET /vault/:trackId/classes/:docId': Object.assign({ params: recordParams }, noQuery),
  'GET /vault/:trackId/students/:docId/export.pdf': Object.assign({ params: recordParams }, noQuery),
  'POST /vault/:trackId/students/:docId/restore': { params: recordParams, body: z.object({ stepUpId }).strict() },
  'GET /vault/:trackId/access-log': { params: archiveParams, query: z.object({ page, _t: optCacheBuster }).strict() }
};
