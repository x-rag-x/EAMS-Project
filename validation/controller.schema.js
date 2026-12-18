'use strict';

const { z } = require('zod');
const f = require('./fields');
const M = require('../models');
const { noControl, optText, optCacheBuster } = require('./attendance.common');

const scopeQuery = z.object({
  deptId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
  dept: optText(64, 'dept').optional(),
  _t: optCacheBuster
}).strict();

const scopeDateQuery = z.object({
  date: f.dateYmd.optional(),
  deptId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
  dept: optText(64, 'dept').optional(),
  _t: optCacheBuster
}).strict();

const deptCodeQuery = z.object({
  deptCode: z.union([f.deptCode, z.literal('ALL'), z.literal('')]).optional(),
  deptId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
  _t: optCacheBuster
}).strict();

const monthYm = z.string().trim().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Invalid YYYY-MM month');

module.exports = {
  'GET /stream': {
    query: z.object({ ticket: noControl(256, 'ticket') }).strict()
  },
  'POST /stream-ticket': {},
  'GET /board': {
    query: z.object({
      date: f.dateYmd.optional(),
      at: f.timeHm.optional(),
      deptId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /day-matrix': { query: scopeDateQuery },
  'POST /sessions/generate': {
    body: z.object({ date: f.dateYmd.optional() }).strict().optional()
  },
  'GET /alerts': {
    query: z.object({
      status: z.enum(['active', 'acknowledged', 'snoozed', 'resolved', 'all']).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /alerts/:id/ack': { params: z.object({ id: f.ref }).strict() },
  'POST /alerts/:id/snooze': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ minutes: z.coerce.number().int().min(1).max(1440).optional() }).strict().optional()
  },
  'POST /alerts/:id/resolve': { params: z.object({ id: f.ref }).strict() },
  'GET /class/:classId/live': {
    params: z.object({ classId: f.ref }).strict(),
    query: z.object({ date: f.dateYmd.optional(), _t: optCacheBuster }).strict()
  },
  'POST /sessions/:id/nudge': { params: z.object({ id: f.ref }).strict() },
  'POST /sessions/:id/substitute': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      substituteTeacherTrackId: f.ref.optional(),
      substituteTrackId: f.ref.optional(),
      reason: f.reason.optional()
    }).strict().refine(b => Boolean(b.substituteTeacherTrackId || b.substituteTrackId), {
      message: 'substituteTrackId is required'
    })
  },
  'POST /sessions/:id/cancel': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ reason: f.reason.optional() }).strict().optional()
  },
  'POST /sessions/:id/room': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      room: noControl(64, 'room'),
      reason: f.reason.optional()
    }).strict()
  },
  'POST /sessions/:id/note': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      text: f.note.optional(),
      note: f.note.optional()
    }).strict().refine(b => Boolean((b.text && b.text.trim()) || (b.note && b.note.trim())), {
      message: 'Note text is required'
    })
  },
  'POST /unlock-requests/:id/approve': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      note: f.note.optional(),
      reason: f.reason.optional()
    }).strict().optional()
  },
  'POST /unlock-requests/:id/reject': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      reason: f.reason.optional(),
      note: f.note.optional()
    }).strict().optional()
  },
  'GET /free-teachers': {
    query: z.object({
      date: f.dateYmd.optional(),
      period: f.period.optional(),
      deptCode: z.union([f.deptCode, z.literal('')]).optional(),
      subjectId: f.ref.optional(),
      subjectCode: z.union([f.code(32), z.literal('')]).optional(),
      classId: f.ref.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /alerts/digest': { query: scopeQuery },
  'GET /me': {
    query: z.object({
      as: optText(32, 'as').optional(),
      dept: optText(64, 'dept').optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /init': { query: scopeQuery },
  'GET /dashboard': { query: scopeQuery },
  'GET /attendance/daily': {
    query: z.object({
      date: f.dateYmd.optional(),
      deptId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      classId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /leaves/student': {
    query: z.object({
      status: z.enum(['Pending', 'Permitted', 'Approved', 'Rejected', 'Returned', 'Cancelled', 'all', '']).optional(),
      deptId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /leaves/teacher': {
    query: z.object({
      status: z.enum(['Draft', 'Pending', 'Permitted', 'Approved', 'Rejected', 'Returned', 'Withdrawn', 'all', '']).optional(),
      deptId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /leaves/approve': {
    body: z.object({
      ids: z.array(f.ref).min(1).max(200),
      type: z.enum(['student', 'teacher']).optional(),
      remarks: f.note.optional()
    }).strict()
  },
  'POST /leaves/reject': {
    body: z.object({
      ids: z.array(f.ref).min(1).max(200),
      type: z.enum(['student', 'teacher']).optional(),
      remarks: f.note.optional(),
      reason: f.reason.optional()
    }).strict()
  },
  'GET /faculty': {
    query: z.object({
      deptId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      search: f.search.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /students': {
    query: z.object({
      deptId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      classId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      search: f.search.optional(),
      gender: z.enum(['Male', 'Female', 'Other', 'all', '']).optional(),
      residency: z.enum(['hostel', 'dayscholar', 'Hosteller', 'Day Scholar', 'all', '']).optional(),
      entryType: optText(32, 'entryType').optional(),
      admissionType: optText(32, 'admissionType').optional(),
      page: f.page.optional(),
      limit: z.coerce.number().int().min(1).max(200).optional(),
      sortBy: z.enum(['registerNo', 'fullName', 'name', 'class', 'attendancePct', 'attendancePercentage', 'department']).optional(),
      sortOrder: z.enum(['asc', 'desc']).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /students/:trackId/record': {
    params: z.object({ trackId: f.ref }).strict(),
    query: z.object({
      month: monthYm.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /students/warning-letter': {
    body: z.object({
      studentTrackId: f.ref,
      customNote: f.note.optional(),
      date: f.dateYmd.optional()
    }).strict()
  },
  'GET /export/defaulters.csv': {
    query: z.object({
      deptId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /records': {
    query: z.object({
      date: f.dateYmd.optional(),
      deptId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      classId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /defaulters': {
    query: z.object({
      classId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      deptId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      band: z.enum(['all', 'condonation', 'critical', 'safe', '']).optional(),
      threshold: z.coerce.number().min(0).max(100).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /defaulters/meet': {
    body: z.object({
      studentTrackIds: z.array(f.ref).min(1).max(500),
      message: f.note.optional(),
      customNote: f.note.optional()
    }).strict()
  },
  'GET /reports/monthly': {
    query: z.object({
      month: monthYm.optional(),
      deptId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /reports/semester': {
    query: z.object({
      deptId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      sem: z.union([f.semester, z.literal('all'), z.literal('')]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /reports/weekly': {
    query: z.object({
      date: f.dateYmd.optional(),
      deptCode: z.union([f.deptCode, z.literal('ALL'), z.literal('')]).optional(),
      deptId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /attendance/overview': {
    query: z.object({
      range: z.enum(['daily', 'weekly', 'monthly', 'semester', '']).optional(),
      date: f.dateYmd.optional(),
      deptCode: z.union([f.deptCode, z.literal('ALL'), z.literal('')]).optional(),
      deptId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /staff/compliance': { query: deptCodeQuery },
  'GET /search': {
    query: z.object({
      q: f.search.optional(),
      query: f.search.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /broadcast': {
    body: z.object({
      targetDeptId: f.ref.nullable().optional(),
      targetDeptCode: z.union([f.deptCode, z.literal('')]).optional(),
      message: noControl(2000, 'message', { allowNewlines: true }),
      category: f.enumOf(M.BroadcastHistory, 'category').optional(),
      level: f.enumOf(M.BroadcastHistory, 'level').optional(),
      emergency: z.boolean().optional(),
      statusTier: f.enumOf(M.BroadcastHistory, 'statusTier').optional(),
      endsAt: z.union([z.string().trim().max(64), z.null()]).optional(),
      targetRoles: z.array(z.enum(['all', 'student', 'teacher', 'admin', 'hod', 'principal'])).min(1).max(10).optional(),
      popupDurationSec: z.coerce.number().int().min(3).max(120).optional()
    }).strict()
  },
  'GET /broadcast/history': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /calendar': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /timetable': {
    query: z.object({
      deptId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      classId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /workload': { query: scopeQuery },
  'GET /inbox': {
    query: z.object({
      sort: z.enum(['priority', 'newest', 'oldest', '']).optional(),
      dept: optText(64, 'dept').optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /inbox/history': {
    query: z.object({
      type: z.enum(['all', 'faculty_leave', 'student_leave', 'student_od', 'attendance_unlock', 'role_access', 'timetable_verification', '']).optional(),
      decision: z.enum(['all', 'approved', 'rejected', 'returned', '']).optional(),
      limit: z.coerce.number().int().min(1).max(300).optional(),
      dept: optText(64, 'dept').optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /reports/daily': {
    query: z.object({
      date: f.dateYmd.optional(),
      deptCode: z.union([f.deptCode, z.literal('ALL'), z.literal('')]).optional(),
      deptId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /reports/punctuality': {
    query: z.object({
      deptCode: z.union([f.deptCode, z.literal('ALL'), z.literal('')]).optional(),
      deptId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      startDate: f.dateYmd.optional(),
      endDate: f.dateYmd.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /reports/heatmap': { query: deptCodeQuery },
  'GET /reports/subjects': { query: deptCodeQuery },
  'GET /reports/export/:kind': {
    params: z.object({
      kind: z.enum(['daily', 'punctuality', 'subjects', 'heatmap', 'monthly', 'semester'])
    }).strict(),
    query: z.object({
      deptId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(),
      date: f.dateYmd.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /calendar/holiday': {
    body: z.object({
      date: f.dateYmd,
      type: z.enum(['holiday', 'half-day', 'leave']).optional(),
      comments: f.note.optional(),
      scope: z.enum(['institution', 'department', 'all', '']).optional(),
      deptCode: z.union([f.deptCode, z.literal('')]).optional()
    }).strict()
  },
  'POST /attendance/extend-lock': {
    body: z.object({
      date: f.dateYmd.optional(),
      minutes: z.coerce.number().int().min(1).max(1440).optional(),
      reason: f.reason.optional()
    }).strict().optional()
  },
  'GET /audit': {
    query: z.object({
      page: f.page.optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
      severity: z.enum(['info', 'warning', 'error', 'critical', 'all', '']).optional(),
      module: optText(64, 'module').optional(),
      search: f.search.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /campus-pulse': {
    query: z.object({
      deptId: f.ref.optional(),
      period: f.period.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /defaulters/warn-batch': {
    body: z.object({
      studentTrackIds: z.array(f.ref).min(1).max(300),
      threshold: z.coerce.number().min(1).max(100).optional(),
      customNote: z.string().trim().max(500).optional(),
      sendEmail: z.boolean().optional()
    }).strict()
  }
};