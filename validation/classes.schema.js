'use strict';

const { z } = require('zod');
const f = require('./fields');
const { noControl, optText, optCacheBuster } = require('./attendance.common');

const repItemSchema = z.object({
  studentId: f.ref.optional(),
  studentTrackId: f.ref.optional(),
  studentName: f.name.optional(),
  registerNo: f.regNo.optional(),
  rollNo: optText(32, 'rollNo').optional(),
  email: f.email.optional(),
  phone: f.phone.optional(),
  isPrimary: z.boolean().optional()
}).passthrough();

const CLASS_YEAR_VALUES = [
  'I', 'II', 'III', 'IV', 'V', 'VI',
  'I Year', 'II Year', 'III Year', 'IV Year', 'V Year', 'VI Year'
];
const ROMAN_SEMESTER_VALUES = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];

const safeName = (max, label) => noControl(max, label).refine(
  v => !/[<>]/.test(v),
  { message: `${label} cannot contain < or > characters` }
);

const classBodyFields = {
  name: safeName(80, 'Class name'),
  deptId: f.ref.nullable().optional(),
  deptName: optText(100, 'deptName').optional(),
  deptCode: f.deptCode.optional(),
  year: z.union([z.coerce.number().int().min(1).max(6), z.enum(CLASS_YEAR_VALUES)]).optional(),
  batch: f.batch.optional(),
  section: z.string().trim().max(16).regex(/^[A-Za-z0-9 _-]*$/).optional(),
  sem: z.union([f.semester, z.enum(ROMAN_SEMESTER_VALUES)]).optional(),
  roomId: f.ref.nullable().optional(),
  hallNo: optText(32, 'hallNo').optional(),
  advisorTeacherId: f.ref.nullable().optional(),
  advisorTeacherName: optText(100, 'advisorTeacherName').optional(),
  advisorTeacherTrackId: f.ref.nullable().optional(),
  secondaryAdvisorTeacherId: f.ref.nullable().optional(),
  secondaryAdvisorTeacherName: optText(100, 'secondaryAdvisorTeacherName').optional(),
  secondaryAdvisorTeacherTrackId: f.ref.nullable().optional(),
  classRepresentatives: z.array(repItemSchema).max(10).optional(),
  repTrackId: f.ref.nullable().optional(),
  repTrackIds: z.array(f.ref).max(10).optional(),
  rep1TrackId: f.ref.nullable().optional(),
  rep2TrackId: f.ref.nullable().optional(),
  representative1Id: f.ref.nullable().optional(),
  representative1Name: optText(100).optional(),
  representative1TrackId: f.ref.nullable().optional(),
  representative1RegisterNo: optText(32).optional(),
  representative2Id: f.ref.nullable().optional(),
  representative2Name: optText(100).optional(),
  representative2TrackId: f.ref.nullable().optional(),
  representative2RegisterNo: optText(32).optional()
};

module.exports = {
  'GET /': {
    query: z.object({
      deptId: z.union([z.literal('all'), f.ref]).optional(),
      batch: f.batch.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /:id': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /': {
    body: z.object(classBodyFields).strict()
  },
  'PUT /:id': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      ...classBodyFields,
      name: safeName(80, 'Class name').optional()
    }).strict()
  },
  'PUT /:id/advisor': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({
      teacherId: f.ref.nullable().optional()
    }).strict()
  },
  'PUT /:id/representatives': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      representativeIds: z.array(f.ref).max(10).optional(),
      rep1Id: f.ref.nullable().optional(),
      rep2Id: f.ref.nullable().optional()
    }).strict()
  },
  'DELETE /:id': {
    params: z.object({ id: f.objectId }).strict()
  }
};
