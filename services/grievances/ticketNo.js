'use strict';

const { nextTrackId } = require('../../utils/requestIds');

async function nextTicketNo() {
  return nextTrackId('GRV');
}

module.exports = { nextTicketNo };
