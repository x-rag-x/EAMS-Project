'use strict';

const fs = require('fs');
const path = require('path');
const { getSetting } = require('../../../utils/settingsCache');

const PUBLIC_DIR = path.resolve(__dirname, '../../../public');
const ASSETS_DIR = path.join(PUBLIC_DIR, 'assets');
const MUSTER_LOGO_PATH = path.join(ASSETS_DIR, 'muster-logo.png');
const MUSTER_WHITE_LOGO_PATH = path.join(ASSETS_DIR, 'muster-logo-white.png');

// Official Institutional Header (Tier 1 — TT-style) report types
const TIER_1_REPORTS = new Set([
  'student-complete',
  'student-parent-report',
  'class-daily-register',
  'class-monthly-register',
  'class-semester',
  'class-defaulters',
  'class-perfect-attendance',
  'teacher-summary',
  'dept-summary',
  'dept-class-comparison',
  'bulk-parent-pack',
  'bulk-class-pack',
  'bulk-hod-pack',
  'scheduled-monthly-defaulters',
  'scheduled-semester-archive'
]);

const BRAND = {
  greenDark: '#1F4D36',
  greenMid: '#2D6A4F',
  greenTint: '#F0F7F3',
  greenBorder: '#C7DDD1',
  ink: '#111827',
  muted: '#4B5563',
  subtle: '#64748B',
  warnBg: '#FEF3C7',
  warnInk: '#92400E',
  dangerBg: '#FEE2E2',
  dangerInk: '#991B1B',
  okBg: '#DCFCE7',
  okInk: '#166534',
  argbGreenDark: 'FF1F4D36',
  argbGreenMid: 'FF2D6A4F',
  argbGreenTint: 'FFF0F7F3',
  argbHeaderBorder: 'FFC7DDD1',
  argbInk: 'FF111827',
  argbMuted: 'FF4B5563',
  argbWarnBg: 'FFFEF3C7',
  argbDangerBg: 'FFFEE2E2',
  argbOkBg: 'FFDCFCE7',
  argbWhite: 'FFFFFFFF',
  argbLightGray: 'FFF8FAFC'
};

function parseImageSize(buf, ext) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null;
  try {
    if (ext === 'png' && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) {
      const w = buf.readUInt32BE(16);
      const h = buf.readUInt32BE(20);
      if (w > 0 && h > 0) return { width: w, height: h };
    }
    if (ext === 'jpeg' && buf[0] === 0xFF && buf[1] === 0xD8) {
      let i = 2;
      while (i + 8 < buf.length) {
        if (buf[i] !== 0xFF) { i++; continue; }
        while (i < buf.length && buf[i] === 0xFF) i++;
        if (i >= buf.length) break;
        const marker = buf[i++];
        if (marker === 0xD8 || marker === 0xD9 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) continue;
        if (i + 2 > buf.length) break;
        const segLen = buf.readUInt16BE(i);
        if (segLen < 2 || i + segLen > buf.length) break;
        if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
          if (i + 7 > buf.length) break;
          const h = buf.readUInt16BE(i + 3);
          const w = buf.readUInt16BE(i + 5);
          if (w > 0 && h > 0) return { width: w, height: h };
        }
        i += segLen;
      }
    }
  } catch (_) {}
  return null;
}

