'use strict';

const { z } = require('zod');
const f = require('./fields');
const M = require('../models');
const { noControl, optText, optCacheBuster } = require('./attendance.common');

const safeName = (max, label) => noControl(max, label).refine(
  v => !/[<>]/.test(v),
  { message: `${label} cannot contain < or > characters` }
);

const subjectFields = {
  name: safeName(120, 'Subject name'),
  code: f.code(32).optional(),
  shortForm: noControl(32, 'shortForm').optional(),
  shortName: noControl(32, 'shortName').optional(),
  subjectCode: f.code(32).optional(),
  courseCode: f.code(32).optional(),
  type: z.enum(['Theory', 'Lab', 'Practical', 'Project', 'Audit', 'Other']).optional(),
  credits: z.coerce.number().min(0).max(20).optional(),
  periodsPerWeek: z.coerce.number().int().min(0).max(30).optional(),
  deptId: f.ref.nullable().optional(),
  deptCode: f.deptCode.optional(),
  deptName: optText(100, 'deptName').optional(),
  year: z.coerce.number().int().min(1).max(6).optional(),
  semester: f.semester.optional(),
  syllabusLink: z.string().trim().max(512).refine(v => !/[\u0000-\u001F\u007F]/.test(v) && (!v || /^https?:\/\//i.test(v))).optional(),
  regulation: noControl(32, 'regulation').optional(),
  electiveGroup: optText(64, 'electiveGroup').nullable().optional(),
  isElective: z.boolean().optional(),
  isLab: z.boolean().optional(),
  remarks: optText(500, 'remarks').optional(),
  slotsMin: z.coerce.number().int().min(0).max(30).optional(),
  slotsTarget: z.coerce.number().int().min(0).max(30).optional(),
  slotsMax: z.coerce.number().int().min(0).max(30).optional(),
  blockLength: z.coerce.number().int().min(1).max(8).optional(),
  isBlend: z.boolean().optional(),
  blendTheorySlots: z.coerce.number().int().min(0).max(30).optional(),
  blendLabSlots: z.coerce.number().int().min(0).max(30).optional(),
  category: z.enum(['important', 'easy', 'hard', 'Important', 'Easy', 'Hard']).optional(),
  component: f.enumOf(M.Subject, 'component').optional(),
  labComponentId: f.objectId.nullable().optional(),
  theoryComponentId: f.objectId.nullable().optional(),
  theoryTeacherId: f.objectId.nullable().optional(),
  labTeacherId: f.objectId.nullable().optional(),
  autoCreateLab: z.boolean().optional(),
  createLabComponent: z.boolean().optional(),
  labShortCode: z.union([f.code(32), z.literal('')]).optional(),
  labName: optText(120, 'labName').optional(),
  labCredits: z.coerce.number().min(0).max(20).optional(),
  labBlockLength: z.coerce.number().int().min(1).max(8).optional()
};

module.exports = {
  'GET /': {
    query: z.object({
      deptId: z.union([z.literal('all'), f.ref]).optional(),
      regulation: noControl(32, 'regulation').optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /': {
    body: z.object(subjectFields).strict()
  },
  'PUT /:id': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({
      ...subjectFields,
      name: safeName(120, 'Subject name').optional()
    }).strict()
  },
  'DELETE /:id': {
    params: z.object({ id: f.objectId }).strict()
  }
};
