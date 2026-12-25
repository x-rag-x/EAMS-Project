'use strict';

const { isCampusIpAllowed } = require('./network');

// Wrong passwords allowed from the college's own address, where thousands of people share one.
const CAMPUS_WRONG_PASSWORDS = 1000;

/** Is this one of the college's own addresses (Settings, college_ips)? An empty list means no. */
async function isCampusAddress(ip) {
  try {
    return isCampusIpAllowed(ip, await require('./settingsCache').getSetting('college_ips'));
  } catch (_) {
    return false;
  }
}

module.exports = { isCampusAddress, CAMPUS_WRONG_PASSWORDS };
