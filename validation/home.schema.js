'use strict';

const { z } = require('zod');
const { optCacheBuster } = require('./attendance.common');

module.exports = {
  'GET /work': { query: z.object({ _t: optCacheBuster }).strict() }
};