function resolveImageAsset(src) {
  if (!src || typeof src !== 'string') return null;
  const raw = src.trim();
  if (!raw) return null;

  // Data URL uploaded in Settings (canvas outputs PNG or JPEG)
  const dataMatch = raw.match(/^data:image\/(png|jpe?g);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (dataMatch) {
    try {
      const ext = dataMatch[1].toLowerCase() === 'png' ? 'png' : 'jpeg';
      const buffer = Buffer.from(dataMatch[2], 'base64');
      if (!buffer.length) return null;
      const dims = parseImageSize(buffer, ext);
      return { buffer, extension: ext, width: dims ? dims.width : 0, height: dims ? dims.height : 0 };
    } catch (_) {
      return null;
    }
  }

  // Local static asset path under /public (strict traversal guard)
  if (raw.startsWith('/') && !raw.startsWith('//')) {
    try {
      const relPath = decodeURIComponent(raw.split('?')[0]).replace(/^\/+/, '');
      const fullPath = path.resolve(PUBLIC_DIR, relPath);
      if (!fullPath.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(fullPath)) return null;
      const fileExt = path.extname(fullPath).toLowerCase();
      if (fileExt !== '.png' && fileExt !== '.jpg' && fileExt !== '.jpeg') return null;
      const ext = fileExt === '.png' ? 'png' : 'jpeg';
      const buffer = fs.readFileSync(fullPath);
      if (!buffer.length) return null;
      const dims = parseImageSize(buffer, ext);
      return { buffer, extension: ext, width: dims ? dims.width : 0, height: dims ? dims.height : 0 };
    } catch (_) {
      return null;
    }
  }

  return null;
}

let _cachedLogos = null;
function loadLogos() {
  if (_cachedLogos) return _cachedLogos;
  const readIfExists = (p) => {
    try {
      return fs.existsSync(p) ? fs.readFileSync(p) : null;
    } catch (_) {
      return null;
    }
  };
  _cachedLogos = {
    muster: readIfExists(MUSTER_LOGO_PATH),
    musterWhite: readIfExists(MUSTER_WHITE_LOGO_PATH)
  };
  return _cachedLogos;
}

async function getInstitutionMeta() {
  let name = 'Muster Academic Institution';
  let subtitle = '';
  let address = '';
  let principalName = '';
  let collegeHeaderLogo = '';
  let collegeHeaderImage = null;
  try {
    const inst = await getSetting('institution');
    if (inst && typeof inst === 'object') {
      const pick = (...keys) => {
        for (const k of keys) {
          if (inst[k] && typeof inst[k] === 'string' && inst[k].trim()) return inst[k].trim();
        }
        return '';
      };
      name = pick('institutionName', 'collegeName', 'name', 'institutionShort') || name;
      subtitle = pick('institutionTagline', 'tagline', 'accreditation', 'affiliation');
      address = pick('institutionAddress', 'address', 'location', 'city');
      principalName = pick('principalName', 'principal');
      collegeHeaderLogo = pick(
        'collegeHeaderLogo',
        'collegeHeaderLogoUrl',
        'institutionHeaderLogoUrl',
        'headerLogoUrl',
        'executiveHeaderLogo'
      );
      if (collegeHeaderLogo) {
        collegeHeaderImage = resolveImageAsset(collegeHeaderLogo);
      }
    }
  } catch (_) {}
  return { name, subtitle, address, principalName, collegeHeaderLogo, collegeHeaderImage };
}

function getHeaderTier(reportType) {
  return TIER_1_REPORTS.has(String(reportType || '').trim()) ? 1 : 2;
}

function sanitizePdfText(input) {
  if (input === null || input === undefined) return '';
  return String(input)
    .replace(/Δ/g, 'Delta ')
    .replace(/≥/g, '>=')
    .replace(/≤/g, '<=')
    .replace(/→/g, '->')
    .replace(/←/g, '<-')
    .replace(/≠/g, '!=');
}

function formatIstTimestamp(date) {
  const d = date instanceof Date ? date : new Date();
  try {
    return d.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    }) + ' IST';
  } catch (_) {
    return d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  }
}

/**
 * Stamps Tier 1 (TT-style Official Institutional) or Tier 2 (Compact Muster) header into an ExcelJS sheet.
 * Returns the next available 1-indexed row number after the header.
 */
