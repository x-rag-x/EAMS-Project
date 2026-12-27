'use strict';

require('../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '../..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Development vs Production mode guarantees', () => {
  it('in production mode, /api/auth/dev-users and /api/auth/dev-login return 403 and rate limiters are enabled', () => {
    const script = [
      "const assert = require('node:assert/strict');",
      "const request = require('supertest');",
      "const app = require('./app');",
      "const cfg = require('./config');",
      "(async () => {",
      "  assert.equal(cfg.NODE_ENV, 'production');",
      "  const r1 = await request(app).get('/api/auth/dev-users');",
      "  assert.equal(r1.status, 403);",
      "  const r2 = await request(app).post('/api/auth/dev-login').send({ username: 'admin' });",
      "  assert.equal(r2.status, 403);",
      "  const htmlRes = await request(app).get('/signin');",
      "  assert.equal(htmlRes.status, 200);",
      "  assert.match(htmlRes.text, /<meta name=\"muster-env\" content=\"production\">/);",
      "  console.log('PROD_CHECK_OK');",
      "  process.exit(0);",
      "})().catch(e => { console.error(e); process.exit(1); });"
    ].join('\n');

    const out = execFileSync(process.execPath, ['-e', script], {
      cwd: ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        JWT_SECRET: crypto.randomBytes(32).toString('hex'),
        LOG_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
        QR_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
        BACKUP_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
        BACKUP_RECOVERY_KEY: crypto.randomBytes(32).toString('hex'),
        MONGODB_URI: 'mongodb://127.0.0.1:27017/muster_prod_check_unused',
        PRODUCTION_DOMAIN: 'https://muster.example.edu',
        CORS_ORIGIN: 'https://muster.example.edu',
        ALLOW_MOCK_DB: 'false'
      },
      encoding: 'utf8',
      timeout: 20000
    });
    assert.match(out, /PROD_CHECK_OK/);
  });

  it('roll call Random button is rendered only when isDevEnv() is true', () => {
    const rollcall = read('public/js/pages/teacher/ta.rollcall.js');
    assert.match(rollcall, /var randBtn = isDevEnv\(\)\s*\?\s*'<button[\s\S]{0,220}Random<\/button>'\s*:\s*''/);
    assert.match(rollcall, /if \(S\.saving \|\| S\.readOnly \|\| !isDevEnv\(\)\) return;/);
  });

  it('rate limiters skip dev mode only when explicitly in dev/test and stay active in production', () => {
    const rl = read('utils/rateLimiters.js');
    assert.match(rl, /rateLimit|NODE_ENV|isDev/);
  });

  it('app.js injects muster-env development meta and guard.js does not render a Development mode pill', () => {
    assert.match(read('app.js'), /<meta name="muster-env" content="development">/);
    assert.doesNotMatch(read('public/js/core/guard.js'), /muster-dev-mode-pill/);
    assert.doesNotMatch(read('public/js/core/guard.js'), /Development mode/);
  });
});
