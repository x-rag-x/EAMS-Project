'use strict';

const { z } = require('zod');
const f = require('./fields');
const { optText } = require('./attendance.common');

module.exports = {
  'POST /department': {
    body: z.object({
      name: f.name,
      code: f.deptCode,
      number: optText(32, 'number').optional(),
      courseType: z.enum(['UG', 'PG', '']).optional(),
      branch: z.enum(['M.E', 'M.TECH', 'B.E', 'B.TECH', '']).optional(),
      icon: z.string().trim().regex(/^[A-Za-z0-9_-]{1,32}$/).optional()
    }).strict()
  },
  'POST /profile': {
    body: z.object({
      fullName: f.name,
      firstName: optText(60, 'firstName').optional(),
      lastName: optText(60, 'lastName').nullable().optional(),
      employeeNo: optText(32, 'employeeNo').optional(),
      designation: optText(64, 'designation').optional(),
      email: z.union([f.email, z.literal('')]).optional()
    }).strict()
  }
};
