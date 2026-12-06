/**
 * tests/students/st0-xss.test.js
 * Students hotfix, card ST0.1 (stored XSS in the admin student table).
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { suite } = require('../helpers/harness');

const ROOT = path.join(__dirname, '..', '..');
const t = suite('Students hotfix: XSS (ST0.1)');
const EVIL = '<img src=x onerror=alert(1)>';

const screen = () => require('../../public/js/pages/admin.students.js');
const evil = { _id: 'a1', name: EVIL, regNo: EVIL, rollNo: EVIL, email: EVIL, batch: EVIL, deptName: EVIL, className: EVIL, status: 'active', attendancePercentage: null };

t.test('ST0.1 a student named like markup renders as text, in rows, cards and the profile', () => {
  const S = screen();
  const overview = {
    profile: { name: EVIL, regNo: EVIL, className: EVIL, deptCode: EVIL, batch: EVIL, email: EVIL, username: EVIL, advisorName: EVIL, hostelName: EVIL, status: 'active' },
    attendance: { percentage: null, held: 0, present: 0, absent: 0, bySubject: [{ name: EVIL, code: EVIL, held: 1, present: 1, percentage: 100 }], byMonth: [] },
    activities: [{ name: EVIL, organizer: EVIL, status: EVIL }],
    leaves: [{ type: EVIL, reason: EVIL, status: EVIL }],
    trust: { score: 90, history: [{ type: EVIL, delta: 1, after: 90 }], devices: [{ name: EVIL, status: EVIL }] }
  };
  const parts = [S.rowHtml(evil, {}), S.cardHtml(evil, {})]
    .concat(['overview', 'attendance', 'academic', 'leaves', 'trust', 'actions'].map(tab => S.drawerHtml(overview, tab, {})));
  for (const html of parts) {
    assert.ok(!html.includes('<img'), 'raw markup reached innerHTML: ' + html.slice(Math.max(0, html.indexOf('<img') - 80), html.indexOf('<img') + 40));
  }
  assert.ok(parts[0].includes('&lt;img'));
});

t.test('ST0.1 a lateral-entry student still renders, and no attendance shows as a dash', () => {
  const html = screen().rowHtml({ _id: 'a2', name: 'Abi', admissionType: 'Lateral Entry', residency: 'hostel', gender: 'Female', attendancePercentage: null }, {});
  assert.ok(html.includes('Lateral'), 'badge missing');
  assert.ok(html.includes('Hosteller'));
  assert.ok(html.includes('—') && !html.includes('100%'));
});

t.test('ST0.1 the XSS checker flags the old table-cell pattern', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xss-'));
  const file = path.join(dir, 'old.js');
  fs.writeFileSync(file, "var h = '<td class=\"b\">' + (student.name || '-') + '</td>';\n");
  const res = spawnSync(process.execPath, [path.join(ROOT, 'scripts/check-xss-patterns.js'), file], { encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.strictEqual(res.status, 1, res.stdout);
});

t.run();
