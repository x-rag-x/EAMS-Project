'use strict';

const { z } = require('zod');
const f = require('./fields');
const M = require('../models');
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

const LiveSessionModel = (M.LiveSession && M.LiveSession.schema)
  ? M.LiveSession
  : require('../models/system.model').LiveSession;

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
      attendanceMode: f.enumOf(LiveSessionModel, 'attendanceMode').optional(),
      periodNumber: f.period.optional(),
      periodNumbers: z.array(f.period).min(1).max(12).optional(),
      roomId: z.union([f.ref, z.literal('')]).nullable().optional(),
      topic: optText(200, 'topic').optional(),
      showOnBoard: z.boolean().optional()
    }).strict()
  },
  'GET /active': {
    query: z.object({
      _t: optCacheBuster
    }).strict()
  },
  'POST /mark': {
    body: z.object({
      sessionId: f.ref,
      passcode: noControl(64, 'passcode'),
      deviceId: deviceId.optional(),
      deviceProof,
      latitude: optLat,
      longitude: optLng,
      accuracy: optAcc,
      idempotencyKey: noControl(128, 'idempotencyKey').optional()
    }).strict()
  },
  'POST /extra/:id': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      seconds: z.coerce.number().int().min(1).max(600).optional()
    }).strict()
  },
  'GET /status/:id': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /push-board/:id': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      showOnBoard: z.boolean().optional(),
      roomId: z.union([f.ref, z.literal('')]).nullable().optional()
    }).strict().optional()
  },
  'POST /end/:id': {
    params: z.object({ id: f.ref }).strict()
  }
};
