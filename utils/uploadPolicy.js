'use strict';

/**
 * utils/uploadPolicy.js (IV4-T1)
 *
 * Central upload policy:
 *  - uploadFor(kind, opts): multer configured with fileSize cap, files: 1, fields: 20, fieldSize: 64KB, parts: 25
 *  - detectFileMagic(buf): verifies magic bytes (%PDF-, PNG, JPEG, ZIP/XLSX) ignoring client mimetype
 *  - inspectZipCentralDirectory(buf): enforces <= 1,000 entries and <= 50 MB uncompressed
 *  - readXlsxRowsBounded(buf, opts): streaming ExcelJS WorkbookReader capped at 5,000 rows
 *  - inspectUploadedFile(file, kind, opts): returns server-computed sizeBytes, md5Checksum, mimeType, safeDisplayName, storedName
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const multer = require('multer');

const DEFAULT_LIMITS = {
  files: 1,
  fields: 20,
  fieldSize: 64 * 1024,
  parts: 25
};

const HARD_CAPS_MB = {
  evidence: 10,
  xlsx: 10,
  backup: 100
};

const MAGIC_TYPES = {
  pdf: { mime: 'application/pdf', exts: ['.pdf'] },
  png: { mime: 'image/png', exts: ['.png'] },
  jpg: { mime: 'image/jpeg', exts: ['.jpg', '.jpeg'] },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', exts: ['.xlsx'] }
};

function sanitizeUploadFilename(originalName) {
  const base = path.basename(String(originalName || 'upload')).replace(/[\x00-\x1f\x7f<>:"|?*\\\/]/g, '_').trim();
  return (base || 'upload').slice(0, 120);
}

function generateStoredFilename(extWithDot) {
  const ext = String(extWithDot || '').replace(/[^A-Za-z0-9.]/g, '').toLowerCase();
  return `${crypto.randomUUID()}${ext.startsWith('.') ? ext : (ext ? '.' + ext : '')}`;
}

function detectFileMagic(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  if (buf.length >= 5 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46 && buf[4] === 0x2d) {
    return 'pdf';
  }
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'png';
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpg';
  }
  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
    return 'xlsx';
  }
  return null;
}

function inspectZipCentralDirectory(buf, opts = {}) {
  const maxEntries = opts.maxEntries || 1000;
  const maxUncompressedBytes = opts.maxUncompressedBytes || 50 * 1024 * 1024;
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    return { ok: false, error: 'Invalid ZIP/XLSX archive buffer' };
  }

  // Locate End of Central Directory (0x06054b50) within last 64KB + 22 bytes
  const minOffset = Math.max(0, buf.length - (65535 + 22));
  let eocdPos = -1;
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) {
    return { ok: false, error: 'Missing ZIP End of Central Directory record' };
  }

  const totalEntries = buf.readUInt16LE(eocdPos + 10);
  const cdSize = buf.readUInt32LE(eocdPos + 12);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);

  if (totalEntries > maxEntries) {
    return { ok: false, error: `ZIP archive contains too many entries (max ${maxEntries})` };
  }
  if (cdOffset + cdSize > buf.length) {
    return { ok: false, error: 'Truncated or corrupt ZIP central directory' };
  }

  let cursor = cdOffset;
  let count = 0;
  let totalUncompressed = 0;
  while (cursor + 46 <= cdOffset + cdSize && count <= maxEntries) {
    const sig = buf.readUInt32LE(cursor);
    if (sig !== 0x02014b50) {
      return { ok: false, error: 'Invalid ZIP central directory header' };
    }
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const fileNameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);

    totalUncompressed += uncompressedSize;
    count++;
    if (count > maxEntries) {
      return { ok: false, error: `ZIP archive exceeds max ${maxEntries} entries` };
    }
    if (totalUncompressed > maxUncompressedBytes) {
      return { ok: false, error: 'ZIP uncompressed size exceeds 50 MB limit' };
    }
    cursor += 46 + fileNameLen + extraLen + commentLen;
  }

  return { ok: true, entries: count, totalUncompressed };
}

async function readXlsxRowsBounded(buf, opts = {}) {
  const maxRows = opts.maxRows || 5000;
  const ExcelJS = require('exceljs');
  try {
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from(buf), {
      worksheets: 'emit',
      sharedStrings: 'cache'
    });

    const rows = [];
    for await (const worksheetReader of reader) {
      for await (const row of worksheetReader) {
        const vals = row.values;
        if (Array.isArray(vals) && vals.some(v => v && typeof v === 'object' && typeof v.sharedString === 'number')) {
          const ssErr = new Error('UNRESOLVED_SHARED_STRINGS');
          ssErr.code = 'UNRESOLVED_SHARED_STRINGS';
          throw ssErr;
        }
        rows.push(vals);
        if (rows.length > maxRows) {
          const err = new Error(`Spreadsheet exceeds maximum allowed ${maxRows} rows`);
          err.status = 400;
          throw err;
        }
      }
    }
    return rows;
  } catch (err) {
    if (err && err.status === 400) throw err;
    if (err && (/reading 'sheets'/.test(String(err.message)) || err.code === 'UNRESOLVED_SHARED_STRINGS')) {
      // Fallback for XLSX archives whose sheet1.xml precedes workbook.xml or where sharedStrings failed to cache
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf);
      const ws = wb.worksheets[0];
      const rows = [];
      if (ws) {
        ws.eachRow({ includeEmpty: false }, (row) => {
          rows.push(row.values);
          if (rows.length > maxRows) {
            const limitErr = new Error(`Spreadsheet exceeds maximum allowed ${maxRows} rows`);
            limitErr.status = 400;
            throw limitErr;
          }
        });
      }
      return rows;
    }
    throw err;
  }
}

function uploadFor(kind, opts = {}) {
  const hardMaxMB = HARD_CAPS_MB[kind] || 10;
  const requestedMB = Number(opts.maxMB);
  const effectiveMB = Number.isFinite(requestedMB) && requestedMB > 0
    ? Math.min(requestedMB, hardMaxMB)
    : hardMaxMB;

  const storage = opts.dest
    ? multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, opts.dest),
        filename: (_req, file, cb) => cb(null, generateStoredFilename(path.extname(file.originalname || '')))
      })
    : multer.memoryStorage();

  return multer({
    storage,
    limits: {
      ...DEFAULT_LIMITS,
      files: Math.min(Math.max(Number(opts.files) || DEFAULT_LIMITS.files, 1), 5),
      fileSize: effectiveMB * 1024 * 1024
    }
  });
}

function inspectUploadedFile(file, kind, opts = {}) {
  if (!file) {
    return { ok: false, error: 'No file uploaded' };
  }
  const safeDisplayName = sanitizeUploadFilename(file.originalname);
  const ext = path.extname(safeDisplayName).toLowerCase();

  const buf = file.buffer || (file.path ? fs.readFileSync(file.path) : null);
  if (!buf || !buf.length) {
    return { ok: false, error: 'Uploaded file is empty' };
  }

  const sizeBytes = file.size || buf.length;
  const md5Checksum = crypto.createHash('md5').update(buf).digest('hex');

  if (kind === 'evidence') {
    const allowedKinds = (Array.isArray(opts.allowedTypes) && opts.allowedTypes.length ? opts.allowedTypes : ['pdf', 'jpg', 'png'])
      .map(t => (t === 'jpeg' ? 'jpg' : String(t).toLowerCase()));
    const detected = detectFileMagic(buf);
    if (!detected || !MAGIC_TYPES[detected] || !allowedKinds.includes(detected)) {
      return { ok: false, error: `Unsupported or spoofed file content. Allowed formats: ${allowedKinds.join(', ')}` };
    }
    const spec = MAGIC_TYPES[detected];
    if (!spec.exts.includes(ext)) {
      return { ok: false, error: `File extension '${ext || '(none)'}' does not match detected content (${detected})` };
    }
    return {
      ok: true,
      detectedType: detected,
      mimeType: spec.mime,
      sizeBytes,
      md5Checksum,
      safeDisplayName,
      storedName: generateStoredFilename(spec.exts[0])
    };
  }

  if (kind === 'xlsx') {
    if (ext === '.xlsx') {
      const detected = detectFileMagic(buf);
      if (detected !== 'xlsx') {
        return { ok: false, error: 'Invalid XLSX magic bytes (expected PK ZIP header)' };
      }
      const zipCheck = inspectZipCentralDirectory(buf, opts);
      if (!zipCheck.ok) {
        return zipCheck;
      }
      return {
        ok: true,
        detectedType: 'xlsx',
        mimeType: MAGIC_TYPES.xlsx.mime,
        sizeBytes,
        md5Checksum,
        safeDisplayName,
        storedName: generateStoredFilename('.xlsx'),
        zipStats: zipCheck
      };
    }
    if (ext === '.csv' && opts.allowCsv !== false) {
      // CSV must not contain NUL bytes or ZIP/binary headers
      if (buf.subarray(0, 4).includes(0x00) || detectFileMagic(buf)) {
        return { ok: false, error: 'CSV file content does not match text extension' };
      }
      return {
        ok: true,
        detectedType: 'csv',
        mimeType: 'text/csv',
        sizeBytes,
        md5Checksum,
        safeDisplayName,
        storedName: generateStoredFilename('.csv')
      };
    }
    return { ok: false, error: `Unsupported spreadsheet extension '${ext}'` };
  }

  if (kind === 'backup') {
    const detected = detectFileMagic(buf);
    if (detected !== 'xlsx') {
      return { ok: false, error: 'Invalid backup archive header (expected ZIP archive signature)' };
    }
    const zipCheck = inspectZipCentralDirectory(buf, {
      maxEntries: opts.maxEntries || 1000,
      maxUncompressedBytes: opts.maxUncompressedBytes || 250 * 1024 * 1024
    });
    if (!zipCheck.ok) {
      return zipCheck;
    }
    return {
      ok: true,
      detectedType: 'backup',
      mimeType: 'application/zip',
      sizeBytes,
      md5Checksum,
      safeDisplayName,
      storedName: generateStoredFilename(ext || '.zip'),
      zipStats: zipCheck
    };
  }

  return { ok: false, error: 'Unknown upload policy kind' };
}

module.exports = {
  DEFAULT_LIMITS,
  HARD_CAPS_MB,
  uploadFor,
  detectFileMagic,
  inspectZipCentralDirectory,
  readXlsxRowsBounded,
  inspectUploadedFile,
  sanitizeUploadFilename,
  generateStoredFilename
};
