'use strict';

const { z } = require('zod');
const f = require('./fields');
const M = require('../models');
const { noControl, optText, optCacheBuster } = require('./attendance.common');

const romanSem = f.enumOf(M.SemesterSubjectSet, 'semester');
const romanYear = f.enumOf(M.SemesterSubjectSet, 'year');
const examTypeEnum = f.enumOf(M.Exam, 'examType');
const examStatusEnum = f.enumOf(M.Exam, 'status');

const timingSchema = z.object({
  start: f.timeHm,
  end: f.timeHm
}).strict();

const examSessionSchema = z.object({
  date: f.dateYmd,
  session: f.enumOf(M.HallShift, 'session').optional(),
  subjectId: f.objectId.nullable().optional(),
  subjectName: optText(120, 'subjectName').optional(),
  halls: z.array(f.objectId).max(100).optional(),
  hallNames: z.array(optText(64, 'hallName')).max(100).optional(),
  calendarMarkId: optText(64, 'calendarMarkId').optional(),
  timing: timingSchema.optional()
}).passthrough();

const examBodyFields = {
  title: noControl(150, 'title'),
  examType: examTypeEnum,
  academicYear: f.academicYear.optional(),
  year: z.union([romanYear, z.coerce.number().int().min(1).max(6)]).optional(),
  semester: z.union([romanSem, f.semester]),
  batch: f.batch.optional(),
  deptId: f.objectId.nullable().optional(),
  deptName: optText(100, 'deptName').optional(),
  classIds: z.array(f.objectId).max(100).optional(),
  isCommonExam: z.boolean().optional(),
  sessions: z.array(examSessionSchema).max(100).optional(),
  Dates: z.array(f.dateYmd).max(100).optional(),
  timing: timingSchema.optional(),
  notes: optText(2000, 'notes').optional(),
  isFinalized: z.boolean().optional(),
  status: examStatusEnum.optional()
};

module.exports = {
  'GET /': {
    query: z.object({
      examType: examTypeEnum.optional(),
      semester: z.union([romanSem, f.semester]).optional(),
      academicYear: f.academicYear.optional(),
      deptId: z.union([z.literal('all'), f.ref]).optional(),
      deptName: optText(100, 'deptName').optional(),
      batch: f.batch.optional(),
      status: z.union([z.literal('all'), examStatusEnum]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /active': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /:id': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /': {
    body: z.object(examBodyFields).strict()
  },
  'PUT /:id': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      ...examBodyFields,
      title: noControl(150, 'title').optional(),
      examType: examTypeEnum.optional(),
      semester: z.union([romanSem, f.semester]).optional()
    }).strict()
  },
  'POST /:id/finalize': {
    params: z.object({ id: f.ref }).strict()
  },
  'POST /:id/unfinalize': {
    params: z.object({ id: f.ref }).strict()
  },
  'POST /:id/cancel': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      reason: f.reason.optional()
    }).strict()
  },
  'DELETE /:id': {
    params: z.object({ id: f.ref }).strict()
  }
};
