'use strict';

const PDFDocument = require('pdfkit');
const {
  BRAND,
  getHeaderTier,
  sanitizePdfText,
  drawPdfHeader,
  drawPdfSignatureBlock,
  applyPdfFooters
} = require('./header.shared');

function getTonePalette(tone) {
  if (tone === 'ok') return { accent: BRAND.okInk, bg: BRAND.okBg, ink: BRAND.okInk };
  if (tone === 'warn') return { accent: BRAND.warnInk, bg: BRAND.warnBg, ink: BRAND.warnInk };
  if (tone === 'danger') return { accent: BRAND.dangerInk, bg: BRAND.dangerBg, ink: BRAND.dangerInk };
  return { accent: BRAND.greenDark, bg: BRAND.greenTint, ink: BRAND.greenDark };
}

function resolveStatusTone(label) {
  const s = String(label || '').trim().toLowerCase();
  if (!s) return null;
  if (s === 'eligible' || s === 'approved' || s === 'satisfactory' || s === 'present' || s === 'active' || s === 'completed') return 'ok';
  if (s === 'condonation' || s === 'pending' || s === 'monitor' || s === 'warning' || s === 'returned') return 'warn';
  if (s.includes('detained') || s.includes('shortage') || s === 'rejected' || s === 'absent' || s === 'denied') return 'danger';
  return null;
}

function drawSectionHeading(doc, title, metaText, margin, pageW, y) {
  doc.rect(margin, y + 1, 3, 10).fill(BRAND.greenDark);
  doc.fillColor(BRAND.greenDark).font('Helvetica-Bold').fontSize(9.5)
    .text(sanitizePdfText(title), margin + 7, y, { width: metaText ? pageW * 0.68 : pageW - 7, lineBreak: false });
  if (metaText) {
    doc.fillColor(BRAND.subtle).font('Helvetica').fontSize(7.2)
      .text(sanitizePdfText(metaText), margin + pageW * 0.68, y + 1.5, { width: pageW * 0.32, align: 'right', lineBreak: false });
  }
  return y + 15;
}

function computeColWidths(columns, rows, totalW, explicitWeights) {
  const n = Math.max(1, columns.length);
  if (Array.isArray(explicitWeights) && explicitWeights.length === n) {
    const sum = explicitWeights.reduce((a, b) => a + b, 0) || n;
    return explicitWeights.map(w => (w / sum) * totalW);
  }
  const weights = columns.map((col, idx) => {
    const hLen = Math.min(24, String(col || '').length);
    const sampleMax = (rows || []).slice(0, 60).reduce((m, r) => {
      const s = String(Array.isArray(r) ? (r[idx] ?? '') : '');
      return Math.max(m, Math.min(28, s.length));
    }, hLen);
    return Math.max(4, sampleMax + 2);
  });
  const totalWeight = weights.reduce((a, b) => a + b, 0) || n;
  return weights.map(w => Math.max(22, (w / totalWeight) * totalW));
}

function drawKpiStrip(doc, kpis, margin, pageW, y) {
  if (!Array.isArray(kpis) || !kpis.length) return y;
  const count = Math.min(5, kpis.length);
  const gap = 7;
  const cardW = (pageW - gap * (count - 1)) / count;
  const cardH = 39;

  kpis.slice(0, count).forEach((k, i) => {
    const x = margin + i * (cardW + gap);
    const pal = getTonePalette(k.tone);
    doc.roundedRect(x, y, cardW, cardH, 3).fillAndStroke(BRAND.greenTint, BRAND.greenBorder);
    doc.save();
    doc.roundedRect(x, y, cardW, cardH, 3).clip();
    doc.rect(x, y, cardW, 3).fill(pal.accent);
    doc.restore();
    const valStr = sanitizePdfText(k.value ?? '—');
    const valFontSize = valStr.length > 15 ? 8.5 : (valStr.length > 11 ? 9.8 : 11.2);
    doc.fillColor(BRAND.subtle).font('Helvetica-Bold').fontSize(6.4)
      .text(sanitizePdfText(String(k.label || '').toUpperCase()), x + 7, y + 7, { width: cardW - 14, ellipsis: true, lineBreak: false });
    doc.fillColor(k.tone ? pal.ink : BRAND.greenDark).font('Helvetica-Bold').fontSize(valFontSize)
      .text(valStr, x + 7, y + 18.5, { width: cardW - 14, ellipsis: true, lineBreak: false });
  });
  return y + cardH + 10;
}

