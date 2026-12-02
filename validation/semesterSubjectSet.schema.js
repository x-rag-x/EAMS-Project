'use strict';

const { z } = require('zod');
const f = require('./fields');
const M = require('../models');
const { noControl, optText, optCacheBuster } = require('./attendance.common');

const romanYear = f.enumOf(M.SemesterSubjectSet, 'year');
const romanSem = f.enumOf(M.SemesterSubjectSet, 'semester');
const setStatus = f.enumOf(M.SemesterSubjectSet, 'status');

const subjectEntrySchema = z.object({
  subjectId: f.objectId,
  teachingDeptId: f.objectId.nullable().optional(),
  teachingDeptName: optText(100, 'teachingDeptName').optional(),
  slotsMin: z.coerce.number().int().min(0).max(30).optional(),
  slotsTarget: z.coerce.number().int().min(0).max(30).optional(),
  slotsMax: z.coerce.number().int().min(0).max(30).optional(),
  blockLength: z.coerce.number().int().min(1).max(8).optional(),
  isBlend: z.boolean().optional(),
  blendTheorySlots: z.coerce.number().int().min(0).max(30).optional(),
  blendLabSlots: z.coerce.number().int().min(0).max(30).optional(),
  category: f.enumOf(M.Subject, 'category').optional(),
  component: f.enumOf(M.Subject, 'component').optional()
}).passthrough();

const overrideSchema = z.object({
  classId: f.objectId,
  className: optText(80, 'className').optional(),
  subjectId: f.objectId,
  slotsMin: z.coerce.number().int().min(0).max(30).optional(),
  slotsTarget: z.coerce.number().int().min(0).max(30).optional(),
  slotsMax: z.coerce.number().int().min(0).max(30).optional()
}).passthrough();

const combinedGroupSchema = z.object({
  subjectId: f.objectId,
  subjectName: optText(120, 'subjectName').optional(),
  classIds: z.array(f.objectId).max(20).optional(),
  classNames: z.array(optText(80, 'className')).max(20).optional()
}).passthrough();

module.exports = {
  'GET /': {
    query: z.object({
      deptId: z.union([z.literal('all'), f.objectId]).optional(),
      batch: f.batch.optional(),
      year: z.union([romanYear, z.coerce.number().int().min(1).max(6)]).optional(),
      semester: z.union([romanSem, f.semester]).optional(),
      regulation: noControl(32, 'regulation').optional(),
      status: z.union([z.literal('all'), setStatus]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /:id': {
    params: z.object({ id: f.objectId }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /:id/capacity': {
    params: z.object({ id: f.objectId }).strict(),
    query: z.object({
      saturdayMode: z.enum(['separate', 'combined', 'alternating', 'off', 'all']).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /:id/diff': {
    params: z.object({ id: f.objectId }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /': {
    body: z.object({
      regulation: noControl(32, 'regulation'),
      deptId: f.objectId,
      batch: f.batch,
      year: z.union([romanYear, z.coerce.number().int().min(1).max(4)]),
      semester: z.union([romanSem, f.semester]),
      classIds: z.array(f.objectId).max(50).optional(),
      subjects: z.array(subjectEntrySchema).max(60).optional(),
      perClassOverrides: z.array(overrideSchema).max(100).optional(),
      combinedGroups: z.array(combinedGroupSchema).max(30).optional()
    }).strict()
  },
  'PUT /:id': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({
      regulation: noControl(32, 'regulation').optional(),
      classIds: z.array(f.objectId).max(50).optional(),
      subjects: z.array(subjectEntrySchema).max(60).optional(),
      perClassOverrides: z.array(overrideSchema).max(100).optional(),
      combinedGroups: z.array(combinedGroupSchema).max(30).optional()
    }).strict()
  },
  'POST /:id/submit': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({ comment: f.note.optional() }).strict()
  },
  'POST /:id/approve': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({ comment: f.note.optional() }).strict()
  },
  'POST /:id/lock': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({ comment: f.note.optional() }).strict()
  },
  'POST /:id/amend': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({ reason: f.reason.optional() }).strict()
  },
  'POST /:id/clone': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({
      targetBatch: f.batch,
      targetYear: z.union([romanYear, z.coerce.number().int().min(1).max(4)]),
      targetSemester: z.union([romanSem, f.semester])
    }).strict()
  },
  'DELETE /:id': {
    params: z.object({ id: f.objectId }).strict()
  }
};
