'use strict';

// Tags closed in order on every page, and no inline handlers on pages with the strict security rule.
// Audit 2026-12-23: H1, H2, H3 and S13.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { checkMarkup, checkHandlers, run, STRICT_PAGES } = require('../../scripts/check-html');

const page = (body) => `<!DOCTYPE html><html><body>${body}</body></html>`;

describe('HTML pages', () => {
  it('all pass the check', () => {
    assert.deepEqual(run().found.map(p => `${p.file}:${p.line} ${p.message}`), []);
  });

  it('the strict pages are the ones the server sends the strict rule for', () => {
    const { isStrictCspPath } = require('../../utils/pageRoutes');
    for (const p of ['/student', '/student/requests/od', '/attendance', '/home', ...STRICT_PAGES.map(f => `/${f}`)]) assert.equal(isStrictCspPath(p), true, p);
    for (const p of ['/students', '/admin/student', '/teacher', '/homework']) assert.equal(isStrictCspPath(p), false, p);
  });

  it('the check finds an unclosed, a stray and a wrongly nested tag', () => {
    assert.equal(checkMarkup(page('<div><p>One<p>Two</div><ul><li>a<li>b</ul><br><svg><path d="M0"/></svg>')).length, 0);
    assert.match(checkMarkup(page('<div><div></div>'))[0].message, /still open/);
    assert.match(checkMarkup(page('<div></div></div>'))[0].message, /closes nothing/);
    assert.match(checkMarkup(page('<button><div></div></button>'))[0].message, /inside a <button>/);
    assert.match(checkMarkup('<!DOCTYPE html><html><body><p>x')[0].message, /never closed/);
  });

  it('the check finds inline handlers in HTML and in scripts that build it', () => {
    assert.equal(checkHandlers('<button data-action="x">').length, 0);
    assert.equal(checkHandlers('el.onclick = go;').length, 0);
    assert.equal(checkHandlers('<button onclick="go()">').length, 1);
    assert.equal(checkHandlers("var h = '<button onclick=\"go()\">';").length, 1);
  });
});
