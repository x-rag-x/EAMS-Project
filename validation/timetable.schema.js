'use strict';

const { z } = require('zod');
const f = require('./fields');
const M = require('../models');
const { noControl, optText, optCacheBuster } = require('./attendance.common');

const shareDate = z.string().trim().max(64).refine(val => {
  if (!val) return true;
  const ymd = val.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}/.test(val)) {
    if (!f.isRealYmdDate(ymd)) return false;
  }
  const d = new Date(val);
  return !isNaN(d.getTime());
}, { message: 'Must be a valid calendar date' });

const optRef = z.union([f.ref, z.literal(''), z.literal('all')]).nullable().optional();
const optDate = z.union([f.dateYmd, z.literal('')]).nullable().optional();
const safeId = z.string().trim().regex(/^[A-Za-z0-9._-]{1,64}$/, 'Invalid identifier');

const slotSchema = z.object({
  day: optText(16, 'day').optional(),
  period: z.coerce.number().int().min(0).max(20).nullable().optional(),
  periodNumber: z.coerce.number().int().min(0).max(20).nullable().optional(),
  span: z.coerce.number().int().min(1).max(6).optional(),
  subject: optText(160, 'subject').optional(),
  subjectName: optText(160, 'subjectName').optional(),
  subjectCode: optText(64, 'subjectCode').optional(),
  subjectShortName: optText(64, 'subjectShortName').optional(),
  subjectId: optRef,
  teacher: optText(160, 'teacher').optional(),
  teacherName: optText(160, 'teacherName').optional(),
  teacherId: optRef,
  trackId: optText(64, 'trackId').optional(),
  teacherTrackId: optText(64, 'teacherTrackId').optional(),
  room: optText(120, 'room').optional(),
  hallNo: optText(64, 'hallNo').optional(),
  roomId: optRef,
  isLab: z.boolean().optional(),
  pinned: z.boolean().optional(),
  type: optText(32, 'type').optional(),
  kind: optText(32, 'kind').optional(),
  part: optText(32, 'part').optional(),
  isCombined: z.boolean().optional(),
  combinedWith: z.array(optText(64, 'combinedWith')).max(20).optional(),
  combinedClassNames: z.array(optText(64, 'combinedClassNames')).max(20).optional()
}).passthrough();

const coreCrudBody = z.object({
  classId: f.ref.nullable().optional(),
  className: optText(120, 'className').optional(),
  subjectId: f.ref.nullable().optional(),
  subjectName: optText(160, 'subjectName').optional(),
  activityId: f.ref.nullable().optional(),
  activityLabel: optText(120, 'activityLabel').optional(),
  teacherId: f.ref.nullable().optional(),
  trackId: optText(64, 'trackId').optional(),
  teacherName: optText(160, 'teacherName').optional(),
  day: f.weekday().optional(),
  start: f.timeHm.optional(),
  end: f.timeHm.optional(),
  periodNumber: z.coerce.number().int().min(0).max(20).nullable().optional(),
  type: optText(32, 'type').optional(),
  hallNo: optText(64, 'hallNo').optional(),
  isCombined: z.boolean().optional(),
  combinedClassNames: z.array(optText(64, 'combinedClassNames')).max(20).optional(),
  isDraft: z.boolean().optional()
}).passthrough();

const IPV4_OR_CIDR_RE = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\/(?:3[0-2]|[12]?\d))?$/;
const optIpOrCidr = z.string().trim().max(64, 'IP address must be at most 64 characters').refine(
  v => !v || IPV4_OR_CIDR_RE.test(v),
  { message: 'Enter a valid IP address, for example 192.168.10.1' }
);

const buildingBody = z.object({
  name: noControl(120, 'Block name').refine(v => !/[<>]/.test(v), { message: 'Block name cannot contain < or > characters' }),
  subName: optText(120, 'Subtitle').optional(),
  code: f.code(32),
  type: optText(32, 'Type').optional(),
  campus: optText(64, 'Campus').optional(),
  floors: z.coerce.number().int('Floors must be a whole number').min(1, 'Floors must be 1 or more').max(50, 'Floors must be 50 or less').optional(),
  ip: optIpOrCidr.optional(),
  status: z.enum(['Active', 'Inactive', 'Maintenance']).optional(),
  latitude: z.union([z.coerce.number().min(-90, 'Latitude must be between -90 and 90').max(90, 'Latitude must be between -90 and 90'), z.literal('')]).nullable().optional(),
  longitude: z.union([z.coerce.number().min(-180, 'Longitude must be between -180 and 180').max(180, 'Longitude must be between -180 and 180'), z.literal('')]).nullable().optional()
}).strict();

