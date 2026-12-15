'use strict';

const { z } = require('zod');
const { noControl, optCacheBuster } = require('./attendance.common');

const optShortText = (max) => z.union([noControl(max), z.literal('')]).optional();

module.exports = {
  'POST /': {
    body: z.object({
      kind: z.enum(['class', 'faculty', 'room']).optional(),
      classId: optShortText(64),
      section: optShortText(120),
      title: optShortText(160),
      copy: z.enum(['sharable', 'executive']),
      format: z.enum(['xlsx', 'pdf']),
      status: z.enum(['draft', 'published']).optional(),
      draftRef: optShortText(64),
      effectiveDate: optShortText(64),
      slotCount: z.coerce.number().int().min(0).max(100000).optional(),
    }).strict(),
  },

  'GET /': {
    query: z.object({
      classId: optShortText(64),
      section: optShortText(120),
      copy: z.enum(['sharable', 'executive', '']).optional(),
      format: z.enum(['xlsx', 'pdf', '']).optional(),
      kind: z.enum(['class', 'faculty', 'room', '']).optional(),
      status: z.enum(['draft', 'published', '']).optional(),
      from: optShortText(64),
      to: optShortText(64),
      search: optShortText(100),
      page: z.coerce.number().int().min(1).max(10000).optional(),
      limit: z.coerce.number().int().min(1).max(200).optional(),
      _t: optCacheBuster,
    }).strict(),
  },

  'GET /:trackId': {
    params: z.object({
      trackId: z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Invalid track ID'),
    }).strict(),
    query: z.object({
      env: z.string().trim().max(32).optional(),
      classId: optShortText(64),
      deptId: optShortText(64),
      _t: optCacheBuster,
    }).strict().optional(),
  },
};
