/**
 * tests/helpers/fakeDrive.js
 * driveApi(): a fake of the few Google Drive REST calls the archive uses (as a `fetch`).
 * fakeDrive(): an in-memory object with the adapter's own interface, for pipeline tests.
 */
'use strict';

const crypto = require('crypto');

const md5 = data => crypto.createHash('md5').update(data).digest('hex');

function respond(status, body, headers = {}) {
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body === undefined ? '' : JSON.stringify(body));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: name => headers[String(name).toLowerCase()] || null },
    json: async () => JSON.parse(buffer.toString() || '{}'),
    text: async () => buffer.toString(),
    arrayBuffer: async () => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
  };
}

function driveApi() {
  const files = new Map();
  const pending = new Map();
  const calls = [];
  const token = 'ya29.SECRET-TOKEN';
  let n = 0;

  async function fetch(url, options = {}) {
    calls.push({ url, method: options.method || 'GET' });
    const u = new URL(url);
    if (u.hostname === 'oauth2.googleapis.com') return respond(200, { access_token: token, expires_in: 3600 });
    const method = options.method || 'GET';

    if (u.pathname === '/upload/drive/v3/files' && method === 'POST') {
      const id = 'session' + (++n);
      pending.set(id, JSON.parse(options.body));
      return respond(200, {}, { location: `https://upload.example/${id}` });
    }
    if (u.hostname === 'upload.example') {
      const meta = pending.get(u.pathname.slice(1));
      const fileId = 'file-' + String(++n).padStart(8, '0');
      files.set(fileId, Object.assign({}, meta, { data: Buffer.from(options.body), permissions: [{ id: 'p-owner', type: 'user', role: 'owner' }] }));
      return respond(200, { id: fileId });
    }
    const match = u.pathname.match(/^\/drive\/v3\/files\/([^/]+)(?:\/permissions(?:\/([^/]+))?)?$/);
    const file = match && files.get(decodeURIComponent(match[1]));
    if (!file) return respond(404, { error: { message: 'File not found' } });
    if (u.pathname.includes('/permissions')) {
      if (method === 'DELETE') {
        file.permissions = file.permissions.filter(p => p.id !== match[2]);
        return respond(204);
      }
      return respond(200, { permissions: file.permissions });
    }
    if (method === 'PATCH') {
      Object.assign(file, JSON.parse(options.body));
      return respond(200, { id: match[1] });
    }
    if (u.searchParams.get('alt') === 'media') {
      const range = /bytes=(\d+)-(\d+)/.exec((options.headers && options.headers.Range) || '');
      return range ? respond(206, file.data.subarray(Number(range[1]), Number(range[2]) + 1)) : respond(200, file.data);
    }
    return respond(200, { id: match[1], size: String(file.data.length), md5Checksum: md5(file.data), trashed: Boolean(file.trashed) });
  }

  return { fetch, files, calls, token };
}

/** The adapter interface in memory. Set `fail.<method>` to make a call throw. */
function fakeDrive() {
  const files = new Map();
  const fail = {};
  const calls = [];
  let n = 0;
  const check = name => {
    calls.push(name);
    if (fail[name]) {
      if (typeof fail[name] === 'number') fail[name] -= 1;
      const error = new Error(`Drive ${name} failed`);
      throw error;
    }
  };
  const need = id => {
    const file = files.get(id);
    if (!file || file.trashed) throw new Error('Drive download failed (404)');
    return file;
  };
  return {
    files,
    fail,
    calls,
    async upload(buffer, name, appProperties) {
      check('upload');
      const fileId = 'file-' + String(++n).padStart(8, '0');
      files.set(fileId, { name, appProperties, data: Buffer.from(buffer), permissions: [] });
      return { fileId };
    },
    async download(fileId, range) {
      check('download');
      const { data } = need(fileId);
      return range ? Buffer.from(data.subarray(range.start, range.start + range.length)) : Buffer.from(data);
    },
    async metadata(fileId) {
      check('metadata');
      const file = need(fileId);
      return { size: file.data.length, md5Checksum: md5(file.data) };
    },
    async assertPrivate(fileId) {
      check('assertPrivate');
      const file = need(fileId);
      const removed = file.permissions.splice(0);
      return { removed, left: [] };
    },
    async trash(fileId) {
      check('trash');
      if (files.has(fileId)) files.get(fileId).trashed = true;
    }
  };
}

module.exports = { driveApi, fakeDrive };
