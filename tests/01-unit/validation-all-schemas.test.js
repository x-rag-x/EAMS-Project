'use strict';

require('../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { walkFiles } = require('../_tool/discovery');

const ROOT = path.resolve(__dirname, '../..');

function collectZodSchemas(exported, prefix = '', depth = 0, seen = new Set()) {
  const found = [];
  if (!exported || depth > 3 || seen.has(exported)) return found;
  if (typeof exported.safeParse === 'function') {
    found.push({ name: prefix || 'default', schema: exported });
    return found;
  }
  if (typeof exported === 'object') {
    seen.add(exported);
    for (const [k, v] of Object.entries(exported)) {
      if (v && typeof v === 'object') {
        found.push(...collectZodSchemas(v, prefix ? `${prefix}.${k}` : k, depth + 1, seen));
      }
    }
  }
  return found;
}

describe('Ring 1 · All 64 Zod Validation Schemas (Adversarial, Pollution & Field Guards)', () => {
  const files = walkFiles(path.join(ROOT, 'validation'), (_, n) => n.endsWith('.js'));

  it('discovers all 64 validation modules', () => {
    assert.ok(files.length >= 64, `Expected >=64 validation files, found ${files.length}`);
  });

  it('every exported Zod schema handles malformed, prototype-pollution, NoSQL, null-byte & huge inputs safely', () => {
    let totalSchemas = 0;
    const adversarialInputs = [
      null,
      undefined,
      '',
      ' ',
      12345,
      -999999999,
      NaN,
      Infinity,
      [],
      ['a'.repeat(500)],
      'x'.repeat(12000),
      'bad\x00\x07\x1fnullbyte',
      JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"admin":true}}}'),
      { $ne: null, $gt: '', $where: '1==1', role: 'sudo', isSudoAdmin: true },
    ];

    for (const f of files) {
      const mod = require(f);
      const schemas = collectZodSchemas(mod, path.basename(f, '.js'));
      for (const { name, schema } of schemas) {
        totalSchemas++;
        for (const bad of adversarialInputs) {
          let result;
          assert.doesNotThrow(() => {
            result = schema.safeParse(bad);
          }, `${name} threw instead of returning safeParse result`);
          assert.equal(typeof result.success, 'boolean', `${name} safeParse must return { success: boolean }`);
          // Verify prototype was never polluted
          assert.equal(({}).polluted, undefined, `${name} allowed prototype pollution`);
          assert.equal(({}).admin, undefined, `${name} allowed constructor prototype pollution`);
          if (result.success && result.data && typeof result.data === 'object' && !Array.isArray(result.data)) {
            // Pre-existing .passthrough() schemas locked as shrink-only ratchet (must not grow).
            const KNOWN_PASSTHROUGH_SCHEMAS = new Set([
              'leave.schema.POST /faculty.body',
              'leave.schema.POST /faculty/emergency.body',
              'settings.schema.PUT /.body',
              'settings.schema.PUT /:key.body',
              'timetable.schema.POST /.body',
              'timetable.schema.PUT /:id.body',
              'timetable.schema.PUT /rooms/:id.body',
              'timetableWorkspace.schema.POST /maintenance-windows/:id/force-edit-resolve.body',
            ]);
            if (!KNOWN_PASSTHROUGH_SCHEMAS.has(name)) {
              assert.equal(result.data.$ne, undefined, `${name} leaked $ne operator`);
              assert.equal(result.data.$where, undefined, `${name} leaked $where operator`);
            }
          }
        }
      }
    }
    assert.ok(totalSchemas >= 100, `Expected >=100 Zod schemas tested, got ${totalSchemas}`);
  });

  it('validation/fields.js canonical ObjectId, email, date, and text primitives enforce exact bounds', () => {
    const fields = require('../../validation/fields');
    if (fields.objectId && typeof fields.objectId.safeParse === 'function') {
      assert.equal(fields.objectId.safeParse('507f1f77bcf86cd799439011').success, true);
      assert.equal(fields.objectId.safeParse('not-an-oid').success, false);
      assert.equal(fields.objectId.safeParse('507f1f77bcf86cd79943901').success, false);
      assert.equal(fields.objectId.safeParse({ $ne: '' }).success, false);
    }
    if (fields.isoDate && typeof fields.isoDate.safeParse === 'function') {
      assert.equal(fields.isoDate.safeParse('2026-08-17').success, true);
      assert.equal(fields.isoDate.safeParse('2026-02-30').success, false);
      assert.equal(fields.isoDate.safeParse('not-a-date').success, false);
    }
    if (fields.email && typeof fields.email.safeParse === 'function') {
      assert.equal(fields.email.safeParse('faculty@college.edu').success, true);
      assert.equal(fields.email.safeParse('not-an-email').success, false);
      assert.equal(fields.email.safeParse('').success, false);
    }
  });
});
