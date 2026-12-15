'use strict';

const { z } = require('zod');
const { optControl, noControl, optCacheBuster } = require('./attendance.common');
const TimetableRulebookShared = require('../public/js/shared/timetableRulebook.shared');

const ruleFlagsShape = Object.fromEntries(
  TimetableRulebookShared.ALL_RULE_IDS.map((id) => [id, z.boolean()])
);

const optRuleId = z.string().trim().regex(/^[A-Z]+-\d+$/, 'Invalid rule ID').optional();

const timingPeriodSchema = z.object({
  periodNumber: z.coerce.number().int().min(0).max(24).optional(),
  number: z.coerce.number().int().min(0).max(24).optional(),
  start: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:MM start time'),
  end: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:MM end time'),
  label: noControl(80, 'label').optional(),
  isBreak: z.boolean().optional(),
  type: z.enum(['period', 'break', 'lunch', 'tea']).optional(),
  breakType: z.enum(['None', 'Interval', 'Lunch', 'Tea']).optional()
}).strict();

const timingSetItemSchema = z.object({
  code: z.string().trim().min(1).max(32).regex(/^[A-Za-z0-9._:/ -]+$/, 'Invalid set code'),
  name: noControl(120, 'name'),
  applicableYears: z.array(z.union([noControl(24, 'applicableYears'), z.coerce.number()])).max(16),
  morningBreakAfter: z.coerce.number().int().min(0).max(24).nullable().optional(),
  lunchAfter: z.coerce.number().int().min(0).max(24).nullable().optional(),
  teaBreakAfter: z.coerce.number().int().min(0).max(24).nullable().optional(),
  isDefault: z.boolean().optional(),
  periods: z.array(timingPeriodSchema).min(1).max(50)
}).strict();

module.exports = {
  'GET /': {
    query: z.object({
      _t: optCacheBuster
    }).strict()
  },

  'PUT /': {
    body: z.object({
      rules: z.object(ruleFlagsShape).strict().partial(),
      changedId: optRuleId,
      nextValue: z.boolean().optional(),
      updatedNote: z.union([noControl(400, 'updatedNote'), z.literal('')]).optional()
    }).strict()
  },

  'POST /reset': {
    body: z.object({
      reason: z.union([noControl(240, 'reason'), z.literal('')]).optional()
    }).strict()
  },

  'PUT /timing-sets': {
    body: z.object({
      timingSets: z.array(timingSetItemSchema).min(1).max(8)
    }).strict()
  },

  'POST /timing-sets/reset': {
    body: z.object({
      reason: z.union([noControl(240, 'reason'), z.literal('')]).optional()
    }).strict().optional()
  },

  'GET /history': {
    query: z.object({
      page: z.coerce.number().int().min(1).max(200).optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
      key: z.enum(['timetableRulebook', 'timetableWorkload', 'timetableTimingSets']).optional(),
      search: z.string().trim().max(80).optional(),
      _t: optCacheBuster
    }).strict()
  }
};
