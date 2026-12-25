'use strict';

/**
 * utils/pageRoutes.js
 * Which addresses serve which page (URL plan Task 2, dev/plan/ongoing/url-routing/PLAN.md).
 *
 * Every routed portal page is served for its own name and anything under it (/admin, /admin/department/q7m4x2k).
 * The portal list comes from public/js/shared/route.shared.js, the same registry the pages use.
 *
 * Not handled here:
 *  - old file addresses (/admin.html): the stamped-HTML middleware in app.js serves those as before;
 *  - /timetable: its own mount in app.js already serves the page to browser navigations and forwards the
 *    rest to the API router;
 *  - sign-in (/index.html), QR attendance (/attendance) and the smart board (/board.html): unchanged.
 */

const fs = require('fs');
const path = require('path');
const MusterRoute = require('../public/js/shared/route.shared');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const ASSET_DIRS = ['css', 'js', 'img', 'assets', 'vendor'];
const SKIP_PORTALS = new Set(['timetable']);
const PAGE_FILES = new Set(fs.readdirSync(PUBLIC_DIR).filter(n => n.endsWith('.html')));

function clean(p) {
  return String(p || '').toLowerCase();
}

/**
 * The page file to serve for a browser address, or null.
 * @param {string} reqPath  req.path
 * @returns {string|null}   e.g. 'admin.html'
 */
function pageFor(reqPath) {
  const p = clean(reqPath);
  // A dot anywhere in the last segment means a file, which must never be answered with a page.
  const last = p.split('/').filter(Boolean).pop() || '';
  if (last.indexOf('.') !== -1 && p !== '/hod.html') return null;
  const portal = MusterRoute.portalOf(p);
  if (!portal || SKIP_PORTALS.has(portal)) return null;
  return MusterRoute.PORTALS[portal].file;
}

/** True for every address that gets the strict policy (no inline script attributes). */
function isStrictCspPath(reqPath) {
  const p = clean(reqPath).replace(/\/+$/, '');
  return p === '/student' || p.startsWith('/student/') || p === '/student.html' ||
    p === '/attendance' || p === '/attendance.html' || p === '/home' || p.startsWith('/home/') || p === '/selector.html';
}

/**
 * A file asked for relative to a portal address (/admin/department/js/core/api.js, /teacher/schedule/teacher.html)
 * resolves to the wrong place. Returns the real address to redirect to, or null.
 */
function assetRedirect(reqPath) {
  const raw = String(reqPath || '');
  if (/%2f|%5c|\\|\.\./i.test(raw)) return null;
  const segs = raw.split('/').filter(Boolean);
  if (segs.length < 2) return null;
  const portal = MusterRoute.portalOf(raw);
  if (!portal) return null;
  for (let i = 1; i < segs.length; i++) {
    if (ASSET_DIRS.indexOf(segs[i]) !== -1 && i < segs.length - 1) return '/' + segs.slice(i).join('/');
  }
  const last = segs[segs.length - 1];
  if (PAGE_FILES.has(last)) return '/' + last;
  return null;
}

module.exports = { pageFor, isStrictCspPath, assetRedirect, PUBLIC_DIR };
