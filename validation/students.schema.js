'use strict';

const { z } = require('zod');
const f = require('./fields');
const M = require('../models');
const { noControl, optText, optCacheBuster } = require('./attendance.common');

const studentFields = {
  deptId: f.ref.nullable().optional(),
  deptName: optText(100, 'deptName').optional(),
  classId: f.ref.nullable().optional(),
  className: optText(80, 'className').optional(),
  name: f.name,
  firstName: optText(60, 'firstName').optional(),
  lastName: optText(60, 'lastName').nullable().optional(),
  regNo: z.union([f.regNo, z.literal('')]).optional(),
  rollNo: optText(32, 'rollNo').optional(),
  trackId: z.union([f.trackId, z.literal('')]).optional(),
  academicYear: z.union([f.academicYear, z.literal('')]).optional(),
  batch: z.union([f.batch, z.literal('')]).optional(),
  batchTrackId: z.union([f.trackId, z.literal('')]).optional(),
  course: optText(64, 'course').optional(),
  courseType: optText(64, 'courseType').optional(),
  branch: optText(64, 'branch').optional(),
  year: z.union([z.coerce.number().int().min(1).max(6), optText(8, 'year')]).optional(),
  email: z.union([f.email, z.literal('')]).optional(),
  username: z.string().trim().min(2).max(64).regex(/^[A-Za-z0-9._@-]+$/).optional(),
  password: f.password.optional(),
  isRep: z.boolean().optional(),
  residency: z.enum(['dayscholar', 'hostel', 'Day Scholar', 'Hosteller', '']).optional(),
  gender: f.enumOf(M.Student, 'gender').optional(),
  admissionType: z.enum(['Regular', 'Lateral', 'Lateral Entry', 'Transfer', 'Management', '']).optional(),
  active: z.boolean().optional(),
  status: z.enum(['active', 'inactive', 'locked']).optional()
};

module.exports = {
  'GET /': {
    query: z.object({
      deptId: z.union([z.literal('all'), f.ref]).optional(),
      classId: z.union([z.literal('all'), f.ref]).optional(),
      roster: z.union([f.boolFromQuery, z.literal('1')]).optional(),
      academicYear: f.academicYear.optional(),
      batch: f.batch.optional(),
      courseType: optText(64, 'courseType').optional(),
      admissionType: optText(32, 'admissionType').optional(),
      residency: z.enum(['dayscholar', 'hostel', 'all']).optional(),
      gender: z.enum(['Male', 'Female', 'Other', 'all']).optional(),
      q: f.search.optional(),
      search: f.search.optional(),
      status: z.enum(['active', 'restricted', 'all']).optional(),
      att: z.enum(['lt75', '75to84', 'gte85', 'all']).optional(),
      page: f.page.optional(),
      limit: z.coerce.number().int().min(1).max(500).optional(),
      sortBy: z.enum(['name', 'fullName', 'regNo', 'registerNo', 'rollNo', 'department', 'class', 'batch', 'attendancePercentage']).optional(),
      sortDir: z.enum(['asc', 'desc']).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /summary': {
    query: z.object({
      deptId: z.union([z.literal('all'), f.ref]).optional(),
      classId: z.union([z.literal('all'), f.ref]).optional(),
      batch: f.batch.optional(),
      courseType: optText(64, 'courseType').optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /:id/overview': {
    params: z.object({ id: f.objectId }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /:id/reset-password': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({ email: z.boolean().optional() }).strict()
  },
  'POST /:id/email-password': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({ password: z.string().min(8).max(64).refine(v => !/[\x00-\x1F\x7F]/.test(v), 'password contains control characters') }).strict()
  },
  'POST /bulk': {
    body: z.object({
      ids: z.array(f.objectId).min(1).max(100),
      op: z.enum(['restrict', 'allow', 'delete']),
      confirm: optText(8, 'confirm').optional(),
      reason: optText(200, 'reason').optional()
    }).strict()
  },
  'GET /count': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /exam-search': {
    query: z.object({
      q: z.string().trim().min(1).max(64).refine(v => !/[\u0000-\u001F\u007F]/.test(v)),
      depts: noControl(200, 'depts').optional(),
      year: noControl(16, 'year').optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /:id/terms': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /:id': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /': {
    body: z.object(studentFields).strict()
  },
  'PUT /:id': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({
      ...studentFields,
      name: f.name.optional(),
      password: z.union([f.password, z.literal('')]).optional()
    }).strict()
  },
  'POST /:id/restrict': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({ reason: optText(200, 'reason').optional() }).strict()
  },
  'POST /:id/allow': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({}).strict()
  },
  'DELETE /:id': {
    params: z.object({ id: f.objectId }).strict()
  }
};
