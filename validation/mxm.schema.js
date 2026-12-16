'use strict';

const { z } = require('zod');
const f = require('./fields');
const M = require('../models');
const { optText } = require('./attendance.common');

const monthYm = z.string().trim().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Must be YYYY-MM');
const envSchema = f.enumOf(M.MxmDay, 'env');
const actionSchema = f.enumOf(M.MxmOp, 'action');
const optRef = z.union([f.ref, z.literal('')]).nullable().optional();

module.exports = {
  'GET /overview': {
    query: z.object({
      month: monthYm.optional(),
      env: envSchema.optional(),
      deptId: optRef
    }).strict()
  },
  'GET /department/:deptId/board': {
    params: z.object({ deptId: f.ref }).strict(),
    query: z.object({
      month: monthYm.optional(),
      env: envSchema.optional()
    }).strict()
  },
  'GET /class/:classId/month': {
    params: z.object({ classId: f.ref }).strict(),
    query: z.object({
      month: monthYm.optional(),
      env: envSchema.optional()
    }).strict()
  },
  'GET /class/:classId/week': {
    params: z.object({ classId: f.ref }).strict(),
    query: z.object({
      date: f.dateYmd.optional(),
      env: envSchema.optional()
    }).strict()
  },
  'GET /class/:classId/day/:date': {
    params: z.object({ classId: f.ref, date: f.dateYmd }).strict(),
    query: z.object({
      env: envSchema.optional()
    }).strict()
  },
  'POST /class/:classId/day/:date/action': {
    params: z.object({ classId: f.ref, date: f.dateYmd }).strict(),
    body: z.object({
      env: envSchema.optional().default('development'),
      action: actionSchema,
      period: z.coerce.number().int().min(1).max(20).nullable().optional(),
      targetPeriod: z.coerce.number().int().min(1).max(20).nullable().optional(),
      subject: optText(160, 'subject').optional(),
      subjectCode: optText(64, 'subjectCode').optional(),
      teacher: optText(160, 'teacher').optional(),
      substituteName: optText(160, 'substituteName').optional(),
      teacherId: optRef,
      teacherTrackId: optText(64, 'teacherTrackId').optional(),
      hall: optText(64, 'hall').optional(),
      roomId: optRef,
      kind: optText(32, 'kind').optional(),
      note: optText(500, 'note').optional(),
      reason: f.reason.optional(),
      saturdayMode: z.enum(['Mode 1', 'Mode 2']).optional(),
      saturdayDayOrder: z.enum(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']).optional()
    }).strict()
  },
  'GET /class/:classId/day/:date/versions': {
    params: z.object({ classId: f.ref, date: f.dateYmd }).strict(),
    query: z.object({
      env: envSchema.optional()
    }).strict()
  },
  'POST /class/:classId/day/:date/restore': {
    params: z.object({ classId: f.ref, date: f.dateYmd }).strict(),
    body: z.object({
      env: envSchema.optional().default('development'),
      versionId: optRef,
      versionNumber: z.coerce.number().int().min(1).max(100000).optional()
    }).strict()
  },
  'POST /department/:deptId/prepare-month': {
    params: z.object({ deptId: f.ref }).strict(),
    body: z.object({
      month: monthYm,
      env: envSchema.optional().default('development')
    }).strict()
  },
  'POST /class/:classId/reset': {
    params: z.object({ classId: f.ref }).strict(),
    body: z.object({
      env: envSchema.optional().default('development'),
      scope: z.enum(['day', 'week', 'month']),
      date: f.dateYmd.optional(),
      month: monthYm.optional(),
      confirmName: optText(120, 'confirmName').optional()
    }).strict()
  },
  'POST /class/:classId/month-action': {
    params: z.object({ classId: f.ref }).strict(),
    body: z.object({
      env: envSchema.optional().default('development'),
      month: monthYm,
      action: z.enum(['autofill', 'save_draft', 'publish'])
    }).strict()
  },
  'GET /published/classes': {
    query: z.object({}).strict()
  },
  'GET /published/month': {
    query: z.object({
      classId: optRef,
      month: monthYm.optional()
    }).strict()
  },
  'GET /published/week': {
    query: z.object({
      classId: optRef,
      date: f.dateYmd.optional()
    }).strict()
  },
  'GET /published/day': {
    query: z.object({
      classId: optRef,
      date: f.dateYmd
    }).strict()
  },
  'GET /faculty/:teacherId/month': {
    params: z.object({ teacherId: f.ref }).strict(),
    query: z.object({
      month: monthYm.optional(),
      env: envSchema.optional()
    }).strict()
  },
  'GET /faculty/:teacherId/week': {
    params: z.object({ teacherId: f.ref }).strict(),
    query: z.object({
      date: f.dateYmd.optional(),
      env: envSchema.optional()
    }).strict()
  },
  'GET /faculty/:teacherId/day': {
    params: z.object({ teacherId: f.ref }).strict(),
    query: z.object({
      date: f.dateYmd.optional(),
      env: envSchema.optional()
    }).strict()
  },
  'GET /published/faculty/month': {
    query: z.object({
      teacherId: optRef,
      month: monthYm.optional()
    }).strict()
  },
  'GET /published/faculty/week': {
    query: z.object({
      teacherId: optRef,
      date: f.dateYmd.optional()
    }).strict()
  },
  'GET /published/faculty/day': {
    query: z.object({
      teacherId: optRef,
      date: f.dateYmd.optional()
    }).strict()
  },
  'GET /room/:roomId/month': {
    params: z.object({ roomId: f.ref }).strict(),
    query: z.object({
      month: monthYm.optional(),
      env: envSchema.optional()
    }).strict()
  },
  'GET /room/:roomId/week': {
    params: z.object({ roomId: f.ref }).strict(),
    query: z.object({
      date: f.dateYmd.optional(),
      env: envSchema.optional()
    }).strict()
  },
  'GET /room/:roomId/day': {
    params: z.object({ roomId: f.ref }).strict(),
    query: z.object({
      date: f.dateYmd.optional(),
      env: envSchema.optional()
    }).strict()
  }
};
