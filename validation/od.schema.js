'use strict';

const { z } = require('zod');
const f = require('./fields');
const { noControl, optText, optCacheBuster } = require('./attendance.common');

const urlOpt = z.string().trim().max(512)
  .refine(v => !/[\u0000-\u001F\u007F]/.test(v) && (!v || /^https?:\/\//i.test(v)), {
    message: 'Invalid URL'
  });

const odEvidenceItem = z.object({
  driveFileId: noControl(128, 'driveFileId').optional(),
  webViewLink: urlOpt.optional(),
  fileName: optText(200, 'fileName').optional(),
  type: optText(64, 'type').optional(),
  uploadedAt: noControl(64, 'uploadedAt').optional()
}).passthrough();

const odMemberItem = z.object({
  studentTrackId: f.ref,
  studentName: optText(100, 'studentName').optional(),
  studentRegNo: optText(32, 'studentRegNo').optional(),
  className: optText(80, 'className').optional(),
  deptCode: optText(16, 'deptCode').optional()
}).passthrough();

const odRequestBody = {
  eventId: f.ref.nullable().optional(),
  eventName: noControl(200, 'eventName'),
  organizer: optText(200, 'organizer').optional(),
  type: optText(64, 'type').optional(),
  subType: optText(64, 'subType').optional(),
  level: optText(64, 'level').optional(),
  mode: z.enum(['online', 'offline', 'hybrid', 'Online', 'Offline', 'Hybrid', '']).optional(),
  hostCollege: optText(200, 'hostCollege').optional(),
  city: optText(100, 'city').optional(),
  venue: optText(200, 'venue').optional(),
  websiteUrl: urlOpt.optional(),
  startDate: f.dateYmd,
  endDate: f.dateYmd,
  description: f.note.optional(),
  mentorTrackId: f.ref,
  coverage: optText(32, 'coverage').optional(),
  periods: z.array(f.period).max(12).optional(),
  evidence: z.array(odEvidenceItem).max(20).optional(),
  substituteRepId: f.ref.nullable().optional(),
  requestPrincipal: z.boolean().optional()
};

