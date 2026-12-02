'use strict';

const { z } = require('zod');
const f = require('./fields');
const M = require('../models');
const { noControl, optText, optCacheBuster } = require('./attendance.common');

const isoOrTs = z.string().trim().min(1).max(64).refine(v => !/[\u0000-\u001F\u007F]/.test(v), {
  message: 'Invalid timestamp'
});

const batchTypeEnum = f.enumOf(M.BulkImportBatch, 'type');
const sharePerm = z.enum(['verify', 'chat']);
const isoDate = z.string().trim().min(8).max(40)
  .refine(v => !Number.isNaN(Date.parse(v)), { message: 'Invalid date' });

const updatedRowDataSchema = z.object({
  email: z.union([f.email, z.literal('')]).nullable().optional(),
  username: z.string().trim().min(3).max(64).regex(/^[A-Za-z0-9_.-]+$/).nullable().optional(),
  registerNo: z.union([f.regNo, z.literal('')]).optional(),
  rollNo: optText(32, 'rollNo').optional(),
  employeeNo: optText(32, 'employeeNo').optional(),
  password: z.union([f.password, z.literal('')]).optional(),
  fullName: f.name.optional(),
  firstName: optText(60, 'firstName').optional(),
  lastName: optText(60, 'lastName').nullable().optional(),
  phone: z.union([f.phone, z.literal('')]).nullable().optional(),
  department: optText(100, 'department').optional(),
  deptCode: z.union([f.deptCode, z.literal('')]).optional(),
  className: optText(80, 'className').optional(),
  class: optText(80, 'class').optional(),
  residency: z.enum(['dayscholar', 'hostel']).optional(),
  admissionType: z.enum(['Regular', 'Lateral Entry']).optional(),
  courseType: z.enum(['UG', 'PG', 'None']).optional(),
  branch: z.enum(['B.E', 'B.TECH', 'M.E', 'M.TECH', 'None']).optional(),
  gender: z.enum(['Male', 'Female', 'Other', 'unspecified']).optional(),
  batch: optText(20, 'batch').optional(),
  academicYear: optText(20, 'academicYear').optional(),
  designation: optText(60, 'designation').optional(),
  trackId: z.union([f.trackId, z.literal('')]).optional()
}).passthrough();

