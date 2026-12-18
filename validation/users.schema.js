'use strict';

const { z } = require('zod');
const f = require('./fields');
const M = require('../models');
const { noControl, optText } = require('./attendance.common');
const { listQuery, pageGrantSchema } = require('./roles.schema');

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

const usersListQuery = listQuery.extend({
  sortBy: z.enum(['name', 'fullName', 'username', 'role', 'status', 'department', 'lastLogin', 'email', 'employeeNo', 'registerNo']).optional()
}).strict();

const restrictionHistoryQuery = listQuery.extend({
  type: z.enum(['all', 'restricted', 'unrestricted']).optional(),
  role: z.enum(['all', 'teacher', 'student', 'admin']).optional()
}).strict();

module.exports = {
  'GET /': { query: usersListQuery },
  'GET /restriction-history': { query: restrictionHistoryQuery },
  'PUT /:id': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      name: f.name.optional(),
      fullName: f.name.optional(),
      firstName: optText(60, 'firstName').optional(),
      lastName: optText(60, 'lastName').nullable().optional(),
      email: z.union([f.email, z.literal('')]).optional(),
      password: z.union([f.password, z.literal('')]).optional(),
      currentPassword: optText(256, 'currentPassword').optional(),
      deptId: f.ref.nullable().optional(),
      department: optText(100, 'department').optional(),
      username: z.string().trim().min(2).max(64).regex(/^[A-Za-z0-9._@-]+$/).optional(),
      status: z.enum(['active', 'inactive', 'locked', 'restricted', 'suspended']).optional(),
      reason: optText(300, 'reason').optional(),
      active: z.boolean().optional(),
      deptCode: z.union([f.deptCode, z.literal('')]).optional(),
      designation: optText(64, 'designation').optional(),
      employeeNo: optText(32, 'employeeNo').optional(),
      registerNo: z.union([f.regNo, z.literal('')]).optional(),
      className: optText(80, 'className').optional(),
      class: optText(80, 'class').optional(),
      classId: f.ref.nullable().optional(),
      section: optText(16, 'section').optional(),
      courseType: optText(64, 'courseType').optional(),
      branch: optText(64, 'branch').optional(),
      admissionYear: z.union([f.academicYear, z.literal('')]).optional(),
      academicYear: z.union([f.academicYear, z.literal('')]).optional(),
      batchTrackId: z.union([f.trackId, z.literal('')]).optional(),
      batch: z.union([f.batch, z.literal('')]).optional(),
      isRep: z.boolean().optional(),
      isAdmin: z.boolean().optional(),
      userIsAdmin: z.boolean().optional(),
      defaultAttendanceStatus: z.enum(['Present', 'Absent']).optional(),
      specials: z.array(specialSchema).max(30).optional(),
      mustChangePassword: z.boolean().optional(),
      residency: z.enum(['dayscholar', 'hostel', 'Day Scholar', 'Hosteller', '']).optional(),
      gender: f.enumOf(M.Student, 'gender').optional(),
      admissionType: z.enum(['Regular', 'Lateral', 'Lateral Entry', 'Transfer', 'Management', '']).optional(),
      pageRights: pageRightsObjectSchema.optional()
    }).strict()
  },
  'POST /:id/reset-password': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      newPassword: f.password,
      requireChangeOnLogin: z.boolean().optional()
    }).strict()
  },
  'POST /:id/unlock': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      reason: optText(300, 'reason').optional()
    }).strict().optional()
  },
  'POST /bulk-action': {
    body: z.object({
      userIds: f.idList,
      action: z.enum(['activate', 'deactivate', 'restrict', 'lock', 'unlock', 'delete', 'require-password-change']),
      reason: optText(300, 'reason').optional()
    }).strict()
  },
  'DELETE /:id': {
    params: z.object({ id: f.objectId }).strict(),
    query: z.object({ permanent: f.boolFromQuery.optional() }).strict(),
    body: z.object({ permanent: z.boolean().optional() }).strict().optional()
  }
};
