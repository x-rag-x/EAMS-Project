'use strict';

const { z } = require('zod');
const f = require('./fields');
const { noControl, optText, optCacheBuster } = require('./attendance.common');

const fixedActivitySchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{1,12}$/, 'Invalid activity code'),
  name: noControl(80, 'name'),
  defaultTeacherId: f.objectId.nullable().optional(),
  defaultRoomId: f.objectId.nullable().optional()
}).strict();

const safeName = (max, label) => noControl(max, label).refine(
  v => !/[<>]/.test(v),
  { message: `${label} cannot contain < or > characters` }
);

const deptBody = {
  name: safeName(120, 'Department name'),
  code: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, '3-letter code must be exactly 3 letters (e.g. CSE)').optional(),
  number: z.coerce.number().int().min(1, 'Department number must be 1 to 999').max(999, 'Department number must be 1 to 999').optional(),
  twoLetterCode: z.string().trim().toLowerCase().regex(/^[a-z]{2}$/, '2-letter code must be exactly 2 letters (e.g. cs)').optional(),
  threeLetterCode: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, '3-letter code must be exactly 3 letters (e.g. CSE)').optional(),
  hodId: f.ref.nullable().optional(),
  hodName: optText(100, 'hodName').optional(),
  secondaryHodId: f.ref.nullable().optional(),
  secondaryHodName: optText(100, 'secondaryHodName').optional(),
  category: optText(64, 'category').optional(),
  courseType: optText(64, 'courseType').optional(),
  branch: optText(64, 'branch').optional(),
  icon: optText(64, 'icon').optional(),
  fixedActivities: z.array(fixedActivitySchema).max(30).optional()
};

module.exports = {
  'GET /': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /': {
    body: z.object(deptBody).strict()
  },
  'PUT /:id': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({
      ...deptBody,
      name: safeName(120, 'Department name').optional()
    }).strict()
  },
  'DELETE /:id': {
    params: z.object({ id: f.objectId }).strict()
  }
};
