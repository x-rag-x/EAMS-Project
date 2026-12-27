'use strict';

const { z } = require('zod');
const f = require('./fields');
const {
  optText,
  classOrNameRef,
  optCacheBuster
} = require('./attendance.common');

const repStatus = z.enum(['Present', 'Absent', 'Late', 'Excused', 'P', 'AB']);

module.exports = {
  'GET /reps/:classId': {
    params: z.object({ classId: classOrNameRef }).strict(),
    query: z.object({
      date: f.dateYmd.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /open': {
    query: z.object({
      classId: classOrNameRef,
      subjectId: classOrNameRef.optional(),
      date: f.dateYmd.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /request': {
    body: z.object({
      classId: classOrNameRef,
      subjectId: classOrNameRef,
      date: f.dateYmd,
      periodNumber: f.period.optional(),
      periodNumbers: z.array(f.period).min(1).max(12).optional(),
      repStudentId: f.ref.optional(),
      combinedGroupId: f.ref.optional(),
      topic: optText(200, 'topic').optional(),
      actualClassCount: z.coerce.number().int().min(0).max(500).optional()
    }).strict()
  },
  'GET /pending': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /session/:sessionId': {
    params: z.object({ sessionId: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'PUT /draft/:sessionId': {
    params: z.object({ sessionId: f.ref }).strict(),
    body: z.object({
      marks: z.array(z.object({
        studentTrackId: f.ref,
        status: repStatus,
        remarks: optText(500, 'remarks').optional()
      }).strict()).max(500)
    }).strict()
  },
  'POST /submit/:sessionId': {
    params: z.object({ sessionId: f.ref }).strict(),
    body: z.object({
      records: z.array(z.object({
        studentTrackId: f.ref,
        status: repStatus
      }).strict()).max(500).optional(),
      repConfirmedCount: z.coerce.number().int().min(0).max(500)
    }).strict()
  },
  'GET /draft/:sessionId': {
    params: z.object({ sessionId: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /remind/:sessionId': {
    params: z.object({ sessionId: f.ref }).strict()
  },
  'POST /send-back/:sessionId': {
    params: z.object({ sessionId: f.ref }).strict()
  },
  'POST /cancel/:sessionId': {
    params: z.object({ sessionId: f.ref }).strict()
  }
};
