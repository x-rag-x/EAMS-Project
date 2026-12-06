'use strict';

const { z } = require('zod');
const f = require('./fields');
const { optText, optCacheBuster } = require('./attendance.common');

const slotSchema = z.object({
  day: f.weekday('short'),
  period: f.period,
  reason: optText(200, 'reason').optional(),
  hodApproved: z.boolean().optional()
}).passthrough();

module.exports = {
  'GET /me': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'PUT /me': {
    body: z.object({
      name: f.name.optional(),
      fullName: f.name.optional(),
      firstName: optText(60, 'firstName').optional(),
      lastName: optText(60, 'lastName').nullable().optional(),
      email: z.union([f.email, z.literal('')]).optional(),
      employeeNo: optText(32, 'employeeNo').optional(),
      empId: z.union([z.string().trim().regex(/^[A-Za-z0-9_.-]{1,32}$/), z.literal('')]).optional(),
      department: optText(100, 'department').optional(),
      dept: optText(100, 'dept').optional(),
      designation: optText(64, 'designation').optional(),
      desig: optText(64, 'desig').optional(),
      defaultAttendanceStatus: z.enum(['Present', 'Absent']).optional(),
      autoAttendancePrompt: z.boolean().optional(),
      promptLeadMinutes: z.coerce.number().int().refine(v => [0, 5, 10].includes(v), {
        message: 'promptLeadMinutes must be 0, 5, or 10'
      }).optional(),
      preferences: z.object({
        defaultAttendanceStatus: z.enum(['Present', 'Absent']).optional(),
        autoAttendancePrompt: z.boolean().optional(),
        promptLeadMinutes: z.coerce.number().int().refine(v => [0, 5, 10].includes(v)).optional()
      }).strict().optional()
    }).strict()
  },
  'GET /users': {
    query: z.object({
      role: z.enum(['student', 'teacher', 'admin', 'sudo', 'all']).optional(),
      search: f.search.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'PUT /users/:id': {
    params: z.object({ id: f.ref }).strict()
  },
  'PUT /strong-subjects': {
    body: z.object({
      subjectIds: z.array(f.objectId).max(100)
    }).strict()
  },
  'PUT /unavailable-slots': {
    body: z.object({
      slots: z.array(slotSchema).max(60)
    }).strict()
  }
};
