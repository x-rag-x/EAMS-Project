'use strict';

const { z } = require('zod');
const f = require('./fields');
const { noControl, optText, optCacheBuster } = require('./attendance.common');

const substitutionSlotSchema = z.object({
  date: f.dateYmd,
  day: optText(16, 'day').optional(),
  periodNumber: f.period,
  classId: f.ref.optional(),
  className: optText(80, 'className').optional(),
  subjectName: optText(120, 'subjectName').optional(),
  hallNo: optText(32, 'hallNo').optional(),
  substituteTeacherTrackId: f.ref.nullable().optional(),
  substituteTeacherName: optText(100, 'substituteTeacherName').optional(),
  substituteTeacherId: f.ref.nullable().optional()
}).passthrough();

module.exports = {
  'GET /advisor-info': { query: z.object({ _t: optCacheBuster }).strict() },
  'POST /apply': {
    body: z.object({
      category: optText(64, 'category'),
      leaveType: optText(64, 'leaveType').optional(),
      slot: optText(32, 'slot').optional(),
      periods: z.array(f.period).max(12).optional(),
      fromDate: f.dateYmd,
      toDate: f.dateYmd,
      reason: f.reason
    }).strict()
  },
  'GET /my-requests': { query: z.object({ _t: optCacheBuster }).strict() },
  'PUT /cancel/:id': { params: z.object({ id: f.ref }).strict() },
  'GET /advisor-requests': {
    query: z.object({
      status: z.enum(['Pending', 'Approved', 'Rejected', 'Cancelled', 'Returned', 'all']).optional(),
      from: f.dateYmd.optional(),
      to: f.dateYmd.optional(),
      category: optText(64, 'category').optional(),
      search: f.search.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /detail/:id': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'PUT /review/:id': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      action: z.enum(['approve', 'reject', 'return', 'Approved', 'Rejected']),
      remarks: f.note.optional()
    }).strict()
  },
  'GET /approved-for-date': {
    query: z.object({
      classId: f.ref,
      date: f.dateYmd,
      _t: optCacheBuster
    }).strict()
  },
  'GET /substitutes/available': {
    query: z.object({
      date: f.dateYmd,
      periodNumber: f.period.optional(),
      period: f.period.optional(),
      periods: z.string().trim().max(64).regex(/^[0-9,\s]*$/).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /affected-slots': {
    query: z.object({
      fromDate: f.dateYmd,
      toDate: f.dateYmd,
      slot: optText(32, 'slot').optional(),
      periods: z.string().trim().max(64).regex(/^[0-9,\s]*$/).optional(),
      teacherTrackId: f.ref.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /teacher/apply': {
    body: z.object({
      category: optText(64, 'category').optional(),
      leaveType: optText(64, 'leaveType'),
      slot: optText(32, 'slot').optional(),
      coverage: optText(32, 'coverage').optional(),
      periods: z.array(f.period).max(12).optional(),
      fromDate: f.dateYmd,
      toDate: f.dateYmd,
      reason: f.reason,
      isEmergency: z.boolean().optional(),
      substitutions: z.array(substitutionSlotSchema).max(100).optional(),
      isDraft: z.boolean().optional(),
      draftId: f.ref.nullable().optional()
    }).strict()
  },
  'GET /teacher/my-requests': { query: z.object({ _t: optCacheBuster }).strict() },
  'PUT /teacher/cancel/:id': { params: z.object({ id: f.ref }).strict() },
  'GET /policy': {
    query: z.object({
      deptCode: z.union([f.deptCode, z.literal('all')]).optional(),
      dept: optText(100, 'dept').optional(),
      _t: optCacheBuster
    }).strict()
  },
  'PUT /policy': {
    body: z.object({
      deptCode: z.union([f.deptCode, z.literal('ALL'), z.literal('default')]).optional(),
      allowances: z.object({
        casualLeave: z.coerce.number().int().min(0).max(100).optional(),
        medicalLeave: z.coerce.number().int().min(0).max(100).optional(),
        earnedLeave: z.coerce.number().int().min(0).max(100).optional()
      }).strict().optional(),
      clQuota: z.coerce.number().int().min(0).max(100).optional(),
      mlQuota: z.coerce.number().int().min(0).max(100).optional(),
      elQuota: z.coerce.number().int().min(0).max(100).optional(),
      annualLeaveQuota: z.coerce.number().int().min(0).max(365).optional(),
      carryForwardEarned: z.boolean().optional(),
      carryForward: z.boolean().optional(),
      allowCarryForward: z.boolean().optional(),
      medicalDocThresholdDays: z.coerce.number().int().min(0).max(60).optional(),
      maxConsecutiveLeaveDays: z.coerce.number().int().min(1).max(365).optional(),
      requireSubstitution: z.boolean().optional(),
      allowPeriodLeave: z.boolean().optional(),
      autoEscalatePrincipal: z.boolean().optional(),
      reason: f.reason.optional()
    }).strict()
  },
  'GET /balance': {
    query: z.object({
      teacherTrackId: f.ref.optional(),
      deptCode: f.deptCode.optional(),
      year: z.coerce.number().int().min(2000).max(2100).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /faculty': { body: z.object({}).passthrough() },
  'GET /faculty/pending': {
    query: z.object({
      deptCode: z.union([z.literal('all'), f.deptCode]).optional(),
      deptId: z.union([z.literal('all'), f.ref]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /faculty/:id': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'PUT /faculty/:id': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      leaveType: optText(64, 'leaveType').optional(),
      coverage: optText(32, 'coverage').optional(),
      periods: z.array(f.period).max(12).optional(),
      fromDate: f.dateYmd.optional(),
      toDate: f.dateYmd.optional(),
      reason: f.reason.optional(),
      isEmergency: z.boolean().optional(),
      actingAdvisor: f.ref.nullable().optional(),
      actingHod: f.ref.nullable().optional(),
      document: noControl(512, 'document').nullable().optional(),
      substitutions: z.array(substitutionSlotSchema).max(100).optional()
    }).strict()
  },
  'POST /faculty/:id/submit': { params: z.object({ id: f.ref }).strict() },
  'POST /faculty/:id/withdraw': { params: z.object({ id: f.ref }).strict() },
  'POST /faculty/:id/hod-permit': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ comment: f.note.optional(), remarks: f.note.optional() }).strict()
  },
  'POST /faculty/:id/hod-reject': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ reason: f.reason.optional(), remarks: f.note.optional() }).strict()
  },
  'POST /faculty/:id/hod-return': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ note: f.note.optional(), remarks: f.note.optional() }).strict()
  },
  'POST /faculty/:id/principal-approve': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ remarks: f.note.optional() }).strict()
  },
  'POST /faculty/:id/principal-reject': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ reason: f.reason.optional(), remarks: f.note.optional() }).strict()
  },
  'POST /faculty/emergency': {
    body: z.object({ isEmergency: z.boolean().optional() }).passthrough()
  },
  'GET /teacher/pending-hod': { query: z.object({ _t: optCacheBuster }).strict() },
  'PUT /teacher/:id/hod-approve': { params: z.object({ id: f.ref }).strict() },
  'PUT /teacher/:id/hod-reject': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ remarks: f.note.optional() }).strict()
  },
  'DELETE /teacher/draft/:id': { params: z.object({ id: f.ref }).strict() }
};
