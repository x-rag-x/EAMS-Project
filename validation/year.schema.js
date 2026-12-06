'use strict';

const { z } = require('zod');
const f = require('./fields');
const { noControl, optCacheBuster } = require('./attendance.common');

const batchItemSchema = z.object({
  batchTrackId: f.trackId.optional(),
  batch: f.batch,
  currentYear: z.coerce.number().int().min(1).max(6),
  currentSem: f.semester
}).passthrough();

const semDateItemSchema = z.object({
  semester: f.semester,
  startDate: f.dateYmd.optional(),
  endDate: f.dateYmd.optional(),
  start: f.dateYmd.optional(),
  end: f.dateYmd.optional()
}).passthrough();

const regulationItemSchema = z.object({
  code: z.string().trim().regex(/^[A-Za-z0-9_-]{2,16}$/),
  name: noControl(80, 'name'),
  year: noControl(16, 'year').optional(),
  isDefault: z.boolean().optional(),
  minAttendance: z.coerce.number().min(0).max(100).optional()
}).strict();

module.exports = {
  'GET /': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /current': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /batches': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /batch/:batchTrackId': {
    params: z.object({ batchTrackId: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /regulations': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /regulations': {
    body: regulationItemSchema
  },
  'DELETE /regulations/:code': {
    params: z.object({
      code: z.string().trim().regex(/^[A-Za-z0-9_-]{2,16}$/)
    }).strict()
  },
  'GET /:id': {
    params: z.object({ id: f.objectId }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /': {
    body: z.object({
      academicYear: f.academicYear,
      batches: z.array(batchItemSchema).min(1).max(20),
      semesterDates: z.array(semDateItemSchema).max(20).optional(),
      regulations: z.array(regulationItemSchema).max(20).optional(),
      isCurrent: z.boolean().optional()
    }).strict()
  },
  'PUT /:id': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({
      academicYear: f.academicYear.optional(),
      batches: z.array(batchItemSchema).min(1).max(20).optional(),
      semesterDates: z.array(semDateItemSchema).max(20).optional(),
      regulations: z.array(regulationItemSchema).max(20).optional(),
      isCurrent: z.boolean().optional()
    }).strict()
  },
  'DELETE /:id': {
    params: z.object({ id: f.objectId }).strict()
  }
};
