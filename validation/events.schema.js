'use strict';

const { z } = require('zod');
const f = require('./fields');

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const key = z.string().trim().min(1).max(32).regex(/^[A-Za-z0-9_-]+$/);
const shortStr = (max = 120) => z.string().trim().max(max);
const oid = z.string().trim().regex(/^[a-fA-F0-9]{24}$/);

const classRuleSchema = z.object({
  mode: z.enum(['run', 'cancel']).default('run'),
  all: z.boolean().optional(),
  deptCodes: z.array(shortStr(64)).max(100).optional(),
  years: z.array(z.number().int().min(1).max(6)).max(20).optional(),
  classIds: z.array(shortStr(64)).max(500).optional(),
  periods: z.array(z.number().int().min(1).max(9)).max(20).optional()
}).strict();

const blockSchema = z.object({
  key: key.optional(),
  name: shortStr(120).min(1),
  venue: shortStr(160).optional(),
  afterHours: z.boolean().optional(),
  dates: z.array(ymd).max(200),
  coverage: z.enum(['full_day', 'fn', 'an', 'periods']).default('full_day'),
  periods: z.array(z.number().int().min(1).max(9)).max(20).optional(),
  classRule: classRuleSchema.optional()
}).strict();

const groupSchema = z.object({
  key: key.optional(),
  name: shortStr(120).min(1),
  roleId: oid.nullable().optional(),
  fromRegistration: z.boolean().optional()
}).strict();

const helperSchema = z.object({
  kind: z.enum(['student', 'teacher']),
  trackId: shortStr(64).min(1),
  name: shortStr(120).optional(),
  can: z.array(z.enum(['checkin', 'registrations'])).max(5).optional(),
  blockKeys: z.array(key).max(100).optional()
}).strict();

const gridCellSchema = z.object({ groupKey: key, blockKey: key }).strict();

const listKinds = z.enum(['type', 'category', 'subCategory', 'level', 'role']);

