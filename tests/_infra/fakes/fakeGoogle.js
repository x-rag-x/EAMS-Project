'use strict';

/**
 * tests/_infra/fakes/fakeGoogle.js
 * Answers the Google addresses Muster calls (token, Drive, Gmail) from memory. `drive` and `mail` switch each on or off.
 */
const KEYS = ['GDRIVE_CLIENT_ID', 'GDRIVE_CLIENT_SECRET', 'GDRIVE_REFRESH_TOKEN', 'GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN'];

function installFakeGoogle() {
  const realFetch = global.fetch;
  const saved = Object.fromEntries(KEYS.map(k => [k, process.env[k]]));
  for (const k of KEYS) process.env[k] = 'synthetic-value';
  const state = { drive: true, mail: true, uploads: 0, files: new Map(), mails: [] };
  const json = body => ({ ok: true, json: async () => body });

  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('oauth2.googleapis.com')) return json({ access_token: 'synthetic-token', expires_in: 3600 });
    if (u.includes('gmail.googleapis.com')) {
      if (!state.mail) return json({ error: 'refused' });
      state.mails.push(Buffer.from(JSON.parse(opts.body).raw, 'base64url').toString('utf8'));
      return json({ id: `mail-${state.mails.length}` });
    }
    if (u.includes('/upload/drive/')) {
      state.uploads++;
      if (!state.drive) return json({ error: 'refused' });
      const id = `fake-drive-file-${state.files.size + 1}`;
      const body = Buffer.from(opts.body);
      const start = body.indexOf('Content-Transfer-Encoding: binary\r\n\r\n') + 'Content-Transfer-Encoding: binary\r\n\r\n'.length;
      state.files.set(id, body.subarray(start, body.lastIndexOf('\r\n---------eams_gdrive_boundary_')));
      return json({ id });
    }
    const media = u.match(/drive\/v3\/files\/([^?]+)\?alt=media/);
    if (media) {
      const file = state.drive && state.files.get(decodeURIComponent(media[1]));
      if (!file) return { ok: false, json: async () => ({}) };
      return { ok: true, headers: new Map(), arrayBuffer: async () => file.buffer.slice(file.byteOffset, file.byteOffset + file.length) };
    }
    if (u.includes('googleapis.com/drive/')) return json(state.drive ? { files: [], id: 'fake-folder-id' } : {});
    return realFetch(url, opts);
  };
  state.restore = () => {
    global.fetch = realFetch;
    for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  };
  return state;
}

module.exports = { installFakeGoogle };
