'use strict';

const { z } = require('zod');
const f = require('./fields');
const M = require('../models');
const { noControl, optText, optCacheBuster } = require('./attendance.common');

const urlOpt = z.string().trim().max(512)
  .refine(v => !/[\u0000-\u001F\u007F]/.test(v) && (!v || /^https?:\/\//i.test(v)), {
    message: 'Must be an http/https URL'
  });

const evidenceItemSchema = z.object({
  driveFileId: noControl(128, 'driveFileId').optional(),
  webViewLink: urlOpt.optional(),
  fileName: optText(200, 'fileName').optional(),
  type: optText(64, 'type').optional(),
  uploadedAt: noControl(64, 'uploadedAt').optional()
}).passthrough();

module.exports = {
  'POST /log': {
    body: z.object({
      studentTrackId: f.ref.optional(),
      studentRegNo: f.regNo.optional(),
      eventId: f.ref.optional(),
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
      mentorTrackId: f.ref.optional(),
      outcome: optText(200, 'outcome').optional(),
      evidence: z.array(evidenceItemSchema).max(20).optional()
    }).strict()
  },
  'GET /me': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /student/:trackId': {
    params: z.object({ trackId: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /events': {
    query: z.object({
      q: f.search.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /events/:id': {
    params: z.object({ id: f.objectId }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /tracker': {
    query: z.object({
      deptId: z.union([z.literal('all'), f.ref]).optional(),
      deptCode: z.union([z.literal('all'), f.deptCode]).optional(),
      year: z.union([z.literal('all'), z.coerce.number().int().min(1).max(6), f.enumOf(M.SemesterSubjectSet, 'year')]).optional(),
      section: optText(16, 'section').optional(),
      type: z.union([z.literal('all'), optText(64, 'type')]).optional(),
      level: z.union([z.literal('all'), optText(64, 'level')]).optional(),
      status: z.union([z.literal('all'), optText(32, 'status')]).optional(),
      verification: z.union([z.literal('all'), optText(32, 'verification')]).optional(),
      outcome: z.union([z.literal('all'), optText(64, 'outcome')]).optional(),
      search: f.search.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /tracker/export.csv': {
    query: z.object({
      deptCode: z.union([z.literal('all'), f.deptCode]).optional(),
      year: z.union([z.literal('all'), z.coerce.number().int().min(1).max(6), f.enumOf(M.SemesterSubjectSet, 'year')]).optional(),
      section: optText(16, 'section').optional(),
      type: z.union([z.literal('all'), optText(64, 'type')]).optional(),
      level: z.union([z.literal('all'), optText(64, 'level')]).optional(),
      token: noControl(2048, 'token').optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /score': {
    query: z.object({
      studentTrackId: f.ref.optional(),
      draft: f.boolFromQuery.optional(),
      _t: optCacheBuster
    }).strict()
  }
};
