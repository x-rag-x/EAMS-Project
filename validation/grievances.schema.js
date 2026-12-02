'use strict';

const { z } = require('zod');
const f = require('./fields');
const M = require('../models');
const { noControl, optText, optCacheBuster } = require('./attendance.common');
const { DECLINE_REASONS } = require('../services/grievances/constants');

const category = f.enumOf(M.Grievance, 'category');
const priority = f.enumOf(M.Grievance, 'priority');
const status = f.enumOf(M.Grievance, 'status');

// Multi-line plain text: new lines and tabs are fine, other control characters are not.
const text = (max, label) => z.string().trim().max(max, `${label} must be at most ${max} characters`)
  .refine(v => !/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(v), { message: `${label} contains control characters` });
const required = (max, label) => text(max, label).refine(v => v.length > 0, { message: `${label} is required` });

const idParams = z.object({ id: f.objectId }).strict();
const pageNumber = z.coerce.number().int().min(1).max(10000).optional();

const filters = {
  view: z.enum(['inbox', 'mine', 'unassigned', 'overdue', 'filed']).optional(),
  status: z.union([z.literal('all'), z.literal('done'), status]).optional(),
  category: z.union([z.literal('all'), category]).optional(),
  priority: z.union([z.literal('all'), priority]).optional(),
  dept: z.union([z.literal('all'), optText(100, 'dept')]).optional(),
  q: f.search.optional(),
  _t: optCacheBuster
};

module.exports = {
  'GET /': {
    query: z.object(Object.assign({}, filters, {
      page: pageNumber,
      limit: z.coerce.number().int().min(1).max(200).optional(),
      sortBy: z.enum(['due', 'created', 'updated']).optional(),
      sortDir: z.enum(['asc', 'desc']).optional()
    })).strict()
  },
  'GET /export': { query: z.object(filters).strict() },
  'GET /summary': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /link-options': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /insights': {
    query: z.object({
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /:id': { params: idParams, query: z.object({ _t: optCacheBuster }).strict() },
  'GET /:id/assignees': { params: idParams, query: z.object({ _t: optCacheBuster }).strict() },
  'GET /:id/attachments/:docId': {
    params: z.object({ id: f.objectId, docId: z.string().regex(/^[A-Za-z0-9_-]{3,128}$/) }).strict()
  },
  'POST /': {
    body: z.object({
      subject: noControl(140, 'subject').refine(v => v.length >= 5, { message: 'subject must be at least 5 characters' }),
      detail: required(4000, 'detail'),
      category: category.optional(),
      priority: priority.optional(),
      linkKind: z.enum(['class_session', 'leave']).optional(),
      linkId: f.objectId.optional()
    }).strict()
  },
  'POST /:id/messages': {
    params: idParams,
    body: z.object({
      kind: z.enum(['reply', 'note']).optional(),
      body: text(4000, 'message').optional(),
      status: z.enum(['progress', 'waiting']).optional()
    }).strict()
  },
  'PATCH /:id': {
    params: idParams,
    body: z.object({
      status: z.enum(['progress', 'waiting']).optional(),
      priority: priority.optional(),
      category: category.optional(),
      assigneeId: z.union([f.objectId, z.null()]).optional()
    }).strict()
  },
  'POST /:id/resolve': {
    params: idParams,
    body: z.object({
      summary: required(4000, 'summary'),
      askConfirm: z.boolean().optional(),
      notify: z.array(z.enum(['muster', 'email'])).max(2).optional()
    }).strict()
  },
  'POST /:id/decline': {
    params: idParams,
    body: z.object({ reason: z.enum(Object.keys(DECLINE_REASONS)), message: required(4000, 'message') }).strict()
  },
  'POST /:id/confirm': { params: idParams, body: z.object({}).strict() },
  'POST /:id/reopen': { params: idParams, body: z.object({ message: required(4000, 'message') }).strict() },
  'POST /bulk': {
    body: z.object({
      ids: z.array(f.objectId).min(1).max(100),
      op: z.enum(['assign_me', 'progress', 'priority']),
      value: priority.optional()
    }).strict()
  }
};
