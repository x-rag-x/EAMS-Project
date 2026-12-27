'use strict';

/**
 * The archive's own door to Google Drive (muster-features Archive, card A0.3).
 * It uses only the GDRIVE_* OAuth settings (no local token file, A-S3) and one folder.
 * `supportsAllDrives` is set, so the folder can later be moved to a Workspace Shared drive.
 */
const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const SETTINGS = ['GDRIVE_CLIENT_ID', 'GDRIVE_CLIENT_SECRET', 'GDRIVE_REFRESH_TOKEN', 'GDRIVE_ARCHIVE_FOLDER_ID'];

function createDrive({ env = process.env, fetch: http = (...args) => fetch(...args) } = {}) {
  let token = null;
  let expires = 0;

  async function resolveArchiveFolderId() {
    if (env === process.env) {
      try {
        const { resolveDriveFolderId } = require('../../utils/googleDrive');
        const dbId = await resolveDriveFolderId('archive');
        if (dbId) return dbId;
      } catch (_) { /* fallback to env */ }
    }
    return String(env.GDRIVE_ARCHIVE_FOLDER_ID || '').trim();
  }

  const missing = () => SETTINGS.filter(name => !String(env[name] || '').trim());

  async function accessToken() {
    if (env === process.env) {
      try {
        const oauthSvc = require('../googleOAuth.service');
        const dbToken = await oauthSvc.getAccessToken('drive');
        if (dbToken) return dbToken;
      } catch (_) { /* fall through to env check */ }
    }
    if (missing().length) throw new Error(`Drive is not configured: ${missing().join(', ')}`);
    if (token && Date.now() < expires - 60000) return token;
    const res = await http('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: String(new URLSearchParams({
        client_id: env.GDRIVE_CLIENT_ID, client_secret: env.GDRIVE_CLIENT_SECRET,
        refresh_token: env.GDRIVE_REFRESH_TOKEN, grant_type: 'refresh_token'
      }))
    });
    const data = await res.json().catch(() => ({}));
    if (!data.access_token) throw new Error('Drive sign-in failed');
    token = data.access_token;
    expires = Date.now() + (Number(data.expires_in) || 3600) * 1000;
    return token;
  }

  // Errors name the step and the status only: never the token or a response body.
  async function call(step, url, options = {}) {
    const bearer = await accessToken();
    const res = await http(url, Object.assign({}, options, { headers: Object.assign({ Authorization: `Bearer ${bearer}` }, options.headers) }));
    if (!res.ok) throw new Error(`Drive ${step} failed (${res.status})`);
    return res;
  }

  const fileUrl = (fileId, query) => `${API}/${encodeURIComponent(fileId)}?supportsAllDrives=true${query ? '&' + query : ''}`;

  /** Resumable upload into the archive folder. */
  async function upload(buffer, name, appProperties = {}) {
    if (env === process.env) {
      const { isDriveSyncEnabled, makeDriveDisabledError } = require('../../utils/googleDrive');
      if (!(await isDriveSyncEnabled())) {
        throw makeDriveDisabledError();
      }
    }
    await accessToken();
    const archiveFolderId = await resolveArchiveFolderId();
    const start = await call('upload', `${UPLOAD}?uploadType=resumable&supportsAllDrives=true&fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Length': String(buffer.length) },
      body: JSON.stringify({ name, parents: [archiveFolderId], appProperties, mimeType: 'application/octet-stream' })
    });
    const session = start.headers.get('location');
    if (!session) throw new Error('Drive upload failed (no session)');
    let sessionUrl;
    try { sessionUrl = new URL(session); } catch (_) { throw new Error('Drive upload failed (invalid session URL)'); }
    if (sessionUrl.protocol !== 'https:' || sessionUrl.hostname !== 'www.googleapis.com') {
      throw new Error('Drive upload failed (untrusted session origin)');
    }
    const res = await call('upload', sessionUrl.toString(), { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(buffer.length) }, body: buffer });
    const data = await res.json();
    if (!data.id) throw new Error('Drive upload failed (no id)');
    return { fileId: data.id };
  }

  async function download(fileId, range) {
    const headers = range ? { Range: `bytes=${range.start}-${range.start + range.length - 1}` } : {};
    const res = await call('download', fileUrl(fileId, 'alt=media'), { headers });
    const buffer = Buffer.from(await res.arrayBuffer());
    // A server that ignores Range answers with the whole file.
    if (range && buffer.length > range.length) return buffer.subarray(range.start, range.start + range.length);
    return buffer;
  }

  async function metadata(fileId) {
    const res = await call('metadata', fileUrl(fileId, 'fields=id,size,md5Checksum,trashed'));
    const data = await res.json();
    if (data.trashed) throw new Error('Drive metadata failed (trashed)');
    return { size: Number(data.size), md5Checksum: data.md5Checksum || '' };
  }

  /** Removes every permission but the owner's and stops others re-sharing. */
  async function assertPrivate(fileId) {
    const base = `${API}/${encodeURIComponent(fileId)}/permissions`;
    const res = await call('permissions', `${base}?supportsAllDrives=true&fields=permissions(id,type,role,permissionDetails)`);
    const { permissions = [] } = await res.json();
    const removed = [];
    const left = [];
    for (const p of permissions) {
      if (p.role === 'owner' || p.role === 'organizer' || p.role === 'fileOrganizer') continue;
      try {
        await call('permissions', `${base}/${encodeURIComponent(p.id)}?supportsAllDrives=true`, { method: 'DELETE' });
        removed.push(`${p.type}:${p.role}`);
      } catch (err) {
        // Inherited from the folder or Shared drive: it has to be fixed there.
        left.push(`${p.type}:${p.role}`);
      }
    }
    await call('lock sharing', fileUrl(fileId), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ copyRequiresWriterPermission: true, writersCanShare: false })
    }).catch(err => {
      if (!/\(403\)/.test(err.message)) throw err; // Shared drives manage sharing at drive level
    });
    return { removed, left };
  }

  async function trash(fileId) {
    await call('trash', fileUrl(fileId), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) });
  }

  return { upload, download, metadata, assertPrivate, trash, missing };
}

module.exports = { createDrive, SETTINGS };
