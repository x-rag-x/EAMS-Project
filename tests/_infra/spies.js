'use strict';

/**
 * tests/_infra/spies.js
 * Cross-cutting invariant spies:
 * - logAction AES-256-GCM encryption + decryption check
 * - settingsCache invalidation spy
 */

const assert = require('node:assert/strict');
const logCrypto = require('../../utils/logCrypto');
const settingsCache = require('../../utils/settingsCache');

function createSettingsCacheSpy() {
  const invalidatedKeys = [];
  const orig = settingsCache.invalidateSettingsCache;
  if (typeof orig === 'function') {
    settingsCache.invalidateSettingsCache = function spiedInvalidate(key, ...rest) {
      invalidatedKeys.push(key === undefined ? '*' : key);
      return orig.call(this, key, ...rest);
    };
  }
  return {
    invalidatedKeys,
    wasInvalidated(key) {
      return invalidatedKeys.includes('*') || invalidatedKeys.includes(key);
    },
    restore() {
      if (typeof orig === 'function') settingsCache.invalidateSettingsCache = orig;
    },
  };
}

function verifyEncryptedLogPayload(encryptedStr) {
  assert.equal(typeof encryptedStr, 'string', 'Encrypted log payload must be a string');
  assert.ok(encryptedStr.length > 20, 'Encrypted log payload must not be empty');
  const decrypted = logCrypto.decryptLog(encryptedStr);
  assert.ok(decrypted !== null && decrypted !== undefined, 'Encrypted log payload must decrypt cleanly');
  return decrypted;
}

module.exports = {
  createSettingsCacheSpy,
  verifyEncryptedLogPayload,
};
