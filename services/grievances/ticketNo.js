'use strict';

const M = require('../../models');
const { formatTicketNo } = require('./constants');

async function nextTicketNo() {
  const counter = await M.Counter.findByIdAndUpdate('grievanceNo', { $inc: { seq: 1 } }, { returnDocument: 'after', upsert: true });
  return formatTicketNo(counter.seq);
}

module.exports = { nextTicketNo };
