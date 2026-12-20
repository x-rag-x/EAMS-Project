'use strict';

/**
 * services/driveManager.js
 * In-app Google Drive & Storage Manager for Sudo Admins (Control Portal).
 * Provides Drive quota inspection, folder/file browsing, create/rename/move/trash/delete,
 * upload/download, and DB-backed app folder assignment management (with .env fallback).
 */

const M = require('../models');
const cfg = require('../config');
const { getDriveAccessToken, resolveDriveFolderId, isDriveSyncEnabled, makeDriveDisabledError, DRIVE_DISABLED_MSG } = require('../utils/googleDrive');
const { getSettings, invalidateSettingsCache } = require('../utils/settingsCache');

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

function isValidDriveId(id) {
  if (!id || typeof id !== 'string') return false;
  if (id === 'root') return true;
  return /^[A-Za-z0-9_-]{5,200}$/.test(id);
}

function escapeDriveQuery(str) {
  return String(str || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function driveFetch(url, options = {}) {
  if (!(await isDriveSyncEnabled())) {
    throw makeDriveDisabledError();
  }
  const token = await getDriveAccessToken();
  if (!token) {
    const err = new Error('Google Drive OAuth is not configured or token refresh failed.');
    err.status = 503;
    throw err;
  }

  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.headers || {})
    }
  });

  if (!res.ok) {
    let msg = `Google Drive API error (${res.status})`;
    try {
      const payload = await res.json();
      if (payload?.error?.message) msg = payload.error.message;
    } catch (_) { /* ignore non-JSON */ }
    const err = new Error(msg);
    err.status = res.status >= 400 && res.status < 500 ? res.status : 502;
    throw err;
  }

  return res;
}

/**
 * Returns Google Drive account & storage quota overview.
 */
async function getStorageOverview() {
  if (!(await isDriveSyncEnabled())) {
    return {
      connected: false,
      disabled: true,
      code: 'DRIVE_SYNC_DISABLED',
      error: DRIVE_DISABLED_MSG
    };
  }
  const token = await getDriveAccessToken();
  if (!token) {
    return {
      connected: false,
      error: 'Google Drive OAuth credentials are not configured or could not be refreshed.'
    };
  }

  try {
    const res = await driveFetch(`${DRIVE_API}/about?fields=user(displayName,emailAddress,photoLink),storageQuota(limit,usage,usageInDrive,usageInDriveTrash)`);
    const data = await res.json();
    const q = data.storageQuota || {};
    const limit = Number(q.limit || 0);
    const usage = Number(q.usage || 0);
    const usageInDrive = Number(q.usageInDrive || 0);
    const usageInDriveTrash = Number(q.usageInDriveTrash || 0);
    const free = limit > 0 ? Math.max(0, limit - usage) : null;
    const usedPct = limit > 0 ? Math.min(100, Math.round((usage / limit) * 1000) / 10) : null;

    return {
      connected: true,
      user: data.user || null,
      quota: {
        limit,
        usage,
        usageInDrive,
        usageInDriveTrash,
        free,
        usedPct
      }
    };
  } catch (err) {
    return {
      connected: false,
      error: err.message || 'Unable to fetch Drive storage quota.'
    };
  }
}

/**
 * Fetches metadata for a single file or folder.
 */
