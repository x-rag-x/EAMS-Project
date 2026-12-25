'use strict';

const { z } = require('zod');
const f = require('./fields');

const optCacheBuster = z.union([z.string().max(32), z.number()]).optional();
const optStr = (max) => z.string().trim().max(max).optional();
const slotRef = z.union([
  f.ref,
  z.string().regex(/^tt:\d{4}-\d{2}-\d{2}:[A-Za-z0-9_-]{1,64}:\d{1,2}$/, 'Must be a valid session or timetable slot reference')
]);

module.exports = {
  'GET /slots': {
    query: z.object({
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be a date in YYYY-MM-DD format').optional(),
      days: z.coerce.number().int().min(1).max(14).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /library': {
    query: z.object({
      kind: z.enum(['all', 'pdf', 'ppt', 'video', 'image', 'link', '']).optional(),
      search: f.search.optional(),
      subjectCode: optStr(64),
      _t: optCacheBuster
    }).strict()
  },
  'PUT /plan': {
    body: z.object({
      sessionId: slotRef,
      topic: z.string().trim().max(120).optional(),
      notes: z.string().trim().max(2000).optional()
    }).strict().refine(b => b.topic !== undefined || b.notes !== undefined, { message: 'Send a topic or notes to save' })
  },
  'POST /link': {
    body: z.object({
      title: z.string().trim().min(1).max(180),
      url: z.string().trim().min(8).max(2048),
      subjectCode: optStr(64),
      sessionIds: z.array(slotRef).max(25).optional(),
      visibility: z.enum(['board_only', 'class_students']).optional(),
      autoDisplay: z.boolean().optional()
    }).strict()
  },
  'POST /attach': {
    body: z.object({
      materialId: f.ref,
      sessionIds: z.array(slotRef).min(1).max(25),
      visibility: z.enum(['board_only', 'class_students']).optional(),
      autoDisplay: z.boolean().optional()
    }).strict()
  },
  'PATCH /links/:linkId': {
    params: z.object({ linkId: f.ref }).strict(),
    body: z.object({
      visibility: z.enum(['board_only', 'class_students']).optional(),
      order: z.coerce.number().int().min(0).max(500).optional(),
      autoDisplay: z.boolean().optional()
    }).strict()
  },
  'DELETE /links/:linkId': {
    params: z.object({ linkId: f.ref }).strict()
  },
  'DELETE /library/:materialId': {
    params: z.object({ materialId: f.ref }).strict()
  },
  'POST /cast/start': {
    body: z.object({
      sessionId: slotRef,
      materialId: f.ref,
      page: z.coerce.number().int().min(1).max(2000).optional()
    }).strict()
  },
  'POST /cast/control': {
    body: z.object({
      sessionId: slotRef,
      action: z.enum(['next', 'prev', 'goto', 'play', 'pause', 'seek', 'mute', 'unmute', 'zoom', 'pan', 'rotate', 'blank', 'unblank']),
      value: z.union([z.number(), z.string().max(64), z.boolean()]).optional()
    }).strict()
  },
  'POST /cast/stop': {
    body: z.object({
      sessionId: slotRef
    }).strict()
  },
  'POST /board-view': {
    body: z.object({
      sessionId: slotRef
    }).strict()
  },
  'POST /upload': {
    body: z.object({
      title: optStr(180),
      subjectCode: optStr(64),
      visibility: z.enum(['board_only', 'class_students']).optional(),
      autoDisplay: z.enum(['true', 'false']).optional(), // form fields are text
      sessionIds: z.union([z.string().max(4000), z.array(slotRef).max(25)]).optional(),
      sessionId: slotRef.optional()
    }).strict()
  },
  'GET /stream/:materialId': {
    params: z.object({ materialId: f.ref }).strict(),
    query: z.object({
      st: optStr(1024),
      _t: optCacheBuster
    }).strict()
  },
  'GET /student/today': {
    query: z.object({
      _t: optCacheBuster
    }).strict()
  },
  'GET /boards': {
    query: z.object({
      _t: optCacheBuster
    }).strict()
  },
  'POST /boards/:boardId/temp-code': {
    params: z.object({ boardId: f.ref }).strict()
  }
};
