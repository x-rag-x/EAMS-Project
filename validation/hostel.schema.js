'use strict';

const { z } = require('zod');
const f = require('./fields');
const M = require('../models');
const {
  noControl,
  deviceId,
  optLat,
  optLng,
  optCacheBuster
} = require('./attendance.common');

const isoOrDateStr = (label) => z.string().trim().min(1, `${label} is required`).max(64, `${label} is too long`)
  .refine(v => !/[\u0000-\u001F\u007F]/.test(v), { message: `${label} contains control characters` })
  .refine(v => !isNaN(Date.parse(v)), { message: `${label} must be a valid date/datetime` });

const bedSchema = z.string().trim().min(1, 'bed is required').max(16, 'bed is too long')
  .regex(/^[A-Za-z0-9_-]+$/, 'Invalid bed identifier');

const geofenceSchema = z.object({
  lat: optLat,
  lng: optLng,
  radiusM: z.coerce.number().finite().min(10).max(10000).optional()
}).strict();

const rollCallStatus = f.enumOf(M.HostelAttendance, 'status');

const leaveStatus = z.enum([
  'pending_parent_call',
  'pending_warden',
  'pending_advisor',
  'approved',
  'rejected',
  'cancelled',
  'out',
  'returned',
  'overdue',
  'all'
]);

module.exports = {
  'GET /setup/hostels': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /setup/hostels': {
    body: z.object({
      code: z.string().trim().toUpperCase().pipe(f.code(24)),
      name: f.name,
      gender: f.enumOf(M.Hostel, 'gender'),
      geofence: geofenceSchema.optional(),
      curfew: f.timeHm.optional()
    }).strict()
  },
  'PUT /setup/hostels/:id': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({
      name: f.name.optional(),
      geofence: geofenceSchema.optional(),
      curfew: f.timeHm.optional(),
      status: f.enumOf(M.Hostel, 'status').optional()
    }).strict()
  },
  'GET /setup/blocks': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /setup/blocks': {
    body: z.object({
      hostelId: f.objectId,
      code: z.string().trim().toUpperCase().pipe(f.code(24)),
      name: f.name,
      floors: z.coerce.number().int().min(1).max(30).optional(),
      wardenTrackId: f.ref.nullable().optional()
    }).strict()
  },
  'PUT /setup/blocks/:id': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({
      name: f.name.optional(),
      floors: z.coerce.number().int().min(1).max(30).optional(),
      wardenTrackId: f.ref.nullable().optional()
    }).strict()
  },
  'POST /setup/rooms/generate': {
    body: z.object({
      blockId: f.objectId,
      floors: z.coerce.number().int().min(1).max(30),
      roomsPerFloor: z.coerce.number().int().min(1).max(200),
      bedsPerRoom: z.coerce.number().int().min(1).max(6).optional(),
      startFloor: z.coerce.number().int().min(0).max(30).optional()
    }).strict()
  },
  'POST /setup/new-year': {
    body: z.object({
      newAcademicYear: f.academicYear
    }).strict()
  },
  'GET /setup/wardens': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /rooms/free': {
    query: z.object({
      blockId: f.objectId.optional(),
      floor: z.coerce.number().int().min(0).max(30).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /my-room': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /allocations': {
    body: z.object({
      roomId: f.objectId,
      bed: bedSchema,
      academicYear: f.academicYear.optional()
    }).strict()
  },
  'GET /allocations': {
    query: z.object({
      status: z.enum(['pending', 'approved', 'rejected', 'vacated', 'all']).optional(),
      blockId: f.objectId.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /allocations/:id/approve': {
    params: z.object({ id: f.objectId }).strict()
  },
  'POST /allocations/:id/reject': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({ reason: f.reason.optional() }).strict()
  },
  'POST /allocations/move': {
    body: z.object({
      studentTrackId: f.ref,
      newRoomId: f.objectId,
      newBed: bedSchema,
      reason: f.reason.optional()
    }).strict()
  },
  'GET /rollcalls/today': {
    query: z.object({
      blockId: f.objectId.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /rollcalls/:id/open': {
    params: z.object({ id: f.objectId }).strict()
  },
  'POST /rollcalls/:id/close': {
    params: z.object({ id: f.objectId }).strict()
  },
  'POST /rollcalls/:id/verify': {
    params: z.object({ id: f.objectId }).strict()
  },
  'GET /rollcalls/:id/sheet': {
    params: z.object({ id: f.objectId }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /rollcalls/:id/qr': {
    params: z.object({ id: f.objectId }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /rollcalls/:id/mark': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({
      items: z.array(z.object({
        studentTrackId: f.ref,
        status: rollCallStatus,
        note: f.note.optional(),
        lateMinutes: z.coerce.number().int().min(0).max(1440).optional()
      }).strict()).min(1).max(500)
    }).strict()
  },
  'POST /rollcalls/:id/parent-call': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({
      studentTrackId: f.ref,
      outcome: f.enumOf(M.HostelAttendance, 'parentCall.status'),
      number: z.union([f.phone, z.literal('')]).optional(),
      note: f.note.optional()
    }).strict()
  },
  'POST /checkin': {
    body: z.object({
      token: z.string().trim().min(1, 'token is required').max(128).regex(/^[A-Za-z0-9._-]+$/, 'Invalid token'),
      deviceId: deviceId.optional(),
      lat: optLat,
      lng: optLng
    }).strict()
  },
  'POST /movement': {
    body: z.object({
      direction: f.enumOf(M.MovementEvent, 'direction'),
      leaveId: f.objectId,
      lat: optLat,
      lng: optLng,
      deviceId: deviceId.optional()
    }).strict()
  },
  'POST /device/bind': {
    body: z.object({
      deviceId: z.string().trim().regex(/^[A-Za-z0-9_.-]{1,128}$/, 'Invalid deviceId'),
      label: f.name.optional()
    }).strict()
  },
  'POST /devices/:id/approve': {
    params: z.object({ id: f.objectId }).strict()
  },
  'POST /leaves': {
    body: z.object({
      type: f.enumOf(M.HostelLeave, 'type'),
      from: isoOrDateStr('from'),
      to: isoOrDateStr('to'),
      destination: noControl(200, 'destination'),
      reason: f.reason
    }).strict()
  },
  'GET /leaves': {
    query: z.object({
      status: leaveStatus.optional(),
      studentTrackId: f.ref.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /leaves/:id/approve': {
    params: z.object({ id: f.objectId }).strict()
  },
  'POST /leaves/:id/reject': {
    params: z.object({ id: f.objectId }).strict(),
    body: z.object({ reason: f.reason.optional() }).strict()
  },
  'GET /reports/night': {
    query: z.object({
      date: f.dateYmd.optional(),
      blockId: f.objectId.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /summary': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /cross-checks': {
    query: z.object({
      date: f.dateYmd.optional(),
      _t: optCacheBuster
    }).strict()
  }
};
