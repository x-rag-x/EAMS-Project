'use strict';

const { z } = require('zod');
const { optCacheBuster } = require('./attendance.common');

const driveId = z.string().trim().regex(/^(root|[A-Za-z0-9_-]{5,200})$/, 'Invalid Google Drive ID');
const optDriveId = z.string().trim().max(200).refine(
  v => v === '' || /^[A-Za-z0-9_-]{5,200}$/.test(v),
  'Invalid Google Drive folder ID'
);

module.exports = {
  'GET /storage': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /files': {
    query: z.object({
      folderId: driveId.optional(),
      q: z.string().trim().max(150).optional(),
      pageToken: z.string().trim().max(500).optional(),
      pageSize: z.coerce.number().int().min(10).max(100).optional(),
      trashedOnly: z.enum(['true', 'false']).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /folders': {
    body: z.object({
      name: z.string().trim().min(1).max(200),
      parentId: driveId.optional()
    }).strict()
  },
  'PATCH /items/:id/rename': {
    params: z.object({ id: driveId }).strict(),
    body: z.object({
      name: z.string().trim().min(1).max(200)
    }).strict()
  },
  'PATCH /items/:id/move': {
    params: z.object({ id: driveId }).strict(),
    body: z.object({
      targetParentId: driveId
    }).strict()
  },
  'PATCH /items/:id/trash': {
    params: z.object({ id: driveId }).strict(),
    body: z.object({
      trashed: z.boolean()
    }).strict()
  },
  'DELETE /items/:id': {
    params: z.object({ id: driveId }).strict()
  },
  'GET /items/:id/download': {
    params: z.object({ id: driveId }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /upload': {
    body: z.object({
      parentId: driveId.optional()
    }).strict()
  },
  'GET /assignments': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'PUT /assignments': {
    body: z.object({
      backupFolderId: optDriveId.optional(),
      bulkFolderId: optDriveId.optional(),
      archiveFolderId: optDriveId.optional(),
      evidenceFolderId: optDriveId.optional()
    }).strict().refine(
      obj => Object.keys(obj).length > 0,
      'At least one folder assignment field is required'
    )
  }
};
