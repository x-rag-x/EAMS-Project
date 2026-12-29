'use strict';

const { z } = require('zod');
const f = require('./fields');
const M = require('../models');
const { noControl, optText, optCacheBuster } = require('./attendance.common');

const optRef = z.union([f.ref, z.literal(''), z.literal('all')]).nullable().optional();
const wsIdParams = z.object({ id: f.ref }).strict();
const wsDraftParams = z.object({ workspaceId: f.ref, draftId: f.ref }).strict();
const wsVersionParams = z.object({ id: f.ref, versionId: f.ref }).strict();
const wsDraftVersionParams = z.object({ workspaceId: f.ref, draftId: f.ref, versionId: f.ref }).strict();
const seqSchema = z.coerce.number().int().min(1).max(1000000);
const wsSeqParams = z.object({ id: f.ref, seq: seqSchema }).strict();
const wsDraftSeqParams = z.object({ workspaceId: f.ref, draftId: f.ref, seq: seqSchema }).strict();

const isoOrTs = z.union([
  z.string().trim().min(4).max(64).refine(v => {
    if (/[\u0000-\u001F\u007F]/.test(v)) return false;
    if (/^\d{4}-\d{2}-\d{2}/.test(v) && !f.isRealYmdDate(v.slice(0, 10))) return false;
    return !Number.isNaN(Date.parse(v));
  }, { message: 'Invalid date/timestamp' }),
  z.literal('')
]).nullable().optional();

const slotObject = z.object({
  day: optText(16, 'day').optional(),
  period: z.coerce.number().int().min(0).max(20).optional(),
  span: z.coerce.number().int().min(1).max(6).optional(),
  subject: optText(160, 'subject').optional(),
  subjectCode: optText(64, 'subjectCode').optional(),
  subjectId: optRef,
  teacher: optText(160, 'teacher').optional(),
  teacherId: optRef,
  teacherTrackId: optText(64, 'teacherTrackId').optional(),
  room: optText(120, 'room').optional(),
  roomId: optRef,
  isLab: z.boolean().optional(),
  type: optText(32, 'type').optional(),
  kind: optText(32, 'kind').optional(),
  part: optText(32, 'part').optional(),
  combinedWith: z.array(optText(64, 'combinedWith')).max(20).optional(),
  slotKey: optText(32, 'slotKey').optional()
}).passthrough();

const opItemSchema = z.object({
  op: optText(32, 'op').optional(),
  type: optText(32, 'type').optional(),
  clientOpId: optText(128, 'clientOpId').optional(),
  classId: f.ref.nullable().optional(),
  slotKey: optText(32, 'slotKey').optional(),
  fromSlotKey: optText(32, 'fromSlotKey').optional(),
  slot: slotObject.nullable().optional(),
  from: z.object({ day: optText(16, 'day'), period: z.coerce.number().int().min(0).max(20) }).passthrough().optional(),
  to: z.object({ day: optText(16, 'day'), period: z.coerce.number().int().min(0).max(20) }).passthrough().optional(),
  before: slotObject.nullable().optional(),
  after: slotObject.nullable().optional(),
  actionLabel: optText(200, 'actionLabel').optional(),
  meta: z.record(z.string().max(64), z.unknown()).nullable().optional(),
  force: z.boolean().optional()
}).passthrough();

const openTabSchema = z.object({
  id: optText(128, 'tab.id').optional(),
  title: optText(160, 'tab.title').optional(),
  sectionName: optText(120, 'tab.sectionName').optional(),
  viewType: optText(32, 'tab.viewType').optional(),
  classId: optText(120, 'tab.classId').nullable().optional(),
  viewParams: z.record(z.string().max(64), z.unknown()).optional(),
  mode: optText(32, 'tab.mode').optional()
}).passthrough();

const collaboratorSchema = z.object({
  teacherId: f.ref,
  teacherName: optText(120, 'teacherName').optional(),
  role: z.enum(['viewer', 'editor']).optional()
}).strict();