function drawBarVisual(doc, chart, margin, pageW, y) {
  if (!chart || !Array.isArray(chart.items) || !chart.items.length) return y;
  const items = chart.items.slice(0, 12);
  const neededH = 22 + items.length * 15;
  if (y + neededH > doc.page.height - 60) {
    doc.addPage({ size: 'A4', layout: doc.page.width > doc.page.height ? 'landscape' : 'portrait', margin });
    y = margin;
  }
  doc.fillColor(BRAND.greenDark).font('Helvetica-Bold').fontSize(9)
    .text(chart.title || 'Attendance Comparison', margin, y, { width: pageW });
  y += 14;

  const labelW = Math.min(140, pageW * 0.28);
  const valW = 40;
  const barMaxW = pageW - labelW - valW - 12;
  const maxVal = Number(chart.max || 100) || 100;

  items.forEach(item => {
    const v = Math.max(0, Math.min(maxVal, Number(item.value) || 0));
    const barW = (v / maxVal) * barMaxW;
    const fill = v < 65 ? '#DC2626' : (v < 75 ? '#D97706' : BRAND.greenMid);

    doc.fillColor(BRAND.ink).font('Helvetica').fontSize(7.5)
      .text(String(item.label || ''), margin, y + 2, { width: labelW - 6, ellipsis: true, lineBreak: false });
    doc.rect(margin + labelW, y + 2, barMaxW, 8).fill('#E2E8F0');
    if (barW > 0.5) {
      doc.rect(margin + labelW, y + 2, barW, 8).fill(fill);
    }
    doc.fillColor(BRAND.ink).font('Helvetica-Bold').fontSize(7.5)
      .text(`${v}%`, margin + labelW + barMaxW + 6, y + 2, { width: valW, align: 'right', lineBreak: false });
    y += 14;
  });
  return y + 8;
}

