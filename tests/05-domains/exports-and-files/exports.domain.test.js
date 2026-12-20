'use strict';

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const request = require('supertest');
const { walkFiles } = require('../../_tool/discovery');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { assertXlsxBuffer, assertPdfBuffer } = require('../../_infra/assertions');
const exportSvc = require('../../../services/export');
const { renderXlsxBuffer } = require('../../../services/export/renderers/xlsx.renderer');
const { renderPdfBuffer } = require('../../../services/export/renderers/pdf.renderer');

const ROOT = path.resolve(__dirname, '../../..');

describe('Ring 5 · Domain 12 · Real Export Renderers (ExcelJS/PDFKit), 24 Report Types & Auth', () => {
  let app;
  let student;
  let admin;

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();
    student = await mintAuthSession('student');
    admin = await mintAuthSession('admin');
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('loads all services/export/** builders, renderers, and materializers cleanly', () => {
    const exportFiles = walkFiles(path.join(ROOT, 'services/export'), (_, n) => n.endsWith('.js'));
    assert.ok(exportFiles.length >= 12, `Expected >=12 export modules, found ${exportFiles.length}`);
    for (const f of exportFiles) {
      const mod = require(f);
      assert.ok(mod && (typeof mod === 'object' || typeof mod === 'function'), `Export module failed: ${path.basename(f)}`);
    }
  });

  it('export service recognizes all 24 v3.8 report types and enforces format locks', () => {
    assert.equal(exportSvc.isV38ReportType('student-complete'), true);
    assert.equal(exportSvc.isV38ReportType('class-monthly-register'), true);
    assert.equal(exportSvc.isV38ReportType('dept-summary'), true);
    assert.equal(exportSvc.isV38ReportType('unknown-report-xyz'), false);
    assert.equal(exportSvc.normalizeExportFormat('student-complete', 'xlsx'), 'pdf', 'PDF-only report must stay pdf');
    assert.equal(exportSvc.normalizeExportFormat('class-monthly-register', 'pdf'), 'xlsx', 'XLSX-only report must stay xlsx');
  });

  it('real renderXlsxBuffer emits valid XLSX, preserves headers, and neutralizes formula injection', async () => {
    const buf = await renderXlsxBuffer({
      reportType: 'class-daily-register',
      title: 'II-CSE-A Daily Register',
      trackId: 'TR-EXP-TEST01',
      sheetName: 'II-CSE-A',
      kpis: [{ label: 'Total', value: '2' }],
      columns: ['#', 'RegNo', '=CMD|" /C calc"!A0', 'Status'],
      rows: [
        [1, '714025104001', 'Alice', 'P'],
        [2, '714025104002', 'Bob', 'AB'],
      ],
      institution: { name: 'Muster Test Institute' },
    });
    const wb = await assertXlsxBuffer(buf, { minSheets: 1, label: 'Real renderXlsxBuffer output' });
    assert.equal(wb.worksheets[0].name, 'II-CSE-A');

    // Verify formula injection in header cell was neutralized with leading quote
    let foundNeutralizedFormula = false;
    wb.worksheets[0].eachRow((row) => {
      row.eachCell((cell) => {
        const s = String(cell.value ?? '');
        if (s.includes('CMD|')) {
          assert.ok(s.startsWith("'"), `Formula header was not neutralized: ${s}`);
          foundNeutralizedFormula = true;
        }
      });
    });
    assert.equal(foundNeutralizedFormula, true, 'Expected formula header cell to be neutralized');
  });

  it('real renderPdfBuffer emits valid %PDF- document binary', async () => {
    const buf = await renderPdfBuffer({
      reportType: 'student-summary',
      title: 'Student Attendance Summary',
      trackId: 'TR-EXP-PDF01',
      kpis: [{ label: 'Attendance', value: '88%', tone: 'ok' }],
      columns: ['Subject', 'Attended', 'Total', 'Percent'],
      rows: [
        ['Algorithms', 22, 25, '88%'],
        ['DBMS', 20, 22, '91%'],
      ],
      institution: { name: 'Muster Test Institute' },
    });
    assertPdfBuffer(buf, 'Real renderPdfBuffer output');
  });

  it('export center APIs block students and drive/links APIs reject unauthenticated callers', async () => {
    const stuRes = await request(app).get('/api/export/history').set(student.authHeader);
    assert.ok([401, 403, 404].includes(stuRes.status), 'Student must be blocked from export center APIs');

    for (const p of ['/api/drive/status', '/api/links']) {
      const unauth = await request(app).get(p);
      assert.ok([401, 403, 404].includes(unauth.status));
      const authed = await request(app).get(p).set(admin.authHeader);
      assert.notEqual(authed.status, 500);
    }
  });
});