function applyXlsxHeader(wb, ws, meta, totalCols) {
  const cols = Math.max(4, Number(totalCols) || 6);
  const tier = meta.headerTier || getHeaderTier(meta.reportType);
  const logos = loadLogos();
  const trackId = meta.trackId || 'TR-EXP-000000';
  const generatedStr = meta.generatedAtStr || formatIstTimestamp(meta.generatedAt);
  const inst = meta.institution || { name: 'Muster Academic Institution', subtitle: '', address: '' };

  let rowIdx = 1;

  if (tier === 1) {
    // Tier 1: Official Institutional Header (Muster lockup top-left + College Header Banner from Settings)
    const hdrImg = inst.collegeHeaderImage || (inst.collegeHeaderLogo ? resolveImageAsset(inst.collegeHeaderLogo) : null);

    // Top row: Muster lockup on the left + Track ID on the right
    ws.mergeCells(rowIdx, 1, rowIdx, cols);
    const rBrand = ws.getRow(rowIdx);
    rBrand.height = 24;
    const cBrand = ws.getCell(rowIdx, 1);
    cBrand.value = `Track ID: ${trackId}`;
    cBrand.font = { name: 'Cambria', size: 8.5, bold: true, color: { argb: BRAND.argbMuted } };
    cBrand.alignment = { vertical: 'middle', horizontal: 'right' };
    try {
      if (logos.muster) {
        const musterImgId = wb.addImage({ buffer: logos.muster, extension: 'png' });
        ws.addImage(musterImgId, { tl: { col: 0.08, row: rowIdx - 1 + 0.12 }, ext: { width: 92, height: 22 } });
      }
    } catch (_) {}
    rowIdx++;

    if (hdrImg && hdrImg.buffer) {
      const bannerStartRow = rowIdx;
      const bannerRows = 4;
      for (let i = 0; i < bannerRows; i++) {
        ws.getRow(rowIdx).height = 18;
        rowIdx++;
      }
      ws.mergeCells(bannerStartRow, 1, bannerStartRow + bannerRows - 1, cols);
      try {
        const hdrImgId = wb.addImage({ buffer: hdrImg.buffer, extension: hdrImg.extension });
        const maxW = Math.min(920, cols * 110);
        const maxH = 88;
        const dims = (hdrImg.width > 0 && hdrImg.height > 0) ? hdrImg : { width: maxW, height: maxH };
        const sc = Math.min(maxW / dims.width, maxH / dims.height);
        ws.addImage(hdrImgId, {
          tl: { col: 0.15, row: bannerStartRow - 1 + 0.12 },
          ext: { width: Math.round(dims.width * sc), height: Math.round(dims.height * sc) }
        });
      } catch (_) {}
    } else {
      ws.mergeCells(rowIdx, 1, rowIdx, cols);
      const r1 = ws.getRow(rowIdx);
      r1.height = 28;
      const c1 = ws.getCell(rowIdx, 1);
      c1.value = inst.name.toUpperCase();
      c1.font = { name: 'Cambria', size: 14, bold: true, color: { argb: BRAND.argbGreenDark } };
      c1.alignment = { vertical: 'middle', horizontal: 'center' };
      rowIdx++;

      if (inst.subtitle || inst.address) {
        ws.mergeCells(rowIdx, 1, rowIdx, cols);
        const rSub = ws.getRow(rowIdx);
        rSub.height = 16;
        const cSub = ws.getCell(rowIdx, 1);
        cSub.value = [inst.subtitle, inst.address].filter(Boolean).join('  •  ');
        cSub.font = { name: 'Cambria', size: 9.5, italic: true, color: { argb: BRAND.argbMuted } };
        cSub.alignment = { vertical: 'middle', horizontal: 'center' };
        rowIdx++;
      }
    }

    // Report Banner Row
    ws.mergeCells(rowIdx, 1, rowIdx, cols);
    const rBanner = ws.getRow(rowIdx);
    rBanner.height = 22;
    const cBanner = ws.getCell(rowIdx, 1);
    cBanner.value = String(meta.title || meta.reportType || 'OFFICIAL REPORT').toUpperCase();
    cBanner.font = { name: 'Cambria', size: 11.5, bold: true, color: { argb: BRAND.argbWhite } };
    cBanner.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.argbGreenDark } };
    cBanner.alignment = { vertical: 'middle', horizontal: 'center' };
    rowIdx++;

    // Boxed Metadata Strip
    const metaPairs = Array.isArray(meta.metaPairs) && meta.metaPairs.length
      ? meta.metaPairs
      : [
          ['Scope', meta.scopeLabel || 'All'],
          ['Period', meta.periodLabel || 'Current'],
          ['Track ID', trackId],
          ['Generated', generatedStr]
        ];
    const hasTrack = metaPairs.some(p => String(p[0]).toLowerCase().includes('track'));
    const fullPairs = hasTrack ? metaPairs : [...metaPairs, ['Track ID', trackId], ['Generated', generatedStr]];
    const stripText = fullPairs.map(([k, v]) => `${k}: ${v || '—'}`).join('   |   ');

    ws.mergeCells(rowIdx, 1, rowIdx, cols);
    const rMeta = ws.getRow(rowIdx);
    rMeta.height = 20;
    const cMeta = ws.getCell(rowIdx, 1);
    cMeta.value = stripText;
    cMeta.font = { name: 'Cambria', size: 9.5, bold: true, color: { argb: BRAND.argbInk } };
    cMeta.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.argbGreenTint } };
    cMeta.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cMeta.border = {
      top: { style: 'thin', color: { argb: BRAND.argbHeaderBorder } },
      bottom: { style: 'thin', color: { argb: BRAND.argbHeaderBorder } },
      left: { style: 'thin', color: { argb: BRAND.argbHeaderBorder } },
      right: { style: 'thin', color: { argb: BRAND.argbHeaderBorder } }
    };
    rowIdx++;
  } else {
    // Tier 2: Compact Muster Header (white logo on dark green bar)
    const tier2Logo = logos.musterWhite || logos.muster;
    ws.mergeCells(rowIdx, 1, rowIdx, cols);
    const r1 = ws.getRow(rowIdx);
    r1.height = 26;
    const c1 = ws.getCell(rowIdx, 1);
    c1.value = `                       ${meta.title || meta.reportType || 'Muster Export'}  —  ${inst.name}`;
    c1.font = { name: 'Cambria', size: 12, bold: true, color: { argb: BRAND.argbWhite } };
    c1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.argbGreenDark } };
    c1.alignment = { vertical: 'middle', horizontal: 'left' };
    rowIdx++;

    ws.mergeCells(rowIdx, 1, rowIdx, cols);
    const r2 = ws.getRow(rowIdx);
    r2.height = 18;
    const c2 = ws.getCell(rowIdx, 1);
    const scopeTxt = meta.scopeLabel ? `Scope: ${meta.scopeLabel}   |   ` : '';
    const periodTxt = meta.periodLabel ? `Period: ${meta.periodLabel}   |   ` : '';
    c2.value = `${scopeTxt}${periodTxt}Track ID: ${trackId}   |   Generated: ${generatedStr}   |   By: ${meta.generatedBy || 'Muster'}`;
    c2.font = { name: 'Cambria', size: 9, italic: true, color: { argb: BRAND.argbMuted } };
    c2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.argbGreenTint } };
    c2.alignment = { vertical: 'middle', horizontal: 'left' };
    rowIdx++;

    try {
      if (tier2Logo) {
        const musterImgId = wb.addImage({ buffer: tier2Logo, extension: 'png' });
        ws.addImage(musterImgId, { tl: { col: 0.1, row: 0.16 }, ext: { width: 74, height: 18 } });
      }
    } catch (_) {}
  }

  // Blank spacer row
  ws.addRow([]);
  rowIdx++;
  return rowIdx;
}

