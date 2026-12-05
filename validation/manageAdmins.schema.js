'use strict';

const { z } = require('zod');
const f = require('./fields');
const { optCacheBuster } = require('./attendance.common');

const manageTab = z.enum(['calendar', 'exam', 'attendance', 'subjects', 'years', 'settings', 'students', 'staff', 'timetable', '*']);

module.exports = {
  'GET /': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /': {
    body: z.object({
      teacherId: f.objectId,
      permissions: z.array(manageTab).min(1).max(20).optional()
    }).strict()
  },
  'DELETE /:id': {
    params: z.object({ id: f.ref }).strict()
  }
};
