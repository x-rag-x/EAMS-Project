'use strict';

const { z } = require('zod');
const f = require('./fields');
const { noControl, optText, optCacheBuster } = require('./attendance.common');
const { pageGrantSchema } = require('./roles.schema');

const specialSchema = z.object({
  option: noControl(64, 'special.option'),
  key: optText(64, 'special.key').nullable().optional(),
  value: z.union([z.boolean(), optText(120, 'special.value')]).nullable().optional()
}).passthrough();

const pageRightsObjectSchema = z.union([
  z.array(pageGrantSchema).max(50),
  z.object({
    accessRole: optText(32, 'accessRole').optional(),
    version: z.coerce.number().int().min(0).max(1000000).optional(),
    grants: z.array(pageGrantSchema).max(50).optional()
  }).passthrough()
]);

module.exports = {
  'GET /next-emp-id': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /trackid/:trackId': {
    params: z.object({ trackId: f.trackId }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /me/roster': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /:id': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /': {
    query: z.object({
      deptId: z.union([z.literal('all'), f.ref]).optional(),
      dept: optText(100, 'dept').optional(),
      q: f.search.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /': {
    body: z.object({
      deptId: f.ref,
      department: optText(100, 'department').optional(),
      fullName: f.name,
      firstName: optText(60, 'firstName').optional(),
      lastName: optText(60, 'lastName').nullable().optional(),
      employeeNo: optText(32, 'employeeNo').optional(),
      deptCode: z.union([f.deptCode, z.literal('')]).optional(),
      designation: optText(64, 'designation').optional(),
      displayName: optText(160, 'displayName').optional(),
      username: z.string().trim().min(2).max(64).regex(/^[A-Za-z0-9._@-]+$/),
      password: f.password,
      email: f.email,
      gender: z.enum(['Male', 'Female', 'Other', '']).optional(),
      specials: z.array(specialSchema).max(30).optional(),
      trackId: z.union([f.trackId, z.literal('')]).optional(),
      pageRights: pageRightsObjectSchema.optional(),
      firstLogin: z.boolean().nullable().optional(),
      mustChangePassword: z.boolean().optional()
    }).strict()
  },
  'PUT /:id': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({
      password: z.union([f.password, z.literal('')]).optional(),
      name: f.name.optional(),
      fullName: f.name.optional(),
      empId: z.union([z.string().trim().regex(/^[A-Za-z0-9_.-]{1,32}$/), z.literal('')]).optional(),
      dept: optText(100, 'dept').optional(),
      deptId: f.ref.nullable().optional(),
      deptCode: z.union([f.deptCode, z.literal('')]).optional(),
      desig: optText(64, 'desig').optional(),
      displayName: optText(160, 'displayName').optional(),
      email: z.union([f.email, z.literal('')]).optional(),
      username: z.string().trim().min(2).max(64).regex(/^[A-Za-z0-9._@-]+$/).optional(),
      specials: z.array(specialSchema).max(30).optional(),
      active: z.boolean().optional(),
      status: z.enum(['active', 'inactive', 'locked', 'restricted', 'suspended']).optional(),
      reason: optText(300, 'reason').optional(),
      firstName: optText(60, 'firstName').optional(),
      lastName: optText(60, 'lastName').nullable().optional(),
      pageRights: pageRightsObjectSchema.optional()
    }).strict()
  },
  'DELETE /:id': {
    params: z.object({ id: f.objectId }).strict()
  }
};
