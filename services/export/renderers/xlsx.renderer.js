'use strict';

const ExcelJS = require('exceljs');
const {
  BRAND,
  getHeaderTier,
  applyXlsxHeader,
  applyXlsxSignatureBlock
} = require('./header.shared');

function sanitizeSheetName(name, used) {
  let clean = String(name || 'Report')
    .replace(/[\\/*?:[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 31) || 'Report';
  let candidate = clean;
  let n = 2;
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` (${n++})`;
    candidate = clean.slice(0, 31 - suffix.length) + suffix;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

const METRIC_CELL_RE = /^[+-]?\d{1,6}(\.\d+)?%?$/;
const RATIO_CELL_RE = /^\d+\/\d+$/;
const SHORT_MARK_RE = /^(P|AB|OD|L|—|-)$/i;
const CENTER_HEADER_RE = /^(#|rank|sr|s\.?no\.?|sem|semester|sec|section|yr|year|roll\s*no\.?|p\d+|via|lock|grade|\d{2}\/\d{2})$/i;

function inferXlsxColAligns(cols, rows) {
  const sample = (rows || []).slice(0, 80);
  return cols.map((colLabel, i) => {
    if (i === 0) return 'center';
    const hdr = String(colLabel ?? '').trim();
    const nonEmpty = [];
    for (let r = 0; r < sample.length; r++) {
      const v = Array.isArray(sample[r]) ? sample[r][i] : '';
      const raw = (v && typeof v === 'object' && v.result !== undefined) ? v.result : v;
      const s = String(raw ?? '').trim();
      if (s && s !== '—' && s !== '-' && s.toUpperCase() !== 'N/A') {
        nonEmpty.push({ raw, s });
      }
    }
    if (CENTER_HEADER_RE.test(hdr)) {
      const maxLen = nonEmpty.reduce((m, x) => Math.max(m, x.s.length), 0);
      if (maxLen <= 8) return 'center';
    }
    if (!nonEmpty.length) return /^roll\s*no\.?$/i.test(hdr) ? 'center' : 'left';
    let hits = 0;
    for (let k = 0; k < nonEmpty.length; k++) {
      const { raw, s } = nonEmpty[k];
      if (typeof raw === 'number' || METRIC_CELL_RE.test(s) || RATIO_CELL_RE.test(s) || SHORT_MARK_RE.test(s)) hits++;
    }
    return (hits / nonEmpty.length) >= 0.8 ? 'center' : 'left';
  });
}

function parsePctValue(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  const s = String(val ?? '').trim();
  const m = s.match(/^(-?\d+(?:\.\d+)?)\s*%$/);
  return m ? Number(m[1]) : null;
}

/**
 * Renders a standardized ReportSpec into an ExcelJS .xlsx Buffer.
 * @param {object} spec
 * @returns {Promise<Buffer>}
 */
async function renderXlsxBuffer(spec) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Muster Academic Management';
  wb.created = new Date();
  wb.modified = new Date();

  const tier = spec.headerTier || getHeaderTier(spec.reportType);
  const usedNames = new Set();
  const sheets = Array.isArray(spec.sheets) && spec.sheets.length
    ? spec.sheets
    : [{
        name: spec.sheetName || 'Report',
        columns: spec.columns || [],
        rows: spec.rows || [],
        summaryRow: spec.summaryRow || null,
        kpis: spec.kpis || [],
        pctCols: spec.pctCols || [],
        threshold: spec.threshold || 75
      }];

  sheets.forEach((sh, sheetIdx) => {
    const wsName = sanitizeSheetName(sh.name || `Sheet ${sheetIdx + 1}`, usedNames);
    const cols = Array.isArray(sh.columns) ? sh.columns : [];
    const rows = Array.isArray(sh.rows) ? sh.rows : [];
    const colCount = Math.max(4, cols.length);
    const orientation = sh.orientation || spec.orientation || (colCount > 8 ? 'landscape' : 'portrait');

    const ws = wb.addWorksheet(wsName, {
      pageSetup: {
        paperSize: 9, // A4
        orientation,
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
        margins: { left: 0.35, right: 0.35, top: 0.45, bottom: 0.45, header: 0.2, footer: 0.2 }
      }
    });

    const sheetMeta = {
      ...spec,
      title: sh.title || spec.title,
      headerTier: sh.headerTier || (sheetIdx === 0 ? tier : 2),
      metaPairs: sh.metaPairs || spec.metaPairs
    };

    let curRow = applyXlsxHeader(wb, ws, sheetMeta, colCount);

    // Optional KPI summary strip on top
    const kpis = Array.isArray(sh.kpis) && sh.kpis.length ? sh.kpis : (sheetIdx === 0 && Array.isArray(spec.kpis) ? spec.kpis : []);
    if (kpis.length) {
      const sanitizeXlsxCell = (v) => {
        if (v === undefined || v === null) return '';
        if (typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) return "'" + v;
        return v;
      };
      const kpiText = kpis.map(k => `${k.label}: ${k.value}`).join('   |   ');
      ws.mergeCells(curRow, 1, curRow, colCount);
      const rKpi = ws.getRow(curRow);
      rKpi.height = 20;
      const cKpi = ws.getCell(curRow, 1);
      cKpi.value = sanitizeXlsxCell(kpiText);
      cKpi.font = { name: 'Cambria', size: 9.5, bold: true, color: { argb: BRAND.argbGreenDark } };
      cKpi.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.argbLightGray } };
      cKpi.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
      cKpi.border = {
        top: { style: 'thin', color: { argb: BRAND.argbHeaderBorder } },
        bottom: { style: 'thin', color: { argb: BRAND.argbHeaderBorder } }
      };
      curRow += 2;
      ws.addRow([]);
    }

    // Table Header Row
    if (cols.length) {
      const colAligns = inferXlsxColAligns(cols, rows);
      const hdrRow = ws.getRow(curRow);
      hdrRow.height = 24;
      cols.forEach((colLabel, i) => {
        const cell = hdrRow.getCell(i + 1);
        const colLabelStr = String(colLabel ?? '');
        cell.value = /^[=+\-@\t\r]/.test(colLabelStr) ? ("'" + colLabelStr) : colLabelStr;
        cell.font = { name: 'Cambria', size: 10, bold: true, color: { argb: BRAND.argbWhite } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.argbGreenDark } };
        cell.alignment = { vertical: 'middle', horizontal: colAligns[i], wrapText: true };
        cell.border = {
          top: { style: 'thin', color: { argb: BRAND.argbGreenDark } },
          bottom: { style: 'medium', color: { argb: BRAND.argbGreenDark } },
          left: { style: 'thin', color: { argb: 'FF3E6B53' } },
          right: { style: 'thin', color: { argb: 'FF3E6B53' } }
        };
      });
      const headerRowNum = curRow;
      curRow++;

      // Freeze header row (and optional identity columns)
      ws.views = [{
        state: 'frozen',
        xSplit: Number(sh.freezeCols) || 0,
        ySplit: headerRowNum
      }];

      if (rows.length > 0 && sh.autoFilter !== false) {
        ws.autoFilter = {
          from: { row: headerRowNum, column: 1 },
          to: { row: headerRowNum + rows.length, column: cols.length }
        };
      }

      const pctSet = new Set((sh.pctCols || []).map(Number));
      const threshold = Number(sh.threshold || spec.threshold || 75);

      if (!rows.length) {
        ws.mergeCells(curRow, 1, curRow, cols.length);
        const emptyCell = ws.getCell(curRow, 1);
        emptyCell.value = sh.emptyMessage || 'No matching records found for the selected filters.';
        emptyCell.font = { name: 'Cambria', size: 10, italic: true, color: { argb: BRAND.argbMuted } };
        emptyCell.alignment = { vertical: 'middle', horizontal: 'center' };
        ws.getRow(curRow).height = 22;
        curRow++;
      } else {
        rows.forEach((r, idx) => {
          const row = ws.getRow(curRow);
          row.height = 19;
          row.hidden = false;
          for (let c = 0; c < cols.length; c++) {
            const rawVal = Array.isArray(r) ? r[c] : '';
            const cell = row.getCell(c + 1);
            const safeCell = (rawVal === undefined || rawVal === null)
              ? ''
              : (typeof rawVal === 'string' && /^[=+\-@\t\r]/.test(rawVal) ? ("'" + rawVal) : rawVal);
            cell.value = safeCell;
            cell.font = { name: 'Cambria', size: 9.5, color: { argb: BRAND.argbInk } };
            cell.alignment = {
              vertical: 'middle',
              horizontal: colAligns[c],
              wrapText: false
            };
            if (idx % 2 === 1) {
              cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.argbGreenTint } };
            }
            // Conditional highlight for percentage columns
            if (pctSet.has(c)) {
              const pct = parsePctValue(rawVal);
              if (pct !== null) {
                if (pct < Math.max(0, threshold - 10)) {
                  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.argbDangerBg } };
                  cell.font = { name: 'Cambria', size: 9.5, bold: true, color: { argb: 'FF991B1B' } };
                } else if (pct < threshold) {
                  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.argbWarnBg } };
                  cell.font = { name: 'Cambria', size: 9.5, bold: true, color: { argb: 'FF92400E' } };
                } else if (pct >= 95) {
                  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.argbOkBg } };
                  cell.font = { name: 'Cambria', size: 9.5, bold: true, color: { argb: 'FF166534' } };
                }
              }
            }
            // Highlight single-letter attendance cells P / AB / OD / L
            const strVal = String(rawVal || '').trim();
            if (sh.attendanceGrid && c >= (sh.gridStartCol || 3) && ['P', 'AB', 'OD', 'L'].includes(strVal)) {
              cell.alignment = { vertical: 'middle', horizontal: 'center' };
              if (strVal === 'AB') {
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.argbDangerBg } };
                cell.font = { name: 'Cambria', size: 9, bold: true, color: { argb: 'FF991B1B' } };
              } else if (strVal === 'OD') {
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDBEAFE' } };
                cell.font = { name: 'Cambria', size: 9, bold: true, color: { argb: 'FF1E40AF' } };
              } else if (strVal === 'L') {
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.argbWarnBg } };
                cell.font = { name: 'Cambria', size: 9, bold: true, color: { argb: 'FF92400E' } };
              } else if (strVal === 'P') {
                cell.font = { name: 'Cambria', size: 9, color: { argb: 'FF166534' } };
              }
            }
            cell.border = {
              top: { style: 'thin', color: { argb: 'FFDCE6E0' } },
              bottom: { style: 'thin', color: { argb: 'FFDCE6E0' } },
              left: { style: 'thin', color: { argb: 'FFDCE6E0' } },
              right: { style: 'thin', color: { argb: 'FFDCE6E0' } }
            };
          }
          curRow++;
        });
      }

      // Optional Summary / Totals Row
      if (Array.isArray(sh.summaryRow) && sh.summaryRow.length) {
        const sRow = ws.getRow(curRow);
        sRow.height = 22;
        for (let c = 0; c < cols.length; c++) {
          const val = sh.summaryRow[c];
          const cell = sRow.getCell(c + 1);
          const safeSum = (val === undefined || val === null)
            ? ''
            : (typeof val === 'string' && /^[=+\-@\t\r]/.test(val) ? ("'" + val) : val);
          cell.value = safeSum;
          cell.font = { name: 'Cambria', size: 9.5, bold: true, color: { argb: BRAND.argbGreenDark } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.argbGreenTint } };
          cell.alignment = { vertical: 'middle', horizontal: colAligns[c] };
          cell.border = {
            top: { style: 'thin', color: { argb: BRAND.argbGreenDark } },
            bottom: { style: 'medium', color: { argb: BRAND.argbGreenDark } },
            left: { style: 'thin', color: { argb: BRAND.argbHeaderBorder } },
            right: { style: 'thin', color: { argb: BRAND.argbHeaderBorder } }
          };
        }
        curRow++;
      }

      // Column widths
      const explicitWidths = Array.isArray(sh.colWidths) ? sh.colWidths : [];
      cols.forEach((colLabel, i) => {
        const col = ws.getColumn(i + 1);
        col.hidden = false;
        if (explicitWidths[i]) {
          col.width = explicitWidths[i];
          return;
        }
        const headerLen = String(colLabel || '').length;
        const maxData = rows.slice(0, 200).reduce((m, r) => {
          const v = Array.isArray(r) ? r[i] : '';
          const s = (v && typeof v === 'object' && v.formula) ? '100.0%' : String(v ?? '');
          return Math.max(m, s.length);
        }, headerLen);
        col.width = Math.min(36, Math.max(7, maxData + 3));
      });
    }

    // Tier 1 Signature Block on primary sheet
    if (sheetIdx === 0 && tier === 1 && spec.includeSignatures !== false) {
      applyXlsxSignatureBlock(ws, spec.signatures, colCount);
    }

    // Footer with Track ID for print
    ws.headerFooter.oddFooter = `&L Muster Verified Export · Track ID: ${spec.trackId || 'TR-EXP-000000'} &R Page &P of &N`;
  });

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}

