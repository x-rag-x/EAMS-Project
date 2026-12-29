'use strict';

// Semester change, phase 0, bug 7: saving an academic year cleared the regulation of every batch, because the form
// had no place for it. Phase 3 gave the form a field and took away Auto-fill, which moved every batch one semester.
// The browser test semester-dates.spec.js saves the real form; this one keeps the old controls from coming back.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const read = file => fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8');
const pages = [read('manage.html'), read('js/pages/manage.page.js'), read('js/pages/manage.years.js')].join('\n');

describe('The academic year form', () => {
  it('has a regulation for each batch, and sends it', () => {
    const years = read('js/pages/manage.years.js');
    assert.match(years, /<select class="yr-input batch-regulation">/);
    assert.match(years, /regulation: row\.querySelector\('\.batch-regulation'\)\.value/);
  });

  it('has no control that moves a batch to another semester', () => {
    for (const gone of ['autoFillFromCurrentYear', 'advanceBatchModalSem', 'setYearAsCurrent', 'saveBatch', 'batch-modal-bg', 'ym-current-toggle', 'yr-input batch-sem']) {
      assert.equal(pages.includes(gone), false, gone);
    }
    assert.doesNotMatch(read('js/pages/manage.years.js'), /currentSem\s*:/, 'the page sends no semester');
  });

  it('the class form of Admin only shows the year and semester', () => {
    const admin = read('admin.html');
    for (const id of ['nc-yr', 'nc-sem', 'ec-yr', 'ec-sem']) assert.match(admin, new RegExp(`<input type="text"[^>]*id="${id}" readonly`), id);
  });
});
