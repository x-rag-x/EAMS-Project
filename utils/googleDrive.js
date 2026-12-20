/**
 * utils/googleDrive.js
 * Integrates with Google Drive CLI / API to upload encrypted Muster backup archives,
 * student OD evidence files, and generate shareable web access links.
 */

const { execFile } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const cfg = require('../config');

const BACKUP_FOLDER_ID = cfg.GDRIVE_BACKUP_FOLDER_ID || process.env.GDRIVE_BACKUP_FOLDER_ID || '';
const BULK_BACKUP_FOLDER_ID = cfg.GDRIVE_BULK_FOLDER_ID || process.env.GDRIVE_BULK_FOLDER_ID || '';
const { getSettings } = require('./settingsCache');

const DRIVE_DISABLED_MSG = 'Google Drive Sync is turned off in Settings › Google Drive Sync. Enable it to sync or manage Drive files.';

/**
 * Checks whether Google Drive Sync is enabled in institutional Settings.
 * @param {'backup'|'attendance'|''} [role]
 * @returns {Promise<boolean>}
 */
async function isDriveSyncEnabled(role = '') {
  try {
    const s = await getSettings(['driveSync']);
    const ds = (s && s.driveSync) || {};
    if (ds.enabled === false) return false;
    if (role === 'backup' && ds.syncSystemBackups === false) return false;
    if (role === 'attendance' && ds.syncAttendanceReports === false) return false;
    return true;
  } catch (_) {
    return true;
  }
}

function makeDriveDisabledError(role = '') {
  let msg = DRIVE_DISABLED_MSG;
  let disabledSettings = [{ key: 'driveSync.enabled', label: 'Enable Google Drive Sync (driveSync.enabled)' }];
  if (role === 'backup') {
    msg = 'Google Drive backup sync is turned off in Settings › Google Drive Sync. Enable Google Drive Sync and Sync System Backups to upload backups.';
    disabledSettings = [
      { key: 'driveSync.enabled', label: 'Enable Google Drive Sync (driveSync.enabled)' },
      { key: 'driveSync.syncSystemBackups', label: 'Sync System Backups (driveSync.syncSystemBackups)' }
    ];
  } else if (role === 'attendance') {
    msg = 'Google Drive attendance report sync is turned off in Settings › Google Drive Sync. Enable it to export reports to Drive.';
    disabledSettings = [
      { key: 'driveSync.enabled', label: 'Enable Google Drive Sync (driveSync.enabled)' },
      { key: 'driveSync.syncAttendanceReports', label: 'Sync Attendance Reports (driveSync.syncAttendanceReports)' }
    ];
  }
  const err = new Error(msg);
  err.status = 403;
  err.code = 'DRIVE_SYNC_DISABLED';
  err.featureDisabled = true;
  err.disabledSettings = disabledSettings;
  return err;
}

/**
 * Resolves the active Google Drive folder ID for a given app role.
 * Prioritizes DB Settings (driveSync / evidence) for instant runtime updates,
 * falling back to environment variables (.env).
 * @param {'backup'|'bulk'|'archive'|'evidence'} role
 * @returns {Promise<string>}
 */
async function resolveDriveFolderId(role) {
  try {
    const s = await getSettings(['driveSync', 'evidence']);
    const ds = s.driveSync || {};
    const ev = s.evidence || {};
    if (role === 'backup') {
      return String(ds.backupFolderId || '').trim() || cfg.GDRIVE_BACKUP_FOLDER_ID || process.env.GDRIVE_BACKUP_FOLDER_ID || '';
    }
    if (role === 'bulk') {
      return String(ds.bulkFolderId || '').trim() || cfg.GDRIVE_BULK_FOLDER_ID || process.env.GDRIVE_BULK_FOLDER_ID || '';
    }
    if (role === 'archive') {
      return String(ds.archiveFolderId || '').trim() || process.env.GDRIVE_ARCHIVE_FOLDER_ID || '';
    }
    if (role === 'evidence') {
      return String(ds.evidenceFolderId || ev.driveSharedDriveId || '').trim() || process.env.GOOGLE_SHARED_DRIVE_ID || '';
    }
  } catch (_) {
    // fallback to env below
  }
  if (role === 'backup') return BACKUP_FOLDER_ID;
  if (role === 'bulk') return BULK_BACKUP_FOLDER_ID;
  if (role === 'archive') return process.env.GDRIVE_ARCHIVE_FOLDER_ID || '';
  if (role === 'evidence') return process.env.GOOGLE_SHARED_DRIVE_ID || '';
  return '';
}

