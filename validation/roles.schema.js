'use strict';

const { z } = require('zod');
const f = require('./fields');
const { noControl, optText, optCacheBuster } = require('./attendance.common');

const optTeacherRef = z.union([f.objectId, z.literal('')]).nullable().optional();

const assignRoleBody = z.object({
  teacherId: f.objectId,
  expectedCurrentTeacherId: optTeacherRef,
  reason: f.reason.optional()
}).strict();

const removeRoleBody = z.object({
  reason: f.reason.optional()
}).strict();

const pageGrantSchema = z.object({
  page: z.string().trim().regex(/^[A-Za-z0-9*_-]{1,32}$/),
  module: optText(256, 'module').optional(),
  accessRole: optText(32, 'accessRole').optional(),
  scope: z.enum(['institution', 'department', 'all']).optional(),
  deptId: f.objectId.nullable().optional(),
  actions: z.array(z.string().trim().regex(/^[A-Za-z0-9*_-]{1,24}$/)).max(20).optional(),
  enabled: z.boolean().optional()
}).passthrough();

const listQuery = z.object({
  role: z.enum(['student', 'teacher', 'admin', 'sudo', 'hod', 'all']).optional(),
  status: z.enum(['active', 'inactive', 'locked', 'all']).optional(),
  department: optText(100, 'department').optional(),
  class: optText(80, 'class').optional(),
  search: f.search.optional(),
  sortBy: z.enum(['name', 'fullName', 'username', 'role', 'status', 'department', 'lastLogin', 'email']).optional(),
  sortDir: z.enum(['asc', 'desc']).optional(),
  page: f.page.optional(),
  limit: z.union([
    z.literal('all'),
    z.coerce.number().int().min(0).max(1000000).transform(n => (n === 0 || n > 200 ? 200 : n))
  ]).optional(),
  _t: optCacheBuster
}).strict();

const rolesSchema = {
  'GET /overview': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /departments/:deptId': {
    params: z.object({ deptId: f.objectId }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /departments/:deptId/staff': {
    params: z.object({ deptId: f.objectId }).strict(),
    query: z.object({ role: noControl(40, 'role').optional(), _t: optCacheBuster }).strict()
  },
  'PUT /departments/:deptId/:role': {
    params: z.object({
      deptId: f.objectId,
      role: z.enum(['hod', 'secondaryHod', 'superAdmin', 'ttCoordinator', 'secondaryTtCoordinator', 'placementCoordinator'])
    }).strict(),
    body: assignRoleBody
  },
  'DELETE /departments/:deptId/:role': {
    params: z.object({
      deptId: f.objectId,
      role: z.enum(['hod', 'secondaryHod', 'superAdmin', 'ttCoordinator', 'secondaryTtCoordinator', 'placementCoordinator'])
    }).strict(),
    body: removeRoleBody
  },
  'GET /departments/:deptId/advisors': {
    params: z.object({ deptId: f.objectId }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'PUT /classes/:classId/advisor': {
    params: z.object({ classId: f.objectId }).strict(),
    body: assignRoleBody
  },
  'DELETE /classes/:classId/advisor': {
    params: z.object({ classId: f.objectId }).strict(),
    body: removeRoleBody
  },
  'PUT /classes/:classId/secondary-advisor': {
    params: z.object({ classId: f.objectId }).strict(),
    body: assignRoleBody
  },
  'DELETE /classes/:classId/secondary-advisor': {
    params: z.object({ classId: f.objectId }).strict(),
    body: removeRoleBody
  },
  'GET /wardens': { query: z.object({ _t: optCacheBuster }).strict() },
  'PUT /blocks/:blockId/warden': {
    params: z.object({ blockId: f.objectId }).strict(),
    body: assignRoleBody
  },
  'DELETE /blocks/:blockId/warden': {
    params: z.object({ blockId: f.objectId }).strict(),
    body: removeRoleBody
  },
  'GET /staff': {
    query: z.object({
      role: noControl(40, 'role').optional(),
      gender: z.enum(['Male', 'Female', 'Other', 'male', 'female', 'all']).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /institution': { query: z.object({ _t: optCacheBuster }).strict() },
  'PUT /principal': { body: assignRoleBody },
  'PUT /super-admin/bulk-toggle': {
    body: z.object({
      teacherId: f.objectId,
      enabled: z.boolean()
    }).strict()
  },
  'PUT /departments/:deptId/bulk-advisor-access': {
    params: z.object({ deptId: f.objectId }).strict(),
    body: z.object({ enabled: z.boolean() }).strict()
  },
  'GET /history': {
    query: z.object({
      deptId: f.objectId.optional(),
      role: noControl(40, 'role').optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /grants': {
    query: z.object({
      teacherId: f.objectId.optional(),
      deptId: f.objectId.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /grants': {
    body: z.object({
      teacherId: f.objectId,
      page: z.string().trim().regex(/^[A-Za-z0-9*_-]{1,32}$/),
      module: optText(256, 'module').optional(),
      scope: z.enum(['institution', 'department']).optional(),
      actions: z.array(z.string().trim().regex(/^[A-Za-z0-9*_-]{1,24}$/)).max(20).optional(),
      tabActions: z.record(z.string().max(32), z.array(z.string().max(24)).max(15)).nullable().optional(),
      validFrom: noControl(64, 'validFrom').nullable().optional(),
      validTo: noControl(64, 'validTo').nullable().optional(),
      reason: f.reason.optional()
    }).strict()
  },
  'DELETE /grants/:teacherId/:grantId': {
    params: z.object({
      teacherId: f.objectId,
      grantId: f.ref
    }).strict()
  },
  'PATCH /grants/:teacherId/:grantId': {
    params: z.object({
      teacherId: f.objectId,
      grantId: f.ref
    }).strict(),
    body: z.object({
      validTo: noControl(64, 'validTo').nullable().optional(),
      actions: z.array(z.string().trim().regex(/^[A-Za-z0-9*_-]{1,24}$/)).max(20).optional(),
      tabs: z.array(z.string().trim().max(32)).max(20).optional(),
      enabled: z.boolean().optional(),
      reason: f.reason.optional()
    }).strict()
  },
  'GET /share-notices': {
    query: z.object({
      status: z.enum(['active', 'expired', 'revoked', 'all']).optional(),
      deptId: f.objectId.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /page-access': {
    query: z.object({
      deptId: f.objectId.optional(),
      includeStudents: z.enum(['true', 'false', '1', '0']).optional(),
      _t: optCacheBuster
    }).strict()
  }
};

module.exports = { rolesSchema, listQuery, pageGrantSchema };
