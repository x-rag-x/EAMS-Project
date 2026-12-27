'use strict';

const { z } = require('zod');
const f = require('./fields');
const { optCacheBuster } = require('./attendance.common');

const none = z.literal('');
const filters = {
  deptId: z.union([none, f.objectId]).optional(),
  from: z.union([none, f.dateYmd]).optional(),
  to: z.union([none, f.dateYmd]).optional(),
  _t: optCacheBuster
};
const studentFilters = {
  ...filters,
  classId: z.union([none, f.objectId]).optional(),
  q: z.union([none, f.search]).optional(),
  below: z.enum(['', '1']).optional(),
  sortBy: z.enum(['registerNo', 'name', 'className', 'pct']).optional(),
  sortDir: z.enum(['asc', 'desc']).optional()
};
const inOrder = shape => z.object(shape).strict().refine(v => !v.from || !v.to || v.from <= v.to, { message: 'The first date must be before the last date', path: ['from'] });

module.exports = {
  'GET /students': { query: inOrder({ ...studentFilters, page: f.page.optional() }) },
  'GET /departments': { query: inOrder(filters) },
  'GET /export': { query: inOrder({ ...studentFilters, view: z.enum(['students', 'departments']) }) }
};