const anchorSchema = z.object({
  type: f.enumOf(M.WorkspaceComment, 'anchor.type').optional(),
  classId: f.ref.nullable().optional(),
  slotKey: optText(32, 'slotKey').optional(),
  headTrackId: optText(64, 'headTrackId').optional()
}).passthrough();

const fillConfigSchema = z.object({
  staff: z.boolean().optional(),
  assignStaff: z.boolean().optional(),
  subject: z.boolean().optional(),
  assignSubject: z.boolean().optional(),
  room: z.boolean().optional(),
  assignRoom: z.boolean().optional()
}).passthrough();

module.exports = {
  'GET /commits': {
    query: z.object({
      status: optText(32, 'status').optional(),
      deptId: optRef,
      classId: optRef,
      type: optText(32, 'type').optional(),
      search: f.search.optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
      cursor: isoOrTs,
      _t: optCacheBuster
    }).strict()
  },
  'GET /commits/pending': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /commits/tracker': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /commits/compare': {
    query: z.object({
      base: f.ref,
      target: f.ref,
      classId: optRef,
      _t: optCacheBuster
    }).strict()
  },
  'GET /commits/:trackId': {
    params: z.object({ trackId: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /commits/:trackId/restore-to-draft': {
    params: z.object({ trackId: f.ref }).strict(),
    body: z.object({
      workspaceId: optRef
    }).strict().optional()
  },
  'POST /commits/:trackId/approve': {
    params: z.object({ trackId: f.ref }).strict(),
    body: z.object({
      deptId: optRef,
      comment: f.note.optional(),
      note: f.note.optional()
    }).strict().optional()
  },
  'POST /commits/:trackId/reject': {
    params: z.object({ trackId: f.ref }).strict(),
    body: z.object({
      deptId: optRef,
      reason: f.reason.optional()
    }).strict().optional()
  },
  'POST /commits/:trackId/effective-date': {
    params: z.object({ trackId: f.ref }).strict(),
    body: z.object({ effectiveDate: f.dateYmd }).strict()
  },
  'POST /commits/:trackId/withdraw': {
    params: z.object({ trackId: f.ref }).strict(),
    body: z.object({ reason: f.reason.optional() }).strict().optional()
  },
  'POST /commits/:trackId/commit': { params: z.object({ trackId: f.ref }).strict() },
  'POST /commits/:trackId/book-window': {
    params: z.object({ trackId: f.ref }).strict(),
    body: z.object({
      startTime: isoOrTs.refine(Boolean, { message: 'startTime is required' }),
      durationMinutes: z.coerce.number().int().min(1).max(60).optional()
    }).strict()
  },
  'GET /commits/:trackId/window': {
    params: z.object({ trackId: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /maintenance-windows/:id/reschedule': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      startTime: isoOrTs.refine(Boolean, { message: 'startTime is required' }),
      durationMinutes: z.coerce.number().int().min(1).max(60).optional(),
      reason: f.reason.optional()
    }).strict()
  },
  'POST /maintenance-windows/:id/end-early': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      reason: f.reason.refine(val => Boolean(val && val.trim()), { message: 'reason is required' })
    }).strict()
  },
  'POST /maintenance-windows/:id/cancel': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      reason: f.reason.optional()
    }).strict().optional()
  },
  'GET /maintenance-windows/:id/force-edit': {
    params: z.object({ id: f.ref }).strict()
  },
  'PUT /maintenance-windows/:id/force-edit-slot': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      classId: f.ref,
      slotKey: z.string().max(64),
      slot: z.record(z.string().max(64), z.unknown()).optional(),
      payload: z.record(z.string().max(64), z.unknown()).optional()
    }).passthrough()
  },
  'POST /maintenance-windows/:id/force-edit-resolve': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      notes: optText(500).optional()
    }).passthrough().optional()
  },
  'GET /maintenance-windows/active': {
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /commits/:trackId/deploy': { params: z.object({ trackId: f.ref }).strict() },
  'GET /deploys/:runId': {
    params: z.object({ runId: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /deploys/:runId/retry': {
    params: z.object({ runId: f.ref }).strict(),
    body: z.object({ stage: z.coerce.number().int().min(2).max(6) }).strict()
  },
  'POST /commits/:trackId/schedule': {
    params: z.object({ trackId: f.ref }).strict(),
    body: z.object({ goLiveAt: isoOrTs.refine(Boolean, { message: 'goLiveAt is required' }) }).strict()
  },
  'GET /user-state': { query: z.object({ _t: optCacheBuster }).strict() },
  'PUT /user-state': {
    body: z.object({
      env: f.enumOf(M.TimetableUserState, 'env').optional(),
      activeWorkspaceId: optRef,
      openTabs: z.array(openTabSchema).max(50).optional(),
      prefs: z.object({ freezePanes: z.boolean().optional() }).passthrough().optional()
    }).strict()
  },
  'GET /workspace-state/:id': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'PUT /workspace-state/:id': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      env: f.enumOf(M.TimetableUserState, 'env').optional(),
      openTabs: z.array(openTabSchema).max(50).optional(),
      prefs: z.object({ freezePanes: z.boolean().optional() }).passthrough().optional()
    }).strict()
  },
  'GET /workspaces': {
    query: z.object({
      kind: optText(32, 'kind').optional(),
      q: f.search.optional(),
      scope: z.enum(['dept', 'mine', 'shared', 'archived', 'all', '']).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /workspaces': {
    body: z.object({
      name: noControl(120, 'name'),
      kind: f.enumOf(M.TimetableUserState, 'env').optional(),
      academicYear: z.union([f.academicYear, z.literal('')]).optional(),
      semester: z.union([f.semester, optText(16, 'semester'), z.literal('')]).optional(),
      label: optText(80, 'label').optional(),
      classIds: z.array(f.ref).max(200).optional(),
      forkFrom: z.union([f.ref, z.object({ kind: optText(32, 'kind') }).passthrough()]).nullable().optional()
    }).strict()
  },
  'GET /workspaces/coming': { query: z.object({ _t: optCacheBuster }).strict() },
  'POST /workspaces/coming': {
    body: z.object({ academicYear: f.academicYear, half: z.enum(['Odd', 'Even']) }).strict()
  },
  'GET /workspaces/shared-with-me': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /shares/shared-with-me': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /shares/mine': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /workspaces/:id': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /workspaces/:id/details': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({
      classId: optRef,
      historyLimit: z.coerce.number().int().min(1).max(200).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'PATCH /workspaces/:id': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      name: noControl(120, 'name').optional(),
      label: optText(80, 'label').optional(),
      academicYear: z.union([f.academicYear, z.literal('')]).optional(),
      semester: z.union([f.semester, optText(16, 'semester'), z.literal('')]).optional(),
      collaborators: z.array(collaboratorSchema).max(100).optional()
    }).strict()
  },
  'POST /workspaces/:id/classes': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      classIds: z.array(f.ref).max(200).optional(),
      classId: f.ref.optional()
    }).strict()
  },
  'DELETE /workspaces/:id/classes/:classId': {
    params: z.object({ id: f.ref, classId: f.ref }).strict()
  },
  'POST /workspaces/:id/lens': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ lens: z.enum(['production', 'development', 'diff', '']).optional() }).strict().optional()
  },
  'POST /workspaces/:id/archive': { params: z.object({ id: f.ref }).strict() },
  'POST /workspaces/:id/unarchive': { params: z.object({ id: f.ref }).strict() },
  'POST /workspaces/:id/duplicate': { params: z.object({ id: f.ref }).strict() },
  'POST /workspaces/:id/clear-all': { params: z.object({ id: f.ref }).strict() },
  'DELETE /workspaces/:id': { params: z.object({ id: f.ref }).strict() },
  'GET /workspaces/:id/calendar-dates': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({
      classIds: z.string().trim().regex(/^(?:[0-9a-fA-F]{24}|[A-Za-z0-9][A-Za-z0-9_-]{2,63})(?:,(?:[0-9a-fA-F]{24}|[A-Za-z0-9][A-Za-z0-9_-]{2,63}))*$/).max(2000).optional(),
      days: z.coerce.number().int().min(1).max(365).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /workspaces/:id/submit-preview': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({
      classIds: z.string().trim().regex(/^(?:[0-9a-fA-F]{24}|[A-Za-z0-9][A-Za-z0-9_-]{2,63})(?:,(?:[0-9a-fA-F]{24}|[A-Za-z0-9][A-Za-z0-9_-]{2,63}))*$/).max(2000).optional(),
      effectiveDate: z.union([f.dateYmd, z.literal('')]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /workspaces/:id/test-fix-clashes': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      classIds: z.array(f.ref).max(200).optional(),
      previewOnly: z.boolean().optional()
    }).strict()
  },
  'POST /workspaces/:id/clash-inspect': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      kind: optText(32, 'kind'),
      type: optText(32, 'type'),
      day: optText(32, 'day'),
      period: z.number().int().min(1).max(16).nullable().optional(),
      classId: f.ref.nullable().optional(),
      className: optText(120, 'className'),
      otherClassId: f.ref.nullable().optional(),
      otherClassName: optText(120, 'otherClassName'),
      teacherId: f.ref.nullable().optional(),
      teacherName: optText(120, 'teacherName'),
      roomId: f.ref.nullable().optional(),
      roomName: optText(120, 'roomName'),
      layerLabel: optText(120, 'layerLabel'),
      message: optText(500, 'message')
    }).strict()
  },
  'POST /workspaces/:id/clash-apply': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      classId: f.ref,
      strategy: z.enum(['move', 'room', 'restaff']),
      payload: z.record(z.string().max(64), z.unknown())
    }).strict()
  },
  'POST /workspaces/:id/submit': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      classIds: z.array(f.ref).max(200).optional(),
      goLiveAt: optText(64, 'goLiveAt').nullable().optional(),
      effectiveDate: z.union([f.dateYmd, z.literal('')]).optional(),
      message: f.note.optional(),
      notes: f.note.optional()
    }).strict().optional()
  },
  'GET /main-drafts': { query: z.object({ _t: optCacheBuster }).strict() },
  'POST /main-drafts/:classId/activate': {
    params: z.object({ classId: f.ref }).strict(),
    body: z.object({ trackId: z.string().trim().regex(/^(?:TR-DDTT-\d{4,10}|DDR-\d{2}-\d{6,})$/) }).strict()
  },
  'GET /workspaces/:id/publish-plan': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /workspaces/:id/publish': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      classes: z.array(z.object({
        classId: f.ref,
        mode: z.enum(['replace', 'new']).optional()
      }).strict()).min(1).max(200)
    }).strict()
  },
  'POST /workspaces/:id/notify-hod-clashes': { params: z.object({ id: f.ref }).strict() },
  'GET /workspaces/:id/classes/:classId/merge-status': {
    params: z.object({ id: f.ref, classId: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /workspaces/:id/classes/:classId/merge': {
    params: z.object({ id: f.ref, classId: f.ref }).strict(),
    body: z.object({
      strategy: z.enum(['auto', 'resolve', 'keep-mine', 'take-production', 'keep_mine', 'take_production']).optional(),
      mode: z.enum(['auto', 'resolve', 'keep-mine', 'take-production', 'keep_mine', 'take_production']).optional(),
      resolutions: z.record(z.string().max(64), z.unknown()).optional(),
      customSlots: z.union([z.record(z.string().max(64), z.unknown()), z.array(slotObject).max(200)]).optional(),
      reason: f.reason.optional()
    }).strict()
  },
  'POST /workspaces/:id/classes/:classId/reload-base': {
    params: z.object({ id: f.ref, classId: f.ref }).strict(),
    body: z.object({
      resolutions: z.record(z.string().max(64), z.unknown()).optional(),
      customSlots: z.union([z.record(z.string().max(64), z.unknown()), z.array(slotObject).max(200)]).optional()
    }).strict().optional()
  },
  'GET /workspaces/:id/classes/:classId': {
    params: z.object({ id: f.ref, classId: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'PATCH /workspaces/:id/classes/:classId/slots': {
    params: z.object({ id: f.ref, classId: f.ref }).strict(),
    body: z.object({
      ops: z.array(opItemSchema).max(200).optional(),
      op: optText(32, 'op').optional(),
      slot: slotObject.nullable().optional(),
      from: z.object({ day: optText(16, 'day'), period: z.coerce.number().int().min(0).max(20) }).passthrough().optional(),
      to: z.object({ day: optText(16, 'day'), period: z.coerce.number().int().min(0).max(20) }).passthrough().optional(),
      revision: z.coerce.number().int().min(0).max(10000000).optional()
    }).strict()
  },
  'PUT /workspaces/:id/classes/:classId/grid': {
    params: z.object({ id: f.ref, classId: f.ref }).strict(),
    body: z.object({
      grid: z.array(slotObject).max(500),
      revision: z.coerce.number().int().min(0).max(10000000).optional(),
      force: z.boolean().optional()
    }).strict()
  },
  'PATCH /workspaces/:id/classes/:classId/fill': {
    params: z.object({ id: f.ref, classId: f.ref }).strict(),
    body: z.object({
      revision: z.coerce.number().int().min(0).max(10000000).optional(),
      items: z.array(slotObject).max(200).optional(),
      slot: slotObject.optional()
    }).strict()
  },
  'POST /workspaces/:id/classes/:classId/slots/reserve': {
    params: z.object({ id: f.ref, classId: f.ref }).strict(),
    body: z.object({
      day: f.weekday(),
      period: f.period,
      span: z.coerce.number().int().min(1).max(6).optional(),
      toDeptId: f.ref,
      toDeptName: optText(120, 'toDeptName').optional(),
      note: f.note.optional(),
      revision: z.coerce.number().int().min(0).max(10000000).optional()
    }).strict()
  },
  'GET /workspaces/:id/staff-assignment': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ deptId: optRef, _t: optCacheBuster }).strict()
  },
  'POST /workspaces/:id/shares': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      userId: f.ref.nullable().optional(),
      toDeptId: f.ref.nullable().optional(),
      classId: f.ref.nullable().optional(),
      classIds: z.array(f.ref).max(200).optional(),
      level: z.enum(['viewer', 'commenter', 'editor', 'view', 'comment', 'edit', 'fill', 'fillOnly']).optional(),
      editorMode: z.enum(['full', 'fillOnly', 'fill', 'edit']).optional(),
      fill: fillConfigSchema.optional(),
      note: f.note.optional(),
      expiresAt: isoOrTs,
      endsAt: isoOrTs,
      endDate: isoOrTs,
      scope: z.enum(['workspace', 'whole', 'classes', 'class', 'fill-in']).optional(),
      draftId: f.ref.nullable().optional()
    }).strict()
  },
  'GET /workspaces/:id/shares': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /workspaces/:id/collaborator-candidates': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ q: f.search.optional(), deptId: optRef, _t: optCacheBuster }).strict()
  },
  'PATCH /workspaces/:id/shares/:shareId/level': {
    params: z.object({ id: f.ref, shareId: f.ref }).strict(),
    body: z.object({
      level: z.enum(['viewer', 'commenter', 'editor', 'view', 'comment', 'edit', 'fill', 'fillOnly']).optional(),
      editorMode: z.enum(['full', 'fillOnly', 'fill', 'edit']).optional(),
      fill: fillConfigSchema.optional(),
      expiresAt: isoOrTs,
      endsAt: isoOrTs,
      endDate: isoOrTs,
      classIds: z.array(f.ref).max(200).optional()
    }).strict()
  },
  'POST /workspaces/:id/shares/:shareId/revoke': {
    params: z.object({ id: f.ref, shareId: f.ref }).strict()
  },
  'POST /workspaces/:id/shares/:shareId/done': {
    params: z.object({ id: f.ref, shareId: f.ref }).strict()
  },
  'POST /workspaces/:id/ops': {
    params: wsIdParams,
    body: z.object({
      offline: z.boolean().optional(),
      ops: z.array(opItemSchema).max(500).optional(),
      op: optText(32, 'op').optional(),
      slot: slotObject.nullable().optional(),
      force: z.boolean().optional(),
      deviceId: z.union([z.string().trim().regex(/^[A-Za-z0-9._:-]{1,128}$/, 'Invalid deviceId'), z.literal('')]).optional(),
      draftId: f.ref.nullable().optional(),
      classId: f.ref.nullable().optional()
    }).strict()
  },
  'POST /workspaces/:workspaceId/drafts/:draftId/ops': {
    params: wsDraftParams,
    body: z.object({
      offline: z.boolean().optional(),
      ops: z.array(opItemSchema).max(500).optional(),
      op: optText(32, 'op').optional(),
      slot: slotObject.nullable().optional(),
      force: z.boolean().optional(),
      deviceId: z.union([z.string().trim().regex(/^[A-Za-z0-9._:-]{1,128}$/, 'Invalid deviceId'), z.literal('')]).optional(),
      draftId: f.ref.nullable().optional(),
      classId: f.ref.nullable().optional()
    }).strict()
  },
  'GET /workspaces/:id/snapshot': {
    params: wsIdParams,
    query: z.object({
      format: z.enum(['json', 'dict', 'dictionary', '']).optional(),
      dictionary: f.boolFromQuery.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /workspaces/:workspaceId/drafts/:draftId/snapshot': {
    params: wsDraftParams,
    query: z.object({
      format: z.enum(['json', 'dict', 'dictionary', '']).optional(),
      dictionary: f.boolFromQuery.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /workspaces/:id/changes': {
    params: wsIdParams,
    query: z.object({
      since: z.coerce.number().int().min(0).max(10000000).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /workspaces/:workspaceId/drafts/:draftId/changes': {
    params: wsDraftParams,
    query: z.object({
      since: z.coerce.number().int().min(0).max(10000000).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /workspaces/:id/versions': {
    params: wsIdParams,
    query: z.object({
      pinned: f.boolFromQuery.optional(),
      classId: optRef,
      page: f.page.optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /workspaces/:workspaceId/drafts/:draftId/versions': {
    params: wsDraftParams,
    query: z.object({
      pinned: f.boolFromQuery.optional(),
      classId: optRef,
      page: f.page.optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /workspaces/:id/versions/compare': {
    params: wsIdParams,
    query: z.object({
      classId: f.ref,
      a: f.ref,
      b: f.ref,
      _t: optCacheBuster
    }).strict()
  },
  'GET /workspaces/:workspaceId/drafts/:draftId/versions/compare': {
    params: wsDraftParams,
    query: z.object({
      classId: f.ref,
      a: f.ref,
      b: f.ref,
      _t: optCacheBuster
    }).strict()
  },
  'GET /workspaces/:id/versions/:versionId': {
    params: wsVersionParams,
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /workspaces/:workspaceId/drafts/:draftId/versions/:versionId': {
    params: wsDraftVersionParams,
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /workspaces/:id/versions/:versionId/restore': {
    params: wsVersionParams,
    body: z.object({
      classId: f.ref.nullable().optional(),
      scope: z.enum(['draft', 'class', 'workspace']).optional()
    }).strict().optional()
  },
  'POST /workspaces/:workspaceId/drafts/:draftId/versions/:versionId/restore': {
    params: wsDraftVersionParams,
    body: z.object({
      classId: f.ref.nullable().optional(),
      scope: z.enum(['draft', 'class', 'workspace']).optional()
    }).strict().optional()
  },
  'POST /workspaces/:id/versions/save-named': {
    params: wsIdParams,
    body: z.object({
      name: optText(120, 'name').optional(),
      label: optText(120, 'label').optional()
    }).strict().refine(b => Boolean((b.name && b.name.trim()) || (b.label && b.label.trim())), {
      message: 'Version name or label is required'
    })
  },
  'POST /workspaces/:workspaceId/drafts/:draftId/versions/save-named': {
    params: wsDraftParams,
    body: z.object({
      name: optText(120, 'name').optional(),
      label: optText(120, 'label').optional()
    }).strict().refine(b => Boolean((b.name && b.name.trim()) || (b.label && b.label.trim())), {
      message: 'Version name or label is required'
    })
  },
  'POST /workspaces/:id/versions/:versionId/save': {
    params: wsVersionParams,
    body: z.object({
      name: optText(120, 'name').optional(),
      label: optText(120, 'label').optional()
    }).strict().optional()
  },
  'POST /workspaces/:workspaceId/drafts/:draftId/versions/:versionId/save': {
    params: wsDraftVersionParams,
    body: z.object({
      name: optText(120, 'name').optional(),
      label: optText(120, 'label').optional()
    }).strict().optional()
  },
  'DELETE /workspaces/:id/versions/:versionId': {
    params: wsVersionParams
  },
  'DELETE /workspaces/:workspaceId/drafts/:draftId/versions/:versionId': {
    params: wsDraftVersionParams
  },
  'POST /workspaces/:id/ops/:seq/undo': { params: wsSeqParams },
  'POST /workspaces/:workspaceId/drafts/:draftId/ops/:seq/undo': { params: wsDraftSeqParams },
  'GET /workspaces/:id/history': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ classId: f.ref, draftId: optRef, _t: optCacheBuster }).strict()
  },
  'POST /workspaces/:id/history/undo': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ classId: f.ref, draftId: f.ref.nullable().optional() }).strict()
  },
  'POST /workspaces/:id/history/redo': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({ classId: f.ref, draftId: f.ref.nullable().optional() }).strict()
  },
  'POST /workspaces/:id/checkpoints': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      name: noControl(120, 'name'),
      note: f.note.optional(),
      kind: z.enum(['checkpoint', 'manual', 'auto', 'restore']).optional()
    }).strict()
  },
  'GET /workspaces/:id/checkpoints': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /workspaces/:id/checkpoints/:seq/restore': {
    params: z.object({ id: f.ref, seq: z.coerce.number().int().min(1).max(1000000) }).strict()
  },
  'GET /compare': {
    query: z.object({
      workspaceId: f.ref.optional(),
      id: f.ref.optional(),
      classId: optRef,
      classIds: f.idList.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /slot-source': {
    query: z.object({
      workspaceId: optRef,
      env: f.enumOf(M.TimetableUserState, 'env').optional(),
      deptId: optRef,
      classId: optRef,
      _t: optCacheBuster
    }).strict()
  },
  'GET /section/:classId': {
    params: z.object({ classId: f.ref }).strict(),
    query: z.object({
      workspaceId: optRef,
      env: f.enumOf(M.TimetableUserState, 'env').optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /faculty-schedule': {
    query: z.object({
      workspaceId: optRef,
      env: f.enumOf(M.TimetableUserState, 'env').optional(),
      deptId: optRef,
      delta: f.boolFromQuery.optional(),
      vsProduction: f.boolFromQuery.optional(),
      teacherName: f.search,
      _t: optCacheBuster
    }).strict()
  },
  'GET /free-room-slots': {
    query: z.object({
      workspaceId: optRef,
      env: f.enumOf(M.TimetableUserState, 'env').optional(),
      deptId: optRef,
      roomName: optText(120, 'roomName').optional(),
      timingSetCode: optText(32, 'timingSetCode').optional(),
      span: z.coerce.number().int().min(1).max(6).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /dashboard-cockpit': {
    query: z.object({
      env: f.enumOf(M.TimetableUserState, 'env').optional(),
      workspaceId: optRef,
      date: f.dateYmd.optional(),
      deptId: optRef,
      _t: optCacheBuster
    }).strict()
  },
  'POST /check-conflicts': {
    query: z.object({
      workspaceId: optRef,
      env: f.enumOf(M.TimetableUserState, 'env').optional()
    }).strict(),
    body: z.object({
      slots: z.union([z.array(slotObject).max(500), z.record(z.string().max(32), slotObject)]).optional(),
      classId: optRef,
      ignoreId: optRef,
      workspaceId: optRef,
      env: f.enumOf(M.TimetableUserState, 'env').optional()
    }).strict()
  },
  'GET /exports/:type': {
    params: z.object({ type: z.string().trim().regex(/^[A-Za-z0-9_-]{1,32}$/) }).strict(),
    query: z.object({
      workspaceId: optRef,
      env: f.enumOf(M.TimetableUserState, 'env').optional(),
      deptId: optRef,
      classId: optRef,
      _t: optCacheBuster
    }).strict()
  },
  'GET /workspaces/by-code/:code': {
    params: z.object({ code: f.code(32) }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'GET /workspaces/:id/link': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'PUT /workspaces/:id/link': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      enabled: z.boolean().optional(),
      level: f.enumOf(M.WorkspaceLink, 'level').optional(),
      expiresAt: isoOrTs,
      endsAt: isoOrTs
    }).strict()
  },
  'POST /workspaces/:id/link/reset': { params: z.object({ id: f.ref }).strict() },
  'GET /workspaces/:id/access-requests': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /workspaces/:id/access-requests/:reqId/decide': {
    params: z.object({ id: f.ref, reqId: f.ref }).strict(),
    body: z.object({
      decision: z.enum(['approve', 'decline']),
      level: z.enum(['viewer', 'commenter', 'editor', 'view', 'edit']).optional(),
      editorMode: z.enum(['full', 'fillOnly', 'fill', 'edit']).optional(),
      note: f.note.optional(),
      expiresAt: isoOrTs,
      endsAt: isoOrTs,
      endDate: isoOrTs
    }).strict()
  },
  'GET /workspaces/:id/comments': {
    params: z.object({ id: f.ref }).strict(),
    query: z.object({
      classId: optRef,
      slotKey: optText(32, 'slotKey').optional(),
      draftId: optRef,
      status: z.enum(['open', 'resolved', 'all', '']).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /workspaces/:id/comments': {
    params: z.object({ id: f.ref }).strict(),
    body: z.object({
      anchor: anchorSchema.optional(),
      body: noControl(2000, 'body', { allowNewlines: true }),
      threadId: f.ref.nullable().optional(),
      parentId: f.ref.nullable().optional(),
      mentions: z.array(f.ref).max(50).optional(),
      draftId: f.ref.nullable().optional()
    }).strict()
  },
  'PATCH /workspaces/:id/comments/:commentId/resolve': {
    params: z.object({ id: f.ref, commentId: f.ref }).strict()
  },
  'GET /workspaces/:id/lookups/teachers': {
    params: wsIdParams,
    query: z.object({
      day: optText(16, 'day').optional(),
      period: z.union([f.period, z.literal('')]).optional(),
      slotKey: optText(32, 'slotKey').optional(),
      deptId: optRef,
      _t: optCacheBuster
    }).strict()
  },
  'GET /workspaces/:workspaceId/drafts/:draftId/lookups/teachers': {
    params: wsDraftParams,
    query: z.object({
      day: optText(16, 'day').optional(),
      period: z.union([f.period, z.literal('')]).optional(),
      slotKey: optText(32, 'slotKey').optional(),
      deptId: optRef,
      _t: optCacheBuster
    }).strict()
  },
  'GET /section/:classId/attendance-overlay': {
    params: z.object({ classId: f.ref }).strict(),
    query: z.object({
      from: z.union([f.dateYmd, z.literal('')]).optional(),
      to: z.union([f.dateYmd, z.literal('')]).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /analytics/pedagogical-insights': {
    query: z.object({
      deptId: optRef,
      deptCode: z.union([f.deptCode, z.literal('ALL'), z.literal('')]).optional(),
      _t: optCacheBuster
    }).strict()
  }
};
