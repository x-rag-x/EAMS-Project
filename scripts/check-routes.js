/**
 * scripts/check-routes.js
 * URL plan check (dev/plan/ongoing/url-routing/PLAN.md, Tasks 4 and 7). Run with `npm run check:routes`.
 *
 * 1. No page navigates to an old file address (admin.html, teacher.html?tab=...). Navigation uses the new
 *    addresses (/admin/department, /teacher) or MusterRoute.toAddress() for values that come from the server.
 *    Sign-in (index.html), QR attendance (attendance.html), the smart board (board.html) and the maintenance
 *    notice keep their addresses and are not checked.
 * 2. Every popup element named in public/js/shared/route.shared.js exists in its page or its scripts.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const MusterRoute = require('../public/js/shared/route.shared');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const SKIP = new Set([
  path.join(PUBLIC, 'js', 'shared', 'route.shared.js'), // the legacy map itself
  path.join(PUBLIC, 'js', 'tt-sw.js') // service worker cache keys, not navigation
]);

const ROUTED = Object.values(MusterRoute.PORTALS).map(p => p.file.replace(/\.html$/, '')).concat(['hod']);
const FILE = `(?:${ROUTED.join('|')})\\.html`;
// A navigation context followed by an old routed file address.
const NAV = new RegExp(
  '(?:\\bhref\\s*=\\s*\\\\?["\'`]|\\blocation(?:\\.href)?\\s*=\\s*["\'`]|\\blocation\\.(?:replace|assign)\\(\\s*["\'`]|' +
  '\\blink\\s*:\\s*["\'`]|\\bdoRedirect\\(\\s*["\'`]|\\breturn\\s+["\'`]|\\|\\|\\s*["\'`]|\\borigin\\}?|' +
  '\\bvar\\s+url\\s*=\\s*["\'`]|encodeURIComponent\\(\\s*["\'`])\\/?' + FILE, 'g');

function walk(dir, out) {
  fs.readdirSync(dir, { withFileTypes: true }).forEach(e => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (/\.(js|html)$/.test(e.name)) out.push(full);
  });
  return out;
}

const failures = [];
const files = walk(PUBLIC, []).filter(f => !SKIP.has(f));
const allText = {};
files.forEach(f => {
  const src = fs.readFileSync(f, 'utf8');
  allText[f] = src;
  const lines = src.split(/\r?\n/);
  lines.forEach((line, i) => {
    if (/^\s*(\/\/|\*|<!--)/.test(line)) return;
    NAV.lastIndex = 0;
    let m;
    while ((m = NAV.exec(line))) {
      failures.push(`${path.relative(ROOT, f)}:${i + 1}: old address in navigation: ${m[0]}`);
    }
  });
});

// Popup registry: each registered element id exists somewhere in its page or the page scripts.
const joined = Object.values(allText).join('\n');
Object.values(MusterRoute.PORTALS).forEach(P => {
  Object.values(P.pops).forEach(pop => {
    if (joined.indexOf(pop.id) === -1) failures.push(`registry: ${P.name} popup ${pop.id} (${pop.code}) not found in public/`);
  });
});

if (failures.length) {
  console.error(`check:routes FAILED (${failures.length})`);
  failures.forEach(f => console.error('  ' + f));
  process.exit(1);
}
console.log(`check:routes OK (${files.length} files, ${Object.values(MusterRoute.PORTALS).reduce((n, P) => n + Object.keys(P.pops).length, 0)} popups)`);
