'use strict';

const { z } = require('zod');
const f = require('./fields');
const { classOrNameRef, optText, optCacheBuster } = require('./attendance.common');

module.exports = {
  'GET /free-teachers': {
    query: z.object({
      date: f.dateYmd,
      period: f.period,
      deptCode: z.union([f.deptCode, f.ref]).optional(),
      dept: optText(64, 'dept').optional(),
      classId: classOrNameRef.optional(),
      subjectId: classOrNameRef.optional(),
      subjectCode: z.string().trim().max(32).regex(/^[A-Za-z0-9_/-]*$/).optional(),
      exclude: z.string().trim().max(500).refine(v => !/[\u0000-\u001F\u007F]/.test(v)).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /direct-assign': {
    body: z.object({
      leaveId: f.ref,
      slotId: f.ref.optional(),
      substituteTrackId: f.ref,
      reason: f.reason.optional(),
      periodNumber: f.period.optional(),
      date: f.dateYmd.optional()
    }).strict()
  },
  'POST /:id/accept': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      slotId: f.ref.optional(),
      leaveId: f.ref.optional(),
      date: f.dateYmd.optional(),
      periodNumber: f.period.optional()
    }).strict()
  },
  'POST /accept': {
    body: z.object({
      slotId: f.ref.optional(),
      leaveId: f.ref.optional(),
      date: f.dateYmd.optional(),
      periodNumber: f.period.optional()
    }).strict()
  },
  'POST /:id/reject': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      slotId: f.ref.optional(),
      leaveId: f.ref.optional(),
      reason: f.reason.optional(),
      remarks: f.reason.optional(),
      date: f.dateYmd.optional(),
      periodNumber: f.period.optional()
    }).strict().refine(b => Boolean((b.reason || b.remarks || '').trim()), {
      message: 'Rejection reason is mandatory'
    })
  },
  'POST /reject': {
    body: z.object({
      slotId: f.ref.optional(),
      leaveId: f.ref.optional(),
      reason: f.reason.optional(),
      remarks: f.reason.optional(),
      date: f.dateYmd.optional(),
      periodNumber: f.period.optional()
    }).strict().refine(b => Boolean((b.reason || b.remarks || '').trim()), {
      message: 'Rejection reason is mandatory'
    })
  },
  'GET /mine': {
    query: z.object({ _t: optCacheBuster }).strict()
  }
};