function drawKvGridSection(doc, section, margin, pageW, layout, startY) {
  let y = startY;
  const items = Array.isArray(section.items) ? section.items : [];
  if (section.title) {
    if (y > doc.page.height - 95) {
      doc.addPage({ size: 'A4', layout, margin });
      y = margin;
    }
    y = drawSectionHeading(doc, section.title, section.meta || '', margin, pageW, y);
  }
  if (!items.length) return y;

  const rowH = 16.5;
  const halfW = pageW / 2;
  const labelW = Math.round(halfW * 0.39);
  const valW = halfW - labelW;

  // Group into pairs (respecting item.fullWidth for long values like guardians/addresses)
  const gridRows = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it && it.fullWidth) {
      gridRows.push([it]);
    } else if (i + 1 < items.length && !(items[i + 1] && items[i + 1].fullWidth)) {
      gridRows.push([it, items[i + 1]]);
      i++;
    } else {
      gridRows.push([it]);
    }
  }

  const totalH = gridRows.length * rowH;
  if (y + totalH > doc.page.height - 56) {
    doc.addPage({ size: 'A4', layout, margin });
    y = margin;
  }

  // Outer card border
  doc.roundedRect(margin, y, pageW, totalH, 3).lineWidth(0.75).strokeColor(BRAND.greenBorder).stroke();

  gridRows.forEach((pair, rIdx) => {
    const ry = y + rIdx * rowH;
    const isLast = rIdx === gridRows.length - 1;
    if (pair.length === 1) {
      const [item] = pair;
      doc.rect(margin + 0.5, ry + 0.5, labelW - 0.5, rowH - 1).fill(BRAND.greenTint);
      doc.moveTo(margin + labelW, ry).lineTo(margin + labelW, ry + rowH).strokeColor(BRAND.greenBorder).lineWidth(0.5).stroke();
      doc.fillColor(BRAND.muted).font('Helvetica-Bold').fontSize(7.4)
        .text(sanitizePdfText(item.label || ''), margin + 7, ry + 5.5, { width: labelW - 14, ellipsis: true, lineBreak: false });
      doc.fillColor(BRAND.ink).font('Helvetica').fontSize(7.8)
        .text(sanitizePdfText(item.value ?? '—'), margin + labelW + 7, ry + 5.5, { width: pageW - labelW - 14, align: 'left', ellipsis: true, lineBreak: false });
    } else {
      pair.forEach((item, cIdx) => {
        const bx = margin + cIdx * halfW;
        doc.rect(bx + 0.5, ry + 0.5, labelW - 0.5, rowH - 1).fill(BRAND.greenTint);
        doc.moveTo(bx + labelW, ry).lineTo(bx + labelW, ry + rowH).strokeColor(BRAND.greenBorder).lineWidth(0.5).stroke();
        if (cIdx === 1) {
          doc.moveTo(bx, ry).lineTo(bx, ry + rowH).strokeColor(BRAND.greenBorder).lineWidth(0.7).stroke();
        }
        doc.fillColor(BRAND.muted).font('Helvetica-Bold').fontSize(7.4)
          .text(sanitizePdfText(item.label || ''), bx + 7, ry + 5.5, { width: labelW - 14, ellipsis: true, lineBreak: false });
        doc.fillColor(BRAND.ink).font(item.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.8)
          .text(sanitizePdfText(item.value ?? '—'), bx + labelW + 7, ry + 5.5, { width: valW - 14, align: 'left', ellipsis: true, lineBreak: false });
      });
    }
    if (!isLast) {
      doc.moveTo(margin, ry + rowH).lineTo(margin + pageW, ry + rowH).strokeColor('#DDE6E0').lineWidth(0.5).stroke();
    }
  });

  return y + totalH + 10;
}

