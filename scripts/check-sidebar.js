/**
 * scripts/check-sidebar.js
 * Guards the shared Muster sidebar rollout. Run with `npm run check:sidebar`.
 *
 * Item attributes are compared with scripts/sidebar-baseline.json (the items each page had before the
 * rollout, minus the ones removed on purpose) instead of `git show HEAD~N`, so the check does not depend
 * on how the work was committed.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const BASELINE = require('./sidebar-baseline.json');

const SIDEBAR_PAGES = ['timetable', 'admin', 'control', 'settings', 'manage', 'export', 'logs', 'rooms', 'controller', 'teacher', 'student'];
const MENU_ONLY_PAGES = ['bulk', 'selector'];
// These sidebars only navigate inside their own page.
const NO_PAGE_LINKS = ['timetable', 'control', 'manage', 'logs', 'rooms', 'export'];
const ATTRS = ['id', 'data-page', 'data-view', 'data-section', 'data-feature', 'onclick', 'href'];

const failures = [];
const fail = (page, msg) => failures.push(`${page}: ${msg}`);

const read = (file) => fs.readFileSync(file, 'utf8');
const stripHtmlComments = (s) => s.replace(/<!--[\s\S]*?-->/g, '');

function sidebarItems(html) {
  const tags = stripHtmlComments(html).match(/<(?:button|a|div)\b(?:[^>"']|"[^"]*"|'[^']*')*>/g) || [];
  return tags
    .filter((tag) => /\sclass="(?:[^"]* )?sb-item(?: [^"]*)?"/.test(tag))
    .map((tag) => {
      const item = {};
      ATTRS.forEach((name) => {
        const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
        if (m) item[name] = m[1];
      });
      return item;
    });
}

const key = (item) => ATTRS.map((a) => (item[a] === undefined ? '' : item[a])).join('|');

function walk(dir, ext, out) {
  fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, ext, out);
    else if (entry.name.endsWith(ext)) out.push(full);
  });
  return out;
}

SIDEBAR_PAGES.concat(MENU_ONLY_PAGES).forEach((page) => {
  const html = stripHtmlComments(read(path.join(PUBLIC, `${page}.html`)));
  const isSidebar = SIDEBAR_PAGES.includes(page);

  if (isSidebar && !/<(?:nav|aside)\b[^>]*class="(?=[^"]*\bsb\b)(?=[^"]*\bmsb\b)[^"]*"/.test(html)) fail(page, 'no .sb.msb sidebar');
  const required = ['css/sidebar.css', 'js/shared/sidebar.shared.js'];
  if (isSidebar) required.push('js/shared/sidebar.boot.js');
  required.forEach((asset) => { if (!html.includes(asset)) fail(page, `does not load ${asset}`); });
  if (!/class="(?:[^"]* )?msb-pbtn(?: [^"]*)?"/.test(html)) fail(page, 'no account menu trigger (.msb-pbtn)');

  ['sb-back-btn', 'sb-logout-btn', 'sb-actions-row'].forEach((cls) => {
    if (new RegExp(`class="[^"]*\\b${cls}\\b`).test(html)) fail(page, `still has .${cls}`);
  });
  if (/id="sbtoggle"/.test(html)) fail(page, 'still has #sbtoggle');

  // the account menu replaced the top-right profile chips (selector.html keeps its menu there, it has no sidebar)
  if (page !== 'selector' && /class="(?:[^"]* )?(?:profile-chip|tb-profile|pf)(?: [^"]*)?"/.test(html)) fail(page, 'still has a top-right profile chip');

  if (!isSidebar) return;
  const now = sidebarItems(html);
  const have = now.map(key);
  (BASELINE[page] || []).forEach((item) => {
    const i = have.indexOf(key(item));
    if (i === -1) fail(page, `item lost or changed: ${JSON.stringify(item)}`);
    else have.splice(i, 1);
  });
  if (NO_PAGE_LINKS.includes(page)) {
    now.forEach((item) => {
      const opens = /location\.href\s*=|location\s*=/.test(item.onclick || '') || /\.html(?:$|\?|#)/.test(item.href || '');
      if (opens) fail(page, `sidebar item opens another page: ${JSON.stringify(item)}`);
    });
    if (/class="[^"]*\bsb-item\b[^"]*"[^>]*\sdata-url=/.test(html)) fail(page, 'sidebar item with data-url');
  }
});

// student.html runs with script-src-attr 'none'
const student = stripHtmlComments(read(path.join(PUBLIC, 'student.html')));
(student.match(/<[a-zA-Z](?:[^>"']|"[^"]*"|'[^']*')*>/g) || []).forEach((tag) => {
  const bare = tag.replace(/"[^"]*"|'[^']*'/g, '""');
  if (/\son[a-z]+\s*=/i.test(bare)) fail('student', `inline handler: ${tag.slice(0, 90)}`);
});

// No user-visible "EAMS" left in any page. Identifiers such as EAMS_DEVICE_KEY_DB do not match \bEAMS\b.
walk(PUBLIC, '.html', []).forEach((file) => {
  const text = stripHtmlComments(read(file))
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[\s;{}(])\/\/[^\n]*/g, '$1');
  text.split('\n').forEach((line) => {
    if (/\bEAMS\b/.test(line)) fail(path.relative(ROOT, file), `user-visible EAMS: ${line.trim().slice(0, 90)}`);
  });
});

if (failures.length) {
  console.error(`[FAIL] Sidebar check: ${failures.length} problem(s)`);
  failures.forEach((f) => console.error('  - ' + f));
  process.exit(1);
}
console.log('[PASS] Sidebar check: every sidebar page uses the shared component.');