async function getItemMeta(fileId) {
  if (!isValidDriveId(fileId)) {
    const err = new Error('Invalid Google Drive ID.');
    err.status = 400;
    throw err;
  }
  const fields = 'id,name,mimeType,size,parents,webViewLink,modifiedTime,createdTime,trashed';
  const res = await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=${encodeURIComponent(fields)}`);
  return res.json();
}

/**
 * Builds breadcrumb trail up to 6 levels deep.
 */
async function buildBreadcrumbs(folderId) {
  const trail = [];
  let cursor = folderId;
  let guard = 0;

  while (cursor && cursor !== 'root' && guard < 6) {
    try {
      const meta = await getItemMeta(cursor);
      trail.unshift({ id: meta.id, name: meta.name });
      cursor = Array.isArray(meta.parents) && meta.parents.length ? meta.parents[0] : null;
    } catch (_) {
      break;
    }
    guard += 1;
  }

  trail.unshift({ id: 'root', name: 'My Drive' });
  return trail;
}

/**
 * Lists folders and files in a Drive folder (or global search when `q` is given).
 */
async function listFolder({ folderId = 'root', q = '', pageToken = '', pageSize = 50, trashedOnly = false } = {}) {
  const targetId = isValidDriveId(folderId) ? folderId : 'root';
  const clauses = [];

  if (trashedOnly) {
    clauses.push('trashed = true');
  } else {
    clauses.push('trashed = false');
    if (q && q.trim()) {
      clauses.push(`name contains '${escapeDriveQuery(q.trim())}'`);
    } else {
      clauses.push(`'${escapeDriveQuery(targetId)}' in parents`);
    }
  }

  const fields = 'nextPageToken,files(id,name,mimeType,size,modifiedTime,createdTime,parents,webViewLink,trashed,capabilities(canRename,canDelete,canTrash))';
  const params = new URLSearchParams({
    q: clauses.join(' and '),
    fields,
    orderBy: 'folder,name',
    pageSize: String(Math.min(100, Math.max(10, Number(pageSize) || 50))),
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true'
  });
  if (pageToken) params.set('pageToken', pageToken);

  const res = await driveFetch(`${DRIVE_API}/files?${params.toString()}`);
  const data = await res.json();

  const items = (data.files || []).map(f => ({
    id: f.id,
    name: f.name,
    isFolder: f.mimeType === FOLDER_MIME,
    mimeType: f.mimeType,
    size: f.size ? Number(f.size) : 0,
    modifiedTime: f.modifiedTime || null,
    createdTime: f.createdTime || null,
    parents: f.parents || [],
    webViewLink: f.webViewLink || (f.mimeType === FOLDER_MIME
      ? `https://drive.google.com/drive/folders/${f.id}`
      : `https://drive.google.com/file/d/${f.id}/view`),
    trashed: Boolean(f.trashed),
    capabilities: f.capabilities || {}
  }));

  let currentFolder = { id: 'root', name: 'My Drive', parents: [] };
  let breadcrumbs = [{ id: 'root', name: 'My Drive' }];

  if (!trashedOnly && !q.trim() && targetId !== 'root') {
    try {
      currentFolder = await getItemMeta(targetId);
      breadcrumbs = await buildBreadcrumbs(targetId);
    } catch (_) {
      currentFolder = { id: targetId, name: targetId, parents: ['root'] };
      breadcrumbs = [{ id: 'root', name: 'My Drive' }, { id: targetId, name: targetId }];
    }
  }

  return {
    folder: currentFolder,
    breadcrumbs,
    items,
    nextPageToken: data.nextPageToken || null
  };
}

/**
 * Creates a new folder in Google Drive.
 */
async function createFolder({ name, parentId = 'root' }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) {
    const err = new Error('Folder name is required.');
    err.status = 400;
    throw err;
  }
  const targetParent = isValidDriveId(parentId) ? parentId : 'root';
  const fields = 'id,name,mimeType,parents,webViewLink,modifiedTime';

  const res = await driveFetch(`${DRIVE_API}/files?supportsAllDrives=true&fields=${encodeURIComponent(fields)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({
      name: cleanName,
      mimeType: FOLDER_MIME,
      parents: [targetParent]
    })
  });
  const created = await res.json();
  return {
    ...created,
    isFolder: true,
    webViewLink: created.webViewLink || `https://drive.google.com/drive/folders/${created.id}`
  };
}

/**
 * Renames a file or folder in Google Drive.
 */
async function renameItem({ fileId, name }) {
  if (!isValidDriveId(fileId) || fileId === 'root') {
    const err = new Error('A valid Drive item ID is required.');
    err.status = 400;
    throw err;
  }
  const cleanName = String(name || '').trim();
  if (!cleanName) {
    const err = new Error('New name is required.');
    err.status = 400;
    throw err;
  }

  const fields = 'id,name,mimeType,modifiedTime,webViewLink,parents';
  const res = await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=${encodeURIComponent(fields)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({ name: cleanName })
  });
  return res.json();
}

/**
 * Moves a file or folder to another parent folder.
 */
