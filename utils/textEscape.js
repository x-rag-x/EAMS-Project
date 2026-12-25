'use strict';

/** Text made safe to place inside HTML. */
const escapeHtml = str => String(str || '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

/** One quoted CSV field. A leading = + - @ is neutralised so a spreadsheet never runs it (CWE-1236). */
function escapeCsv(val) {
  if (val === null || val === undefined) return '""';
  const str = String(val).replace(/"/g, '""');
  return /^[=+\-@\t\r]/.test(str) ? `"'${str}"` : `"${str}"`;
}

module.exports = { escapeHtml, escapeCsv };