module.exports = {
  'GET /options': { query: z.object({}).strict() },
  'POST /poster': { body: z.object({}).strict().optional() },
  'GET /poster/:fileId': { query: z.object({}).strict() },
  'GET /lists': {
    query: z.object({
      kind: listKinds.optional(),
      includeHidden: z.enum(['0', '1', 'true', 'false']).optional(),
      parentId: oid.optional()
    }).strict()
  },
  'POST /lists': {
    body: z.object({
      kind: listKinds,
      name: shortStr(120).min(1),
      parentId: oid.nullable().optional()
    }).strict()
  },
  'PUT /lists/:id': {
    body: z.object({
      name: shortStr(120).min(1).optional(),
      hidden: z.boolean().optional(),
      mergeIntoId: oid.optional()
    }).strict()
  },
  'GET /': {
    query: z.object({
      scope: z.enum(['mine', 'dept', 'upcoming', 'student']).optional(),
      status: z.enum(['draft', 'pending', 'approved', 'returned', 'rejected', 'cancelled', 'completed']).optional()
    }).strict()
  },
  'POST /': {
    body: z.object({
      name: shortStr(160).min(1),
      description: shortStr(4000).optional(),
      venue: shortStr(200).optional(),
      posterFileId: shortStr(128).optional(),
      collegeWide: z.boolean().optional(),
      hostDepts: z.array(shortStr(64)).max(50).optional(),
      typeId: oid.nullable().optional(),
      categoryId: oid.nullable().optional(),
      subCategoryId: oid.nullable().optional(),
      levelId: oid.nullable().optional(),
      helpers: z.array(helperSchema).max(200).optional(),
      blocks: z.array(blockSchema).max(100).optional(),
      groups: z.array(groupSchema).max(100).optional(),
      grid: z.array(gridCellSchema).max(2000).optional()
    }).strict()
  },
  'PUT /:id': {
    body: z.object({
      revision: z.number().int().min(1).optional(),
      name: shortStr(160).min(1).optional(),
      description: shortStr(4000).optional(),
      venue: shortStr(200).optional(),
      posterFileId: shortStr(128).optional(),
      collegeWide: z.boolean().optional(),
      hostDepts: z.array(shortStr(64)).max(50).optional(),
      typeId: oid.nullable().optional(),
      categoryId: oid.nullable().optional(),
      subCategoryId: oid.nullable().optional(),
      levelId: oid.nullable().optional(),
      helpers: z.array(helperSchema).max(200).optional(),
      blocks: z.array(blockSchema).max(100).optional(),
      groups: z.array(groupSchema).max(100).optional(),
      grid: z.array(gridCellSchema).max(2000).optional()
    }).strict()
  },
  'POST /:id/members': {
    body: z.object({
      groupKey: key,
      members: z.array(z.object({
        kind: z.enum(['student', 'teacher']).default('student'),
        trackId: shortStr(64).min(1),
        skipDates: z.array(ymd).max(200).optional()
      }).strict()).min(1).max(500)
    }).strict()
  },
  'POST /:id/members/resolve': {
    body: z.object({
      regNos: z.array(shortStr(64)).min(1).max(500)
    }).strict()
  },
  'GET /teachers/availability': {
    query: z.object({
      dates: shortStr(2000).min(1),
      coverage: z.enum(['full_day', 'fn', 'an', 'periods']).optional(),
      periods: shortStr(100).optional(),
      q: f.search.optional()
    }).strict()
  },
  'POST /:id/decide': {
    body: z.object({
      decision: z.enum(['approve', 'return', 'reject']),
      note: shortStr(1000).optional(),
      revision: z.number().int().min(1).optional(),
      slots: z.array(z.object({
        slotId: oid,
        action: z.enum(['cancel', 'substitute', 'open']),
        substituteTrackId: shortStr(64).optional()
      }).strict()).max(500).optional()
    }).strict()
  },
  'POST /:id/cancel': {
    body: z.object({ note: shortStr(1000).optional() }).strict()
  },
  'PUT /:id/slots/:slotId': {
    body: z.object({
      action: z.enum(['cancel', 'substitute', 'open']),
      substituteTrackId: shortStr(64).optional()
    }).strict()
  },
  'POST /:id/slots/:slotId/refuse': {
    body: z.object({ reason: shortStr(500).min(1) }).strict()
  },
  'POST /:id/checkin': {
    body: z.object({
      blockKey: key,
      date: ymd,
      studentTrackId: shortStr(64).min(1),
      state: z.enum(['in', 'absent']),
      via: z.enum(['list', 'qr', 'code', 'approval']).optional(),
      clientId: shortStr(128).optional()
    }).strict()
  },
  'POST /checkin/scan': {
    body: z.object({
      eventTrackId: shortStr(64).min(1),
      blockKey: key,
      date: ymd,
      qrToken: shortStr(256).optional(),
      code: shortStr(16).optional()
    }).strict()
  },
  'PUT /:id/form': {
    body: z.object({
      open: z.boolean(),
      closesAt: z.string().nullable().optional(),
      groupKey: key.optional(),
      seats: z.number().int().min(0).max(10000).optional(),
      teamMin: z.number().int().min(1).max(50).optional(),
      teamMax: z.number().int().min(1).max(50).optional(),
      deptCodes: z.array(shortStr(64)).max(100).optional(),
      years: z.array(z.number().int().min(1).max(6)).max(20).optional(),
      classIds: z.array(shortStr(64)).max(500).optional(),
      questions: z.array(z.object({
        key: key.optional(),
        label: shortStr(200).min(1),
        type: z.enum(['short', 'long', 'single', 'multi', 'number', 'bool', 'file']),
        required: z.boolean().optional(),
        options: z.array(shortStr(120)).max(50).optional()
      }).strict()).max(50).optional()
    }).strict()
  },
  'POST /:id/register': {
    body: z.object({
      answers: z.array(z.any()).max(100).optional(),
      teamName: shortStr(120).optional(),
      inviteRegNos: z.array(shortStr(64)).max(50).optional()
    }).strict()
  },
  'POST /:id/copy': {
    body: z.object({ newFirstDate: ymd.optional() }).strict()
  },
  'GET /:id': { query: z.object({}).strict() },
  'DELETE /:id/members/:memberId': { query: z.object({}).strict() },
  'POST /:id/preview': { body: z.object({}).strict().optional() },
  'POST /:id/submit': { body: z.object({}).strict().optional() },
  'POST /:id/withdraw': { body: z.object({}).strict().optional() },
  'POST /:id/retry-apply': { body: z.object({}).strict().optional() },
  'GET /:id/slots/:slotId/candidates': { query: z.object({}).strict() },
  'GET /:id/checkin/roster': { query: z.object({ blockKey: key, date: ymd.optional() }).strict() },
  'GET /:id/checkin/qr': { query: z.object({ blockKey: key, date: ymd.optional() }).strict() },
  'DELETE /:id/register': { query: z.object({}).strict() },
  'GET /:id/registrations': { query: z.object({ format: z.enum(['json', 'csv']).optional() }).strict() },
  'GET /:id/report': { query: z.object({}).strict() },
  'POST /:id/outcomes': {
    body: z.object({
      groupKey: key.optional(),
      studentTrackId: shortStr(64).optional(),
      outcome: shortStr(64).min(1),
      fileId: shortStr(128).optional(),
      fileName: shortStr(200).optional()
    }).strict()
  }
};