/**
 * Appends a formal signature block to an ExcelJS worksheet (used on Tier 1 reports).
 */
function applyXlsxSignatureBlock(ws, signatures, totalCols) {
  const sigs = Array.isArray(signatures) && signatures.length
    ? signatures
    : ['Class Advisor', 'Head of Department', 'Principal'];
  const cols = Math.max(3, Number(totalCols) || 6);
  ws.addRow([]);
  ws.addRow([]);
  const lineRow = ws.addRow([]);
  const lblRow = ws.addRow([]);
  lineRow.height = 18;
  lblRow.height = 18;

  const span = Math.max(1, Math.floor(cols / sigs.length));
  sigs.forEach((role, idx) => {
    const startCol = idx * span + 1;
    const endCol = idx === sigs.length - 1 ? cols : Math.min(cols, (idx + 1) * span);
    if (endCol > startCol) {
      ws.mergeCells(lineRow.number, startCol, lineRow.number, endCol);
      ws.mergeCells(lblRow.number, startCol, lblRow.number, endCol);
    }
    const cLine = ws.getCell(lineRow.number, startCol);
    cLine.value = '__________________________';
    cLine.font = { name: 'Cambria', size: 9, color: { argb: BRAND.argbMuted } };
    cLine.alignment = { horizontal: 'center', vertical: 'bottom' };

    const cLbl = ws.getCell(lblRow.number, startCol);
    cLbl.value = role;
    cLbl.font = { name: 'Cambria', size: 9.5, bold: true, color: { argb: BRAND.argbInk } };
    cLbl.alignment = { horizontal: 'center', vertical: 'top' };
  });
}

