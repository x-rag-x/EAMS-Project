'use strict';

const { z } = require('zod');
const f = require('./fields');
const { noControl, optText, optCacheBuster } = require('./attendance.common');

const logFilterFields = {
  module: optText(64, 'module').optional(),
  subType: optText(64, 'subType').optional(),
  category: optText(64, 'category').optional(),
  severity: z.enum(['info', 'warning', 'error', 'critical', 'all']).optional(),
  role: z.enum(['student', 'teacher', 'admin', 'sudo', 'hod', 'principal', 'system', 'all']).optional(),
  from: f.dateYmd.optional(),
  to: f.dateYmd.optional(),
  search: f.search.optional(),
  person: f.ref.optional()
};

const isoOrDate = z.string().trim().min(4).max(64).refine(v => !/[\u0000-\u001F\u007F]/.test(v) && !Number.isNaN(Date.parse(v)), {
  message: 'Invalid timestamp'
});

module.exports = {
  'GET /stats': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /': {
    query: z.object({
      limit: z.coerce.number().int().min(1).max(200).optional(),
      before: isoOrDate.optional(),
      ...logFilterFields,
      _t: optCacheBuster
    }).strict()
  },
  'GET /detail/:id': {
    params: z.object({ id: f.ref }).strict()
  },
  'POST /': {
    body: z.object({
      action: noControl(120, 'action').optional(),
      details: z.union([optText(1000, 'details'), z.record(z.string().max(64), z.unknown())]).optional(),
      category: optText(64, 'category').optional(),
      module: optText(64, 'module').optional(),
      severity: z.enum(['info', 'warning', 'error', 'critical']).optional(),
      subType: optText(64, 'subType').optional(),
      role: optText(32, 'role').optional(),
      userName: optText(120, 'userName').optional(),
      type: optText(32, 'type').optional(),
      timestamp: isoOrDate.optional()
    }).strict().optional()
  },
  'POST /page-access': {
    body: z.object({
      page: noControl(128, 'page'),
      title: optText(120, 'title').optional(),
      module: optText(64, 'module').optional()
    }).strict()
  },
  'POST /export': {
    body: z.object(logFilterFields).strict().optional()
  },
  'DELETE /all': {},
  'DELETE /:id': {
    params: z.object({ id: f.ref }).strict()
  }
};
