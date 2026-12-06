'use strict';

/**
 * Neutralize spreadsheet formula triggers (=, +, -, @, tab, CR) and quote per RFC 4180.
 * Protects CSV exports from CSV Formula Injection when opened in Excel/LibreOffice/Sheets.
 *
 * @param {*} value
 * @returns {string}
 */
function csvCell(value) {
  let s = value instanceof Date
    ? value.toISOString()
    : String(value === null || value === undefined ? '' : value);
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  return `"${s.replace(/"/g, '""')}"`;
}

module.exports = { csvCell };