const buildingUpdateBody = buildingBody.partial();

const roomBody = z.object({
  hallNo: noControl(64, 'Hall number').refine(v => !/[<>]/.test(v), { message: 'Hall number cannot contain < or > characters' }),
  name: optText(120, 'Room name').optional(),
  category: optText(32, 'Category').optional(),
  type: optText(32, 'Type').optional(),
  capacity: z.coerce.number().int('Capacity must be a whole number').min(1, 'Capacity must be 1 or more').max(2000, 'Capacity must be 2000 or less'),
  buildingId: f.objectId,
  floor: z.coerce.number().int('Floor must be a whole number').min(0, 'Floor must be 0 or more').max(50, 'Floor must be 50 or less').optional(),
  status: optText(32, 'Status').optional(),
  deptId: optRef,
  ipAddress: optIpOrCidr.optional(),
  wifiSpeed: optText(64, 'Wi-Fi speed').optional(),
  mobileSpeed: optText(64, 'Mobile speed').optional(),
  incharge: z.union([
    optText(120, 'Incharge'),
    z.object({
      name: optText(120, 'Incharge name').optional(),
      email: optText(254, 'Incharge email').optional(),
      phone: optText(32, 'Incharge phone').optional()
    }).passthrough()
  ]).nullable().optional(),
  workstationsCount: z.coerce.number().int('Workstations must be a whole number').min(0, 'Workstations must be 0 or more').max(2000, 'Workstations must be 2000 or less').nullable().optional(),
  labStatus: optText(32, 'Lab status').optional(),
  latitude: z.union([z.coerce.number().min(-90, 'Latitude must be between -90 and 90').max(90, 'Latitude must be between -90 and 90'), z.literal('')]).nullable().optional(),
  longitude: z.union([z.coerce.number().min(-180, 'Longitude must be between -180 and 180').max(180, 'Longitude must be between -180 and 180'), z.literal('')]).nullable().optional(),
  locationAccuracy: z.union([z.coerce.number().min(0, 'Location accuracy must be 0 or more').max(10000, 'Location accuracy must be 10000 or less'), z.literal('')]).nullable().optional(),
  geofenceRadius: z.union([z.coerce.number().min(10, 'Geofence radius must be 10 or more').max(10000, 'Geofence radius must be 10000 or less'), z.literal('')]).nullable().optional()
}).passthrough();

const roomUpdateBody = roomBody.partial().extend({
  reason: f.reason.optional(),
  capacityChangeReason: f.reason.optional()
});

