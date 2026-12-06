'use strict';

const { z } = require('zod');
const f = require('./fields');
const { optText } = require('./attendance.common');

const urlSchema = z.string().trim().min(1).max(512)
  .refine(v => !/[\u0000-\u001F\u007F]/.test(v) && /^https?:\/\//i.test(v), {
    message: 'Invalid URL'
  });

const fileIdSchema = z.string().trim()
  .regex(/^[A-Za-z0-9._-]{1,128}$/, 'Invalid file identifier')
  .refine(v => !v.includes('..'), { message: 'Invalid file identifier' });

module.exports = {
  'POST /': {
    body: z.object({
      requestId: f.ref.optional(),
      requestType: optText(32, 'requestType').optional()
    }).strict().optional()
  },
  'POST /from-drive-link': {
    body: z.object({
      driveLink: urlSchema,
      requestId: f.ref.optional(),
      requestType: optText(32, 'requestType').optional()
    }).strict()
  },
  'GET /:id': {
    params: z.object({ id: fileIdSchema }).strict()
  }
};