async function moveItem({ fileId, targetParentId }) {
  if (!isValidDriveId(fileId) || fileId === 'root' || !isValidDriveId(targetParentId)) {
    const err = new Error('Valid source and target folder IDs are required.');
    err.status = 400;
    throw err;
  }
  if (fileId === targetParentId) {
    const err = new Error('Cannot move a folder into itself.');
    err.status = 400;
    throw err;
  }

  const meta = await getItemMeta(fileId);
  const removeParents = Array.isArray(meta.parents) ? meta.parents.join(',') : '';

  const params = new URLSearchParams({
    supportsAllDrives: 'true',
    addParents: targetParentId,
    fields: 'id,name,parents,mimeType,webViewLink'
  });
  if (removeParents) params.set('removeParents', removeParents);

  const res = await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?${params.toString()}`, {
    method: 'PATCH'
  });
  return res.json();
}

/**
 * Moves an item to Drive Trash or restores it from Trash.
 */
async function setTrashed({ fileId, trashed = true }) {
  if (!isValidDriveId(fileId) || fileId === 'root') {
    const err = new Error('A valid Drive item ID is required.');
    err.status = 400;
    throw err;
  }
  const res = await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=id,name,trashed`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({ trashed: Boolean(trashed) })
  });
  return res.json();
}

/**
 * Permanently deletes a file or folder from Google Drive.
 */
async function deletePermanent({ fileId }) {
  if (!isValidDriveId(fileId) || fileId === 'root') {
    const err = new Error('A valid Drive item ID is required.');
    err.status = 400;
    throw err;
  }
  await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`, {
    method: 'DELETE'
  });
  return { id: fileId, deleted: true };
}

/**
 * Uploads a buffer directly into a Google Drive folder.
 */
async function uploadFile({ buffer, fileName, mimeType = 'application/octet-stream', parentId = 'root' }) {
  if (!(await isDriveSyncEnabled())) {
    throw makeDriveDisabledError();
  }
  const token = await getDriveAccessToken();
  if (!token) {
    const err = new Error('Google Drive OAuth is not configured.');
    err.status = 503;
    throw err;
  }
  const targetParent = isValidDriveId(parentId) ? parentId : 'root';
  const boundary = '-------muster_drive_mgr_' + Date.now();
  const delimiter = `\r\n--${boundary}\r\n`;
  const closeDelim = `\r\n--${boundary}--`;

  const metadata = {
    name: fileName,
    parents: [targetParent]
  };

  const safeMime = /^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/.test(String(mimeType || '').trim())
    ? String(mimeType).trim()
    : 'application/octet-stream';
  const multipartHeader = Buffer.from(
    delimiter +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(metadata) +
    delimiter +
    `Content-Type: ${safeMime}\r\n` +
    'Content-Transfer-Encoding: binary\r\n\r\n'
  );
  const body = Buffer.concat([multipartHeader, buffer, Buffer.from(closeDelim)]);

  const res = await fetch(`${DRIVE_UPLOAD_API}/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,size,webViewLink,modifiedTime`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
      'Content-Length': String(body.length)
    },
    body
  });

  const data = await res.json();
  if (!res.ok || !data.id) {
    const err = new Error(data?.error?.message || `Upload failed (${res.status})`);
    err.status = 502;
    throw err;
  }

  return {
    ...data,
    isFolder: false,
    size: data.size ? Number(data.size) : buffer.length,
    webViewLink: data.webViewLink || `https://drive.google.com/file/d/${data.id}/view`
  };
}

/**
 * Downloads a file from Google Drive as a Buffer with metadata.
 */
