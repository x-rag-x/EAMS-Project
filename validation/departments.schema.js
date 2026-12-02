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

const deptBody = {
  name: noControl(120, 'name'),
  code: z.string().trim().toUpperCase().pipe(f.code(16)).optional(),
  number: z.coerce.number().int().min(1).max(999).optional(),
  twoLetterCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,4}$/).optional(),
  threeLetterCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,6}$/).optional(),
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
      name: noControl(120, 'name').optional()
    }).strict()
  },
  'DELETE /:id': {
    params: z.object({ id: f.objectId }).strict()
  }
};
