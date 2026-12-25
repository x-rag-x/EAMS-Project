'use strict';

const { z } = require('zod');
const f = require('./fields');
const M = require('../models');
const { noControl, optText, optCacheBuster } = require('./attendance.common');

const isoOrDate = z.string().trim().min(4).max(64).refine(v => !/[\u0000-\u001F\u007F]/.test(v) && !Number.isNaN(Date.parse(v)), {
  message: 'Invalid timestamp'
});

// Restore sessions are 24 hex characters (services/restoreSession.js)
const restoreSession = z.string().regex(/^[0-9a-f]{24}$/, 'Invalid restore session');

module.exports = {
  'GET /data-health': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /data-safety/overview': { query: z.object({ _t: optCacheBuster }).strict() },
  'POST /backup': {
    body: z.object({
      clientDeviceInfo: z.record(z.string().max(64), z.union([z.string().max(256), z.number(), z.boolean(), z.null()])).optional(),
      type: z.enum(['manual', 'scheduled', 'safety']).optional()
    }).strict().optional()
  },
  'POST /backup/run': {
    body: z.object({
      clientDeviceInfo: z.record(z.string().max(64), z.union([z.string().max(256), z.number(), z.boolean(), z.null()])).optional(),
      type: z.enum(['manual', 'scheduled', 'safety']).optional()
    }).strict().optional()
  },
  'GET /backup/progress/:jobId': {
    params: z.object({ jobId: z.string().trim().regex(/^[A-Za-z0-9_-]{6,64}$/, 'Invalid backup job id') }).strict(),
    query: z.object({ _t: optCacheBuster }).strict()
  },
  'POST /backup/cancel/:jobId': {
    params: z.object({ jobId: z.string().trim().regex(/^[A-Za-z0-9_-]{6,64}$/, 'Invalid backup job id') }).strict(),
    body: z.object({}).strict().optional()
  },
  'GET /backup/schedule': { query: z.object({ _t: optCacheBuster }).strict() },
  'PUT /backup/schedule': {
    body: z.object({
      scheduleEnabled: z.boolean().optional(),
      time: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Invalid HH:MM time').optional(),
      keepLast: z.coerce.number().int().min(1).max(90).optional(),
      backupBeforeDelete: z.boolean().optional(),
      emailReport: z.boolean().optional()
    }).strict()
  },
  'GET /backups/records': {
    query: z.object({
      type: z.enum(['all', 'manual', 'scheduled', 'safety', '']).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /backups/:backupId/restore-test': {
    params: z.object({
      backupId: z.string().trim().regex(/^(?:latest|EAMS_BK_[A-Za-z0-9_-]{1,64})$/, 'Invalid backupId')
    }).strict(),
    body: z.object({
      backupPassword: z.string().max(256).refine(v => !/[\u0000-\u001F\u007F]/.test(v)).optional()
    }).strict().optional()
  },
  'GET /backup/download/:backupId': {
    params: z.object({
      backupId: z.string().trim().regex(/^EAMS_BK_[A-Za-z0-9_-]{1,64}$/, 'Invalid backupId')
    }).strict()
  },
  'GET /backup/history': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /backups': { query: z.object({ _t: optCacheBuster }).strict() },
  'POST /restore/inspect': {
    body: z.object({
      backupPassword: z.string().max(256).refine(v => !/[\u0000-\u001F\u007F]/.test(v)).optional(),
      backupId: z.string().trim().regex(/^EAMS_BK_[A-Za-z0-9_-]{1,64}$/, 'Invalid backupId').optional()
    }).strict().optional()
  },
  'GET /restore/history': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /restore/:sessionId/diff': {
    params: z.object({ sessionId: restoreSession }).strict(),
    query: z.object({
      collection: z.string().trim().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/, 'Invalid collection'),
      page: z.coerce.number().int().min(1).max(10000).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /restore/:sessionId/plan': {
    params: z.object({ sessionId: restoreSession }).strict(),
    body: z.object({
      collections: z.record(
        z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/),
        z.object({
          strategy: z.enum(['overwrite', 'skip', 'clean']),
          recordChoices: z.record(z.string().max(200).refine(v => !/[\u0000-\u001F\u007F$]/.test(v), { message: 'Invalid record key' }), z.enum(['today', 'backup'])).optional()
        }).strict()
      )
    }).strict()
  },
  'POST /restore/:sessionId/execute': {
    params: z.object({ sessionId: restoreSession }).strict(),
    body: z.object({
      maintenance: z.boolean().optional(),
      notify: z.boolean().optional(),
      typed: z.string().max(20).refine(v => !/[\u0000-\u001F\u007F]/.test(v), { message: 'Invalid text' }).optional()
    }).strict()
  },
  'GET /restore/:sessionId/progress': { params: z.object({ sessionId: restoreSession }).strict(), query: z.object({ _t: optCacheBuster }).strict() },
  'GET /restore/:sessionId/events': { params: z.object({ sessionId: restoreSession }).strict(), query: z.object({ _t: optCacheBuster }).strict() },
  'POST /restore/:runId/undo': {
    params: z.object({ runId: z.string().regex(/^RST-[A-Z0-9-]{4,40}$/, 'Invalid restore id') }).strict()
  },
  'GET /export/overview': { query: z.object({ _t: optCacheBuster }).strict() },
  'POST /export': {
    body: z.object({
      type: z.enum(['all', 'students', 'teachers', 'attendance', 'studentAttendance']).optional(),
      format: z.enum(['json', 'csv']).optional(),
      dept: z.string().trim().max(120).optional(),
      batch: z.string().trim().max(64).optional(),
      designation: z.string().trim().max(120).optional(),
      classId: z.string().trim().max(64).optional(),
      from: z.string().trim().max(32).optional(),
      to: z.string().trim().max(32).optional()
    }).strict().optional()
  },
  'GET /cleanup/impact': {
    query: z.object({
      action: z.enum(['attendance', 'logs', 'deleteByType', 'clearall']),
      scope: z.enum(['semester', 'custom', 'all', 'recent30', '']).optional(),
      from: z.string().trim().max(32).optional(),
      to: z.string().trim().max(32).optional(),
      collections: z.string().trim().max(200).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /cleanup/safety-backup': {
    body: z.object({
      clientDeviceInfo: z.record(z.string().max(64), z.union([z.string().max(256), z.number(), z.boolean(), z.null()])).optional()
    }).strict().optional()
  },
  'POST /cleanup/execute': {
    body: z.object({
      action: z.enum(['attendance', 'logs', 'deleteByType', 'clearall']),
      scope: z.enum(['semester', 'custom', 'all', 'recent30', '']).optional(),
      from: z.string().trim().max(32).optional(),
      to: z.string().trim().max(32).optional(),
      collections: z.array(z.enum(['departments', 'classes', 'subjects', 'students', 'teachers'])).min(1).max(5).optional(),
      password: z.string().min(1).max(200).optional(),
      deleteToken: z.string().min(16).max(128).optional(),
      typedPhrase: z.string().trim().max(64).optional()
    }).strict()
  },
  'GET /dbstats': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /serverlogs': {
    query: z.object({
      since: isoOrDate.optional(),
      _t: optCacheBuster
    }).strict()
  },
  'GET /health': {
    query: z.object({
      errLimit: z.coerce.number().int().min(1).max(200).optional(),
      errMode: z.enum(['recent', 'week', 'all', '']).optional(),
      _t: optCacheBuster
    }).strict()
  },
  'POST /delete-adder': {
    body: z.object({
      collections: z.array(z.enum(['departments', 'classes', 'subjects', 'students', 'teachers'])).min(1).max(5),
      password: z.string().min(1).max(200).optional(),
      deleteToken: z.string().min(16).max(128).optional()
    }).strict()
  },
  'POST /broadcast/send': {
    body: z.object({
      message: noControl(2000, 'message', { allowNewlines: true }),
      category: f.enumOf(M.BroadcastHistory, 'category').optional(),
      level: f.enumOf(M.BroadcastHistory, 'level').optional(),
      emergency: z.boolean().optional(),
      statusTier: f.enumOf(M.BroadcastHistory, 'statusTier').optional(),
      endsAt: z.union([z.string().trim().max(64), z.null()]).optional(),
      targetRoles: z.array(z.enum(['all', 'student', 'teacher', 'admin', 'hod', 'principal'])).min(1).max(10).optional(),
      isForcedAll: z.boolean().optional(),
      popupDurationSec: z.coerce.number().int().min(3).max(120).optional(),
      showBanner: z.boolean().optional(),
      sendInbox: z.boolean().optional(),
      sendBoards: z.boolean().optional()
    }).strict()
  },
  'GET /broadcast/audience': { query: z.object({ _t: optCacheBuster }).strict() },
  'GET /broadcast/history': { query: z.object({ category: z.string().trim().max(32).optional(), _t: optCacheBuster }).strict() },
  'GET /broadcast/circulars': { query: z.object({ _t: optCacheBuster }).strict() },
  'POST /broadcast/clear': { body: z.object({ id: f.objectId.optional() }).strict().optional() }
};
