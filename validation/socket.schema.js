'use strict';

/**
 * validation/socket.schema.js (IV4-T2)
 *
 * Strict Zod message schemas & per-connection rate/invalid-message guard
 * for timetable.socket.js (/ws/timetable) and board.socket.js (/ws/board).
 */

const { z } = require('zod');

const safeStr = (max = 128) =>
  z.string().max(max).refine(s => !/[\x00-\x1f\x7f]/.test(s), 'Control characters not allowed');

const TIMETABLE_KEY_STR = safeStr(256); // checked in detail by cleanKeyPart inside handler for ERROR compat

const timetableMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('JOIN_DRAFT'),
    draftId: TIMETABLE_KEY_STR.optional(),
    workspaceId: TIMETABLE_KEY_STR.optional(),
    classId: TIMETABLE_KEY_STR.nullable().optional(),
    className: safeStr(120).optional(),
    userId: safeStr(128).optional(),
    userName: safeStr(120).optional()
  }).passthrough(),
  z.object({
    type: z.literal('SET_ACTIVE_CLASS'),
    classId: TIMETABLE_KEY_STR.nullable().optional(),
    className: safeStr(120).optional()
  }).passthrough(),
  z.object({
    type: z.literal('USER_EDITING_SLOT'),
    classId: TIMETABLE_KEY_STR,
    slotKey: TIMETABLE_KEY_STR
  }).passthrough(),
  z.object({
    type: z.literal('USER_LEFT_SLOT'),
    classId: TIMETABLE_KEY_STR,
    slotKey: TIMETABLE_KEY_STR
  }).passthrough(),
  z.object({
    type: z.literal('PING')
  }).passthrough()
]);

const telemetrySchema = z.object({
  screenWidth: z.number().finite().min(0).max(16384).optional(),
  screenHeight: z.number().finite().min(0).max(16384).optional(),
  viewportWidth: z.number().finite().min(0).max(16384).optional(),
  viewportHeight: z.number().finite().min(0).max(16384).optional(),
  devicePixelRatio: z.number().finite().min(0.1).max(16).optional(),
  userAgent: z.string().max(2048).transform(s => s.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 256)).optional(),
  uptimeSeconds: z.number().finite().min(0).max(315360000).optional()
}).strip();

const boardMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('heartbeat'),
    deviceId: safeStr(128).optional(),
    timestamp: safeStr(64).optional(),
    ping: z.number().finite().min(0).max(1e12).nullable().optional(),
    telemetry: telemetrySchema.optional()
  }).passthrough(),
  z.object({
    type: z.literal('request_context')
  }).passthrough(),
  z.object({
    type: z.literal('ping'),
    time: z.number().finite().min(0).max(1e15).optional()
  }).passthrough(),
  z.object({
    type: z.literal('pong') // answers the ping of an admin
  }).passthrough()
]);

function parseTimetableSocketMessage(raw) {
  let obj;
  try {
    obj = typeof raw === 'string' || Buffer.isBuffer(raw) ? JSON.parse(raw.toString()) : raw;
  } catch (_) {
    return { ok: false, error: 'Malformed JSON' };
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, error: 'Expected JSON object' };
  }
  const res = timetableMessageSchema.safeParse(obj);
  if (!res.success) {
    return { ok: false, error: 'Invalid timetable socket message' };
  }
  return { ok: true, data: res.data };
}

function parseBoardSocketMessage(raw) {
  let obj;
  try {
    obj = typeof raw === 'string' || Buffer.isBuffer(raw) ? JSON.parse(raw.toString()) : raw;
  } catch (_) {
    return { ok: false, error: 'Malformed JSON' };
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, error: 'Expected JSON object' };
  }
  const res = boardMessageSchema.safeParse(obj);
  if (!res.success) {
    return { ok: false, error: 'Invalid board socket message' };
  }
  return { ok: true, data: res.data };
}

function createSocketGuard({ maxPerSec = 20, maxInvalid = 10 } = {}) {
  let windowStart = Date.now();
  let countInWindow = 0;
  let invalidCount = 0;

  return {
    checkRate(ws) {
      const now = Date.now();
      if (now - windowStart >= 1000) {
        windowStart = now;
        countInWindow = 0;
      }
      countInWindow++;
      if (countInWindow > maxPerSec) {
        try { ws.close(1008, 'Rate limit exceeded'); } catch (_) {}
        return false;
      }
      return true;
    },
    recordInvalid(ws) {
      invalidCount++;
      if (invalidCount >= maxInvalid) {
        try { ws.close(1008, 'Too many invalid messages'); } catch (_) {}
        return true;
      }
      return false;
    },
    getStats() {
      return { countInWindow, invalidCount };
    }
  };
}

module.exports = {
  telemetrySchema,
  timetableMessageSchema,
  boardMessageSchema,
  parseTimetableSocketMessage,
  parseBoardSocketMessage,
  createSocketGuard
};