/**
 * Finds the gdrive command path.
 */
function getGdriveCmd() {
  const customCmd = path.join(os.homedir(), '.gemini', 'antigravity', 'bin', 'gdrive.cmd');
  if (fs.existsSync(customCmd)) {
    return customCmd;
  }
  return 'gdrive';
}

let _cachedDriveToken = null;
let _driveTokenExpiresAt = 0;

/**
 * Retrieves or refreshes Google OAuth2 access token for Google Drive API v3.
 * Prioritizes environment variables, falling back to local plugin token file.
 */
async function getDriveAccessToken() {
  if (_cachedDriveToken && Date.now() < _driveTokenExpiresAt - 60000) {
    return _cachedDriveToken;
  }

  let clientId = process.env.GDRIVE_CLIENT_ID;
  let clientSecret = process.env.GDRIVE_CLIENT_SECRET;
  let refreshToken = process.env.GDRIVE_REFRESH_TOKEN;

  if ((!clientId || !clientSecret || !refreshToken) && process.env.NODE_ENV === 'development' && process.env.ALLOW_MCP_FALLBACK === 'true') {
    const localTokenPath = path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'gdrive', 'token.json');
    if (fs.existsSync(localTokenPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(localTokenPath, 'utf8'));
        clientId = clientId || raw.client_id;
        clientSecret = clientSecret || raw.client_secret;
        refreshToken = refreshToken || raw.token?.refresh_token;
      } catch (e) {
        // ignore JSON parse error
      }
    }
  }

  if (!clientId || !clientSecret || !refreshToken) {
    return null;
  }

  try {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token'
      })
    });

    const data = await res.json();
    if (data.access_token) {
      _cachedDriveToken = data.access_token;
      _driveTokenExpiresAt = Date.now() + (parseInt(data.expires_in, 10) || 3600) * 1000;
      return _cachedDriveToken;
    }
    console.warn('[GoogleDrive] Access token refresh response:', data);
  } catch (err) {
    console.warn('[GoogleDrive] Error refreshing Drive access token:', err.message);
  }

  return null;
}

/**
 * Uploads a file directly to Google Drive via Google Drive REST API v3 (Multipart).
 */
async function uploadViaDriveApi(localFilePath, folderId) {
  if (!(await isDriveSyncEnabled())) {
    return { success: false, skipped: true, disabled: true, code: 'DRIVE_SYNC_DISABLED', error: DRIVE_DISABLED_MSG };
  }
  try {
    const accessToken = await getDriveAccessToken();
    if (!accessToken) return null;

    const fileName = path.basename(localFilePath);
    const fileBuffer = fs.readFileSync(localFilePath);
    const mimeType = fileName.endsWith('.zip') ? 'application/zip' : 'application/octet-stream';

    const boundary = '-------eams_gdrive_boundary_' + Date.now();
    const delimiter = `\r\n--${boundary}\r\n`;
    const closeDelim = `\r\n--${boundary}--`;

    const metadata = {
      name: fileName,
      ...(folderId ? { parents: [folderId] } : {})
    };

    const multipartHeader = Buffer.from(
      delimiter +
      'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
      JSON.stringify(metadata) +
      delimiter +
      `Content-Type: ${mimeType}\r\n` +
      'Content-Transfer-Encoding: binary\r\n\r\n'
    );
    const multipartFooter = Buffer.from(closeDelim);
    const body = Buffer.concat([multipartHeader, fileBuffer, multipartFooter]);

    const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
        'Content-Length': String(body.length)
      },
      body
    });

    const data = await res.json();
    if (data.id) {
      return {
        success: true,
        fileId: data.id,
        driveUrl: `https://drive.google.com/file/d/${data.id}/view?usp=drivesdk`,
        provider: 'drive-api'
      };
    }
    console.warn('[GoogleDrive] REST API upload returned non-ID payload:', data);
    return null;
  } catch (err) {
    console.warn('[GoogleDrive] REST API upload error:', err.message);
    return null;
  }
}