/**
 * Draws Tier 1 (TT-style Official Institutional) or Tier 2 (Compact Muster) header on current PDFKit page.
 * Returns the starting Y coordinate for body content.
 */
function drawPdfHeader(doc, meta) {
  const margin = doc.page.margins.left || 36;
  const pageW = doc.page.width - margin * 2;
  const tier = meta.headerTier || getHeaderTier(meta.reportType);
  const logos = loadLogos();
  const trackId = meta.trackId || 'TR-EXP-000000';
  const generatedStr = meta.generatedAtStr || formatIstTimestamp(meta.generatedAt);
  const inst = meta.institution || { name: 'Muster Academic Institution', subtitle: '', address: '' };
  let y = margin;

  if (tier === 1) {
    // Top brand row: single Muster horizontal lockup on LEFT + Track ID badge on RIGHT (no duplicate logo)
    const isLandscape = doc.page.width > doc.page.height;
    const musterFitW = 76;
    const musterFitH = 19;
    if (logos.muster) {
      try {
        doc.image(logos.muster, margin, y, { fit: [musterFitW, musterFitH], valign: 'center' });
      } catch (_) {}
    }
    doc.fillColor(BRAND.subtle).font('Helvetica-Bold').fontSize(7.2)
      .text(sanitizePdfText(`Track ID: ${trackId}`), margin + pageW - 150, y + 5.5, {
        width: 150,
        height: 11,
        align: 'right',
        lineBreak: false
      });
    y += musterFitH + 4;
    doc.moveTo(margin, y).lineTo(margin + pageW, y)
      .strokeColor(BRAND.greenBorder).lineWidth(0.55).stroke();
    y += 5;

    // College Header Banner image from Settings (institution.collegeHeaderLogo), fallback to text
    const hdrImg = inst.collegeHeaderImage || (inst.collegeHeaderLogo ? resolveImageAsset(inst.collegeHeaderLogo) : null);
    let bannerDrawn = false;
    if (hdrImg && hdrImg.buffer) {
      try {
        const maxBannerW = pageW;
        const maxBannerH = isLandscape ? 50 : 62;
        if (hdrImg.width > 0 && hdrImg.height > 0) {
          const sc = Math.min(maxBannerW / hdrImg.width, maxBannerH / hdrImg.height);
          const drawW = Math.round(hdrImg.width * sc);
          const drawH = Math.round(hdrImg.height * sc);
          const drawX = margin + Math.round((pageW - drawW) / 2);
          doc.image(hdrImg.buffer, drawX, y, { width: drawW, height: drawH });
          y += drawH + 6;
        } else {
          doc.image(hdrImg.buffer, margin, y, { fit: [maxBannerW, maxBannerH], align: 'center', valign: 'center' });
          y += maxBannerH + 6;
        }
        bannerDrawn = true;
      } catch (_) {
        bannerDrawn = false;
      }
    }

    if (!bannerDrawn) {
      const instName = sanitizePdfText(inst.name.toUpperCase());
      const subLine = sanitizePdfText([inst.subtitle, inst.address].filter(Boolean).join('  •  '));
      const nameSize = instName.length > 52 ? 11.5 : 13;
      doc.fillColor(BRAND.greenDark).font('Helvetica-Bold').fontSize(nameSize)
        .text(instName, margin, y, { width: pageW, align: 'center' });
      y = doc.y + 1;
      if (subLine) {
        doc.fillColor(BRAND.muted).font('Helvetica').fontSize(7.5)
          .text(subLine, margin, y, { width: pageW, align: 'center' });
        y = doc.y + 2;
      }
      y += 4;
    }

    // Report Banner
    doc.roundedRect(margin, y, pageW, 21, 3).fill(BRAND.greenDark);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(9.5)
      .text(sanitizePdfText(String(meta.title || meta.reportType || 'OFFICIAL REPORT').toUpperCase()), margin + 10, y + 6, { width: pageW - 20, align: 'center', lineBreak: false });
    y += 24;

    // Boxed Metadata Strip — split cleanly at pair boundaries (never mid-pipe, zero dangling "|")
    const pairs = Array.isArray(meta.metaPairs) && meta.metaPairs.length
      ? meta.metaPairs
      : [
          ['Scope', meta.scopeLabel || 'All'],
          ['Period', meta.periodLabel || 'Current']
        ];
    const hasTrack = pairs.some(p => String(p[0]).toLowerCase().includes('track'));
    const auditPairs = hasTrack ? [] : [['Track ID', trackId], ['Generated', generatedStr]];
    if (!hasTrack && meta.generatedBy) auditPairs.push(['Prepared By', meta.generatedBy]);

    doc.font('Helvetica').fontSize(7.2);
    const maxStripW = pageW - 18;
    const sep = '   |   ';
    const buildMetaLines = (primary, secondary) => {
      const joinFit = (tokens) => {
        const lines = [];
        let cur = '';
        tokens.forEach(tok => {
          const candidate = cur ? `${cur}${sep}${tok}` : tok;
          if (cur && doc.widthOfString(candidate) > maxStripW) {
            lines.push(cur);
            cur = tok;
          } else {
            cur = candidate;
          }
        });
        if (cur) lines.push(cur);
        return lines;
      };
      if (secondary.length && doc.widthOfString([...primary, ...secondary].join(sep)) > maxStripW) {
        return [...joinFit(primary), ...joinFit(secondary)];
      }
      return joinFit([...primary, ...secondary]);
    };

    const primaryTokens = pairs.map(([k, v]) => sanitizePdfText(`${k}: ${v || '—'}`));
    const secondaryTokens = auditPairs.map(([k, v]) => sanitizePdfText(`${k}: ${v || '—'}`));
    const metaLines = buildMetaLines(primaryTokens, secondaryTokens);
    const lineH = 11;
    const stripH = metaLines.length * lineH + 9;

    doc.roundedRect(margin, y, pageW, stripH, 3).fillAndStroke(BRAND.greenTint, BRAND.greenBorder);
    metaLines.forEach((line, idx) => {
      const ly = y + 5 + idx * lineH;
      const isAuditLine = idx === metaLines.length - 1 && metaLines.length > 1;
      doc.fillColor(isAuditLine ? BRAND.muted : BRAND.ink)
        .font(isAuditLine ? 'Helvetica' : 'Helvetica-Bold')
        .fontSize(7.2)
        .text(line, margin + 9, ly, { width: pageW - 18, align: 'center', lineBreak: false });
    });
    y += stripH + 10;
  } else {
    // Tier 2: Compact Muster Header (white logo on dark green bar)
    const tier2Logo = logos.musterWhite || logos.muster;
    doc.roundedRect(margin, y, pageW, 25, 3).fill(BRAND.greenDark);
    let titleOffset = 10;
    if (tier2Logo) {
      try {
        doc.image(tier2Logo, margin + 8, y + 5.75, { fit: [56, 13.5], valign: 'center' });
        doc.save();
        doc.moveTo(margin + 70, y + 6).lineTo(margin + 70, y + 19)
          .strokeColor('#FFFFFF').strokeOpacity(0.28).lineWidth(0.6).stroke();
        doc.restore();
        titleOffset = 78;
      } catch (_) {}
    }
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(10)
      .text(sanitizePdfText(String(meta.title || meta.reportType || 'Muster Report')), margin + titleOffset, y + 7.5, { width: pageW - titleOffset - 130, ellipsis: true, lineBreak: false });
    doc.fillColor('#D1FAE5').font('Helvetica-Bold').fontSize(7.8)
      .text(sanitizePdfText(trackId), margin + pageW - 126, y + 8.5, { width: 118, align: 'right', lineBreak: false });
    y += 27;

    const infoLine = sanitizePdfText([
      inst.name,
      meta.scopeLabel ? `Scope: ${meta.scopeLabel}` : '',
      meta.periodLabel ? `Period: ${meta.periodLabel}` : '',
      `Generated: ${generatedStr}`,
      meta.generatedBy ? `By: ${meta.generatedBy}` : ''
    ].filter(Boolean).join('   •   '));
    doc.roundedRect(margin, y, pageW, 16, 2).fillAndStroke(BRAND.greenTint, BRAND.greenBorder);
    doc.fillColor(BRAND.muted).font('Helvetica').fontSize(7.2)
      .text(infoLine, margin + 8, y + 4.5, { width: pageW - 16, ellipsis: true, lineBreak: false });
    y += 23;
  }

  return y;
}

