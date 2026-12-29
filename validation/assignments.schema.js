'use strict';

const { z } = require('zod');
const f = require('./fields');
const M = require('../models');
const { noControl, optText, optCacheBuster } = require('./attendance.common');

const hallNoSchema = z.string().trim().regex(/^[A-Za-z0-9 _./-]{1,32}$/, 'Invalid hallNo');

const bulkRowSchema = z.object({
  classId: f.ref.optional(),
  subjectId: f.ref.optional(),
  teacherId: f.ref.optional(),
  hallNo: hallNoSchema,
  className: optText(120, 'className').optional(),
  subjectName: optText(120, 'subjectName').optional(),
  teacherName: optText(120, 'teacherName').optional(),
  deptName: optText(120, 'deptName').optional(),
  deptCode: optText(64, 'deptCode').optional(),
  remarks: optText(500, 'remarks').optional(),
  source: f.enumOf(M.Assignment, 'source').optional(),
  timetableTrackId: f.ref.optional(),
  roomId: f.ref.optional(),
  periodsPerWeek: z.coerce.number().int().min(0).max(50).optional(),
  isLab: z.boolean().optional()
}).strict();

module.exports = {
  'GET /': {
    query: z.object({
      subjectId: f.ref.optional(),
      teacherId: f.ref.optional(),
      classId: f.ref.optional(),
      all: z.enum(['true', 'false']).optional(), // every allocation: only with rights on the Admin page
      ended: z.enum(['true', 'false']).optional(), // the rows of earlier semesters instead of the current ones
      _t: optCacheBuster
    }).strict()
  },
  'POST /': {
    body: z.object({
      teacherId: f.ref,
      classId: f.ref,
      subjectId: f.ref,
      teacherName: optText(120, 'teacherName').optional(),
      className: optText(120, 'className').optional(),
      subjectName: optText(120, 'subjectName').optional(),
      hallNo: hallNoSchema.optional(),
      roomId: f.ref.optional(),
      periodsPerWeek: z.coerce.number().int().min(0).max(50).optional(),
      isLab: z.boolean().optional(),
      deptName: optText(120, 'deptName').optional(),
      deptCode: optText(64, 'deptCode').optional(),
      remarks: optText(500, 'remarks').optional(),
      source: f.enumOf(M.Assignment, 'source').optional(),
      timetableTrackId: f.ref.optional()
    }).strict()
  },
  'POST /bulk': {
    body: z.object({
      subjectId: f.ref.nullable().optional(),
      classId: f.ref.nullable().optional(),
      teacherId: f.ref.nullable().optional(),
      assignments: z.array(bulkRowSchema).min(1).max(500)
    }).strict().refine(b => Boolean(b.subjectId || b.classId || b.teacherId), {
      message: 'Either subjectId, classId, or teacherId is required'
    })
  },
  'POST /:id/copy': {
    params: z.object({ id: f.ref }).strict()
  },
  'DELETE /:id': {
    params: z.object({ id: f.ref }).strict()
  }
};
