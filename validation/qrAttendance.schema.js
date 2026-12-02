'use strict';

const { z } = require('zod');
const f = require('./fields');
const {
  noControl,
  optText,
  deviceId,
  optLat,
  optLng,
  optAcc,
  optCacheBuster,
  deviceProof
} = require('./attendance.common');

const encryptedOrTrackToken = (maxLen, label) => z.string().trim().min(1, `${label} is required`).max(maxLen, `${label} is too long`)
  .regex(/^[A-Za-z0-9._~+/=-]+$/, `${label} contains invalid characters`)
  .refine(v => !v.includes('..'), { message: `${label} contains invalid sequence` });

module.exports = {
  'GET /generate-qr': {
    query: z.object({
      data: noControl(2048, 'data'),
      size: z.coerce.number().int().min(50).max(2000).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /qr-data/:sessionId': {
    params: z.object({ sessionId: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /save-draft/:sessionId': {
    params: z.object({ sessionId: f.ref }).strict()
  },
  'POST /log-loaded': {
    body: z.object({
      sessionTrackId: f.ref,
      qrTrackId: f.ref,
      loadedAt: z.union([
        z.string().trim().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/, 'Invalid timestamp').max(64),
        z.number().int().min(1577836800000).max(4102444800000)
      ]).optional(),
      intervalSec: z.coerce.number().int().min(1).max(600).optional()
    }).strict()
  },
  'POST /decrypt-params': {
    body: z.object({
      sid: encryptedOrTrackToken(512, 'sid'),
      qid: encryptedOrTrackToken(512, 'qid'),
      t: encryptedOrTrackToken(512, 't').nullable().optional()
    }).strict()
  },
  'POST /submit': {
    body: z.object({
      sessionTrackId: encryptedOrTrackToken(300, 'sessionTrackId'),
      qrTrackId: encryptedOrTrackToken(300, 'qrTrackId'),
      latitude: optLat,
      longitude: optLng,
      accuracy: optAcc,
      deviceId: deviceId.optional(),
      loginTime: optText(64, 'loginTime').nullable().optional(),
      t: optText(512, 't').nullable().optional(),
      deviceProof
    }).strict()
  },
  'GET /participation/:sessionTrackId': {
    params: z.object({ sessionTrackId: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  }
};
