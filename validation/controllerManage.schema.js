'use strict';

const { z } = require('zod');
const f = require('./fields');
const { optText, optCacheBuster } = require('./attendance.common');
const { RIGHTS, ROLES } = require('../services/controllerRights');

const scope = { deptId: z.union([f.ref, z.literal('all'), z.literal('')]).optional(), _t: optCacheBuster };
const classParam = z.object({ classId: f.objectId }).strict();
const personParam = z.object({ kind: z.enum(['teacher', 'student']), id: f.objectId }).strict();
const reason = optText(300, 'reason');

module.exports = {
  'GET /management': { query: z.object(scope).strict() },
  'GET /management/tools': { query: z.object(scope).strict() },
  'GET /management/people': { query: z.object({ ...scope, q: z.string().trim().min(2, 'Type at least 2 letters').max(80) }).strict() },
  'GET /management/classes/:classId/choices': { params: classParam, query: z.object({ ...scope, role: z.enum(['advisor', 'second', 'reps']) }).strict() },
  'PUT /management/classes/:classId/advisor': {
    params: classParam,
    body: z.object({ which: z.enum(['advisor', 'second']), teacherId: f.objectId.nullable(), expectedId: f.objectId.nullable().optional(), reason: reason.optional() }).strict()
  },
  'PUT /management/classes/:classId/reps': { params: classParam, body: z.object({ studentIds: z.array(f.objectId).min(1, 'Choose at least one student').max(2, 'Choose at most two students') }).strict() },
  'POST /management/people/:kind/:id/password': { params: personParam, body: z.object({}).strict().optional() },
  'POST /management/people/:kind/:id/end-sessions': { params: personParam, body: z.object({}).strict().optional() },
  'POST /management/people/:kind/:id/access': {
    params: personParam,
    body: z.object({ op: z.enum(['pause', 'resume']), reason: reason.optional() }).strict().refine(b => b.op === 'resume' || (b.reason || '').trim().length >= 3, { message: 'Write a reason for the pause', path: ['reason'] })
  },
  'GET /rights': { query: z.object(scope).strict() },
  'PUT /rights': { body: z.object({ role: z.enum(ROLES.map(r => r.key)), key: z.enum(RIGHTS.map(r => r.key)), on: z.boolean() }).strict() }
};
