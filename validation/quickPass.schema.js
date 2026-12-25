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

module.exports = {
  'POST /start': {
    body: z.object({
      classId: classOrNameRef,
      classIds: z.array(classOrNameRef).min(1).max(10).optional(),
      classSubjects: z.array(z.object({
        classId: classOrNameRef,
        subjectId: classOrNameRef
      }).strict()).min(1).max(10).optional(),
      subjectId: classOrNameRef,
      date: f.dateYmd,
      periodNumber: f.period.optional(),
      periodNumbers: z.array(f.period).min(1).max(12).optional(),
      roomId: z.union([f.ref, z.literal('')]).nullable().optional(),
      topic: optText(200, 'topic').optional(),
      latitude: optLat,
      longitude: optLng,
      maxRadiusMeters: z.coerce.number().finite().min(10).max(5000).optional()
    }).strict()
  },
  'GET /status/:sessionId': {
    params: z.object({ sessionId: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /rotate/:sessionId': {
    params: z.object({ sessionId: f.ref }).strict()
  },
  'POST /mark': {
    body: z.object({
      code: noControl(64, 'code'),
      latitude: optLat,
      longitude: optLng,
      locationAccuracy: optAcc,
      deviceId: deviceId.optional(),
      deviceProof
    }).strict()
  },
  'GET /active': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /extra/:sessionId': {
    params: z.object({ sessionId: f.ref }).strict(),
    body: z.object({
      seconds: z.coerce.number().int().min(1).max(600).optional()
    }).strict()
  },
  'POST /end/:sessionId': {
    params: z.object({ sessionId: f.ref }).strict()
  },
  'POST /save-draft/:sessionId': {
    params: z.object({ sessionId: f.ref }).strict()
  }
};
