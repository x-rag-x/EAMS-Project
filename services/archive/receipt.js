'use strict';

/** The receipt (card A1.6): what was archived, where and when, with no student in it. */
const PDFDocument = require('pdfkit');

const when = value => (value ? new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—');

function receiptLines(archive) {
  const part = (archive.parts || [])[0] || {};
  return [
    ['Archive ID', archive.archiveId],
    ['Batch', archive.batch || '—'],
    ['Departments', (archive.deptCodes || []).join(', ') || '—'],
    ['Classes', String(archive.classesCount || 0)],
    ['Moved to the vault', `${archive.graduatesCount || 0} graduates, ${archive.records || 0} records`],
    ['Still in Muster', `${archive.arrearsKept || 0} with arrears`],
    ['File', `${part.fileName || '—'} (${part.bytes || 0} bytes)`],
    ['SHA-256', part.sha256 || '—'],
    ['Verified', when(part.verifiedAt)],
    ['Done by', archive.createdBy || '—']
  ];
}

function receiptPdf(archive) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 56 });
    const parts = [];
    doc.on('data', chunk => parts.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(parts)));
    doc.on('error', reject);
    doc.fontSize(18).text('Muster archive receipt');
    doc.moveDown();
    for (const [label, value] of receiptLines(archive)) {
      doc.fontSize(9).fillColor('#55705a').text(label);
      doc.fontSize(11).fillColor('#1a2e1a').text(String(value));
      doc.moveDown(0.5);
    }
    doc.moveDown();
    doc.fontSize(9).fillColor('#55705a').text('The archive is encrypted. It can be opened only inside Muster, by a Sudo Admin.');
    doc.end();
  });
}

module.exports = { receiptLines, receiptPdf };
