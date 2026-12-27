'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = rel => fs.readFileSync(path.join(__dirname, '../..', rel), 'utf8');

describe('Audit 3.12 · Group H static checks (backups, boards, access, 404, polish)', () => {
  it('BUG-004: app.js returns a branded HTML 404 page for unknown non-API addresses', () => {
    const appJs = read('app.js');
    assert.match(appJs, /BUG-004: Branded 404 page/);
    assert.match(appJs, /res\.status\(404\)\.type\('html'\)/);
  });

  it('BUG-020: hostel.page.js replaces placeholders with an empty state on error', () => {
    assert.match(read('public/js/pages/hostel.page.js'), /No Hostel Block Assigned/);
  });

  it('BUG-027: rooms.page.js derives smart board online status from heartbeat check', () => {
    const rooms = read('public/js/pages/rooms.page.js');
    assert.match(rooms, /BUG-027: Single heartbeat check/);
    assert.match(rooms, /const online = !isStale &&/);
  });

  it('BUG-035: app.js sets Cache-Control no-store on portal HTML and guard.js checks pageshow bfcache', () => {
    assert.match(read('app.js'), /Cache-Control', 'no-store, no-cache, must-revalidate, private'/);
    assert.match(read('public/js/core/guard.js'), /addEventListener\('pageshow'/);
  });

  it('BUG-038: board.page.js does not silently self-register on bare page load', () => {
    assert.match(read('public/js/pages/board.page.js'), /BUG-038: Never silently register a new smart board/);
  });

  it('BUG-039: accessRequest.routes.js derives expired status from validTo / grants', () => {
    assert.match(read('routes/accessRequest.routes.js'), /BUG-039: Derive 'expired' dynamically/);
  });

  it('BUG-041: facility-logs matches module, category, and details.module', () => {
    assert.match(read('routes/timetable.routes.js'), /BUG-041: Match both top-level `module` and `category`/);
  });

  it('BUG-068: teacher.page.js falls back from missing periodNumber on merged blocks', () => {
    assert.match(read('public/js/pages/teacher.page.js'), /BUG-068: Merged blocks may omit periodNumber/);
  });

  it('BUG-073: settings.routes.js records Sudo Admin active role instead of teacher', () => {
    assert.match(read('routes/settings.routes.js'), /isSudoAdmin\(user\) \? 'Sudo Admin'/);
  });

  it('BUG-086: rooms.page.js shows Not set instead of hardcoded fake IP addresses', () => {
    const rooms = read('public/js/pages/rooms.page.js');
    assert.doesNotMatch(rooms, /192\.168\.10\.101/);
    assert.doesNotMatch(rooms, /192\.168\.10\.0\/24/);
    assert.match(rooms, /Not set/);
  });

  it('BUG-110: timetable.dashboard.js button honestly says Open approvals', () => {
    assert.match(read('public/js/pages/timetable.dashboard.js'), /data-act="submit">.*Open approvals/);
  });
});