const METRIC_CELL_RE = /^[+-]?\d{1,6}(\.\d+)?%?$/;
const RATIO_CELL_RE = /^\d+\/\d+$/;
const SHORT_MARK_RE = /^(P|AB|OD|L|—|-)$/i;
const CENTER_HEADER_RE = /^(#|rank|sr|s\.?no\.?|sem|semester|sec|section|yr|year|roll\s*no\.?|p\d+|via|lock|grade|\d{2}\/\d{2})$/i;

function inferColumnAligns(columns, rows, explicitAligns, statusCol) {
  const sample = (rows || []).slice(0, 80);
  return columns.map((col, i) => {
    if (explicitAligns && explicitAligns[i]) return explicitAligns[i];
    if (i === 0) return 'center';
    if (i === statusCol) return 'center';
    const hdr = String(col ?? '').trim();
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
    if (!nonEmpty.length) {
      return /^roll\s*no\.?$/i.test(hdr) ? 'center' : 'left';
    }
    let metricHits = 0;
    for (let k = 0; k < nonEmpty.length; k++) {
      const { raw, s } = nonEmpty[k];
      if (typeof raw === 'number' || METRIC_CELL_RE.test(s) || RATIO_CELL_RE.test(s) || SHORT_MARK_RE.test(s)) {
        metricHits++;
      }
    }
    return (metricHits / nonEmpty.length) >= 0.8 ? 'center' : 'left';
  });
}

function drawVerticalBorders(doc, margin, colWidths, yTop, height, color, lineWidth) {
  doc.save();
  doc.strokeColor(color).lineWidth(lineWidth);
  let x = margin;
  // Left outer border
  doc.moveTo(x, yTop).lineTo(x, yTop + height).stroke();
  for (let i = 0; i < colWidths.length; i++) {
    x += colWidths[i];
    doc.moveTo(x, yTop).lineTo(x, yTop + height).stroke();
  }
  doc.restore();
}

function drawTableSection(doc, section, margin, pageW, layout, startY) {
  if (section.kind === 'kv-grid') {
    return drawKvGridSection(doc, section, margin, pageW, layout, startY);
  }
  let y = startY;
  const columns = Array.isArray(section.columns) ? section.columns : [];
  const rows = Array.isArray(section.rows) ? section.rows : [];
  const title = section.title || '';

  if (title) {
    if (y > doc.page.height - 95) {
      doc.addPage({ size: 'A4', layout, margin });
      y = margin;
    }
    y = drawSectionHeading(doc, title, section.meta || '', margin, pageW, y);
  }

  if (!columns.length) return y;

  const colWidths = computeColWidths(columns, rows, pageW, section.colWeights);
  const statusCol = Number.isInteger(section.statusCol) ? section.statusCol : -1;
  const resolvedAligns = inferColumnAligns(
    columns,
    rows,
    Array.isArray(section.colAligns) ? section.colAligns : null,
    statusCol
  );
  const fontSize = columns.length > 11 ? 6.5 : (columns.length > 8 ? 7.1 : 7.8);
  const rowH = columns.length > 11 ? 13.6 : 16.0;
  const hdrH = rowH + 3.4;
  const bottomLimit = doc.page.height - 46;

  const drawHdr = () => {
    doc.rect(margin, y, pageW, hdrH).fill(BRAND.greenDark);
    drawVerticalBorders(doc, margin, colWidths, y, hdrH, '#3E6B53', 0.45);
    doc.rect(margin, y, pageW, hdrH).lineWidth(0.55).strokeColor(BRAND.greenDark).stroke();
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(fontSize);
    let x = margin;
    columns.forEach((col, i) => {
      doc.text(sanitizePdfText(col ?? ''), x + 3.5, y + Math.round((hdrH - fontSize) / 2), {
        width: Math.max(10, colWidths[i] - 7),
        height: fontSize + 2,
        align: resolvedAligns[i],
        ellipsis: true,
        lineBreak: false
      });
      x += colWidths[i];
    });
    y += hdrH;
  };

  drawHdr();

  if (!rows.length) {
    doc.rect(margin, y, pageW, 24).fillAndStroke('#FAFCFB', BRAND.greenBorder);
    doc.fillColor(BRAND.subtle).font('Helvetica-Oblique').fontSize(8.2)
      .text(sanitizePdfText(section.emptyMessage || 'No matching records found for the selected filters.'), margin, y + 7.5, { width: pageW, align: 'center', lineBreak: false });
    return y + 34;
  }

  rows.forEach((r, rIdx) => {
    if (y + rowH > bottomLimit) {
      doc.addPage({ size: 'A4', layout, margin });
      y = margin;
      drawHdr();
    }
    if (rIdx % 2 === 1) {
      doc.rect(margin, y, pageW, rowH).fill(BRAND.greenTint);
    }
    let x = margin;
    for (let i = 0; i < columns.length; i++) {
      const val = Array.isArray(r) ? r[i] : '';
      const rawStr = (val && typeof val === 'object' && val.result !== undefined)
        ? String(val.result)
        : String(val ?? '');
      const str = sanitizePdfText(rawStr);
      const isStatus = i === statusCol;
      const tone = isStatus ? resolveStatusTone(str) : null;
      const align = resolvedAligns[i];
      const textY = y + Math.round((rowH - fontSize) / 2);

      if (tone) {
        const pal = getTonePalette(tone);
        const pillPadX = 5;
        const maxPillW = Math.max(18, colWidths[i] - 6);
        doc.font('Helvetica-Bold').fontSize(Math.max(6.2, fontSize - 0.5));
        const pillTextW = Math.min(maxPillW - pillPadX * 2, doc.widthOfString(str));
        const pillW = Math.min(maxPillW, pillTextW + pillPadX * 2);
        const pillH = Math.min(rowH - 4.5, 12.2);
        const pillY = y + (rowH - pillH) / 2;
        const pillX = align === 'center'
          ? x + (colWidths[i] - pillW) / 2
          : (align === 'right' ? x + colWidths[i] - pillW - 3 : x + 3);
        doc.roundedRect(pillX, pillY, pillW, pillH, 2.5).fill(pal.bg);
        doc.fillColor(pal.ink).font('Helvetica-Bold').fontSize(Math.max(6.2, fontSize - 0.5))
          .text(str, pillX + 2, pillY + (pillH - (fontSize - 0.5)) / 2 - 0.3, {
            width: Math.max(8, pillW - 4),
            align: 'center',
            ellipsis: true,
            lineBreak: false
          });
      } else {
        doc.fillColor(BRAND.ink).font('Helvetica').fontSize(fontSize)
          .text(str, x + 3.5, textY, {
            width: Math.max(10, colWidths[i] - 7),
            height: fontSize + 2,
            align,
            ellipsis: true,
            lineBreak: false
          });
      }
      x += colWidths[i];
    }
    drawVerticalBorders(doc, margin, colWidths, y, rowH, '#DCE6E0', 0.4);
    doc.moveTo(margin, y + rowH).lineTo(margin + pageW, y + rowH)
      .strokeColor('#DCE6E0').lineWidth(0.45).stroke();
    y += rowH;
  });

  if (Array.isArray(section.summaryRow) && section.summaryRow.length) {
    const sumH = rowH + 2.4;
    if (y + sumH > bottomLimit) {
      doc.addPage({ size: 'A4', layout, margin });
      y = margin;
    }
    doc.rect(margin, y, pageW, sumH).fill(BRAND.greenTint);
    drawVerticalBorders(doc, margin, colWidths, y, sumH, BRAND.greenBorder, 0.45);
    doc.rect(margin, y, pageW, sumH).lineWidth(0.65).strokeColor(BRAND.greenBorder).stroke();
    let x = margin;
    for (let i = 0; i < columns.length; i++) {
      const val = section.summaryRow[i];
      const str = sanitizePdfText(val ?? '');
      const isStatus = i === statusCol;
      const tone = isStatus ? resolveStatusTone(str) : null;
      const align = resolvedAligns[i];
      const textY = y + Math.round((sumH - fontSize) / 2);

      if (tone) {
        const pal = getTonePalette(tone);
        const pillPadX = 5;
        const maxPillW = Math.max(18, colWidths[i] - 6);
        doc.font('Helvetica-Bold').fontSize(Math.max(6.2, fontSize - 0.5));
        const pillW = Math.min(maxPillW, doc.widthOfString(str) + pillPadX * 2);
        const pillH = Math.min(sumH - 5, 13);
        const pillY = y + (sumH - pillH) / 2;
        const pillX = align === 'center'
          ? x + (colWidths[i] - pillW) / 2
          : (align === 'right' ? x + colWidths[i] - pillW - 3 : x + 3);
        doc.roundedRect(pillX, pillY, pillW, pillH, 2.5).fill(pal.bg);
        doc.fillColor(pal.ink).font('Helvetica-Bold').fontSize(Math.max(6.2, fontSize - 0.5))
          .text(str, pillX + 2, pillY + (pillH - (fontSize - 0.5)) / 2 - 0.3, {
            width: Math.max(8, pillW - 4),
            align: 'center',
            ellipsis: true,
            lineBreak: false
          });
      } else {
        doc.fillColor(BRAND.greenDark).font('Helvetica-Bold').fontSize(fontSize)
          .text(str, x + 3.5, textY, {
            width: Math.max(10, colWidths[i] - 7),
            height: fontSize + 2,
            align,
            ellipsis: true,
            lineBreak: false
          });
      }
      x += colWidths[i];
    }
    y += sumH + 4;
  }

  return y + 10;
}

/**
 * Renders a standardized ReportSpec (or multi-page specs array for combined PDFs) into a PDF Buffer.
 */
async function renderPdfBuffer(specOrSpecs) {
  const specs = Array.isArray(specOrSpecs) ? specOrSpecs : [specOrSpecs];
  const first = specs[0] || {};
  const firstCols = first.columns || (first.sheets && first.sheets[0] && first.sheets[0].columns) || [];
  const defaultLayout = first.orientation || (firstCols.length > 8 ? 'landscape' : 'portrait');
  const margin = 34;

  const doc = new PDFDocument({
    size: 'A4',
    layout: defaultLayout,
    margin,
    bufferPages: true
  });

  const chunks = [];
  doc.on('data', c => chunks.push(c));
  const done = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  specs.forEach((spec, specIdx) => {
    const colProbe = spec.columns || (spec.sheets && spec.sheets[0] && spec.sheets[0].columns) || [];
    const layout = spec.orientation || (colProbe.length > 8 ? 'landscape' : 'portrait');
    if (specIdx > 0) {
      doc.addPage({ size: 'A4', layout, margin });
    }
    const pageW = doc.page.width - margin * 2;
    const tier = spec.headerTier || getHeaderTier(spec.reportType);
    let y = drawPdfHeader(doc, { ...spec, headerTier: tier });

    // Optional introductory letter / notice paragraphs (e.g. Parent Official Report)
    if (Array.isArray(spec.letterLines) && spec.letterLines.length) {
      spec.letterLines.forEach(line => {
        if (y > doc.page.height - 60) {
          doc.addPage({ size: 'A4', layout, margin });
          y = margin;
        }
        doc.fillColor(line.bold ? BRAND.greenDark : BRAND.ink)
          .font(line.bold ? 'Helvetica-Bold' : 'Helvetica')
          .fontSize(line.size || 9)
          .text(String(line.text || ''), margin, y, { width: pageW, lineGap: 2 });
        y = doc.y + (line.gap || 4);
      });
      y += 4;
    }

    // KPI Cards
    if (Array.isArray(spec.kpis) && spec.kpis.length) {
      y = drawKpiStrip(doc, spec.kpis, margin, pageW, y);
    }

    // Optional Bar / Trend Visual
    if (spec.chart) {
      y = drawBarVisual(doc, spec.chart, margin, pageW, y);
    }

    // Sections or sheets rendered sequentially
    const sections = Array.isArray(spec.pdfSections) && spec.pdfSections.length
      ? spec.pdfSections
      : (Array.isArray(spec.sheets) && spec.sheets.length
        ? spec.sheets.map((sh, i) => ({
            title: spec.sheets.length > 1 ? (sh.pdfTitle || sh.name) : (sh.pdfTitle || ''),
            columns: sh.columns,
            rows: sh.rows,
            summaryRow: sh.summaryRow,
            colWeights: sh.colWeights,
            colAligns: sh.colAligns,
            statusCol: sh.statusCol,
            emptyMessage: sh.emptyMessage
          }))
        : [{
            title: '',
            columns: spec.columns || [],
            rows: spec.rows || [],
            summaryRow: spec.summaryRow
          }]);

    sections.forEach(sec => {
      y = drawTableSection(doc, sec, margin, pageW, layout, y);
    });

    // Optional closing notes / acknowledgement slip (e.g. Parent tear-off)
    if (Array.isArray(spec.closingNotes) && spec.closingNotes.length) {
      if (y > doc.page.height - 95) {
        doc.addPage({ size: 'A4', layout, margin });
        y = margin;
      }
      doc.rect(margin, y, pageW, 1).fill(BRAND.greenBorder);
      y += 8;
      spec.closingNotes.forEach(note => {
        doc.fillColor(note.bold ? BRAND.ink : BRAND.muted)
          .font(note.bold ? 'Helvetica-Bold' : 'Helvetica')
          .fontSize(8.2)
          .text(String(note.text || ''), margin, y, { width: pageW, lineGap: 2 });
        y = doc.y + 3;
      });
    }

    // Tier 1 Signature Block
    if (tier === 1 && spec.includeSignatures !== false) {
      drawPdfSignatureBlock(doc, spec.signatures, y, spec.signatureSubs);
    }
  });

  applyPdfFooters(doc, first);
  doc.end();
  return done;
}

module.exports = { renderPdfBuffer };
