'use strict';

const { z } = require('zod');
const f = require('./fields');
const { optCacheBuster } = require('./attendance.common');

const text = max => z.string().trim().max(max).refine(v => !/[\u0000-\u001F\u007F]/.test(v), 'Remove line breaks and control characters');
const who = z.object({ kind: z.enum(['teacher', 'student']), id: f.objectId }).strict();
const reason = z.object({ reason: text(300).optional() }).strict();

module.exports = {
  'GET /': {
    query: z.object({
      group: z.enum(['admins', 'granted', 'roles', 'teachers', 'students']).optional(),
      q: z.string().trim().min(2).max(80).optional(),
      status: z.enum(['active', 'paused', 'locked', 'closed']).optional(),
      page: z.coerce.number().int().min(1).max(1000).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /classes': { query: z.object({ deptId: f.objectId }).strict() },
  'GET /:kind/:id': { params: who, query: z.object({ _t: optCacheBuster }).strict() },
  'GET /:kind/:id/logs': { params: who, query: z.object({ _t: optCacheBuster }).strict() },
  'PUT /:kind/:id': {
    params: who,
    body: z.object({
      fullName: f.name.optional(),
      displayName: text(160).optional(),
      username: z.string().trim().min(2).max(64).regex(/^[A-Za-z0-9._@-]+$/).optional(),
      email: z.union([f.email, z.literal('')]).optional(),
      employeeNo: z.union([z.string().trim().regex(/^[A-Za-z0-9_.-]{1,32}$/), z.literal('')]).optional(),
      designation: text(64).optional(),
      gender: z.enum(['male', 'female', 'other', 'unspecified', 'Male', 'Female', 'Other']).optional(),
      deptId: f.objectId.optional(),
      registerNo: z.string().trim().regex(/^[A-Za-z0-9_-]{2,32}$/).optional(),
      rollNo: z.union([z.string().trim().regex(/^[A-Za-z0-9_/-]{1,32}$/), z.literal('')]).optional(),
      classId: f.objectId.optional(),
      residency: z.enum(['hostel', 'dayscholar']).optional(),
      admissionType: z.enum(['Regular', 'Lateral Entry']).optional(),
      isRep: z.boolean().optional()
    }).strict().refine(b => Object.keys(b).length > 0, 'Nothing to change')
  },
  'POST /:kind/:id/access': {
    params: who,
    body: z.object({ op: z.enum(['pause', 'resume', 'close', 'reopen']), reason: text(300).optional() }).strict()
  },
  'POST /:kind/:id/remove-pages': { params: who, body: reason },
  'POST /:kind/:id/password': { params: who, body: z.object({}).strict() },
  'POST /:kind/:id/end-sessions': { params: who, body: z.object({}).strict() }
};