/**
 * Uploads a local file to Google Drive under the designated backup folder.
 * Uses Direct Drive API v3 via OAuth2 tokens if configured in .env,
 * falling back gracefully to the gdrive CLI if needed.
 * @param {string} localFilePath - Full path to the file to upload
 * @param {Object} [options]
 * @param {string} [options.parentFolderId] - Parent folder ID (default: backup folder)
 * @returns {Promise<{ success: boolean, fileId: string, driveUrl: string, error?: string }>}
 */
async function uploadFileToDrive(localFilePath, options = {}) {
  const role = options.role || '';
  if (!(await isDriveSyncEnabled(role))) {
    const err = makeDriveDisabledError(role);
    return { success: false, skipped: true, disabled: true, code: 'DRIVE_SYNC_DISABLED', fileId: null, driveUrl: null, error: err.message };
  }
  const folderId = options.parentFolderId || (await resolveDriveFolderId('backup'));

  // Attempt direct upload via Google Drive REST API v3
  const apiResult = await uploadViaDriveApi(localFilePath, folderId);
  if (apiResult && apiResult.success) {
    return apiResult;
  }

  // Fallback to gdrive CLI if API upload was unavailable or errored
  const gdrive = getGdriveCmd();

  return new Promise((resolve) => {
    const args = ['mutate', 'upload', localFilePath];
    if (folderId) {
      args.push('--parent', folderId);
    }

    execFile(gdrive, args, { timeout: 120000, shell: false }, (err, stdout, stderr) => {
      if (err) {
        console.warn('[GoogleDrive] Upload command error:', err.message, stderr);
        // Try fallback without parent flag if folder fails
        if (folderId) {
          return execFile(gdrive, ['mutate', 'upload', localFilePath], { timeout: 120000, shell: false }, (fbErr, fbStdout, fbStderr) => {
            if (fbErr) {
              return resolve({
                success: false,
                fileId: null,
                driveUrl: null,
                error: fbErr.message || fbStderr
              });
            }
            return resolve(parseUploadOutput(fbStdout));
          });
        }
        return resolve({
          success: false,
          fileId: null,
          driveUrl: null,
          error: err.message || stderr
        });
      }

      const result = parseUploadOutput(stdout);
      resolve(result);
    });
  });
}

/**
 * Parses gdrive CLI output to extract file ID and construct web view URL.
 */
function parseUploadOutput(stdout) {
  const match = stdout.match(/ID:\s*([A-Za-z0-9_-]+)/i);
  if (match && match[1]) {
    const fileId = match[1].trim();
    const driveUrl = `https://drive.google.com/file/d/${fileId}/view?usp=drivesdk`;
    return {
      success: true,
      fileId,
      driveUrl
    };
  }

  return {
    success: true,
    fileId: null,
    driveUrl: 'https://drive.google.com',
    rawOutput: stdout.trim()
  };
}

/**
 * Retrieves or creates the 'Uploads' folder inside bulk backup folder.
 */
async function getOrCreateBulkUploadsFolder() {
  if (!(await isDriveSyncEnabled())) {
    return { folderId: null, disabled: true, code: 'DRIVE_SYNC_DISABLED', error: DRIVE_DISABLED_MSG };
  }
  const bulkRootId = await resolveDriveFolderId('bulk');
  const token = await getDriveAccessToken();
  if (!token) return { folderId: bulkRootId };

  try {
    const safeBulkRootId = String(bulkRootId || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const q = encodeURIComponent(`'${safeBulkRootId}' in parents and name = 'Uploads' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`);
    const searchRes = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const searchData = await searchRes.json();
    if (searchData.files && searchData.files.length > 0) {
      return { folderId: searchData.files[0].id };
    }

    const createRes = await fetch('https://www.googleapis.com/drive/v3/files', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        name: 'Uploads',
        mimeType: 'application/vnd.google-apps.folder',
        parents: [bulkRootId]
      })
    });
    const createData = await createRes.json();
    return { folderId: createData.id || bulkRootId };
  } catch (err) {
    console.warn('[GoogleDrive] getOrCreateBulkUploadsFolder error:', err.message);
    return { folderId: bulkRootId };
  }
}

/**
 * Creates a dedicated batch folder in Google Drive (e.g. TR-BATCH-MVDFA9BM)
 * under the bulk Uploads/ folder.
 */
