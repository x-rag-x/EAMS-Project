'use strict';

const { z } = require('zod');
const f = require('./fields');
const M = require('../models');
const { optText, optCacheBuster } = require('./attendance.common');

module.exports = {
  'GET /': {
    query: z.object({
      scope: z.enum(['institute', 'department', 'all']).optional(),
      deptId: f.objectId.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /:id': {
    params: z.object({ id: f.objectId }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /': {
    body: z.object({
      name: f.name,
      scope: f.enumOf(M.Responsibility, 'scope').optional(),
      workloadPeriodsPerWeek: z.coerce.number().int().min(0).max(40),
      deptId: f.objectId.nullable().optional(),
      deptName: optText(100, 'deptName').optional()
    }).strict()
  },
  'PUT /:id': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({
      name: f.name.optional(),
      scope: f.enumOf(M.Responsibility, 'scope').optional(),
      workloadPeriodsPerWeek: z.coerce.number().int().min(0).max(40).optional(),
      deptId: f.objectId.nullable().optional(),
      deptName: optText(100, 'deptName').optional()
    }).strict()
  },
  'DELETE /:id': {
    params: z.object({ id: f.objectId }).strict()
  },
  'POST /:id/assign': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({
      teacherIds: z.array(f.ref).max(200)
    }).strict()
  },
  'POST /:id/unassign': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({
      teacherId: f.ref
    }).strict()
  }
};
