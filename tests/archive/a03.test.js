/**
 * tests/archive/a03.test.js
 * Card A0.3: the Drive adapter, against a fake Google Drive HTTP API.
 */
'use strict';

const assert = require('assert');
const { suite } = require('../helpers/harness');
const { driveApi } = require('../helpers/fakeDrive');

const t = suite('Archive Drive adapter (A0.3)');
const load = () => require('../../services/archive/drive');
const ENV = { GDRIVE_CLIENT_ID: 'id', GDRIVE_CLIENT_SECRET: 'secret', GDRIVE_REFRESH_TOKEN: 'refresh', GDRIVE_ARCHIVE_FOLDER_ID: 'folder-1' };

const make = (env = ENV) => {
  const api = driveApi();
  return { api, drive: load().createDrive({ env, fetch: api.fetch }) };
};

t.test('A-S3 without the OAuth settings nothing works, and no local token file is read', async () => {
  const { api, drive } = make({ GDRIVE_ARCHIVE_FOLDER_ID: 'folder-1' });
  await assert.rejects(() => drive.upload(Buffer.from('x'), 'a.mvault', {}), /not configured/i);
  assert.strictEqual(api.calls.length, 0);
});

t.test('upload goes to the archive folder with an opaque name and no description', async () => {
  const { api, drive } = make();
  const { fileId } = await drive.upload(Buffer.from('cipherbytes'), 'MSTR-ARC-0001.p1.mvault', { musterArchive: 'MSTR-ARC-0001', part: '1' });
  const file = api.files.get(fileId);
  assert.deepStrictEqual(file.parents, ['folder-1']);
  assert.strictEqual(file.name, 'MSTR-ARC-0001.p1.mvault');
  assert.strictEqual(file.description, undefined);
  assert.strictEqual(file.data.toString(), 'cipherbytes');
  assert.deepStrictEqual(file.appProperties, { musterArchive: 'MSTR-ARC-0001', part: '1' });
});

t.test('Range reads return exactly the bytes asked for', async () => {
  const { drive } = make();
  const { fileId } = await drive.upload(Buffer.from('0123456789'), 'a.mvault', {});
  assert.strictEqual((await drive.download(fileId, { start: 2, length: 4 })).toString(), '2345');
  assert.strictEqual((await drive.download(fileId)).toString(), '0123456789');
  const meta = await drive.metadata(fileId);
  assert.strictEqual(meta.size, 10);
  assert.strictEqual(meta.md5Checksum.length, 32);
});

t.test('assertPrivate removes every permission but the owner, reports it and locks sharing', async () => {
  const { api, drive } = make();
  const { fileId } = await drive.upload(Buffer.from('x'), 'a.mvault', {});
  api.files.get(fileId).permissions.push({ id: 'p-any', type: 'anyone', role: 'reader' }, { id: 'p-user', type: 'user', role: 'writer' });
  const result = await drive.assertPrivate(fileId);
  assert.deepStrictEqual(result.removed.sort(), ['anyone:reader', 'user:writer']);
  assert.deepStrictEqual(result.left, []);
  const file = api.files.get(fileId);
  assert.deepStrictEqual(file.permissions.map(p => p.role), ['owner']);
  assert.strictEqual(file.copyRequiresWriterPermission, true);
  assert.strictEqual(file.writersCanShare, false);
  assert.deepStrictEqual((await drive.assertPrivate(fileId)).removed, []);
});

t.test('trash, and errors never carry the access token', async () => {
  const { api, drive } = make();
  const { fileId } = await drive.upload(Buffer.from('x'), 'a.mvault', {});
  await drive.trash(fileId);
  assert.strictEqual(api.files.get(fileId).trashed, true);
  await assert.rejects(() => drive.download('missing-file'), e => /download/i.test(e.message) && !e.message.includes(api.token));
});

t.run().then(() => process.exit(process.exitCode || 0));