/**
 * Draws formal signature block at bottom of PDFKit document.
 */
function drawPdfSignatureBlock(doc, signatures, y, signatureSubs) {
  const margin = doc.page.margins.left || 36;
  const pageW = doc.page.width - margin * 2;
  const sigs = Array.isArray(signatures) && signatures.length
    ? signatures
    : ['Class Advisor', 'Head of Department', 'Principal'];
  const subs = Array.isArray(signatureSubs) ? signatureSubs : [];

  let sigY = y + 28;
  const maxSigY = doc.page.height - 58;
  if (sigY > maxSigY) {
    doc.addPage({ size: 'A4', layout: doc.page.width > doc.page.height ? 'landscape' : 'portrait', margin });
    sigY = margin + 46;
  }

  const slotW = pageW / sigs.length;
  sigs.forEach((role, idx) => {
    const cx = margin + idx * slotW;
    const padX = Math.min(34, slotW * 0.14);
    doc.moveTo(cx + padX, sigY).lineTo(cx + slotW - padX, sigY)
      .strokeColor('#94A3B8').lineWidth(0.75).stroke();
    doc.fillColor(BRAND.ink).font('Helvetica-Bold').fontSize(8.2)
      .text(sanitizePdfText(role), cx + 6, sigY + 5, { width: slotW - 12, align: 'center', lineBreak: false });
    if (subs[idx]) {
      doc.fillColor(BRAND.subtle).font('Helvetica').fontSize(7.2)
        .text(sanitizePdfText(subs[idx]), cx + 6, sigY + 16, { width: slotW - 12, align: 'center', lineBreak: false });
    }
  });
}

