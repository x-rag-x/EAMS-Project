'use strict';

const { z } = require('zod');
const f = require('./fields');
const M = require('../models');
const { optText, optCacheBuster } = require('./attendance.common');

module.exports = {
  'GET /conditions': {
    query: z.object({}).strict()
  },
  'GET /reference-classes': {
    query: z.object({
      workspaceId: f.ref,
      _t: optCacheBuster
    }).strict()
  },
  'POST /verify-matrices': {
    body: z.object({
      workspaceId: f.ref,
      scope: f.enumOf(M.AutoGenRun, 'scope').optional(),
      targetClassId: f.ref.nullable().optional(),
      targetClassIds: z.array(f.ref).max(100).optional(),
      accountedClassIds: z.array(f.ref).max(200).nullable().optional(),
      skippedClassIds: z.array(f.ref).max(200).nullable().optional(),
      saturdayMode: f.enumOf(M.AutoGenRun, 'saturdayMode').optional(),
      conditions: z.array(f.enumOf(M.AutoGenRun, 'conditions.$')).max(64).optional()
    }).strict()
  },
  'POST /test': {
    body: z.object({
      workspaceId: f.ref,
      scope: f.enumOf(M.AutoGenRun, 'scope'),
      targetClassId: f.ref.nullable().optional(),
      targetClassIds: z.array(f.ref).max(100).optional(),
      referenceClassIds: z.array(f.ref).max(200).optional(),
      strategy: f.enumOf(M.AutoGenRun, 'strategy'),
      staffingMode: f.enumOf(M.AutoGenRun, 'staffingMode')
        .refine(v => v === 'keep' || v === 'restaff', 'staffingMode must be keep or restaff')
        .optional(),
      saturdayMode: f.enumOf(M.AutoGenRun, 'saturdayMode').optional(),
      conditions: z.array(f.enumOf(M.AutoGenRun, 'conditions.$')).max(64).optional(),
      timeBudget: f.enumOf(M.AutoGenRun, 'timeBudget').optional(),
      subjectSetConfirmed: z.boolean().optional()
    }).strict()
  },
  'POST /runs': {
    body: z.object({
      workspaceId: f.ref,
      scope: f.enumOf(M.AutoGenRun, 'scope'),
      targetClassId: f.ref.nullable().optional(),
      targetClassIds: z.array(f.ref).max(100).optional(),
      referenceClassIds: z.array(f.ref).max(200).optional(),
      verifyMatrices: z.boolean().optional(),
      strategy: f.enumOf(M.AutoGenRun, 'strategy'),
      staffingMode: f.enumOf(M.AutoGenRun, 'staffingMode')
        .refine(v => v === 'keep' || v === 'restaff', 'staffingMode must be keep or restaff')
        .optional(),
      saturdayMode: f.enumOf(M.AutoGenRun, 'saturdayMode').optional(),
      conditions: z.array(f.enumOf(M.AutoGenRun, 'conditions.$')).max(64).optional(),
      timeBudget: f.enumOf(M.AutoGenRun, 'timeBudget').optional(),
      subjectSetConfirmed: z.boolean().optional(),
      seed: z.coerce.number().int().min(0).max(2147483647).optional(),
      draftStaffLinks: z.array(z.object({
        classId: f.ref,
        subjectId: f.ref,
        part: z.enum(['theory', 'lab', 'single']).optional(),
        teacherId: f.ref.nullable()
      }).strict()).max(300).optional()
    }).strict()
  },
  'POST /sessions': {
    body: z.object({
      trackId: optText(64, 'trackId').optional(),
      step: z.coerce.number().min(1).max(5).optional(),
      runTrackId: optText(64, 'runTrackId').optional(),
      runId: f.ref.nullable().optional(),
      status: f.enumOf(M.AutoGenDraft, 'status').optional(),
      state: z.record(z.string(), z.unknown())
    }).strict()
  },
  'GET /sessions/:trackId': {
    params: z.object({
      trackId: z.string().trim().min(3).max(64).regex(/^[A-Za-z0-9_-]+$/)
    }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /runs': {
    query: z.object({
      workspaceId: f.ref.optional(),
      status: optText(32, 'status').optional(),
      q: f.search.optional(),
      limit: f.limit.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /draft-workspaces': {
    query: z.object({
      workspaceId: f.ref.optional(),
      includeArchived: z.enum(['true', 'false']).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /primary-rooms': {
    body: z.object({
      workspaceId: f.ref,
      assignments: z.array(z.object({
        classId: f.ref,
        roomId: f.ref.nullable()
      }).strict()).min(1).max(60)
    }).strict()
  },
  'GET /class-meta': {
    query: z.object({
      workspaceId: f.ref,
      _t: optCacheBuster
    }).strict()
  },
  'POST /class-meta': {
    body: z.object({
      workspaceId: f.ref,
      updates: z.array(z.object({
        classId: f.ref,
        advisorTeacherId: f.ref.nullable().optional(),
        secondaryAdvisorTeacherId: f.ref.nullable().optional(),
        roomId: f.ref.nullable().optional()
      }).strict()).min(1).max(60)
    }).strict()
  },
  'POST /draft-staff-links': {
    body: z.object({
      workspaceId: f.ref,
      links: z.array(z.object({
        classId: f.ref,
        subjectId: f.ref,
        part: z.enum(['theory', 'lab', 'single']).optional(),
        teacherId: f.ref.nullable()
      }).strict()).min(1).max(300)
    }).strict()
  },
  'POST /runs/:runId/ensure-workspaces': {
    params: z.object({ runId: f.ref }).strict(),
    body: z.object({}).strict()
  },
  'POST /draft-workspaces/:workspaceId/archive': {
    params: z.object({ workspaceId: f.ref }).strict(),
    body: z.object({}).strict()
  },
  'GET /runs/:runId': {
    params: z.object({ runId: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /runs/:runId/stop': {
    params: z.object({ runId: f.ref }).strict(),
    body: z.object({}).strict()
  },
  'POST /runs/:runId/validate-selection': {
    params: z.object({ runId: f.ref }).strict(),
    body: z.object({
      selections: z.array(z.object({
        classId: f.ref,
        option: z.union([z.literal(1), z.literal(2)])
      }).strict()).min(1).max(100)
    }).strict()
  },
  'POST /runs/:runId/resolve-clashes': {
    params: z.object({ runId: f.ref }).strict(),
    body: z.object({
      selections: z.array(z.object({
        classId: f.ref,
        option: z.union([z.literal(1), z.literal(2)])
      }).strict()).min(1).max(100),
      previewOnly: z.boolean().optional(),
      targetClashKey: optText(160, 'targetClashKey').optional()
    }).strict()
  },
  'POST /runs/:runId/apply': {
    params: z.object({ runId: f.ref }).strict(),
    body: z.object({
      selections: z.array(z.object({
        classId: f.ref,
        option: z.union([z.literal(1), z.literal(2)])
      }).strict()).min(1).max(100),
      confirmMixedClashes: z.boolean().optional(),
      replace: z.boolean().optional(),
      confirmReplaceEdits: z.boolean().optional(),
      confirmStale: z.boolean().optional(),
      targetWorkspaceId: f.ref.optional(),
      label: optText(120, 'label').optional()
    }).strict()
  }
};
