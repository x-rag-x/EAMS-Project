'use strict';

const { z } = require('zod');
const f = require('./fields');
const M = require('../models');
const { noControl, optText, optCacheBuster } = require('./attendance.common');

const safeScratchId = z.string().trim().regex(/^[a-zA-Z0-9_.:-]{1,120}$/, 'Invalid identifier');
const isoOrEmpty = z.union([
  z.string().trim().min(4).max(64).refine(v => !/[\u0000-\u001F\u007F]/.test(v)),
  z.literal('')
]).nullable().optional();

const noteSchema = z.object({
  id: safeScratchId,
  title: optText(200, 'title').optional(),
  content: optText(50000, 'content', { allowNewlines: true }).optional(),
  isOpen: z.boolean().optional(),
  createdAt: isoOrEmpty,
  updatedAt: isoOrEmpty,
  closedAt: isoOrEmpty
}).passthrough();

const slotSchema = z.object({
  id: safeScratchId,
  duration: z.coerce.number().int().min(1).max(3).optional(),
  span: z.coerce.number().int().min(1).max(3).optional(),
  type: optText(40, 'type').optional(),
  kind: optText(30, 'kind').optional(),
  part: optText(30, 'part').optional(),
  isLab: z.boolean().optional(),
  subject: optText(160, 'subject').optional(),
  subjectName: optText(160, 'subjectName').optional(),
  subjectCode: optText(60, 'subjectCode').optional(),
  code: optText(60, 'code').optional(),
  subjectId: f.ref.nullable().optional(),
  teacher: optText(160, 'teacher').optional(),
  teacherName: optText(160, 'teacherName').optional(),
  teacherId: f.ref.nullable().optional(),
  teacherTrackId: optText(80, 'teacherTrackId').optional(),
  room: optText(120, 'room').optional(),
  roomName: optText(120, 'roomName').optional(),
  roomId: f.ref.nullable().optional(),
  sourceSection: optText(80, 'sourceSection').optional(),
  section: optText(80, 'section').optional(),
  sourceDay: optText(30, 'sourceDay').optional(),
  day: optText(30, 'day').optional(),
  sourcePeriod: z.union([optText(30, 'sourcePeriod'), z.coerce.number().int().min(0).max(20)]).optional(),
  period: z.union([optText(30, 'period'), z.coerce.number().int().min(0).max(20)]).optional(),
  comment: optText(500, 'comment', { allowNewlines: true }).optional(),
  savedAt: isoOrEmpty,
  copiedAt: isoOrEmpty,
  updatedAt: isoOrEmpty
}).passthrough();

const markerSchema = z.object({
  id: safeScratchId,
  scope: z.enum(['notes', 'savedSlots', 'clipboardHistory']),
  deletedAt: isoOrEmpty
}).strict();

const padSyncBody = z.object({
  notes: z.array(noteSchema).max(500).optional(),
  savedSlots: z.array(slotSchema).max(500).optional(),
  clipboardHistory: z.array(slotSchema).max(500).optional(),
  deletedMarkers: z.array(markerSchema).max(500).optional(),
  activeNoteId: z.union([safeScratchId, z.literal('')]).nullable().optional()
}).strict();

const tabEnum = z.enum(['notes', 'stash', 'clipboard']);

module.exports = {
  'GET /': { query: z.object({ _t: optCacheBuster }).strict() },
  'PUT /': { body: padSyncBody },
  'GET /share-candidates': {
    query: z.object({
      q: f.search.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /shares': { query: z.object({ _t: optCacheBuster }).strict() },
  'POST /shares': {
    body: z.object({
      recipientId: f.ref.optional(),
      userId: f.ref.optional(),
      level: f.enumOf(M.ScratchpadShare, 'level').optional(),
      scopeType: f.enumOf(M.ScratchpadShare, 'scopeType'),
      tabs: z.array(tabEnum).max(3).optional(),
      noteId: safeScratchId.optional()
    }).strict().refine(b => Boolean(b.recipientId || b.userId), { message: 'recipientId is required' })
  },
  'PATCH /shares/:shareId': {
    params: z.object({ shareId: f.objectId }).strict(),
    body: z.object({
      level: f.enumOf(M.ScratchpadShare, 'level').optional(),
      tabs: z.array(tabEnum).min(1).max(3).optional()
    }).strict()
  },
  'DELETE /shares/:shareId': {
    params: z.object({ shareId: f.objectId }).strict()
  },
  'GET /shared/:shareId': {
    params: z.object({ shareId: f.objectId }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'PUT /shared/:shareId': {
    params: z.object({ shareId: f.objectId }).strict(),
    body: padSyncBody
  }
};