module.exports = {
  'GET /events': {
    query: z.object({
      q: f.search.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /events': {
    body: z.object({
      name: noControl(200, 'name'),
      organizer: optText(200, 'organizer').optional(),
      type: optText(64, 'type').optional(),
      subType: optText(64, 'subType').optional(),
      level: optText(64, 'level').optional(),
      mode: z.enum(['online', 'offline', 'hybrid', 'Online', 'Offline', 'Hybrid', '']).optional(),
      hostCollege: optText(200, 'hostCollege').optional(),
      city: optText(100, 'city').optional(),
      venue: optText(200, 'venue').optional(),
      websiteUrl: urlOpt.optional(),
      startDate: f.dateYmd,
      endDate: f.dateYmd,
      description: f.note.optional()
    }).strict()
  },
  'GET /me': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /mentors': {
    query: z.object({
      deptId: f.ref.optional(),
      department: optText(100, 'department').optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /': { body: z.object(odRequestBody).strict() },
  'POST /:id/cancel': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ reason: f.reason.optional() }).strict()
  },
  'PUT /:id': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      ...odRequestBody,
      eventName: noControl(200, 'eventName').optional(),
      startDate: f.dateYmd.optional(),
      endDate: f.dateYmd.optional(),
      mentorTrackId: f.ref.optional()
    }).strict()
  },
  'GET /pending': {
    query: z.object({
      type: z.enum(['all', 'mentor', 'advisor', 'hod', 'principal']).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /students-search': {
    query: z.object({
      q: z.string().trim().min(1).max(64).refine(v => !/[\u0000-\u001F\u007F]/.test(v)).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /:id': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /:id/approve': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ remarks: f.note.optional(), comments: f.note.optional() }).strict()
  },
  'POST /:id/reject': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ reason: f.reason.optional(), remarks: f.note.optional() }).strict()
  },
  'POST /:id/return': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ remarks: f.note.optional(), reason: f.reason.optional(), comments: f.note.optional() }).strict()
  },
  'POST /:id/request-principal': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ remarks: f.note.optional() }).strict()
  },
  'POST /group': {
    body: z.object({
      eventId: f.ref.nullable().optional(),
      eventName: noControl(200, 'eventName'),
      organizer: optText(200, 'organizer').optional(),
      type: optText(64, 'type').optional(),
      subType: optText(64, 'subType').optional(),
      level: optText(64, 'level').optional(),
      mode: optText(32, 'mode').optional(),
      hostCollege: optText(200, 'hostCollege').optional(),
      city: optText(100, 'city').optional(),
      venue: optText(200, 'venue').optional(),
      startDate: f.dateYmd,
      endDate: f.dateYmd,
      description: f.note.optional(),
      mentorTrackId: f.ref.optional(),
      coverage: optText(32, 'coverage').optional(),
      periods: z.array(f.period).max(12).optional(),
      studentTrackIds: z.array(f.ref).max(200).optional(),
      students: z.array(f.ref).max(200).optional(),
      event: z.object({}).passthrough().optional(),
      dates: z.array(f.dateYmd).max(60).optional(),
      reason: f.reason.optional()
    }).strict()
  },
  'POST /group-invite': {
    body: z.object({
      teamHeadTrackId: f.ref,
      eventName: noControl(200, 'eventName'),
      notes: f.note.optional()
    }).strict()
  },
  'GET /group-invites/my-invites': { query: z.object({ _t: optCacheBuster }).strict() },
  'POST /group-invites/:id/student-submit': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      eventDetails: z.object({
        name: noControl(200, 'eventDetails.name').optional(),
        type: optText(64).optional(),
        level: optText(64).optional(),
        startDate: f.dateYmd.optional(),
        endDate: f.dateYmd.optional(),
        venue: optText(200).optional(),
        hostCollege: optText(200).optional(),
        description: f.note.optional()
      }).passthrough(),
      members: z.array(odMemberItem).max(100).optional(),
      notes: f.note.optional()
    }).strict()
  },
  'GET /group-invites/teacher-queue': { query: z.object({ _t: optCacheBuster }).strict() },
  'POST /group-invites/:id/faculty-finalize': {
    params: z.object({ id: f.ref }).strict()
  },
  'POST /upload-evidence': {
    body: z.object({
      odTrackId: f.ref.optional(),
      requestId: f.ref.optional(),
      id: f.ref.optional(),
      dept: optText(100).optional(),
      deptCode: f.deptCode.optional(),
      class: optText(80).optional(),
      className: optText(80).optional(),
      studentTrackId: f.ref.optional()
    }).strict()
  },
  'POST /:id/outcome': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      primaryOutcome: optText(200, 'primaryOutcome').optional(),
      webViewLink: urlOpt.optional(),
      fileName: optText(200, 'fileName').optional()
    }).strict().optional()
  },
  'POST /:id/verify': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      status: z.enum(['verified', 'rejected', 'pending', 'Verified', 'Rejected']),
      comment: f.note.optional()
    }).strict()
  },
  'GET /retro-claims': {
    query: z.object({
      status: z.enum(['all', 'pending', 'approved', 'rejected', 'cancelled']).optional(),
      claimType: z.enum(['all', 'OD', 'MEDICAL']).optional(),
      deptCode: f.deptCode.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /retro-claims': {
    body: z.object({
      claimType: z.enum(['OD', 'MEDICAL']).default('OD'),
      title: noControl(160, 'title'),
      organizerOrDoctor: optText(160, 'organizerOrDoctor').optional(),
      remarks: optText(1000, 'remarks').optional(),
      evidenceUrl: urlOpt.optional(),
      startDate: f.dateYmd,
      endDate: f.dateYmd,
      periodNumbers: z.array(f.period).max(12).optional(),
      classId: f.ref.optional(),
      studentIdentifiers: z.array(noControl(64, 'studentIdentifier')).max(150).optional()
    }).strict()
  },
  'GET /retro-claims/:id/preview': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /retro-claims/:id/approve': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ remarks: f.note.optional() }).strict()
  },
  'POST /retro-claims/:id/reject': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ remarks: f.note.optional(), reason: f.reason.optional() }).strict()
  },
  'POST /:id/reject-approved': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ dryRun: f.boolFromQuery.optional() }).strict(),
    body: z.object({
      dates: z.array(f.dateYmd).max(60).optional(),
      periods: z.array(f.period).max(12).optional(),
      reason: f.reason.optional()
    }).strict()
  }
};
