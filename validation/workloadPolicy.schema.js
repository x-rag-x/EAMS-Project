'use strict';

const { z } = require('zod');
const f = require('./fields');
const { noControl, optCacheBuster } = require('./attendance.common');

const ruleSchema = z.object({
  designation: noControl(64, 'designation'),
  minPerWeek: z.coerce.number().int().min(0).max(60).optional(),
  maxPerWeek: z.coerce.number().int().min(0).max(60),
  maxPerDay: z.coerce.number().int().min(0).max(12).optional(),
  maxInRow: z.coerce.number().int().min(0).max(12).optional(),
  floorLoad: z.coerce.number().int().min(0).max(60).optional(),
  rank: z.coerce.number().int().min(0).max(999).nullable().optional()
}).strict();

const staffWorkloadSchema = z.object({
  teacherId: f.objectId,
  minPerWeek: z.coerce.number().int().min(0).max(60).nullable().optional(),
  maxPerWeek: z.coerce.number().int().min(1).max(60).nullable().optional(),
  maxPerDay: z.coerce.number().int().min(1).max(12).nullable().optional(),
  maxInRow: z.coerce.number().int().min(1).max(12).nullable().optional(),
  floorLoad: z.coerce.number().int().min(0).max(60).nullable().optional()
}).strict();

module.exports = {
  'GET /': {
    query: z.object({
      deptId: f.objectId.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /:deptId': {
    params: z.object({ deptId: f.objectId }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'PUT /:deptId': {
    params: z.object({ deptId: f.objectId }).strict(),
    body: z.object({
      designationRules: z.array(ruleSchema).min(1).max(30)
    }).strict()
  },
  'GET /:deptId/staff': {
    params: z.object({ deptId: f.objectId }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'PUT /:deptId/staff': {
    params: z.object({ deptId: f.objectId }).strict(),
    body: z.object({
      staffWorkloads: z.array(staffWorkloadSchema).min(1).max(500)
    }).strict()
  }
};