/**
 * Compatibility wrapper matching the { tier, title, subtitle, trackId, generatedBy, sheets }
 * shape used by otherPages.materializer.js and exportAuthorizationService.js.
 * Accepts column objects ({ key, header, width }) and object rows, and returns { buffer }.
 * @param {object} spec
 * @returns {Promise<{ buffer: Buffer }>}
 */
async function renderWorkbook(spec = {}) {
  const sheets = (Array.isArray(spec.sheets) ? spec.sheets : []).map(sh => {
    const rawCols = Array.isArray(sh.columns) ? sh.columns : [];
    const objCols = rawCols.length > 0 && typeof rawCols[0] === 'object' && rawCols[0] !== null;
    const columns = objCols ? rawCols.map(c => c.header ?? c.key ?? '') : rawCols;
    const colWidths = objCols ? rawCols.map(c => Number(c.width) || 0) : sh.colWidths;
    const rows = (Array.isArray(sh.rows) ? sh.rows : []).map(r => {
      if (Array.isArray(r)) return r;
      if (objCols) return rawCols.map(c => r?.[c.key] ?? '');
      return Object.values(r || {});
    });
    return {
      ...sh,
      columns,
      colWidths,
      rows
    };
  });

  const buffer = await renderXlsxBuffer({
    ...spec,
    headerTier: spec.headerTier || spec.tier || 2,
    metaPairs: spec.metaPairs || (spec.subtitle ? [['Details', spec.subtitle], ['Track ID', spec.trackId || 'TR-EXP-000000'], ['Generated By', spec.generatedBy || 'Staff']] : undefined),
    sheets
  });

  return { buffer };
}

module.exports = { renderXlsxBuffer, renderWorkbook };
