'use strict';

const { z } = require('zod');
const f = require('./fields');
const { optText, optCacheBuster } = require('./attendance.common');
const { CATEGORIES } = require('../services/notify/types');

const category = z.enum(CATEGORIES);
const none = z.object({ _t: optCacheBuster }).strict();
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const positive = max => z.coerce.number().int().min(1).max(max);

module.exports = {
  'GET /': {
    query: z.object({
      tab: z.enum(['all', 'action', 'unread']).optional(),
      cat: category.optional(),
      noticeType: optText(48, 'noticeType').optional(),
      q: optText(80, 'q').optional(),
      page: positive(1000).optional(),
      limit: positive(200).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /circulars': { query: z.object({ page: positive(1000).optional(), limit: positive(200).optional(), _t: optCacheBuster }).strict() },
  'GET /summary': { query: none },
  'GET /prefs': { query: none },
  'PUT /prefs': {
    body: z.object({
      channels: z.partialRecord(category, z.object({ email: z.boolean() }).strict()).optional(),
      quietHours: z.object({ on: z.boolean(), from: time, to: time }).strict().optional(),
      digest: z.enum(['off', 'daily']).optional()
    }).strict()
  },
  'POST /read': {
    body: z.object({
      ids: z.array(f.objectId).max(200).optional(),
      cat: category.optional()
    }).strict()
  },
  'POST /move': {
    body: z.object({
      ids: z.array(f.objectId).min(1).max(200),
      to: z.enum(['unread', 'archive', 'restore'])
    }).strict()
  },
  'POST /:id/act': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({
      action: z.enum(['approve', 'decline', 'accept', 'confirm', 'reopen', 'cancel']),
      note: optText(500, 'note').optional()
    }).strict()
  },
  'GET /:id/open': { params: z.object({ id: f.objectId }).strict(), query: none },
  'POST /:id/move': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({}).strict()
  }
};