module.exports = {
  // meta.routes.js
  'GET /capabilities': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /schema': {
    query: z.object({
      type: batchTypeEnum.optional(),
      _t: optCacheBuster
    }).strict()
  },

  // events.routes.js
  'GET /batches/:id/events': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /batches/:id/progress': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },

  // batches.routes.js
  'GET /batches': {
    query: z.object({
      status: z.enum([
        'all', 'draft', 'uploading', 'processing', 'staged', 'skipped_resolved',
        'pending_sudo_initial', 'sudo_initial_approved', 'verifying', 'verified_all',
        'pending_final_approval', 'committing', 'committed', 'rejected', 'failed', 'awaiting_sudo'
      ]).optional(),
      type: z.union([batchTypeEnum, z.literal('all')]).optional(),
      uploader: f.ref.optional(),
      q: f.search.optional(),
      cursor: isoOrTs.optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
      since: isoOrTs.optional(),
      includeArchived: f.boolFromQuery.optional(),
      archived: z.union([f.boolFromQuery, z.literal('all')]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /batches': {
    body: z.object({
      type: batchTypeEnum,
      title: optText(120, 'title').optional(),
      parentBatchId: f.ref.nullable().optional(),
      classId: f.objectId.optional()
    }).strict()
  },
  'GET /batches/active': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /batches/:id': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({
      previewLimit: z.coerce.number().int().min(1).max(1000).optional(),
      includeAllRows: f.boolFromQuery.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /batches/:id/messages': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({
      afterSeq: z.coerce.number().int().min(0).max(1000000).optional(),
      since: z.coerce.number().int().min(0).max(1000000).optional(),
      limit: z.coerce.number().int().min(1).max(500).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'PATCH /batches/:id': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ title: noControl(80, 'title') }).strict()
  },
  'POST /batches/:id/archive': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ archived: z.boolean().optional() }).strict().optional()
  },
  'POST /batches/:id/comments': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ text: noControl(1000, 'text', { allowNewlines: true }) }).strict()
  },
  'POST /batches/:id/seen': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ seq: z.coerce.number().int().min(0).max(1000000).optional() }).strict().optional()
  },
  'POST /batches/:id/clone': { params: z.object({ id: f.ref }).strict() },
  'GET /batches/:id/rows': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({
      page: f.page.optional(),
      limit: z.coerce.number().int().min(1).max(1000).optional(),
      filter: z.enum(['all', 'pending', 'verified', 'eligible', 'skipped']).optional(),
      q: f.search.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /batches/:id/rows/:rowNumber': {
    params: z.object({
      id: f.ref,
      rowNumber: z.coerce.number().int().min(1).max(100000)
    }).strict()
  },

  // upload.routes.js
  'POST /batches/:id/upload': {
    params: z.object({ id: f.ref }).strict()
  },
  'POST /batches/:id/retry': { params: z.object({ id: f.ref }).strict() },
  'POST /batches/:id/rescan': { params: z.object({ id: f.ref }).strict() },
  'POST /batches/:id/retry-drive': { params: z.object({ id: f.ref }).strict() },
  'POST /stage': {
    body: z.object({ type: batchTypeEnum.optional() }).strict().optional()
  },

  // review.routes.js
  'POST /batches/:id/resolve-skipped': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      doneRows: z.array(z.coerce.number().int().min(1).max(100000)).max(5000).optional(),
      resolved: z.array(z.coerce.number().int().min(1).max(100000)).max(5000).optional()
    }).strict()
  },
  'POST /batches/:id/forward-sudo': { params: z.object({ id: f.ref }).strict() },
  'POST /batches/:id/approve-initial': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ notes: f.note.optional() }).strict().optional()
  },
  'POST /batches/:id/reject': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ reason: f.reason.min(3) }).strict()
  },
  'POST /batches/:id/reject-initial': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ reason: f.reason.min(3) }).strict()
  },
  'POST /batches/:id/verify-entry': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      rowNumber: z.coerce.number().int().min(1).max(100000),
      updatedData: updatedRowDataSchema.optional(),
      resendEmail: z.boolean().optional()
    }).strict()
  },
  'POST /batches/:id/verify-all': { params: z.object({ id: f.ref }).strict() },
  'POST /batches/:id/dev-bypass-verify': { params: z.object({ id: f.ref }).strict() },
  'POST /batches/:id/submit-final': { params: z.object({ id: f.ref }).strict() },
  'POST /batches/:id/approve-final': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ sync: f.boolFromQuery.optional() }).strict(),
    body: z.object({ notes: f.note.optional() }).strict().optional()
  },
  'POST /batches/:id/retry-backup': { params: z.object({ id: f.ref }).strict() },
  'POST /batches/:id/verify-entries': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      rowNumbers: z.array(z.coerce.number().int().min(1).max(100000)).min(1).max(2000)
    }).strict()
  },

  // collab.routes.js (sharing, catch-up, review fixes, final review)
  'GET /batches/:id/share-candidates': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ q: f.search.optional(), _t: optCacheBuster }).strict()
  },
  'POST /batches/:id/shares': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ userId: f.objectId, perm: sharePerm.optional() }).strict()
  },
  'PATCH /batches/:id/shares/:userId': {
    params: z.object({ id: f.ref, userId: f.objectId }).strict(),
    body: z.object({ perm: sharePerm }).strict()
  },
  'DELETE /batches/:id/shares/:userId': {
    params: z.object({ id: f.ref, userId: f.objectId }).strict()
  },
  'POST /batches/:id/assignments/split': { params: z.object({ id: f.ref }).strict() },
  'GET /batches/:id/people': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /batches/:id/catchup': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /batches/:id/stop': { params: z.object({ id: f.ref }).strict() },
  'POST /batches/:id/replace-file': { params: z.object({ id: f.ref }).strict() },
  'POST /batches/:id/withdraw': { params: z.object({ id: f.ref }).strict() },
  'POST /batches/:id/review/fix': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      rowNumber: z.coerce.number().int().min(1).max(100000),
      undo: z.boolean().optional()
    }).strict()
  },
  'GET /batches/:id/changes': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /batches/:id/final': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      rejectRows: z.array(z.coerce.number().int().min(1).max(100000)).max(2000).optional(),
      rejectEdits: z.array(f.objectId).max(5000).optional(),
      reason: z.union([f.reason, z.literal('')]).optional()
    }).strict()
  },
  'POST /batches/:id/send-back': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ reason: f.reason.min(3) }).strict()
  },

  // window.routes.js
  'GET /window': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /window/sections': { query: z.object({ _t: optCacheBuster }).strict() },
  'POST /window': {
    body: z.object({
      year: z.coerce.number().int().min(2000).max(2200).optional(),
      opensAt: isoDate.optional(),
      closesAt: isoDate,
      roles: z.array(z.enum(['classAdvisor', 'secondaryClassAdvisor'])).max(2).optional(),
      deptIds: z.array(f.objectId).max(200).optional()
    }).strict()
  },
  'PATCH /window/:id': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({
      closesAt: isoDate.optional(),
      status: z.literal('closed').optional(),
      roles: z.array(z.enum(['classAdvisor', 'secondaryClassAdvisor'])).max(2).optional(),
      deptIds: z.array(f.objectId).max(200).optional()
    }).strict()
  },
  'GET /window/:id/sections': {
    params: z.object({ id: f.objectId }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /window/:id/remind': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({ classIds: z.array(f.objectId).max(500).optional() }).strict().optional()
  },

  // sudo.routes.js
  'GET /overview': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /mail-queue': { query: z.object({ _t: optCacheBuster }).strict() },
  'POST /mail-queue/send': {
    body: z.object({ batchIds: z.array(f.objectId).max(200).optional() }).strict().optional()
  },
  'POST /mail-queue/schedule': {
    body: z.object({
      batchIds: z.array(f.objectId).min(1).max(200),
      sendAt: isoDate.optional(),
      onFinalize: z.boolean().optional()
    }).strict().refine(v => v.onFinalize === true || Boolean(v.sendAt), { message: 'Pick a day, or "when I finalize this import"' })
  },
  'DELETE /mail-queue/schedule/:batchId': {
    params: z.object({ batchId: f.objectId }).strict()
  },
  'POST /mail-queue/keep': {
    body: z.object({ batchId: f.objectId }).strict()
  }
};
