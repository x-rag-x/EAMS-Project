'use strict';

const { z } = require('zod');
const f = require('./fields');
const M = require('../models');
const { optText, optCacheBuster } = require('./attendance.common');

const disputeStatus = z.enum([
  'PENDING_TEACHER',
  'PENDING_ADVISOR',
  'PENDING_ADMIN',
  'ACCEPTED',
  'REJECTED_BY_ADVISOR',
  'REJECTED_BY_ADMIN',
  'WITHDRAWN',
  'all'
]);

module.exports = {
  'GET /me': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /verify': {
    body: z.object({
      sessionTrackId: f.ref,
      studentId: f.objectId,
      result: z.enum(['present', 'not_in_class'])
    }).strict()
  },
  'GET /students': {
    query: z.object({
      classId: z.union([z.literal('all'), f.ref]).optional(),
      deptId: z.union([z.literal('all'), f.ref]).optional(),
      search: f.search.optional(),
      band: z.enum(['normal', 'monitor', 'verify', 'disabled', 'all']).optional(),
      lockedOnly: f.boolFromQuery.optional(),
      page: f.page.optional(),
      limit: f.limit.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /students/:id': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /students/:id/consent': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ note: f.note.optional() }).strict()
  },
  'POST /students/:id/unlock': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ reason: f.reason.optional() }).strict()
  },
  'POST /students/:id/adjust': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      delta: z.coerce.number().int().min(-100).max(100),
      reason: f.reason
    }).strict()
  },
  'POST /students/:id/reset': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ reason: f.reason.optional() }).strict()
  },
  'POST /disputes': {
    body: z.object({
      eventId: f.objectId,
      reason: f.reason
    }).strict()
  },
  'GET /disputable': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /disputes': {
    query: z.object({
      status: disputeStatus.optional(),
      studentId: f.ref.optional(),
      classId: z.union([z.literal('all'), f.ref]).optional(),
      deptId: z.union([z.literal('all'), f.ref]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /disputes/:id': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /disputes/:id/teacher-statement': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      statement: optText(1000, 'statement').refine(v => v.trim().length > 0, { message: 'statement is required' })
    }).strict()
  },
  'POST /disputes/:id/advisor': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      action: f.enumOf(M.TrustDispute, 'advisorReview.action'),
      note: f.note.optional()
    }).strict()
  },
  'POST /disputes/:id/decide': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      decision: f.enumOf(M.TrustDispute, 'adminDecision.decision'),
      note: f.note.refine(v => v.trim().length > 0, { message: 'Decision note is required' }),
      newTrustScore: z.coerce.number().int().min(0).max(100).optional()
    }).strict()
  },
  'POST /disputes/:id/withdraw': {
    params: z.object({ id: f.ref }).strict()
  },
  'GET /cases': {
    query: z.object({
      status: z.enum(['OPEN', 'CONFIRMED', 'DISMISSED', 'all']).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /cases/:id': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /cases/:id/confirm': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      note: f.note.optional(),
      reason: f.reason.optional(),
      absentDays: z.coerce.number().int().min(0).max(365).optional(),
      lockDays: z.coerce.number().int().min(0).max(365).optional(),
      penaltyPct: z.coerce.number().finite().min(0).max(100).optional()
    }).strict()
  },
  'POST /cases/:id/dismiss': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ note: f.note.optional() }).strict()
  }
};
