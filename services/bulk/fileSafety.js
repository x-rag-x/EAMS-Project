/**
 * services/bulk/fileSafety.js
 * File safety checks that run before the row validator (services/bulk/scan.js).
 * Stored on the batch as security.checks[] and shown on the approval report.
 *
 * Checks (keys): workbook, objects, formulas, hidden, size, session, scope.
 * 'formulas', 'size' (row count) and 'scope' are finished after the row scan by finishChecks().
 * Any 'fail' stops the batch with a readable message.
 */
const JSZip = require('jszip');

const MAX_ROWS = 5000;
const MAX_FILE_MB = 10;

function check(key, label, status, detail) {
  return { key, label, status, detail: String(detail || '').slice(0, 480) };
}

function browserLabel(ua) {
  const s = String(ua || '');
  const browser = /Edg\//.test(s) ? 'Edge' : /OPR\//.test(s) ? 'Opera' : /Chrome\//.test(s) ? 'Chrome'
    : /Firefox\//.test(s) ? 'Firefox' : /Safari\//.test(s) ? 'Safari' : 'Browser';
  const os = /Windows/.test(s) ? 'Windows' : /Mac OS X|Macintosh/.test(s) ? 'macOS' : /Android/.test(s) ? 'Android'
    : /iPhone|iPad/.test(s) ? 'iOS' : /Linux/.test(s) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

function firstName(name) {
  return String(name || '').trim().split(/\s+/)[0] || 'the uploader';
}

class FileSafetyError extends Error {
  constructor(message, checks) {
    super(message);
    this.name = 'FileSafetyError';
    this.checks = checks;
  }
}

/**
 * Inspects the raw upload. Returns { checks, sheetCount }.
 * Throws FileSafetyError (with checks) when a check fails.
 */
async function inspectFile(buffer, { fileName = '', deviceDetails = {}, uploaderName = '' } = {}) {
  const checks = [];
  const name = String(fileName || '').toLowerCase();
  const isZip = Boolean(buffer && buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4B && buffer[2] === 0x03 && buffer[3] === 0x04);
  const isCsv = name.endsWith('.csv');
  let sheetCount = 1;
  let fail = null;

  // 1 Real workbook
  if (name.endsWith('.xlsm') || name.endsWith('.xltm') || name.endsWith('.xlsb')) {
    fail = 'Macro-enabled workbooks (.xlsm) are not accepted. Save the file as .xlsx and upload it again.';
    checks.push(check('workbook', 'Real Excel workbook', 'fail', fail));
  } else if (isCsv && !isZip) {
    checks.push(check('workbook', 'Real Excel workbook', 'ok', '.csv text file · read as plain text'));
  } else if (!isZip) {
    fail = 'This is not a real .xlsx workbook. Save it from Excel as .xlsx and upload it again.';
    checks.push(check('workbook', 'Real Excel workbook', 'fail', fail));
  }

  let zip = null;
  if (!fail && isZip) {
    try {
      zip = await JSZip.loadAsync(buffer, { checkCRC32: false });
    } catch (_) {
      fail = 'The workbook could not be opened. Save it from Excel as .xlsx and upload it again.';
      checks.push(check('workbook', 'Real Excel workbook', 'fail', fail));
    }
  }

  if (zip) {
    const entries = Object.keys(zip.files);
    const ct = zip.file('[Content_Types].xml');
    const ctXml = ct ? await ct.async('string') : '';
    const wb = zip.file('xl/workbook.xml');
    const wbXml = wb ? await wb.async('string') : '';
    sheetCount = (wbXml.match(/<sheet\b/g) || []).length || 0;
    const hasVba = entries.some(e => /vbaProject\.bin$/i.test(e)) || /macroEnabled/i.test(ctXml);
    if (!ct || !wb) {
      fail = 'This is not a real .xlsx workbook. Save it from Excel as .xlsx and upload it again.';
      checks.push(check('workbook', 'Real Excel workbook', 'fail', fail));
    } else if (hasVba) {
      fail = 'The workbook contains macros (a VBA project). Save it as a plain .xlsx without macros and upload it again.';
      checks.push(check('workbook', 'Real Excel workbook', 'fail', fail));
    } else {
      checks.push(check('workbook', 'Real Excel workbook', 'ok', `.xlsx opened safely · ${sheetCount} sheet${sheetCount === 1 ? '' : 's'}`));
    }

    // 2 Objects, external links, web queries
    if (!fail) {
      const found = [];
      if (entries.some(e => /^xl\/embeddings\//i.test(e) || /oleObject/i.test(e))) found.push('embedded files (OLE objects)');
      if (entries.some(e => /^xl\/externalLinks\//i.test(e))) found.push('links to other workbooks');
      if (entries.some(e => /^xl\/(connections\.xml|queryTables\/)/i.test(e))) found.push('web or data queries');
      if (entries.some(e => /^xl\/activeX\//i.test(e))) found.push('ActiveX controls');
      if (found.length) {
        fail = `The workbook contains ${found.join(', ')}. Remove them, save as .xlsx and upload again.`;
        checks.push(check('objects', 'No macros, embedded files or external links', 'fail', fail));
      } else {
        checks.push(check('objects', 'No macros, embedded files or external links', 'ok', 'No VBA project, OLE objects or web queries found'));
      }
    }

    // 4 Hidden sheets, rows, columns
    if (!fail) {
      const hidden = [];
      if (/<sheet\b[^>]*\bstate="(hidden|veryHidden)"/.test(wbXml)) hidden.push('a hidden sheet');
      const sheetFiles = entries.filter(e => /^xl\/worksheets\/sheet\d+\.xml$/i.test(e));
      for (const sf of sheetFiles) {
        const xml = await zip.file(sf).async('string');
        if (/<row\b[^>]*\bhidden="(1|true)"/.test(xml) && !hidden.includes('hidden rows')) hidden.push('hidden rows');
        if (/<col\b[^>]*\bhidden="(1|true)"/.test(xml) && !hidden.includes('hidden columns')) hidden.push('hidden columns');
      }
      if (hidden.length) {
        fail = `The file has ${hidden.join(', ')}. Unhide or delete them, then upload again, so everyone checks exactly what gets imported.`;
        checks.push(check('hidden', 'No hidden sheets, rows or columns', 'fail', fail));
      } else {
        checks.push(check('hidden', 'No hidden sheets, rows or columns', 'ok', 'Everything in the file is visible'));
      }
    }
  } else if (!fail) {
    checks.push(check('objects', 'No macros, embedded files or external links', 'ok', 'Plain text file'));
    checks.push(check('hidden', 'No hidden sheets, rows or columns', 'ok', 'Everything in the file is visible'));
  }

  // 5 Size (row count is finished after the scan)
  if (!fail) {
    const mb = buffer.length / (1024 * 1024);
    if (mb > MAX_FILE_MB) {
      fail = `The file is ${mb.toFixed(1)} MB. The limit is ${MAX_FILE_MB} MB.`;
      checks.push(check('size', `Within ${MAX_FILE_MB} MB and ${MAX_ROWS} rows`, 'fail', fail));
    }
  }

  if (fail) throw new FileSafetyError(fail, checks);

  // 6 Session and device
  const dd = deviceDetails || {};
  const parts = [browserLabel(dd.userAgent)];
  if (dd.ip) parts.push(dd.ip);
  parts.push(`${firstName(uploaderName)}’s signed-in session`);
  checks.push(check('session', 'Uploaded from a known session', 'ok', parts.join(' · ')));

  return { checks, sheetCount };
}

/**
 * Adds the checks that need the row scan: formulas, size (rows) and scope.
 * @param {Array} checks from inspectFile
 * @param {{formulaCount?:number, formulaRows?:number[]}} safety collector filled by scan.js
 * @param {{totalRows:number, eligibleRows:Array, lock:null|{classId,className,deptName}}} scan
 */
function finishChecks(checks, safety, scan, uploaderName, sizeBytes) {
  const byKey = Object.fromEntries(checks.map(c => [c.key, c]));
  const n = (safety && safety.formulaCount) || 0;
  const rows = (safety && safety.formulaRows) || [];
  const formulas = n
    ? check('formulas', 'Formulas turned into plain text', 'fixed',
      `${n} cell${n === 1 ? '' : 's'} started with “=”, “+”, “-” or “@” and now hold plain text (row${rows.length === 1 ? '' : 's'} ${rows.slice(0, 12).join(', ')}${rows.length > 12 ? '…' : ''})`)
    : check('formulas', 'No formulas', 'ok', 'Every cell is plain text');

  const kb = Math.max(1, Math.round((sizeBytes || 0) / 1024));
  const size = check('size', `Within ${MAX_FILE_MB} MB and ${MAX_ROWS} rows`, 'ok',
    `${kb} KB · ${scan.totalRows} row${scan.totalRows === 1 ? '' : 's'}`);

  const ready = (scan.eligibleRows || []).length;
  let scope;
  if (scan.lock) {
    const inside = (scan.eligibleRows || []).filter(r => r.data && String(r.data.classId) === String(scan.lock.classId)).length;
    scope = check('scope', `Inside ${firstName(uploaderName)}’s classes`, inside === ready ? 'ok' : 'fail',
      `${inside} of ${ready} ready rows are ${scan.lock.deptName} · ${scan.lock.className}`);
  } else {
    scope = check('scope', 'Inside the importer’s scope', 'ok', 'Sudo Admin import · checked against each row’s department');
  }

  return [byKey.workbook, byKey.objects, formulas, byKey.hidden, size, byKey.session, scope].filter(Boolean);
}

module.exports = { inspectFile, finishChecks, FileSafetyError, MAX_ROWS, MAX_FILE_MB, browserLabel };
