'use strict';

const { z } = require('zod');
const f = require('./fields');

module.exports = {
  'POST /recount': {
    query: z.object({ dryRun: f.boolFromQuery.optional() }).strict(),
    body: z.object({ dryRun: z.boolean().optional() }).strict().optional()
  }
};
