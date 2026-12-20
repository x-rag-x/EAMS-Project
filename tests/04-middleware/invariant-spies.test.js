'use strict';

require('../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { walkFiles } = require('../_tool/discovery');
const { createSettingsCacheSpy, verifyEncryptedLogPayload } = require('../_infra/spies');
const { encryptLog } = require('../../utils/logCrypto');
const settingsCache = require('../../utils/settingsCache');

const ROOT = path.resolve(__dirname, '../..');

describe('Ring 4 · Cross-Cutting Invariant Spies & N-S6 Single-Writer Rule', () => {
  it('ALLOW_TEST_USER_HEADER defaults to false in test bootstrap (real JWT enforced)', () => {
    assert.equal(process.env.ALLOW_TEST_USER_HEADER, 'false');
    assert.equal(process.env.NODE_ENV, 'test');
  });

  it('settingsCache invalidation spy captures exact invalidated setting keys', () => {
    const spy = createSettingsCacheSpy();
    try {
      settingsCache.invalidateSettingsCache('security');
      assert.equal(spy.wasInvalidated('security'), true);
      assert.equal(spy.wasInvalidated('attendance'), false);
    } finally {
      spy.restore();
    }
  });

  it('verifyEncryptedLogPayload decrypts AES-256-GCM audit log entries cleanly', () => {
    const enc = encryptLog({ action: 'AUDIT_CHECK', trackId: 'TR-LOG-001' });
    const dec = verifyEncryptedLogPayload(enc);
    assert.equal(dec.action, 'AUDIT_CHECK');
    assert.equal(dec.trackId, 'TR-LOG-001');
  });

  it('network firewall blocks outbound non-localhost HTTP requests', () => {
    const http = require('http');
    assert.throws(() => {
      http.request('http://example.com/should-be-blocked');
    }, /Blocked outbound HTTP request/);
  });

  it('N-S6 single-writer rule: no route/service/job outside services/notify writes Inbox or NotificationEvent directly', () => {
    const dirs = ['routes', 'services', 'jobs', 'utils'];
    const writeRe = /M\.(?:Inbox|NotificationEvent)\.(?:create|insertMany|updateOne|updateMany|deleteOne|deleteMany|findOneAndUpdate|findByIdAndUpdate|findByIdAndDelete|bulkWrite)\s*\(/;
    const violations = [];
    for (const d of dirs) {
      for (const f of walkFiles(path.join(ROOT, d), (_, n) => n.endsWith('.js'))) {
        const rel = path.relative(ROOT, f).split(path.sep).join('/');
        if (rel.startsWith('services/notify/')) continue;
        const src = fs.readFileSync(f, 'utf8');
        if (writeRe.test(src)) violations.push(rel);
      }
    }
    assert.deepStrictEqual(violations, [], `Direct writes to Inbox/NotificationEvent outside services/notify:\n${violations.join('\n')}`);
  });
});
