'use strict';

/** A watermarked copy of one archived record, made in memory (A-S5). */
const PDFDocument = require('pdfkit');

const text = v => (v === undefined || v === null || v === '' ? '—' : String(v));
const day = v => (v ? new Date(v).toISOString().slice(0, 10) : '—');

function recordPdf({ person, records, viewer, at = new Date() }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 56, bufferPages: true });
    const parts = [];
    doc.on('data', c => parts.push(c));
    doc.on('end', () => resolve(Buffer.concat(parts)));
    doc.on('error', reject);

    doc.fontSize(16).text(person.name);
    doc.fontSize(10).fillColor('#55705a').text(`${person.regNo} · ${person.className} · batch ${person.batch}`);
    doc.moveDown().fillColor('#1a2e1a');

    const section = (title, lines) => {
      doc.fontSize(12).text(title);
      doc.fontSize(10);
      (lines.length ? lines : ['None']).forEach(line => doc.text(line));
      doc.moveDown(0.6);
    };
    const totals = (records.StudentAttendance || [])[0];
    section('Attendance', totals ? [`Overall ${text(totals.overallPercentage)}%`, ...(totals.records || []).map(r => `${r.subjectTrackId}: ${r.classesAttended} of ${r.classesHeld}`)] : []);
    const terms = (records.TermResult || []).slice().sort((a, b) => a.semester - b.semester);
    if (terms.length) section('Attendance by semester', terms.map(t => `Semester ${t.semester}: ${t.pct === null ? 'no classes' : `${text(t.pct)}%`}, ${t.present} of ${t.held} periods`));
    section('Leave', (records.LeaveRequest || []).map(l => `${text(l.leaveType || 'Leave')} ${text(l.fromDate)} to ${text(l.toDate)} · ${text(l.status)}`));
    section('On duty', (records.ODRequest || []).map(o => `${text(o.eventDetails && o.eventDetails.name)} · ${text((o.dates || []).join(', '))} · ${text(o.status)}`));
    section('Trust ledger', (records.TrustEvent || []).map(e => `${day(e.at)} · ${text(e.type)} · ${e.delta > 0 ? '+' : ''}${e.delta}`));

    const mark = `Archived copy · ${viewer} · ${at.toISOString().slice(0, 16).replace('T', ' ')}`;
    const pages = doc.bufferedPageRange();
    for (let i = pages.start; i < pages.start + pages.count; i++) {
      doc.switchToPage(i);
      doc.save().rotate(-35, { origin: [300, 420] }).fontSize(22).fillColor('#999999').opacity(0.25).text(mark, 40, 400, { width: 520, align: 'center' }).restore();
    }
    doc.end();
  });
}

module.exports = { recordPdf };
