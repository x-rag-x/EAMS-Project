'use strict';

const { z } = require('zod');
const f = require('../validation/fields');

const classOrNameRef = z.string().trim().min(1).max(64)
  .refine(v => !/\.\.|[\u0000-\u001F\u007F${}<>!;\\\/]/.test(v), { message: 'Invalid class identifier' });

const deptFilter = z.union([z.literal('all'), f.ref, f.deptCode]);

module.exports = {
  'GET /roster/options': {
    query: z.object({
      deptId: deptFilter.optional(),
      scope: z.enum(['advisor', 'all']).optional()
    }).strict()
  },
  'GET /roster': {
    query: z.object({
      classId: classOrNameRef,
      date: f.dateYmd,
      period: f.period.optional(),
      scope: z.enum(['advisor', 'all']).optional()
    }).strict()
  },
  'GET /roster/student': {
    query: z.object({
      classId: classOrNameRef,
      date: f.dateYmd,
      studentTrackId: f.ref,
      scope: z.enum(['advisor', 'all']).optional()
    }).strict()
  },
  'GET /registry': {
    query: z.object({
      classId: classOrNameRef,
      from: f.dateYmd.optional(),
      to: f.dateYmd.optional(),
      view: z.enum(['periods', 'days', 'summary']).optional(),
      scope: z.enum(['advisor', 'all']).optional()
    }).strict()
  },
  'GET /registry/export': {
    query: z.object({
      classId: classOrNameRef,
      from: f.dateYmd.optional(),
      to: f.dateYmd.optional(),
      format: z.enum(['xlsx', 'pdf']).optional(),
      scope: z.enum(['advisor', 'all']).optional()
    }).strict()
  }
};
