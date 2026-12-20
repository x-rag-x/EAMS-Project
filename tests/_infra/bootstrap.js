'use strict';

/**
 * tests/_infra/bootstrap.js
 * Deterministic test kernel bootstrap:
 * - Forces NODE_ENV=test
 * - Prevents dotenv from reading any local .env secrets
 * - Injects synthetic 64-char hex keys (never real secrets)
 * - Disables ALLOW_TEST_USER_HEADER by default (forces real JWT + LoginSession)
 * - Refuses non-local MONGO_URI unless ALLOW_REMOTE_TEST_MONGO=true + '_test' DB
 * - Installs outbound network firewall (localhost/127.0.0.1/::1 only)
 */

const crypto = require('crypto');
const { installNetworkFirewall } = require('./fakes/blockExternalNet');

let bootstrapped = false;

function syntheticKey(label) {
  return crypto.createHash('sha256').update(`muster-synthetic-test-key:${label}:v2`).digest('hex');
}

function assertSafeMongoUri(uri) {
  if (!uri) return;
  const allowRemote = process.env.ALLOW_REMOTE_TEST_MONGO === 'true';
  let parsed;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error(`[bootstrap] Refusing unparseable MONGO_URI in test mode: ${uri}`);
  }
  const host = (parsed.hostname || '').toLowerCase();
  const isLocal = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  if (!isLocal) {
    if (!allowRemote || !uri.includes('_test')) {
      throw new Error(
        `[bootstrap] Refusing non-local MONGO_URI (${host}) in test mode. ` +
        `Use mongodb-memory-server or set ALLOW_REMOTE_TEST_MONGO=true with a '_test' database.`
      );
    }
  }
}

function patchDotenvNoop() {
  try {
    const dotenv = require('dotenv');
    if (dotenv && !dotenv.__musterTestPatched) {
      dotenv.config = () => ({ parsed: {} });
      dotenv.__musterTestPatched = true;
    }
  } catch (_) {}
}

function bootstrapTestEnv(opts = {}) {
  if (bootstrapped && !opts.force) return process.env;

  patchDotenvNoop();

  process.env.NODE_ENV = 'test';
  process.env.CONNECT_DB = 'false';
  process.env.ALLOW_TEST_USER_HEADER = opts.allowTestUserHeader === true ? 'true' : 'false';
  process.env.STRICT_PRODUCTION_SECRETS = 'false';
  process.env.BCRYPT_ROUNDS = '4';
  process.env.MUSTER_TEST_ISOLATED = '1';

  const syntheticEnv = {
    JWT_SECRET: syntheticKey('jwt'),
    BOARD_JWT_SECRET: syntheticKey('board-jwt'),
    LOG_ENCRYPTION_KEY: syntheticKey('log-enc'),
    SCRATCHPAD_KEY: syntheticKey('scratchpad'),
    QRID_ENCRYPTION_KEY: syntheticKey('qrid'),
    SID_ENCRYPTION_KEY: syntheticKey('sid'),
    BACKUP_ENCRYPTION_KEY: syntheticKey('backup'),
    BULK_SECRET_KEY: syntheticKey('bulk'),
    TT_LINK_SECRET: syntheticKey('tt-link'),
    MONGO_URI: process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017/muster_test_placeholder',
    DB_NAME: 'muster_test',
    PORT: '0',
    TZ: 'Asia/Kolkata',
  };

  for (const [k, v] of Object.entries(syntheticEnv)) {
    if (opts.overrideEnv !== false || !process.env[k]) {
      process.env[k] = v;
    }
  }

  assertSafeMongoUri(process.env.MONGO_URI);

  if (opts.disableFirewall !== true) {
    installNetworkFirewall();
  }

  bootstrapped = true;
  return process.env;
}

// Auto-bootstrap when required directly by test files
bootstrapTestEnv();

module.exports = {
  bootstrapTestEnv,
  assertSafeMongoUri,
  syntheticKey,
};