async function createBatchFolder(folderName) {
  if (!(await isDriveSyncEnabled())) {
    return { folderId: null, disabled: true, code: 'DRIVE_SYNC_DISABLED', error: DRIVE_DISABLED_MSG };
  }
  try {
    const bulkRootId = await resolveDriveFolderId('bulk');
    const token = await getDriveAccessToken();
    const parent = await getOrCreateBulkUploadsFolder();
    const parentId = parent.folderId || bulkRootId;

    if (!token) return null;

    const res = await fetch('https://www.googleapis.com/drive/v3/files', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        name: folderName,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [parentId]
      })
    });
    const data = await res.json();
    if (data.id) {
      return {
        folderId: data.id,
        folderName: folderName,
        folderUrl: `https://drive.google.com/drive/folders/${data.id}`
      };
    }
    return null;
  } catch (err) {
    console.warn('[GoogleDrive] createBatchFolder error:', err.message);
    return null;
  }
}

/**
 * Uploads a file buffer directly to a Google Drive folder.
 */
async function uploadBufferToDrive(buffer, fileName, mimeType, parentFolderId, options = {}) {
  const role = options && options.role ? options.role : '';
  if (!(await isDriveSyncEnabled(role))) {
    const err = makeDriveDisabledError(role);
    return { success: false, skipped: true, disabled: true, code: 'DRIVE_SYNC_DISABLED', fileId: null, driveUrl: null, error: err.message };
  }
  try {
    const token = await getDriveAccessToken();
    if (!token) return null;

    const boundary = '-------eams_gdrive_boundary_' + Date.now();
    const delimiter = `\r\n--${boundary}\r\n`;
    const closeDelim = `\r\n--${boundary}--`;

    const metadata = {
      name: fileName,
      ...(parentFolderId ? { parents: [parentFolderId] } : {})
    };

    const multipartHeader = Buffer.from(
      delimiter +
      'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
      JSON.stringify(metadata) +
      delimiter +
      `Content-Type: ${mimeType || 'application/octet-stream'}\r\n` +
      'Content-Transfer-Encoding: binary\r\n\r\n'
    );
    const multipartFooter = Buffer.from(closeDelim);
    const body = Buffer.concat([multipartHeader, buffer, multipartFooter]);

    const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
        'Content-Length': String(body.length)
      },
      body
    });

    const data = await res.json();
    if (data.id) {
      return {
        success: true,
        fileId: data.id,
        driveUrl: `https://drive.google.com/file/d/${data.id}/view?usp=drivesdk`
      };
    }
    return null;
  } catch (err) {
    console.warn('[GoogleDrive] uploadBufferToDrive error:', err.message);
    return null;
  }
}

/**
 * Validates evidence file for security:
 * - Max size: 10MB
 * - Whitelist extensions: jpg, jpeg, png, webp, pdf
 * - MIME type whitelist
 * - Magic bytes verification (PDF, JPEG, PNG, WEBP)
 * - Anti-script / executable / polyglot inspection
 */
function validateEvidenceSecurity({ buffer, originalName, mimeType }) {
  const MAX_SIZE = 10 * 1024 * 1024; // 10MB
  if (!buffer || buffer.length === 0) {
    return { valid: false, error: 'Uploaded file is empty' };
  }
  if (buffer.length > MAX_SIZE) {
    return { valid: false, error: `File size (${(buffer.length / (1024 * 1024)).toFixed(2)} MB) exceeds 10MB limit` };
  }

  const ext = (path.extname(originalName || '').toLowerCase().replace('.', '')) || '';
  const allowedExts = ['jpg', 'jpeg', 'png', 'webp', 'pdf'];
  if (!allowedExts.includes(ext)) {
    return { valid: false, error: `Invalid file extension '.${ext}'. Allowed formats: IMG, JPG, PNG, PDF` };
  }

  const allowedMimes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'application/pdf', 'application/octet-stream'];
  const cleanMime = (mimeType || '').toLowerCase().split(';')[0].trim();
  if (!allowedMimes.includes(cleanMime)) {
    return { valid: false, error: `Invalid MIME type '${cleanMime}'. Allowed types: JPG, PNG, PDF` };
  }

  // Magic bytes checks
  // PDF: %PDF- (0x25 0x50 0x44 0x46)
  if (ext === 'pdf' || cleanMime === 'application/pdf') {
    const isPdf = buffer.length >= 4 &&
      buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46;
    if (!isPdf) {
      return { valid: false, error: 'Security validation failed: File claims to be PDF but magic bytes header does not match.' };
    }
  }

  // JPEG: 0xFF 0xD8 0xFF
  if (['jpg', 'jpeg'].includes(ext) || ['image/jpeg', 'image/jpg'].includes(cleanMime)) {
    const isJpg = buffer.length >= 3 &&
      buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF;
    if (!isJpg) {
      return { valid: false, error: 'Security validation failed: File claims to be JPEG but magic bytes header does not match.' };
    }
  }

  // PNG: 0x89 0x50 0x4E 0x47 0x0D 0x0A 0x1A 0x0A
  if (ext === 'png' || cleanMime === 'image/png') {
    const isPng = buffer.length >= 8 &&
      buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47 &&
      buffer[4] === 0x0D && buffer[5] === 0x0A && buffer[6] === 0x1A && buffer[7] === 0x0A;
    if (!isPng) {
      return { valid: false, error: 'Security validation failed: File claims to be PNG but magic bytes header does not match.' };
    }
  }

  // WEBP: RIFF....WEBP
  if (ext === 'webp' || cleanMime === 'image/webp') {
    const isWebp = buffer.length >= 12 &&
      buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
      buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50;
    if (!isWebp) {
      return { valid: false, error: 'Security validation failed: File claims to be WEBP but magic bytes header does not match.' };
    }
  }

  // Content inspection for embedded scripts/exploits
  const headerSlice = buffer.slice(0, 1024).toString('utf8').toLowerCase();
  const dangerousPatterns = ['<script', '<?php', '<html', '<svg', 'eval(', 'base64_decode', 'system('];
  for (const pattern of dangerousPatterns) {
    if (headerSlice.includes(pattern)) {
      return { valid: false, error: 'Security validation failed: Potentially malicious script detected in file header.' };
    }
  }

  return { valid: true, cleanExt: ext, cleanMime };
}

