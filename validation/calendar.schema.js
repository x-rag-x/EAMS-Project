'use strict';

const { z } = require('zod');
const f = require('./fields');
const { noControl, optText, optCacheBuster } = require('./attendance.common');
const { pageGrantSchema } = require('./roles.schema');

const calDetailSchema = z.object({
  year: z.union([z.enum(['I', 'II', 'III', 'IV']), z.coerce.number().int().min(1).max(6)]).optional(),
  dayType: z.enum(['working', 'leave', 'holiday', 'exam', 'half-day', 'event', 'Working', 'Holiday', 'Leave', 'Exam']),
  comments: optText(300, 'comments').optional(),
  examTrackId: optText(64, 'examTrackId').optional(),
  timing: z.object({
    start: f.timeHm,
    end: f.timeHm
  }).strict().optional()
}).passthrough();

const calDaySchema = z.object({
  date: f.dateYmd,
  details: z.array(calDetailSchema).max(10).optional(),
  isFinalized: z.boolean().optional()
}).passthrough();

const calendarSchema = {
  'GET /': {
    query: z.object({
      month: z.coerce.number().int().min(1).max(12).optional(),
      year: z.coerce.number().int().min(2000).max(2100).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /check/:date': {
    params: z.object({ date: f.dateYmd }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /': {
    body: z.object({
      date: f.dateYmd,
      details: z.array(calDetailSchema).min(1).max(10),
      isFinalized: z.boolean().optional()
    }).strict()
  },
  'PUT /:date': {
    params: z.object({ date: f.dateYmd }).strict(),
    body: z.object({
      details: z.array(calDetailSchema).min(1).max(10),
      isFinalized: z.boolean().optional()
    }).strict()
  },
  'POST /month/save': {
    body: z.object({
      month: z.coerce.number().int().min(1).max(12),
      year: z.coerce.number().int().min(2000).max(2100),
      isFinalized: z.boolean().optional(),
      days: z.array(calDaySchema).max(31)
    }).strict()
  },
  'DELETE /month/clear': {
    query: z.object({
      month: z.coerce.number().int().min(1).max(12).optional(),
      year: z.coerce.number().int().min(2000).max(2100).optional()
    }).strict(),
    body: z.object({
      month: z.coerce.number().int().min(1).max(12).optional(),
      year: z.coerce.number().int().min(2000).max(2100).optional()
    }).strict().optional()
  },
  'DELETE /:date': {
    params: z.object({ date: f.dateYmd }).strict()
  },
  'GET /day-details/:date': {
    params: z.object({ date: f.dateYmd }).strict(),
    query: z.object({
      trackId: f.ref.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /bulk-generate': {
    body: z.object({
      month: z.coerce.number().int().min(1).max(12),
      year: z.coerce.number().int().min(2000).max(2100),
      overwriteExisting: z.boolean().optional()
    }).strict()
  }
};

const accessGrantItemSchema = z.object({
  page: z.string().trim().regex(/^[A-Za-z0-9*_-]{1,32}$/),
  module: optText(64, 'module').optional(),
  scope: z.enum(['institution', 'department', 'all']).optional(),
  deptId: f.objectId.nullable().optional(),
  actions: z.array(z.string().trim().regex(/^[A-Za-z0-9*_-]{1,24}$/)).max(20).optional(),
  tabs: z.array(z.string().trim().max(32)).max(20).optional(),
  validFrom: noControl(64, 'validFrom').nullable().optional(),
  validTo: noControl(64, 'validTo').nullable().optional(),
  enabled: z.boolean().optional()
}).passthrough();

const accessRequestSchema = {
  'GET /': {
    query: z.object({
      status: z.enum(['pending_hod', 'pending_sudo', 'approved', 'denied', 'withdrawn', 'all']).optional(),
      deptId: z.union([z.literal('all'), f.objectId]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /': {
    body: z.object({
      forTeacherId: f.objectId.optional(),
      grants: z.array(accessGrantItemSchema).max(20).optional(),
      page: z.string().trim().regex(/^[A-Za-z0-9*_-]{1,32}$/).optional(),
      pages: z.array(z.string().trim().regex(/^[A-Za-z0-9*_-]{1,32}$/)).max(20).optional(),
      scope: z.enum(['institution', 'department']).optional(),
      durationDays: z.coerce.number().int().min(1).max(365).optional(),
      actions: z.array(z.string().trim().regex(/^[A-Za-z0-9*_-]{1,24}$/)).max(20).optional(),
      tabs: z.array(z.string().trim().max(32)).max(20).optional(),
      validFrom: noControl(64, 'validFrom').nullable().optional(),
      validTo: noControl(64, 'validTo').nullable().optional(),
      reason: f.reason.optional()
    }).strict()
  },
  'POST /:id/hod-approve': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      note: f.note.optional(),
      decisionNote: f.note.optional()
    }).strict().optional()
  },
  'POST /:id/hod-deny': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      reason: f.reason.optional(),
      decisionNote: f.note.optional()
    }).strict()
  },
  'POST /:id/approve': {
    params: z.object({ id: f.ref }).strict()
  },
  'POST /:id/approve-with-changes': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      approvedGrants: z.array(accessGrantItemSchema).min(1).max(20),
      decisionNote: f.note.optional()
    }).strict()
  },
  'POST /:id/deny': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      reason: f.reason.optional(),
      decisionNote: f.note.optional()
    }).strict()
  },
  'POST /:id/withdraw': {
    params: z.object({ id: f.ref }).strict()
  }
};

module.exports = { calendarSchema, accessRequestSchema, pageGrantSchema };
