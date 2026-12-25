'use strict';

const { sendNotice } = require('./legacy');
const audience = require('./audience');
const { nowParts } = require('../../utils/institutionTime');

const ERRORS = ['crash', 'page-error']; // listed on Control > Data health

/** One notice a day per problem, to every Sudo Admin. Plugged into services/opsAlert.js by server.js. */
async function opsNotice(problem, message, { email } = {}) {
  const { dateStr } = await nowParts();
  return sendNotice('sys.alert', { from: 'Muster', fromRole: 'system', message, dedupeKey: `ops:${problem}:${dateStr}` },
    { to: [audience.sudoAdmins()], once: true, email, subject: ERRORS.includes(problem) ? { kind: 'opsErrors', id: problem } : undefined });
}

module.exports = { opsNotice };