/**
 * Ensures folder path exists in Google Drive:
 * EAMS_PROJECT / STUDENTS / {dept} / {class} / {trackId}
 */
async function ensureDriveFolderPath(pathSegments, rootParentId = null) {
  if (!(await isDriveSyncEnabled())) return null;
  const token = await getDriveAccessToken();
  if (!token) return null;

  let currentParentId = rootParentId || null;

  for (const segment of pathSegments) {
    const cleanName = String(segment || 'UNKNOWN').trim().replace(/['\\]/g, '');
    if (!cleanName) continue;

    try {
      let q = `name = '${cleanName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
      if (currentParentId) {
        q = `'${currentParentId}' in parents and ` + q;
      }
      const searchRes = await fetch(`https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const searchData = await searchRes.json();
      if (searchData.files && searchData.files.length > 0) {
        currentParentId = searchData.files[0].id;
      } else {
        const bodyObj = {
          name: cleanName,
          mimeType: 'application/vnd.google-apps.folder'
        };
        if (currentParentId) bodyObj.parents = [currentParentId];
        const createRes = await fetch('https://www.googleapis.com/drive/v3/files', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(bodyObj)
        });
        const createData = await createRes.json();
        currentParentId = createData.id || currentParentId;
      }
    } catch (err) {
      console.warn(`[GoogleDrive] Error ensuring folder segment '${cleanName}':`, err.message);
      break;
    }
  }

  return currentParentId;
}

/**
 * Uploads OD evidence file:
 * Checks security, then uploads to Google Drive at:
 * EAMS_PROJECT/STUDENTS/{dept}/{class}/{trackId}/OD_EvidenceFile_{odtrackid}.{ext}
 */
async function uploadODEvidence({ buffer, originalName, mimeType, dept, className, studentTrackId, odTrackId }) {
  // Check security
  const sec = validateEvidenceSecurity({ buffer, originalName, mimeType });
  if (!sec.valid) {
    return { success: false, error: sec.error };
  }

  const sanitizeSegment = (val, fallback) => {
    const s = path.basename(String(val || '')).replace(/[^A-Za-z0-9_-]/g, '_').replace(/^_+$/, '').slice(0, 64);
    return s || fallback;
  };
  const safeDept = sanitizeSegment(dept, 'general');
  const safeClass = sanitizeSegment(className, 'class');
  const safeStudentTrack = sanitizeSegment(studentTrackId, 'student');
  const safeOdTrack = sanitizeSegment(odTrackId, 'od');
  const rawExt = path.extname(String(originalName || '')).replace(/[^.A-Za-z0-9]/g, '').toLowerCase();
  const ext = (rawExt && rawExt.length <= 10 ? rawExt : '') || (sec.cleanExt ? `.${String(sec.cleanExt).replace(/[^A-Za-z0-9]/g, '')}` : '.pdf');
  const targetFileName = `OD_EvidenceFile_${safeOdTrack}${ext}`;
  const md5Checksum = crypto.createHash('md5').update(buffer).digest('hex');

  const pathSegments = [
    'EAMS_PROJECT',
    'STUDENTS',
    safeDept.toUpperCase(),
    safeClass,
    safeStudentTrack
  ];

  let driveCfg = {};
  try {
    const { getSettings } = require('./settingsCache');
    const s = await getSettings(['driveSync']);
    driveCfg = (s && s.driveSync) || {};
  } catch (_) {}

  const evidenceRootId = String(driveCfg.evidenceFolderId || '').trim() || null;
  let driveResult = null;
  if (driveCfg.enabled !== false) {
    try {
      const folderId = await ensureDriveFolderPath(evidenceRootId ? pathSegments.slice(2) : pathSegments, evidenceRootId);
      driveResult = await uploadBufferToDrive(buffer, targetFileName, sec.cleanMime || mimeType, folderId);
    } catch (dErr) {
      console.warn('[GoogleDrive] Drive upload failed, trying fallback:', dErr.message);
    }
  }

  // Local fallback storage if drive is offline / unconfigured (stored outside public/ to prevent unauthenticated access)
  let localUrl = null;
  if (!driveResult || !driveResult.fileId) {
    try {
      const baseDir = path.resolve(process.cwd(), 'storage', 'od-evidence');
      const uploadDir = path.resolve(baseDir, safeDept, safeClass, safeStudentTrack);
      const localFilePath = path.resolve(uploadDir, targetFileName);
      if (!uploadDir.startsWith(baseDir + path.sep) || !localFilePath.startsWith(uploadDir + path.sep)) {
        throw new Error('Invalid OD evidence storage path');
      }
      fs.mkdirSync(uploadDir, { recursive: true });
      fs.writeFileSync(localFilePath, buffer);
      localUrl = `private://od-evidence/${safeDept}/${safeClass}/${safeStudentTrack}/${targetFileName}`;
    } catch (fsErr) {
      console.warn('[GoogleDrive] Local file fallback save error:', fsErr.message);
    }
  }

  const fileId = driveResult?.fileId || `local_${Date.now()}`;
  const driveUrl = driveResult?.driveUrl || localUrl || '';

  const driveDisabled = driveCfg.enabled === false;
  return {
    success: true,
    fileId,
    driveUrl,
    driveDisabled,
    warning: driveDisabled ? DRIVE_DISABLED_MSG : undefined,
    fileName: targetFileName,
    mimeType: sec.cleanMime || mimeType,
    sizeBytes: buffer.length,
    md5Checksum,
    folderPath: `EAMS_PROJECT/STUDENTS/${dept || 'GENERAL'}/${className || 'CLASS'}/${studentTrackId || 'STUDENT'}/`
  };
}

/**
 * Downloads a file from Google Drive into memory (used to restore a backup listed from Drive).
 * Returns a Buffer, or null when Drive is not configured or the file can't be read.
 * @param {string} fileId Drive file id (letters, digits, - and _ only)
 * @param {number} [maxBytes] refuse anything larger (default 200 MB)
 */
async function downloadDriveFile(fileId, maxBytes = 200 * 1024 * 1024) {
  if (!(await isDriveSyncEnabled())) return null;
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(String(fileId || ''))) return null;
  try {
    const token = await getDriveAccessToken();
    if (!token) return null;
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!res.ok) return null;
    const len = Number(res.headers.get('content-length') || 0);
    if (len && len > maxBytes) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > maxBytes ? null : buf;
  } catch (err) {
    console.warn('[GoogleDrive] downloadDriveFile error:', err.message);
    return null;
  }
}

module.exports = {
  downloadDriveFile,
  uploadFileToDrive,
  uploadBufferToDrive,
  createBatchFolder,
  getOrCreateBulkUploadsFolder,
  validateEvidenceSecurity,
  ensureDriveFolderPath,
  uploadODEvidence,
  BACKUP_FOLDER_ID,
  BULK_BACKUP_FOLDER_ID,
  resolveDriveFolderId,
  getDriveAccessToken,
  isDriveSyncEnabled,
  makeDriveDisabledError,
  DRIVE_DISABLED_MSG
};
