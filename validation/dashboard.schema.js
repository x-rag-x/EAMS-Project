'use strict';

const { z } = require('zod');
const f = require('./fields');
const { classOrNameRef, optCacheBuster } = require('./attendance.common');

module.exports = {
  'GET /summary': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /muster': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /counts': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /attendance-overview': {
    query: z.object({
      deptId: z.union([z.literal('all'), f.ref]).optional(),
      classId: z.union([z.literal('all'), classOrNameRef]).optional(),
      subjectId: z.union([z.literal('all'), f.ref]).optional(),
      batch: z.union([z.literal('all'), f.batch]).optional(),
      academicYear: z.union([z.literal('all'), f.academicYear]).optional(),
      from: f.dateYmd.optional(),
      to: f.dateYmd.optional(),
      date: f.dateYmd.optional(),
      reportType: z.enum(['overall', 'specific']).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /defaulters': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /notify-teachers': {
    body: z.object({
      recipients: z.array(z.object({
        teacherId: f.ref.optional(),
        teacherTrackId: z.string().trim().max(64).optional(),
        teacherName: z.string().trim().min(1).max(120),
        subjectName: z.string().trim().max(120).optional(),
        className: z.string().trim().max(120).optional()
      })).min(1).max(100),
      priority: z.enum(['Normal', 'High', 'Urgent']).optional(),
      message: z.string().trim().max(2000).optional()
    }).strict()
  }
};
