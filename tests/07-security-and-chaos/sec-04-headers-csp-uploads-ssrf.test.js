'use strict';

/**
 * Ring 7 · Security Suite 04 · HTTP Security Headers, Strict CSP, Upload Policy, ZIP Bomb, SSRF & Traversal
 * Ports legacy IV4-T1, IV4-T3, urlValidation S5, and deleted-sink checks.
 */

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo } = require('../_infra/mongo');
const { getApp } = require('../_infra/app');
const { mintAuthSession } = require('../_infra/auth');
const { assertSecurityHeaders } = require('../_infra/assertions');
const { isValidDriveUrl, isValidDriveFileId } = require('../../utils/urlValidation');
const {
  uploadFor,
  detectFileMagic,
  inspectZipCentralDirectory,
  inspectUploadedFile,
  sanitizeUploadFilename,
} = require('../../utils/uploadPolicy');

function buildSyntheticZipCentralDir({ entriesCount, uncompressedPerEntry }) {
  const cdHeaders = [];
  for (let i = 0; i < Math.min(entriesCount, 1200); i++) {
    const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0);
    h.writeUInt32LE(uncompressedPerEntry >>> 0, 24);
    cdHeaders.push(h);
  }
  const cd = Buffer.concat(cdHeaders);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entriesCount, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(0, 16);
  return Buffer.concat([cd, eocd]);
}

describe('Ring 7 · SEC-04 · Headers, Strict CSP, Upload Safety, ZIP Bombs, SSRF & Deleted Sinks', () => {
  let app;
  let teacher;
  let sudo;

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();
    teacher = await mintAuthSession('teacher');
    sudo = await mintAuthSession('sudo');
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('IV4-T1: upload policy checks magic bytes, rejects spoofed extensions, sanitizes names & blocks ZIP bombs', () => {
    const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    assert.equal(detectFileMagic(pngBuf), 'png');

    // Spoofed extension (.pdf holding PNG bytes + traversal + null byte)
    const spoofed = inspectUploadedFile(
      { originalname: '../../evil\x00.pdf', mimetype: 'application/pdf', buffer: pngBuf, size: pngBuf.length },
      'evidence'
    );
    assert.equal(spoofed.ok, false);

    // Valid PNG computes MD5 checksum and strips path/control chars
    const valid = inspectUploadedFile(
      { originalname: 'sub/dir/my\x07photo.png', mimetype: 'text/plain', buffer: pngBuf, size: pngBuf.length },
      'evidence'
    );
    assert.equal(valid.ok, true);
    assert.equal(valid.mimeType, 'image/png');
    assert.ok(!valid.safeDisplayName.includes('/') && !valid.safeDisplayName.includes('\x07'));
    assert.equal(valid.md5Checksum.length, 32);
    assert.equal(uploadFor('evidence', { maxMB: 5 }).limits.parts, 25);

    const safeName = sanitizeUploadFilename('../secret/' + 'a'.repeat(200) + '.pdf');
    assert.ok(safeName.length <= 120 && !safeName.includes('..'));

    // ZIP bomb central directory limits (>1,000 entries or >50 MB uncompressed)
    assert.equal(inspectZipCentralDirectory(buildSyntheticZipCentralDir({ entriesCount: 1001, uncompressedPerEntry: 100 })).ok, false);
    assert.equal(inspectZipCentralDirectory(buildSyntheticZipCentralDir({ entriesCount: 2, uncompressedPerEntry: 30 * 1024 * 1024 })).ok, false);
    assert.equal(inspectZipCentralDirectory(buildSyntheticZipCentralDir({ entriesCount: 3, uncompressedPerEntry: 1024 })).ok, true);
  });

  it('IV4-T1: /api/system/restore/inspect rejects non-ZIP payload before decryption', async () => {
    const res = await request(app)
      .post('/api/system/restore/inspect')
      .set(sudo.authHeader)
      .attach('backupFile', Buffer.from('not-a-zip-archive-payload'), 'fake.zip');
    assert.equal(res.status, 400);
  });

  it('IV4-T3: X-Request-Id is sanitized and forged custom headers return 400', async () => {
    const rReq = await request(app).get('/healthz').set('X-Request-Id', 'bad!id/etc').set('User-Agent', 'U'.repeat(400));
    assert.equal(rReq.status, 200);
    assert.match(rReq.headers['x-request-id'], /^[A-Za-z0-9_-]{8,64}$/);
    assert.notEqual(rReq.headers['x-request-id'], 'bad!id/etc');

    assert.equal((await request(app).get('/api/logs').set(teacher.authHeader).set('X-Portal', 'superuser')).status, 400);
    assert.equal((await request(app).get('/api/logs').set(teacher.authHeader).set('X-Export-Scope', 'global-hack')).status, 400);
    assert.equal((await request(app).get('/api/logs').set(teacher.authHeader).set('X-Sync-Commit', 'maybe')).status, 400);
    assert.equal((await request(app).get('/api/logs').set(teacher.authHeader).set('Idempotency-Key', 'bad id! /..')).status, 400);
    assert.equal((await request(app).get('/api/logs').set(teacher.authHeader).set('X-Device-Id', 'bad id! /..')).status, 400);
  });

  it('CSP enforces Helmet headers on standard portals and strict nonce + script-src-attr none on /student & /attendance.html', async () => {
    const idx = await request(app).get('/index.html');
    assert.equal(idx.status, 200);
    assertSecurityHeaders(idx, '/index.html');

    for (const p of ['/student', '/attendance.html']) {
      const r = await request(app).get(p);
      if (r.status === 200) {
        const csp = String(r.headers['content-security-policy'] || '');
        assert.ok(csp.includes("script-src-attr 'none'"), `${p} must enforce script-src-attr 'none'`);
        assert.ok(/nonce-[A-Za-z0-9+/=]+/.test(csp), `${p} must include fresh CSP nonce`);
      }
    }
  });

  it('SSRF / Invariant S5: urlValidation accepts only HTTPS Google Drive/Docs URLs and valid fileIds', () => {
    assert.equal(isValidDriveUrl('https://drive.google.com/file/d/1234567890abcdef/view'), true);
    assert.equal(isValidDriveUrl('https://docs.google.com/document/d/1234567890abcdef/edit'), true);
    assert.equal(isValidDriveUrl('http://drive.google.com/file/d/1234567890abcdef'), false);
    assert.equal(isValidDriveUrl('https://drive.google.com.evil.test/x'), false);
    assert.equal(isValidDriveUrl('javascript:alert(1)'), false);
    assert.equal(isValidDriveUrl('data:text/html,<script>alert(1)</script>'), false);
    assert.equal(isValidDriveUrl('http://169.254.169.254/latest/meta-data/'), false);
    assert.equal(isValidDriveUrl('http://127.0.0.1:9999/api/settings'), false);

    assert.equal(isValidDriveFileId('1AbCdEfGhIjKlMnOpQrStUv'), true);
    assert.equal(isValidDriveFileId('../etc/passwd'), false);
    assert.equal(isValidDriveFileId('short'), false);
  });

  it('blocks path traversal, .env exposure, and removed legacy sink POST /api/students/bulk-upload', async () => {
    for (const p of ['/../../package.json', '/%2e%2e/%2e%2e/package.json', '/.env', '/server.js']) {
      const res = await request(app).get(p);
      assert.ok([400, 403, 404].includes(res.status), `Sensitive path ${p} must be blocked (got ${res.status})`);
    }
    const deleted = await request(app).post('/api/students/bulk-upload').set(sudo.authHeader).send({});
    assert.equal(deleted.status, 404, 'Deleted POST /api/students/bulk-upload must return 404');
  });
});
