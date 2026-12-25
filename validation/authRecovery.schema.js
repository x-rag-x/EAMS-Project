'use strict';

const { z } = require('zod');
const f = require('./fields');
const { optCacheBuster } = require('./attendance.common');

const resetId = z.string().regex(/^[a-f0-9]{48}$/, 'Invalid request');

module.exports = {
  'POST /forgot/start': {
    body: z.object({
      username: z.string().trim().min(1, 'Enter your username').max(120).regex(/^[^\s\u0000-\u001F]+$/, 'Enter a valid username'),
      email: z.string().trim().max(254).email('Enter a valid email address')
    }).strict()
  },
  'POST /forgot/verify': { body: z.object({ resetId, code: z.string().regex(/^\d{6}$/, 'Enter the 6 digits from the email') }).strict() },
  'POST /forgot/finish': { body: z.object({ resetId, token: z.string().regex(/^[a-f0-9]{64}$/, 'Invalid request'), newPassword: f.password }).strict() },
  'GET /recent-logins': { query: z.object({ _t: optCacheBuster }).strict() },
  'POST /report-unknown': { body: z.object({ sessionId: f.ref }).strict() }
};
