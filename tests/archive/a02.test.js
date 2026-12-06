/**
 * tests/archive/a02.test.js
 * Card A0.2: keys, key wrapping and the .mvault file. Any change to the file must be noticed.
 */
'use strict';

const assert = require('assert');
const crypto = require('crypto');
const { suite } = require('../helpers/harness');

const t = suite('Archive crypto and file format (A0.2)');
const C = () => require('../../services/archive/crypto');

const ENV = () => ({
  ARCHIVE_MASTER_KEY: crypto.randomBytes(32).toString('base64'),
  ARCHIVE_INDEX_KEY: crypto.randomBytes(32).toString('base64'),
  ARCHIVE_KEY_ID: 'k1',
  GDRIVE_ARCHIVE_FOLDER_ID: 'folder'
});
const KEYS = C => C.loadKeys(ENV());
const MARKER = 'ZZMARKER-KARTHIK-714025104099';
const chunks = () => [
  { name: 'roster', records: 1, data: Buffer.from(MARKER + ' roster') },
  { name: 'students/0001', records: 2, data: Buffer.from((MARKER + ' record\n').repeat(50)) }
];
const build = (keys, extra) => C().buildVault(Object.assign({ archiveId: 'MSTR-ARC-0001', partNo: 1, chunks: chunks() }, extra), keys);

t.test('A-S3 missing or malformed keys are named and refused, with no fallback', () => {
  const c = C();
  assert.deepStrictEqual(c.missingSettings({}), ['ARCHIVE_MASTER_KEY', 'ARCHIVE_INDEX_KEY', 'GDRIVE_ARCHIVE_FOLDER_ID']);
  assert.deepStrictEqual(c.missingSettings(Object.assign(ENV(), { ARCHIVE_MASTER_KEY: 'c2hvcnQ=' })), ['ARCHIVE_MASTER_KEY']);
  assert.throws(() => c.loadKeys({ BACKUP_ENCRYPTION_KEY: 'x'.repeat(40), JWT_SECRET: 'y'.repeat(40) }), /ARCHIVE_MASTER_KEY/);
  assert.deepStrictEqual(c.missingSettings(ENV()), []);
});

t.test('round trip, and the file holds no plaintext and no data key', () => {
  const keys = KEYS(C());
  const out = build(keys);
  assert.ok(!out.buffer.includes(Buffer.from('ZZMARKER')), 'plaintext in the file');
  assert.strictEqual(out.sha256, crypto.createHash('sha256').update(out.buffer).digest('hex'));
  assert.ok(!out.buffer.includes(Buffer.from(out.wrappedKey, 'base64')));
  const vault = C().openVault(out.buffer, out.wrappedKey, keys);
  assert.strictEqual(vault.header.archiveId, 'MSTR-ARC-0001');
  assert.strictEqual(vault.chunk('roster').toString(), MARKER + ' roster');
  assert.strictEqual(vault.chunk('students/0001').toString(), (MARKER + ' record\n').repeat(50));
  assert.deepStrictEqual(vault.header.chunks.map(c => [c.name, c.records]), [['roster', 1], ['students/0001', 2]]);
});

t.test('one chunk can be read from its byte range alone', () => {
  const keys = KEYS(C());
  const out = build(keys);
  const head = C().readHeader(out.buffer.subarray(0, 65536), keys);
  const meta = head.header.chunks[1];
  const bytes = out.buffer.subarray(head.dataStart + meta.offset, head.dataStart + meta.offset + meta.length);
  assert.ok(C().decryptChunk(head.header, 'students/0001', bytes, out.wrappedKey, keys).toString().startsWith(MARKER));
});

t.test('a flipped byte anywhere is refused', () => {
  const keys = KEYS(C());
  const out = build(keys);
  const flip = at => {
    const copy = Buffer.from(out.buffer);
    copy[at] ^= 0x01;
    return copy;
  };
  const head = C().readHeader(out.buffer, keys);
  const places = [0, 4, 7, 20, head.dataStart - 3, head.dataStart, out.buffer.length - 1];
  for (const at of places) {
    assert.throws(() => {
      const v = C().openVault(flip(at), out.wrappedKey, keys);
      v.header.chunks.forEach(c => v.chunk(c.name));
    }, undefined, `byte ${at} was not noticed`);
  }
});

t.test('chunks cannot be swapped between archives or parts', () => {
  const keys = KEYS(C());
  const a = build(keys);
  const b = build(keys, { archiveId: 'MSTR-ARC-0002' });
  const head = C().readHeader(a.buffer, keys);
  const meta = head.header.chunks[0];
  const bytes = a.buffer.subarray(head.dataStart + meta.offset, head.dataStart + meta.offset + meta.length);
  const other = C().readHeader(b.buffer, keys);
  assert.throws(() => C().decryptChunk(other.header, 'roster', bytes, a.wrappedKey, keys));
});

t.test('the wrong master key, index key or an unknown version is refused', () => {
  const keys = KEYS(C());
  const out = build(keys);
  assert.throws(() => C().openVault(out.buffer, out.wrappedKey, Object.assign({}, keys, { masterKey: crypto.randomBytes(32) })).chunk('roster'));
  assert.throws(() => C().openVault(out.buffer, out.wrappedKey, Object.assign({}, keys, { indexKey: crypto.randomBytes(32) })));
  const future = Buffer.from(out.buffer);
  future[4] = 2;
  assert.throws(() => C().readHeader(future, keys), /version/i);
});

t.test('search tokens are keyed: the same word differs between keys and never contains the word', () => {
  const keys = KEYS(C());
  const a = C().token('name:karthik', keys);
  assert.strictEqual(a, C().token('name:karthik', keys));
  assert.notStrictEqual(a, C().token('name:karthik', KEYS(C())));
  assert.ok(!a.includes('karthik') && /^[a-f0-9]{64}$/.test(a));
});

t.run().then(() => process.exit(process.exitCode || 0));
