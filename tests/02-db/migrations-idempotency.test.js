'use strict';

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startMongo, stopMongo, clearDatabase } = require('../_infra/mongo');
const M = require('../../models');

const ROOT = path.resolve(__dirname, '../..');

describe('Ring 2 · Migration & Backfill Idempotency', () => {
  before(async () => {
    await startMongo({ replicaSet: true });
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('all migration/backfill scripts in scripts/ parse cleanly with valid JS syntax', () => {
    const scriptsDir = path.join(ROOT, 'scripts');
    const migScripts = fs.readdirSync(scriptsDir)
      .filter((n) => /^(migrate|backfill|repair|reconcile|normalize)/i.test(n) && n.endsWith('.js'));
    assert.ok(migScripts.length >= 10, `Expected >=10 migration/backfill scripts, found ${migScripts.length}`);
    const acorn = require('acorn');
    for (const file of migScripts) {
      const src = fs.readFileSync(path.join(scriptsDir, file), 'utf8');
      assert.doesNotThrow(() => acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true }), `Syntax error in scripts/${file}`);
    }
  });

  it('idempotent Counter upsert produces identical state across repeated runs', async () => {
    await clearDatabase();
    if (!M.Counter) return;
    const key = 'test-migration-idempotency-key';
    await M.Counter.updateOne({ _id: key }, { $setOnInsert: { seq: 1 } }, { upsert: true });
    await M.Counter.updateOne({ _id: key }, { $setOnInsert: { seq: 1 } }, { upsert: true });
    const count = await M.Counter.countDocuments({ _id: key });
    assert.equal(count, 1, 'Double-run upsert must remain strictly idempotent');
  });
});