/**
 * Stamps page-numbered Muster Verified Export footer with Track ID across all buffered PDF pages.
 * Temporarily zeros bottom margin so drawing inside the footer band never triggers PDFKit auto-pagination.
 */
function applyPdfFooters(doc, meta) {
  const margin = doc.page.margins.left || 36;
  const trackId = sanitizePdfText(meta.trackId || 'TR-EXP-000000');
  const by = sanitizePdfText(meta.generatedBy || 'Muster');
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    const prevBottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    try {
      const pageW = doc.page.width - margin * 2;
      const footY = doc.page.height - 24;
      doc.moveTo(margin, footY - 6).lineTo(margin + pageW, footY - 6)
        .strokeColor(BRAND.greenBorder).lineWidth(0.6).stroke();
      doc.fillColor(BRAND.subtle).font('Helvetica').fontSize(7.2)
        .text(`Muster Verified Export  •  Track ID: ${trackId}  •  By: ${by}`, margin, footY, {
          width: pageW * 0.72,
          height: 12,
          align: 'left',
          lineBreak: false
        });
      doc.fillColor(BRAND.greenDark).font('Helvetica-Bold').fontSize(7.2)
        .text(`Page ${i + 1} of ${range.count}`, margin + pageW * 0.72, footY, {
          width: pageW * 0.28,
          height: 12,
          align: 'right',
          lineBreak: false
        });
    } finally {
      doc.page.margins.bottom = prevBottom;
    }
  }
}

module.exports = {
  BRAND,
  TIER_1_REPORTS,
  loadLogos,
  resolveImageAsset,
  getInstitutionMeta,
  getHeaderTier,
  sanitizePdfText,
  formatIstTimestamp,
  applyXlsxHeader,
  applyXlsxSignatureBlock,
  drawPdfHeader,
  drawPdfSignatureBlock,
  applyPdfFooters
};
