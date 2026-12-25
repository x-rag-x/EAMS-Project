'use strict';

const { z } = require('zod');

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

const safeOptString = (maxLen, label) =>
  z.string()
    .trim()
    .max(maxLen, `${label} must not exceed ${maxLen} characters`)
    .refine((v) => !CONTROL_CHARS_RE.test(v), { message: `${label} contains invalid control characters` })
    .optional();

module.exports = {
  'GET /block-status': {
    query: z.object({
      _t: z.union([z.string(), z.number()]).optional(),
    }).strict(),
  },
  'POST /page-error': {
    body: z.object({
      message: z.string().trim().min(1).max(300),
      where: z.string().trim().regex(/^[\w./-]{1,150}:\d{1,6}$/),
      page: z.string().trim().max(200).regex(/^\/[^\s?#]*$/),
    }).strict(),
  },
  'POST /devtools-detected': {
    body: z.object({
      deviceId: safeOptString(120, 'deviceId'),
      fingerprintHash: safeOptString(128, 'fingerprintHash'),
      pagePath: safeOptString(200, 'pagePath'),
      signal: safeOptString(120, 'signal'),
    }).strict(),
  },
  'POST /extension-detected': {
    body: z.object({
      deviceId: safeOptString(120, 'deviceId'),
      pagePath: safeOptString(200, 'pagePath'),
      indicators: z.array(
        z.string()
          .trim()
          .max(120)
          .refine((v) => !CONTROL_CHARS_RE.test(v), { message: 'Indicator contains invalid control characters' })
      ).max(15).optional(),
    }).strict(),
  },
};
