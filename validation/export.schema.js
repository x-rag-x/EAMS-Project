'use strict';

const { z } = require('zod');
const f = require('./fields');
const { noControl, optText, optCacheBuster } = require('./attendance.common');

const isoOrYmd = z.union([
  z.string().trim().min(7).max(64).refine(v => !/[\u0000-\u001F\u007F]/.test(v) && !Number.isNaN(Date.parse(v)), {
    message: 'Invalid date'
  }),
  z.literal('')
]);

const dateRangeSchema = z.object({
  start: isoOrYmd.optional(),
  end: isoOrYmd.optional(),
  from: isoOrYmd.optional(),
  to: isoOrYmd.optional(),
  preset: optText(32, 'preset').optional()
}).passthrough();

const filterSchema = z.object({
  departmentId: z.union([f.ref, optText(120, 'departmentId'), z.literal(''), z.literal('all'), z.literal('__all__')]).nullable().optional(),
  deptId: z.union([f.ref, optText(120, 'deptId'), z.literal(''), z.literal('all'), z.literal('__all__')]).nullable().optional(),
  classId: z.union([f.ref, optText(120, 'classId'), z.literal(''), z.literal('all')]).nullable().optional(),
  subjectId: z.union([f.ref, optText(120, 'subjectId'), z.literal(''), z.literal('all')]).nullable().optional(),
  studentId: z.union([f.ref, optText(120, 'studentId'), z.literal(''), z.literal('all')]).nullable().optional(),
  teacherId: z.union([f.ref, optText(120, 'teacherId'), z.literal(''), z.literal('all')]).nullable().optional(),
  year: z.union([z.coerce.number().int().min(1).max(6), z.literal(''), z.literal('all')]).optional(),
  section: optText(180, 'section').optional(),
  semester: z.union([f.semester, optText(32, 'semester'), z.literal(''), z.literal('all')]).optional(),
  batch: optText(120, 'batch').optional(),
  academicYear: optText(32, 'academicYear').optional(),
  date: optText(32, 'date').optional(),
  month: optText(16, 'month').optional()
}).passthrough();

const exportFormatEnum = z.enum(['pdf', 'excel', 'xlsx', 'zip', 'json']);

const configSchema = z.object({
  dateRange: dateRangeSchema.optional(),
  filters: filterSchema.optional(),
  columns: z.array(noControl(64, 'column')).max(50).optional(),
  includeCharts: z.boolean().optional(),
  includeSummary: z.boolean().optional(),
  format: exportFormatEnum.optional(),
  threshold: z.coerce.number().min(0).max(100).optional(),
  options: z.record(z.string(), z.any()).optional(),
  schedule: z.record(z.string(), z.any()).nullable().optional()
}).passthrough();

module.exports = {
  'GET /dashboard': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /templates': { query: z.object({ _t: optCacheBuster }).strict() },
  'POST /templates': {
    body: z.object({
      templateName: noControl(100, 'templateName'),
      reportType: noControl(64, 'reportType'),
      config: configSchema
    }).strict()
  },
  'DELETE /templates/:id': { params: z.object({ id: f.objectId }).strict() },
  'GET /history': {
    query: z.object({
      page: f.page.optional(),
      limit: z.coerce.number().int().min(1).max(50).optional(),
      reportType: optText(64, 'reportType').optional(),
      format: z.enum(['pdf', 'excel', 'xlsx', 'zip', 'json', 'all', '']).optional(),
      status: z.enum(['draft', 'pending', 'processing', 'completed', 'failed', 'denied', 'all', '']).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /preview': {
    body: z.object({
      reportType: noControl(64, 'reportType'),
      config: configSchema
    }).strict()
  },
  'POST /student/complete': {
    body: z.object({
      studentId: f.ref,
      dateRange: dateRangeSchema.optional(),
      format: z.enum(['pdf', 'excel', 'xlsx']).optional()
    }).strict()
  },
  'POST /class/defaulters': {
    body: z.object({
      threshold: z.coerce.number().min(0).max(100).optional(),
      filters: filterSchema.optional(),
      format: z.enum(['pdf', 'excel', 'xlsx']).optional()
    }).strict().optional()
  },
  'POST /request': {
    body: z.object({
      reportType: noControl(64, 'reportType'),
      format: exportFormatEnum.optional().default('xlsx'),
      sourcePortal: optText(64, 'sourcePortal').optional(),
      sourcePage: optText(120, 'sourcePage').optional(),
      dateRange: dateRangeSchema.optional(),
      filters: filterSchema.optional(),
      options: z.record(z.string(), z.any()).optional(),
      studentId: optText(64, 'studentId').optional(),
      teacherId: optText(64, 'teacherId').optional(),
      threshold: z.coerce.number().min(0).max(100).optional(),
      copy: optText(32, 'copy').optional(),
      env: optText(32, 'env').optional(),
      kind: optText(64, 'kind').optional(),
      title: optText(180, 'title').optional(),
      payloadSnapshot: z.any().optional()
    }).passthrough()
  },
  'POST /authorize-download': {
    body: z.object({
      trackId: noControl(64, 'trackId'),
      code: noControl(16, 'code')
    }).strict()
  },
  'POST /generate': {
    query: z.object({
      scope: z.enum(['timetable', 'all', 'department', 'class', 'own', '']).optional()
    }).strict(),
    body: z.object({
      reportType: noControl(64, 'reportType'),
      format: exportFormatEnum.optional(),
      dateRange: dateRangeSchema.optional(),
      filters: filterSchema.optional(),
      options: z.record(z.string(), z.any()).optional(),
      studentId: z.union([f.ref, z.literal('')]).nullable().optional(),
      teacherId: z.union([f.ref, z.literal('')]).nullable().optional(),
      threshold: z.coerce.number().min(0).max(100).optional(),
      scope: z.enum(['timetable', 'all', 'department', 'class', 'own', '']).optional()
    }).passthrough()
  },
  'POST /cache/:trackId': {
    params: z.object({ trackId: f.ref }).strict(),
    body: z.object({
      base64: z.string().min(1).max(16 * 1024 * 1024),
      fileName: optText(220, 'fileName').optional(),
      mimeType: optText(120, 'mimeType').optional(),
      recordCount: z.coerce.number().int().min(0).optional()
    }).strict()
  },
  'GET /all-faculty-matrix': {
    query: z.object({
      deptId: z.union([f.ref, optText(120, 'deptId'), z.literal(''), z.literal('all'), z.literal('__all__')]).optional(),
      env: z.enum(['production', 'development', '']).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /download/:trackId': {
    params: z.object({ trackId: f.ref }).strict()
  },
  'GET /filter-options': { query: z.object({ _t: optCacheBuster }).strict() }
};
