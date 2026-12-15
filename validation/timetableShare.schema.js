'use strict';

const { z } = require('zod');
const f = require('./fields');
const { optText, optCacheBuster } = require('./attendance.common');

const optRef = z.union([f.ref, z.literal('')]).nullable().optional();
const shareCodeSchema = z.string().trim().min(4).max(64).regex(/^[A-Za-z0-9_-]+$/, 'Invalid share code');

module.exports = {
  'GET /mine': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /workspace/:wkspid': {
    params: z.object({ wkspid: f.ref }).strict(),
    query: z.object({
      shareCode: shareCodeSchema.optional(),
      classId: optRef,
      _t: optCacheBuster
    }).strict()
  },
  'GET /class/:clsid': {
    params: z.object({ clsid: f.ref }).strict(),
    query: z.object({
      shareCode: shareCodeSchema.optional(),
      wsId: optRef,
      _t: optCacheBuster
    }).strict()
  },
  'GET /code/:shareCode': {
    params: z.object({ shareCode: shareCodeSchema }).strict(),
    query: z.object({
      classId: optRef,
      _t: optCacheBuster
    }).strict()
  },
  'GET /comments': {
    query: z.object({
      workspaceId: f.ref,
      classId: optRef,
      slotKey: optText(64, 'slotKey').optional(),
      shareCode: shareCodeSchema.optional(),
      status: z.enum(['open', 'resolved']).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /comments': {
    body: z.object({
      workspaceId: f.ref,
      draftId: optRef,
      classId: optRef,
      slotKey: optText(64, 'slotKey').optional(),
      shareCode: shareCodeSchema.optional(),
      anchor: z.object({
        type: z.enum(['slot', 'class', 'workspace']).optional(),
        classId: optRef,
        slotKey: optText(64, 'slotKey').optional(),
        headTrackId: optText(64, 'headTrackId').optional()
      }).strict().optional(),
      threadId: optRef,
      parentId: optRef,
      body: z.string().trim().min(1, 'Comment cannot be empty').max(1000, 'Comment too long (max 1000 chars)')
    }).strict()
  },
  'PATCH /comments/:commentId/resolve': {
    params: z.object({ commentId: f.objectId }).strict(),
    body: z.object({
      workspaceId: optRef,
      shareCode: shareCodeSchema.optional()
    }).strict().optional()
  }
};