async function downloadFile({ fileId }) {
  const meta = await getItemMeta(fileId);
  if (meta.mimeType === FOLDER_MIME) {
    const err = new Error('Folders cannot be downloaded directly.');
    err.status = 400;
    throw err;
  }
  const res = await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`);
  const buffer = Buffer.from(await res.arrayBuffer());
  return {
    buffer,
    name: meta.name || 'download',
    mimeType: meta.mimeType || 'application/octet-stream'
  };
}

/**
 * Returns all app Drive folder assignments (DB Settings + .env fallback) with live Drive folder names.
 */
async function getAssignments() {
  const settings = await getSettings(['driveSync', 'evidence']);
  const ds = settings.driveSync || {};
  const ev = settings.evidence || {};

  const roles = [
    {
      role: 'backup',
      label: 'Database Backups',
      envKey: 'GDRIVE_BACKUP_FOLDER_ID',
      settingKey: 'driveSync.backupFolderId',
      dbValue: String(ds.backupFolderId || '').trim(),
      envValue: String(cfg.GDRIVE_BACKUP_FOLDER_ID || process.env.GDRIVE_BACKUP_FOLDER_ID || '').trim(),
      effectiveId: await resolveDriveFolderId('backup')
    },
    {
      role: 'bulk',
      label: 'Bulk Import & Restore',
      envKey: 'GDRIVE_BULK_FOLDER_ID',
      settingKey: 'driveSync.bulkFolderId',
      dbValue: String(ds.bulkFolderId || '').trim(),
      envValue: String(cfg.GDRIVE_BULK_FOLDER_ID || process.env.GDRIVE_BULK_FOLDER_ID || '').trim(),
      effectiveId: await resolveDriveFolderId('bulk')
    },
    {
      role: 'archive',
      label: 'Archive Vault',
      envKey: 'GDRIVE_ARCHIVE_FOLDER_ID',
      settingKey: 'driveSync.archiveFolderId',
      dbValue: String(ds.archiveFolderId || '').trim(),
      envValue: String(process.env.GDRIVE_ARCHIVE_FOLDER_ID || '').trim(),
      effectiveId: await resolveDriveFolderId('archive')
    },
    {
      role: 'evidence',
      label: 'Evidence & Shared Drive',
      envKey: 'GOOGLE_SHARED_DRIVE_ID',
      settingKey: 'driveSync.evidenceFolderId',
      dbValue: String(ds.evidenceFolderId || ev.driveSharedDriveId || '').trim(),
      envValue: String(process.env.GOOGLE_SHARED_DRIVE_ID || '').trim(),
      effectiveId: await resolveDriveFolderId('evidence')
    }
  ];

  // Resolve folder names in parallel (best-effort)
  const enriched = await Promise.all(roles.map(async (item) => {
    let folderName = null;
    let accessible = false;
    if (item.effectiveId && isValidDriveId(item.effectiveId)) {
      try {
        const meta = await getItemMeta(item.effectiveId);
        folderName = meta.name || null;
        accessible = !meta.trashed;
      } catch (_) {
        folderName = null;
        accessible = false;
      }
    }
    return {
      ...item,
      source: item.dbValue ? 'db' : (item.envValue ? 'env' : 'unset'),
      folderName,
      accessible
    };
  }));

  return enriched;
}

/**
 * Updates DB-backed Drive folder assignments and invalidates settings cache immediately.
 */
async function updateAssignments(updates, updatedBy = 'Sudo Admin') {
  const allowedFields = ['backupFolderId', 'bulkFolderId', 'archiveFolderId', 'evidenceFolderId'];
  const doc = await M.Settings.findOne({ key: 'driveSync' });
  const current = doc?.value ? { ...doc.value } : {};

  for (const field of allowedFields) {
    if (Object.prototype.hasOwnProperty.call(updates, field)) {
      const val = String(updates[field] || '').trim();
      if (val && !isValidDriveId(val)) {
        const err = new Error(`Invalid Drive folder ID for ${field}.`);
        err.status = 400;
        throw err;
      }
      current[field] = val;
    }
  }

  await M.Settings.findOneAndUpdate(
    { key: 'driveSync' },
    {
      $set: {
        key: 'driveSync',
        card: 'Google Drive Sync',
        value: current,
        updatedBy,
        updatedAt: new Date()
      }
    },
    { upsert: true, returnDocument: 'after' }
  );

  invalidateSettingsCache('driveSync');

  if (Object.prototype.hasOwnProperty.call(updates, 'evidenceFolderId')) {
    const evDoc = await M.Settings.findOne({ key: 'evidence' });
    const evVal = evDoc?.value ? { ...evDoc.value } : {};
    evVal.driveSharedDriveId = String(updates.evidenceFolderId || '').trim();
    await M.Settings.findOneAndUpdate(
      { key: 'evidence' },
      {
        $set: {
          key: 'evidence',
          card: 'Evidence & Drive Storage',
          value: evVal,
          updatedBy,
          updatedAt: new Date()
        }
      },
      { upsert: true, returnDocument: 'after' }
    );
    invalidateSettingsCache('evidence');
  }

  return getAssignments();
}

module.exports = {
  isValidDriveId,
  getStorageOverview,
  getItemMeta,
  listFolder,
  createFolder,
  renameItem,
  moveItem,
  setTrashed,
  deletePermanent,
  uploadFile,
  downloadFile,
  getAssignments,
  updateAssignments
};
