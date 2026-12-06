'use strict';

const { z } = require('zod');
const f = require('./fields');
const { noControl, optText, optCacheBuster } = require('./attendance.common');

const urlOrEmpty = z.string().trim().max(512)
  .refine(v => !/[\u0000-\u001F\u007F]/.test(v) && (!v || /^https?:\/\//i.test(v)), {
    message: 'Invalid URL'
  });

module.exports = {
  'GET /me': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /history': {
    query: z.object({
      status: z.enum(['Pending', 'Permitted', 'Approved', 'Rejected', 'Returned', 'Cancelled', 'all']).optional(),
      from: f.dateYmd.optional(),
      to: f.dateYmd.optional(),
      category: optText(64, 'category').optional(),
      search: f.search.optional(),
      limit: f.limit.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /advisor/pending': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /substitute-options': {
    query: z.object({
      dates: z.string().trim().max(256)
        .refine(v => !/[\u0000-\u001F\u007F]/.test(v) && (!v || v.split(',').every(d => f.isRealYmdDate(d.trim()))), {
          message: 'Invalid dates list'
        })
        .optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /:id': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /': {
    body: z.object({
      category: optText(64, 'category'),
      fromDate: f.dateYmd,
      toDate: f.dateYmd,
      coverage: z.enum(['full', 'half', 'periods', 'full_day', 'fn', 'an', 'Full Day', 'Half Day', 'Period Wise', '']).optional(),
      periods: z.array(f.period).max(12).optional(),
      reason: f.reason,
      certificateLink: urlOrEmpty.optional(),
      certificateDriveId: noControl(128, 'certificateDriveId').optional(),
      certificateToFollow: z.boolean().optional(),
      substituteRepId: f.ref.nullable().optional()
    }).strict()
  },
  'POST /:id/cancel': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ reason: f.reason.optional() }).strict()
  },
  'POST /:id/permit': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ remarks: f.note.optional() }).strict()
  },
  'POST /:id/reject': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ reason: f.reason.optional(), remarks: f.note.optional() }).strict()
  },
  'POST /:id/return': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ remarks: f.note.optional(), reason: f.reason.optional() }).strict()
  },
  'POST /:id/status': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      status: z.enum(['Pending', 'Permitted', 'Approved', 'Rejected', 'Returned', 'Cancelled', 'approve', 'reject', 'permit', 'return']).optional(),
      action: z.enum(['approve', 'reject', 'permit', 'return']).optional(),
      remarks: f.note.optional(),
      reason: f.reason.optional()
    }).strict()
  },
  'POST /advisor/file-for-student': {
    body: z.object({
      studentTrackId: f.ref.optional(),
      registerNo: f.regNo.optional(),
      regNo: f.regNo.optional(),
      category: optText(64, 'category'),
      fromDate: f.dateYmd,
      toDate: f.dateYmd,
      coverage: z.enum(['full', 'half', 'periods', 'full_day', 'fn', 'an', 'Full Day', 'Half Day', 'Period Wise', '']).optional(),
      periods: z.array(f.period).max(12).optional(),
      reason: f.reason
    }).strict()
  },
  'POST /:id/override-period': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      date: f.dateYmd,
      periodNumber: f.period,
      newStatus: z.enum(['Present', 'Absent', 'OD', 'Leave', 'P', 'AB']),
      note: f.note.optional()
    }).strict()
  }
};
