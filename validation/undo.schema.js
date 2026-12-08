'use strict';

const { z } = require('zod');
const f = require('./fields');
const { optText, optCacheBuster } = require('./attendance.common');

const undoQuery = z.object({
  category: optText(64, 'category').optional(),
  collection: optText(64, 'collection').optional(),
  q: f.search.optional(),
  search: f.search.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  plain: z.enum(['0', '1', 'true', 'false']).optional(),
  legacy: z.enum(['0', '1', 'true', 'false']).optional(),
  _t: optCacheBuster
}).strict();

const idsBody = z.object({
  ids: z.array(f.objectId).min(1).max(500)
}).strict();

const emptyCategorySchema = z.object({
  category: optText(64, 'category').optional()
}).strict();

module.exports = {
  'GET /': { query: undoQuery },
  'GET /:id/preview': { params: z.object({ id: f.objectId }).strict() },
  'GET /:id': { params: z.object({ id: f.objectId }).strict() },
  'POST /bulk-restore': { body: idsBody },
  'POST /bulk-delete': { body: idsBody },
  'DELETE /bulk': {
    query: z.object({
      ids: f.idList.optional(),
      category: optText(64, 'category').optional(),
      _t: optCacheBuster
    }).strict(),
    body: idsBody.optional()
  },
  'DELETE /empty': {
    query: emptyCategorySchema,
    body: emptyCategorySchema.optional()
  },
  'POST /empty': {
    query: emptyCategorySchema,
    body: emptyCategorySchema.optional()
  },
  'POST /:id/restore': { params: z.object({ id: f.objectId }).strict() },
  'POST /:id': { params: z.object({ id: f.objectId }).strict() },
  'DELETE /:id': { params: z.object({ id: f.objectId }).strict() }
};
