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
  }
};
