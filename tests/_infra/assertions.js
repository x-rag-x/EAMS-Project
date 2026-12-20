'use strict';

/**
 * tests/_infra/assertions.js
 * Canonical API contract, binary export (XLSX/PDF), and security header assertions.
 */

const assert = require('node:assert/strict');

function assertCanonicalError(res, expectedStatus, label = 'API error response') {
  if (Array.isArray(expectedStatus)) {
    assert.ok(
      expectedStatus.includes(res.status),
      `${label}: expected status in [${expectedStatus.join(', ')}], got ${res.status}`
    );
  } else if (expectedStatus !== undefined) {
    assert.equal(res.status, expectedStatus, `${label}: expected status ${expectedStatus}, got ${res.status}`);
  }
  const ct = String(res.headers['content-type'] || '');
  assert.ok(ct.includes('application/json'), `${label}: expected JSON content-type, got "${ct}"`);
  assert.ok(res.body && typeof res.body === 'object', `${label}: response body must be an object`);
  const hasMsg = typeof res.body.error === 'string' || typeof res.body.message === 'string' || res.body.ok === false;
  assert.ok(hasMsg, `${label}: error response must include error/message or ok:false`);
}

function assertSecurityHeaders(res, label = 'response') {
  const h = res.headers || {};
  assert.ok(h['x-content-type-options'] === 'nosniff', `${label}: missing X-Content-Type-Options: nosniff`);
  assert.ok(h['content-security-policy'], `${label}: missing Content-Security-Policy header`);
  assert.ok(!h['x-powered-by'], `${label}: X-Powered-By must be stripped`);
}

function assertPdfBuffer(buf, label = 'PDF buffer') {
  assert.ok(Buffer.isBuffer(buf) && buf.length > 100, `${label}: must be a non-empty Buffer`);
  assert.equal(buf.subarray(0, 5).toString('ascii'), '%PDF-', `${label}: must start with %PDF- magic header`);
}

async function assertXlsxBuffer(buf, { minSheets = 1, label = 'XLSX buffer' } = {}) {
  assert.ok(Buffer.isBuffer(buf) && buf.length > 100, `${label}: must be a non-empty Buffer`);
  assert.equal(buf.subarray(0, 2).toString('ascii'), 'PK', `${label}: must start with ZIP/PK magic header`);
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  assert.ok(wb.worksheets.length >= minSheets, `${label}: expected >= ${minSheets} worksheets, got ${wb.worksheets.length}`);
  return wb;
}

module.exports = {
  assertCanonicalError,
  assertSecurityHeaders,
  assertPdfBuffer,
  assertXlsxBuffer,
};
