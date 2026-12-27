'use strict';

require('../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const M = require('../../models');
const deptSchema = require('../../validation/departments.schema');
const classSchema = require('../../validation/classes.schema');
const subjectSchema = require('../../validation/subjects.schema');
const ttSchema = require('../../validation/timetable.schema');

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Audit 3.12 · Group B Regression Checks', () => {
  it('BUG-080: Student.registerNo has unique partial index and PUT checks duplicates', () => {
    const idx = M.Student.schema.indexes().find(([spec]) => spec.registerNo === 1);
    assert.ok(idx, 'Missing registerNo index');
    assert.equal(idx[1].unique, true);
    assert.ok(idx[1].partialFilterExpression, 'Expected partialFilterExpression for empty registerNo');
    const route = read('routes/students.routes.js');
    assert.match(route, /_id:\s*\{\s*\$ne:\s*stu\._id\s*\},\s*registerNo:\s*cleanRegNo/);
    assert.ok(fs.existsSync(path.join(ROOT, 'scripts/migrations/audit-unique-constraints-dryrun.js')));
  });

  it('BUG-084: bulk subject scan and commit reject unknown dept and duplicate code', () => {
    const scan = read('services/bulk/scan.js');
    assert.match(scan, /if \(!dept && dn\)\s*\{\s*\r?\n\s*rowIssues\.push\(`Department "\$\{dn\}" not found`\);/);
    assert.match(scan, /seenSubjectCourseCodes/);
    const commit = read('services/bulk/commit.js');
    assert.match(commit, /if \(!deptRef\)\s*\{\s*\r?\n\s*throw new Error\(`Department/);
    assert.match(commit, /if \(dupSubj\)\s*\{\s*\r?\n\s*throw new Error\(`Subject code/);
  });

  it('BUG-030: admin.page.js escapes all d.name option renders and schemas reject < and >', () => {
    const admin = read('public/js/pages/admin.page.js');
    assert.doesNotMatch(admin, /<option[^>]*>'\s*\+\s*d\.name\s*\+\s*'<\/option>/);
    assert.equal(deptSchema['POST /'].body.safeParse({ name: 'Dept <i>Test</i>', code: 'CSE' }).success, false);
    assert.equal(classSchema['POST /'].body.safeParse({ name: '25-29 <b>A</b>' }).success, false);
    assert.equal(subjectSchema['POST /'].body.safeParse({ name: 'Math <script>' }).success, false);
  });

  it('BUG-085: room routes enforce global hallNo uniqueness', () => {
    const route = read('routes/timetable.routes.js');
    assert.match(route, /Hall number "\$\{cleanHall\}" already exists/);
  });

  it('BUG-015: class routes validate batch, year, and semester consistency', () => {
    const route = read('routes/classes.routes.js');
    assert.match(route, /async function checkBatchYearSemester\(batch, year, sem\)/);
  });

  it('BUG-025 & BUG-024: building/room schemas validate IPv4/CIDR and return plain messages', () => {
    const badIp = ttSchema['POST /buildings'].body.safeParse({ name: 'QA Block', code: 'QAB', floors: 2, ip: '999.999.1.1' });
    assert.equal(badIp.success, false);
    assert.match(badIp.error.issues[0].message, /Enter a valid IP address/);

    const okIp = ttSchema['POST /buildings'].body.safeParse({ name: 'QA Block', code: 'QAB', floors: 2, ip: '192.168.10.1' });
    assert.equal(okIp.success, true);

    const okCidr = ttSchema['POST /buildings'].body.safeParse({ name: 'QA Block', code: 'QAB', floors: 2, ip: '10.0.0.0/24' });
    assert.equal(okCidr.success, true);

    const badGeo = ttSchema['POST /buildings'].body.safeParse({ name: 'QA Block', code: 'QAB', floors: -1, latitude: 999 });
    assert.equal(badGeo.success, false);
    const msgs = badGeo.error.issues.map(i => i.message).join(' | ');
    assert.match(msgs, /Floors must be 1 or more/);
    assert.match(msgs, /Latitude must be between -90 and 90/);
  });

  it('BUG-013: dept form maxlengths, labels, edit 2-letter field, and schema lengths match', () => {
    const html = read('public/admin.html');
    assert.match(html, /id="dept-2code"[^>]*maxlength="2"/);
    assert.match(html, /id="dept-code"[^>]*maxlength="3"/);
    assert.match(html, /id="ed-2code"[^>]*maxlength="2"/);
    assert.match(html, /for="dept-number"[^>]*>Department number/);
    assert.match(html, /for="ed-num"[^>]*>Department number/);

    assert.equal(deptSchema['POST /'].body.safeParse({ name: 'QA Dept', twoLetterCode: 'qbab', code: 'CSE' }).success, false);
    assert.equal(deptSchema['POST /'].body.safeParse({ name: 'QA Dept', twoLetterCode: 'qa', code: 'QBDCSE' }).success, false);
    assert.equal(deptSchema['POST /'].body.safeParse({ name: 'QA Dept', twoLetterCode: 'qa', code: 'QAD' }).success, true);
  });

  it('BUG-014: subject footer never claims Ready to add while duplicate-disabled', () => {
    const admin = read('public/js/pages/admin.page.js');
    assert.match(admin, /var isDupDisabled = Boolean\(addBtn && addBtn\.getAttribute\('data-dup-disabled'\)\);/);
    assert.match(admin, /leadEl\.textContent = 'Duplicate subject code';/);
  });

  it('BUG-079: addStu names missing department number from register number', () => {
    const admin = read('public/js/pages/admin.page.js');
    assert.match(admin, /No department has the number ' \+ _dc/);
  });

  it('BUG-070: settings.page.js formats server fields[] errors instead of discarding them', () => {
    const s = read('public/js/pages/settings.page.js');
    assert.match(s, /function _formatSettingsError\(res, cardKey\)/);
  });

  it('BUG-058: popup.js keeps required prompt open on empty submit and controller passes required', () => {
    const popup = read('public/js/core/popup.js');
    assert.match(popup, /_activePopup\.required/);
    assert.match(popup, /eams-popup-prompt-err/);
    const ctrl = read('public/js/pages/controller.page.js');
    assert.match(ctrl, /Reject Leave', \{ required: true/);
    assert.match(ctrl, /Reject OD', \{ required: true/);
  });
});
