'use strict';

const { z } = require('zod');
const f = require('./fields');
const {
  noControl,
  optText,
  classOrNameRef,
  deviceId,
  optLat,
  optLng,
  optAcc,
  optCacheBuster,
  deviceProof
} = require('./attendance.common');

const attStatus = z.enum(['P', 'AB', 'A', 'OD', 'LEAVE', 'Present', 'Absent', 'present', 'absent', 'Late', 'Excused']);
const compositeOrObjectId = z.string().trim().regex(/^[A-Za-z0-9_.-]{1,80}$/, 'Invalid attendance ID');

const recordItemSchema = z.object({
  studentId: f.ref.optional(),
  studentTrackId: f.ref.optional(),
  status: attStatus,
  remarks: optText(500, 'remarks').optional(),
  topic: optText(500, 'topic').optional()
}).strict();

module.exports = {
  'GET /entitlements': {
    query: z.object({
      classId: classOrNameRef,
      date: f.dateYmd,
      period: f.period.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /': {
    query: z.object({
      from: f.dateYmd.optional(),
      to: f.dateYmd.optional(),
      date: f.dateYmd.optional(),
      classId: z.union([z.literal('all'), classOrNameRef]).optional(),
      teacherId: z.union([z.literal('all'), f.ref]).optional(),
      subjectId: z.union([z.literal('all'), classOrNameRef]).optional(),
      status: z.union([z.literal('all'), attStatus]).optional(),
      search: f.search.optional(),
      page: f.page.optional(),
      limit: z.union([z.literal('0'), z.literal('all'), f.limit]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /insights': {
    query: z.object({
      from: f.dateYmd,
      to: f.dateYmd,
      classId: classOrNameRef.optional(),
      subjectId: classOrNameRef.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /my-summary': {
    query: z.object({
      from: f.dateYmd,
      to: f.dateYmd,
      _t: optCacheBuster
    }).strict()
  },
  'GET /period-notes': {
    query: z.object({
      from: f.dateYmd.optional(),
      to: f.dateYmd.optional(),
      classId: z.union([z.literal('all'), classOrNameRef]).optional(),
      subjectId: z.union([z.literal('all'), classOrNameRef]).optional(),
      teacherId: z.union([z.literal('all'), f.ref]).optional(),
      search: f.search.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'PUT /period-notes/:docId/:periodIndex': {
    params: z.object({
      docId: f.objectId,
      periodIndex: z.coerce.number().int().min(0).max(20)
    }).strict(),
    body: z.object({
      topic: optText(500, 'topic').optional(),
      notes: optText(2000, 'notes').optional()
    }).strict()
  },
  'POST /update/:id?': {
    params: z.object({
      id: compositeOrObjectId.optional()
    }).strict(),
    body: z.object({
      status: attStatus.optional(),
      remarks: optText(500, 'remarks').optional(),
      studentTrackId: f.ref.optional(),
      date: f.dateYmd.optional(),
      periodNumber: f.period.optional()
    }).strict()
  },
  'POST /': {
    body: z.object({
      sessionId: f.objectId.optional(),
      classId: classOrNameRef.optional(),
      subjectId: classOrNameRef.optional(),
      date: f.dateYmd.optional(),
      periodNumber: f.period.optional(),
      period: f.period.optional(),
      periodNumbers: z.array(f.period).min(1).max(12).optional(),
      topic: optText(500, 'topic').optional(),
      remarks: optText(500, 'remarks').optional(),
      notes: optText(2000, 'notes').optional(),
      scanLiveSessionId: f.ref.optional(),
      quickPassSessionId: f.ref.optional(),
      repShareSessionId: f.ref.optional(),
      method: z.enum(['Manual', 'Scan Live', 'Live Session', 'Quick Pass', 'Rep Share', 'manual', 'qr', 'code', 'quickpass', 'repshare']).optional(),
      isSubstitution: z.boolean().optional(),
      queuedMs: z.number().int().min(0).max(7 * 24 * 3600 * 1000).optional(), // how long the sheet waited on the phone for network
      studentId: f.ref.optional(),
      studentTrackId: f.ref.optional(),
      status: attStatus.optional(),
      records: z.array(recordItemSchema).max(500).optional()
    }).strict()
  },
  'DELETE /all': {
    query: z.object({}).strict(),
    body: z.object({
      password: z.string().min(1).max(200).optional(),
      deleteToken: z.string().min(16).max(128).optional()
    }).strict().optional()
  },
  'DELETE /clear': {
    body: z.object({
      from: f.dateYmd.optional(),
      to: f.dateYmd.optional(),
      password: z.string().min(1).max(200).optional(),
      deleteToken: z.string().min(16).max(128).optional()
    }).strict()
  },
  'PUT /:id': {
    params: z.object({
      id: compositeOrObjectId
    }).strict(),
    body: z.object({
      status: attStatus.optional(),
      remarks: optText(500, 'remarks').optional(),
      studentTrackId: f.ref.optional()
    }).strict()
  },
  'DELETE /:id': {
    params: z.object({ id: f.objectId }).strict()
  },
  'GET /unmarked-teachers': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /passcode': {
    body: z.object({
      sessionId: f.ref,
      passcode: noControl(50, 'passcode'),
      deviceId: deviceId.optional(),
      deviceProof,
      latitude: optLat,
      longitude: optLng,
      accuracy: optAcc,
      idempotencyKey: noControl(128, 'idempotencyKey').optional()
    }).strict()
  }
};