module.exports = {
  // SmartBoard pre-auth & auth
  'POST /boards/monitor-ticket': {},
  'POST /boards/self-register': {
    body: z.object({
      boardName: optText(120, 'boardName').optional(),
      telemetry: z.record(z.string().max(64), z.unknown()).optional()
    }).strict().optional()
  },
  'GET /boards/self-status': {
    query: z.object({ _t: optCacheBuster }).strict().optional()
  },
  'POST /boards/logout': {
    body: z.object({
      deviceId: z.union([safeId, z.literal('')]).optional()
    }).strict().optional()
  },
  'POST /boards/ws-ticket': {
    body: z.object({
      deviceId: z.union([safeId, z.literal('')]).optional(),
      boardApiKey: noControl(256, 'boardApiKey').optional(),
      loginCode: z.string().trim().regex(/^\d{6}$/, 'Login code must be 6 digits').optional(),
      key: noControl(256, 'key').optional()
    }).strict().optional()
  },
  'POST /boards/auth/handshake': {
    body: z.object({
      deviceId: safeId,
      boardApiKey: noControl(256, 'boardApiKey').optional(),
      loginCode: z.string().trim().regex(/^\d{6}$/, 'Login code must be 6 digits').optional(),
      clientInfo: z.record(z.string().max(64), z.unknown()).optional(),
      telemetry: z.record(z.string().max(64), z.unknown()).optional()
    }).strict().refine(b => Boolean(b.loginCode || b.boardApiKey), { message: '6-digit login code is required' })
  },
  'GET /boards/:id/context': {
    params: z.object({ id: safeId }).strict(),
    query: z.object({
      time: optText(64, 'time').optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /boards/pairing-code': {
    query: z.object({
      device: safeId.optional(),
      deviceId: safeId.optional(),
      _t: optCacheBuster
    }).strict()
  },

  // Core CRUD & Views
  'GET /master-data': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /': {
    query: z.object({ teacherId: f.ref.optional(), _t: optCacheBuster }).strict()
  },
  'POST /': { body: coreCrudBody },
  'PUT /:id': { params: z.object({ id: f.ref }).strict(), body: coreCrudBody },
  'DELETE /:id': { params: z.object({ id: f.ref }).strict() },

  'GET /slot-source': {
    query: z.object({
      env: f.enumOf(M.TimetableUserState, 'env').optional(),
      deptId: optRef,
      classId: optRef,
      _t: optCacheBuster
    }).strict()
  },
  'GET /section/:classId': {
    params: z.object({ classId: f.ref }).strict(),
    query: z.object({
      env: f.enumOf(M.TimetableUserState, 'env').optional(),
      date: f.dateYmd.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /section/:classId/substitution-overlay': {
    params: z.object({ classId: f.ref }).strict(),
    query: z.object({
      from: f.dateYmd.optional(),
      to: f.dateYmd.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'PUT /section/:classId/slot': {
    params: z.object({ classId: f.ref }).strict(),
    body: z.object({
      slotKey: noControl(32, 'slotKey'),
      payload: slotSchema.nullable().optional()
    }).strict()
  },
  'PUT /section/:classId': {
    params: z.object({ classId: f.ref }).strict(),
    body: z.object({
      slots: z.union([z.array(slotSchema).max(500), z.record(z.string().max(32), slotSchema)])
    }).strict()
  },
  'POST /check-conflicts': {
    query: z.object({ env: f.enumOf(M.TimetableUserState, 'env').optional() }).strict(),
    body: z.object({
      slots: z.union([z.array(slotSchema).max(500), z.record(z.string().max(32), slotSchema)]),
      ignoreId: optRef,
      classId: optRef,
      env: f.enumOf(M.TimetableUserState, 'env').optional()
    }).strict()
  },

  'GET /teachers/:id/availability': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'PUT /teachers/:id/availability': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      unavailable: z.array(optText(32, 'slot')).max(100).optional(),
      preferred: z.array(optText(32, 'slot')).max(100).optional(),
      maxPerDay: z.coerce.number().int().min(0).max(12).optional(),
      maxConsecutive: z.coerce.number().int().min(0).max(12).optional()
    }).strict()
  },

  'GET /timing-sets': { query: z.object({ _t: optCacheBuster }).strict() },

  // Buildings & Rooms
  'GET /buildings': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /buildings/:id': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /buildings': { body: buildingBody },
  'PUT /buildings/:id': { params: z.object({ id: f.ref }).strict(), body: buildingUpdateBody },
  'PATCH /buildings/:id/status': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ status: z.enum(['Active', 'Inactive', 'Maintenance']) }).strict()
  },
  'DELETE /buildings/:id': { params: z.object({ id: f.ref }).strict() },
  'DELETE /buildings/:id/floors/:floorNum': {
    params: z.object({ id: f.ref, floorNum: z.coerce.number().int().min(0).max(50) }).strict()
  },

  'GET /rooms/eligible': {
    query: z.object({
      slotType: optText(32, 'slotType').optional(),
      isLab: f.boolFromQuery.optional(),
      classId: optRef,
      _t: optCacheBuster
    }).strict()
  },
  'GET /lookups/rooms': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /rooms': {
    query: z.object({
      buildingId: optRef,
      category: optText(32, 'category').optional(),
      type: optText(32, 'type').optional(),
      floor: z.union([z.coerce.number().int().min(0).max(50), z.literal('')]).optional(),
      status: optText(32, 'status').optional(),
      deptId: optRef,
      search: f.search.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /rooms/:id': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /rooms': { body: roomBody },
  'PUT /rooms/:id': { params: z.object({ id: f.ref }).strict(), body: roomUpdateBody },
  'DELETE /rooms/:id': { params: z.object({ id: f.ref }).strict() },
  'POST /rooms/:id/bookings': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      title: noControl(120, 'title'),
      organizer: optText(120, 'organizer').optional(),
      date: f.dateYmd,
      startTime: f.timeHm,
      endTime: f.timeHm,
      notes: f.note.optional()
    }).strict()
  },
  'DELETE /rooms/:id/bookings/:bookingId': {
    params: z.object({ id: f.ref, bookingId: f.ref }).strict()
  },
  'GET /rooms/:id/capacity-history': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /rooms/:id/timetable-slots': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /rooms/:id/affected-slots': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'PATCH /rooms/:id/status': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      status: z.enum(['Active', 'Inactive', 'Maintenance']),
      reason: f.reason.optional(),
      alternativeRoomId: optRef
    }).strict()
  },
  'POST /rooms/:id/alternative': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      alternativeRoomId: f.ref,
      reason: f.reason.optional(),
      date: optDate
    }).strict()
  },

  // Smart Boards Admin
  'GET /boards': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /boards/:id': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /boards': {
    body: z.object({
      boardName: noControl(120, 'boardName'),
      deviceId: z.union([safeId, z.literal('')]).optional(),
      buildingId: optRef,
      roomId: optRef,
      status: f.enumOf(M.SmartBoard, 'status').optional(),
      firmwareVersion: optText(32, 'firmwareVersion').optional()
    }).strict()
  },
  'POST /boards/:id/token/regenerate': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      password: optText(128, 'password').optional(),
      boardApiKey: optText(256, 'boardApiKey').optional()
    }).strict().optional()
  },
  'PATCH /boards/:id/password': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      password: z.string().trim().regex(/^\d{6}$/, 'Board login code must be exactly 6 digits').optional(),
      loginCode: z.string().trim().regex(/^\d{6}$/, 'Board login code must be exactly 6 digits').optional(),
      boardApiKey: z.string().trim().regex(/^\d{6}$/, 'Board login code must be exactly 6 digits').optional()
    }).strict().refine(b => Boolean(b.loginCode || b.password || b.boardApiKey), { message: '6-digit login code is required' })
  },
  'PUT /boards/:id/password': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      password: z.string().trim().regex(/^\d{6}$/, 'Board login code must be exactly 6 digits').optional(),
      loginCode: z.string().trim().regex(/^\d{6}$/, 'Board login code must be exactly 6 digits').optional(),
      boardApiKey: z.string().trim().regex(/^\d{6}$/, 'Board login code must be exactly 6 digits').optional()
    }).strict().refine(b => Boolean(b.loginCode || b.password || b.boardApiKey), { message: '6-digit login code is required' })
  },
  'GET /boards/:id/telemetry': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /boards/broadcast': {
    body: z.object({
      scope: z.enum(['all', 'building', 'room']).default('all'),
      buildingId: z.union([f.ref, z.literal('')]).nullable().optional(),
      roomId: z.union([f.ref, z.literal('')]).nullable().optional(),
      label: z.string().trim().max(80).optional(),
      message: z.string().trim().max(500).optional(),
      category: z.enum(['announcement', 'alert', 'circular']).optional(),
      emergency: z.boolean().optional(),
      active: z.boolean().optional(),
      durationMin: z.coerce.number().int().min(1).max(240).optional()
    }).strict()
  },
  'POST /boards/bulk-command': {
    body: z.object({
      command: z.enum(['reload', 'resync', 'ping']),
      deviceIds: z.array(z.string().trim().min(1).max(64)).max(200).optional()
    }).strict()
  },
  'POST /boards/:id/temp-code': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      ttlMin: z.coerce.number().int().min(1).max(60).optional()
    }).strict().optional()
  },
  'POST /boards/faculty-prompt': {
    body: z.object({
      roomId: z.union([f.ref, z.literal('')]).nullable().optional(),
      classId: z.union([f.ref, z.literal('')]).nullable().optional(),
      message: z.string().trim().min(1).max(240),
      label: z.string().trim().max(60).optional(),
      durationMin: z.coerce.number().int().min(1).max(60).optional(),
      active: z.boolean().optional()
    }).strict()
  },
  'POST /boards/:id/command': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      command: noControl(64, 'command'),
      payload: z.record(z.string().max(64), z.unknown()).optional()
    }).strict()
  },
  'POST /boards/pair': {
    body: z.object({
      code: f.code(16),
      roomId: f.objectId,
      reason: f.reason.optional()
    }).strict()
  },
  'POST /boards/pair-by-code': {
    body: z.object({
      code: f.code(16),
      roomId: optRef,
      reason: f.reason.optional()
    }).strict()
  },
  'POST /boards/show-session': {
    body: z.object({
      sessionType: z.enum(['quickpass', 'scanlive', 'live']),
      sessionId: f.ref,
      roomId: optRef
    }).strict()
  },
  'POST /boards/wake-up': {
    body: z.object({
      roomId: optRef
    }).strict().optional()
  },
  'PUT /boards/:id': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      boardName: noControl(120, 'boardName').optional(),
      deviceId: z.union([safeId, z.literal('')]).optional(),
      buildingId: optRef,
      roomId: optRef,
      status: f.enumOf(M.SmartBoard, 'status').optional(),
      firmwareVersion: optText(32, 'firmwareVersion').optional(),
      boardApiKey: noControl(256, 'boardApiKey').optional(),
      password: noControl(256, 'password').optional(),
      reason: f.reason.optional()
    }).strict()
  },
  'POST /boards/:id/unlink': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ reason: f.reason.optional(), hard: z.boolean().optional(), soft: z.boolean().optional() }).strict().optional()
  },
  'POST /boards/:id/disconnect': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ reason: f.reason.optional() }).strict().optional()
  },
  'PATCH /boards/:id/status': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ status: f.enumOf(M.SmartBoard, 'status') }).strict()
  },
  'DELETE /boards/:id': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ reason: f.reason.optional() }).strict(),
    body: z.object({ reason: f.reason.optional() }).strict().optional()
  },

  'GET /facility-logs': {
    query: z.object({
      limit: z.coerce.number().int().min(1).max(200).optional(),
      entityType: optText(64, 'entityType').optional(),
      severity: z.enum(['info', 'warning', 'error', 'critical', 'all', '']).optional(),
      subType: optText(64, 'subType').optional(),
      before: optText(64, 'before').optional(),
      _t: optCacheBuster
    }).strict()
  },

  // Presets, Templates, Versions, Retired stubs
  'GET /layout-presets': { query: z.object({ _t: optCacheBuster }).strict() },
  'POST /layout-presets/seed': {},
  'POST /layout-presets': {
    body: z.object({
      name: noControl(120, 'name'),
      description: optText(500, 'description').optional(),
      timingSet: optText(32, 'timingSet').optional(),
      defaultLabDuration: z.coerce.number().int().min(1).max(6).optional(),
      workingDays: z.array(optText(16, 'day')).max(7).optional(),
      periods: z.coerce.number().int().min(1).max(20).optional(),
      days: z.array(optText(16, 'day')).max(7).optional(),
      timings: z.array(z.record(z.string().max(32), z.unknown())).max(20).optional(),
      isDefault: z.boolean().optional(),
      active: z.boolean().optional()
    }).strict()
  },
  'POST /layout-presets/:id/apply': { params: z.object({ id: f.ref }).strict() },
  'PUT /layout-presets/:id': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      name: noControl(120, 'name').optional(),
      description: optText(500, 'description').optional(),
      timingSet: optText(32, 'timingSet').optional(),
      defaultLabDuration: z.coerce.number().int().min(1).max(6).optional(),
      workingDays: z.array(optText(16, 'day')).max(7).optional(),
      periods: z.coerce.number().int().min(1).max(20).optional(),
      days: z.array(optText(16, 'day')).max(7).optional(),
      timings: z.array(z.record(z.string().max(32), z.unknown())).max(20).optional(),
      isDefault: z.boolean().optional(),
      active: z.boolean().optional()
    }).strict()
  },
  'DELETE /layout-presets/:id': { params: z.object({ id: f.ref }).strict() },
  'GET /semester-templates': {
    query: z.object({ classId: optRef, status: optText(32, 'status').optional(), _t: optCacheBuster }).strict()
  },
  'POST /semester-templates': {},
  'GET /semester-templates/:id': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'PUT /semester-templates/:id': { params: z.object({ id: f.ref }).strict() },
  'GET /semester-templates/:id/publish-preview': { params: z.object({ id: f.ref }).strict() },
  'POST /semester-templates/:id/publish': { params: z.object({ id: f.ref }).strict() },
  'POST /week-instances': {},
  'GET /overrides': {
    query: z.object({ classId: optRef, date: optDate, _t: optCacheBuster }).strict()
  },
  'POST /overrides': {},
  'GET /versions': {
    query: z.object({
      classId: optRef,
      semesterTemplateId: optRef,
      type: optText(32, 'type').optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /versions/:semesterTemplateId': {
    params: z.object({ semesterTemplateId: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /versions/:id/restore': { params: z.object({ id: f.ref }).strict() },
  'POST /save-development': {},
  'POST /save-production': {
    body: z.object({
      className: optText(120, 'className').optional(),
      classId: f.ref,
      slots: z.union([z.array(slotSchema).max(500), z.record(z.string().max(32), slotSchema)]),
      versionName: optText(120, 'versionName').optional(),
      notes: f.note.optional()
    }).strict()
  },

  // Retired verification-requests stubs
  'POST /verification-requests': {},
  'GET /verification-requests': {},
  'GET /verification-requests/:id/details': { params: z.object({ id: f.ref }).strict() },
  'POST /verification-requests/:id/review': { params: z.object({ id: f.ref }).strict() },
  'POST /verification-requests/:id/publish-all': { params: z.object({ id: f.ref }).strict() },
  'POST /verification-requests/:id/withdraw': { params: z.object({ id: f.ref }).strict() },
  'PATCH /verification-requests/:id': { params: z.object({ id: f.ref }).strict() },
  'POST /verification-requests/:id/reopen-edit': { params: z.object({ id: f.ref }).strict() },

  // Teacher Schedules, Substitutions, Analytics, Cockpit
  'GET /faculty-schedule': {
    query: z.object({
      env: f.enumOf(M.TimetableUserState, 'env').optional(),
      teacherName: f.search,
      _t: optCacheBuster
    }).strict()
  },
  'GET /class-notice': {
    query: z.object({
      classId: optRef,
      date: optDate,
      _t: optCacheBuster
    }).strict()
  },
  'GET /my-timetable': {
    query: z.object({ teacherTrackId: optRef, teacherId: optRef.optional(), _t: optCacheBuster }).strict()
  },
  'GET /my-schedule': {
    query: z.object({
      teacherTrackId: optRef,
      teacherId: optRef.optional(),
      from: optDate,
      to: optDate,
      _t: optCacheBuster
    }).strict()
  },
  'GET /saturday-planner': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'PUT /saturday-planner': {
    body: z.object({
      mode: z.enum(['rotation', 'fixed', 'makeup', 'choice', 'Mode 1', 'Mode 2']).optional(),
      fixedWeekday: z.enum(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']).optional(),
      dates: z.record(z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.string().trim().min(3)).optional()
    }).strict()
  },
  'GET /free-room-slots': {
    query: z.object({
      env: f.enumOf(M.TimetableUserState, 'env').optional(),
      deptId: optRef,
      roomName: optText(120, 'roomName').optional(),
      timingSetCode: optText(32, 'timingSetCode').optional(),
      span: z.coerce.number().int().min(1).max(6).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /substitutions': {
    query: z.object({ includeCancelled: f.boolFromQuery.optional(), _t: optCacheBuster }).strict()
  },
  'POST /substitutions': {
    body: z.object({
      classId: optRef,
      className: optText(120, 'className').optional(),
      subjectId: optRef,
      subjectName: optText(160, 'subjectName').optional(),
      date: optDate,
      period: f.period.optional(),
      periodNumber: f.period.optional(),
      slot: optText(32, 'slot').optional(),
      reason: f.reason.optional(),
      proposedTeacherId: optRef,
      proposedTeacherName: optText(120, 'proposedTeacherName').optional(),
      day: optText(16, 'day').optional(),
      deptId: optRef
    }).strict()
  },
  'PUT /substitutions/:id/:decision': {
    params: z.object({ id: f.ref, decision: z.enum(['approve', 'reject']) }).strict()
  },
  'GET /exports/:type': {
    params: z.object({ type: f.code(32) }).strict(),
    query: z.object({
      env: f.enumOf(M.TimetableUserState, 'env').optional(),
      deptId: optRef,
      classId: optRef,
      _t: optCacheBuster
    }).strict()
  },
  'GET /free-teachers': {
    query: z.object({
      date: optDate,
      env: f.enumOf(M.TimetableUserState, 'env').optional(),
      deptId: optRef,
      excludeSelf: f.boolFromQuery.optional(),
      excludeTeacherTrackId: optRef,
      excludeTeacherId: optRef,
      excludeTeacherName: optText(120, 'excludeTeacherName').optional(),
      day: optText(16, 'day').optional(),
      periodNumber: f.period.optional(),
      period: f.period.optional(),
      span: z.coerce.number().int().min(1).max(6).optional(),
      duration: z.coerce.number().int().min(1).max(6).optional(),
      timingSetCode: optText(32, 'timingSetCode').optional(),
      classId: optRef,
      search: f.search.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /substitutions-and-leaves': {
    query: z.object({
      classId: optRef,
      className: optText(120, 'className').optional(),
      date: optDate,
      _t: optCacheBuster
    }).strict()
  },
  'POST /assign-substitute': {
    body: z.object({
      classId: optRef,
      className: optText(120, 'className').optional(),
      date: optDate,
      day: optText(16, 'day').optional(),
      period: f.period,
      originalTeacher: optText(120, 'originalTeacher').optional(),
      substituteTeacher: noControl(120, 'substituteTeacher'),
      substituteTeacherId: optRef,
      subject: optText(160, 'subject').optional(),
      room: optText(64, 'room').optional(),
      reason: f.reason.optional()
    }).strict()
  },
  'DELETE /assign-substitute/:id': { params: z.object({ id: f.ref }).strict() },
  'GET /academic-calendar-stats': {
    query: z.object({
      classId: optRef,
      startDate: optDate,
      endDate: optDate,
      _t: optCacheBuster
    }).strict()
  },
  'GET /resolve/:classId/:date': {
    params: z.object({ classId: f.ref, date: f.dateYmd }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /class-attendance-analytics': {
    query: z.object({
      days: z.coerce.number().int().min(1).max(365).optional(),
      classId: optRef,
      subjectId: optRef,
      _t: optCacheBuster
    }).strict()
  },
  'GET /dashboard-cockpit': {
    query: z.object({
      date: optDate,
      deptId: optRef,
      env: f.enumOf(M.TimetableUserState, 'env').optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /dashboard/nudge-attendance': {
    body: z.object({
      className: optText(120, 'className').optional(),
      period: f.period.optional(),
      teacherTrackId: f.ref,
      subject: optText(160, 'subject').optional(),
      teacherName: optText(120, 'teacherName').optional()
    }).strict()
  },
  'POST /dashboard/quick-assign-substitute': {
    body: z.object({
      date: optDate,
      periodNumber: f.period,
      classId: optRef,
      className: optText(120, 'className').optional(),
      originalTeacherId: optRef,
      originalTeacherName: optText(120, 'originalTeacherName').optional(),
      substituteTeacherId: optRef,
      substituteTeacherName: optText(120, 'substituteTeacherName').optional(),
      subject: optText(160, 'subject').optional(),
      room: optText(64, 'room').optional(),
      reason: f.reason.optional()
    }).strict()
  },
  'POST /dashboard/emergency-reassign-room': {
    body: z.object({
      date: optDate,
      periodNumber: f.period,
      classId: optRef,
      className: optText(120, 'className').optional(),
      fromRoom: optText(64, 'fromRoom').optional(),
      toRoom: noControl(64, 'toRoom'),
      reason: f.reason.optional()
    }).strict()
  },
  'POST /production-shares': {
    body: z.object({
      classId: f.ref,
      userId: optRef.optional(),
      toDeptId: optRef.optional(),
      expiresAt: shareDate.optional(),
      endDate: shareDate.optional(),
      note: f.note.optional()
    }).strict()
  },
  'GET /production-shares': {
    query: z.object({
      classId: optRef.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'DELETE /production-shares/:id': {
    params: z.object({
      id: f.ref
    }).strict()
  }
};
