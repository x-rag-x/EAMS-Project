'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = rel => fs.readFileSync(path.join(__dirname, '../..', rel), 'utf8');

describe('Audit 3.12 · Group D static checks (drafts & stale lists)', () => {
  const modalJs = read('public/js/core/modal.js');
  const timetableJs = read('public/js/pages/timetable.page.js');
  const adminJs = read('public/js/pages/admin.page.js');
  const controllerJs = read('public/js/pages/controller.page.js');
  const studentHtml = read('public/student.html');
  const teacherJs = read('public/js/pages/teacher.page.js');
  const teacherHtml = read('public/teacher.html');
  const adminHtml = read('public/admin.html');
  const netStoreJs = read('public/js/core/netStore.js');

  it('BUG-076: modal.js skips slot-modal draft restore, exposes clearModalDraft, and dispatches input/change on restore', () => {
    assert.match(modalJs, /window\.clearModalDraft = clearModalDraft/);
    assert.match(modalJs, /modalEl\.id === 'slot-modal'/);
    assert.match(modalJs, /dispatchEvent\(new Event\('input'/);
    assert.match(timetableJs, /clearModalDraft\('slot-modal'\)/);
    assert.match(adminJs, /clearModalDraft\(stuModal\)/);
  });

  it('BUG-060: approveOD removes item immediately and handles already approved message', () => {
    assert.match(controllerJs, /This OD request is already approved\./);
    assert.match(controllerJs, /BUG-060: Remove approved OD immediately/);
  });

  it('BUG-077: saveTchEdit clears modal draft for m-tch-detail after save', () => {
    assert.match(adminJs, /clearModalDraft\('m-tch-detail'\)/);
  });

  it('BUG-100: rep headcount input opts out of draft restoration', () => {
    assert.match(studentHtml, /id="input-rep-headcount"[^>]*data-no-draft="true"/);
  });

  it('BUG-109: teacher OD Approvals loads waiting group OD teams and counts them', () => {
    assert.match(teacherJs, /_teacherODData\.groupDrafts =/);
    assert.match(teacherJs, /const pendingCount = _teacherODData\.pending\.length \+ groupCount/);
    assert.match(teacherJs, /Group OD waiting to finish/);
  });

  it('BUG-016: addCls redraws department cards after saving a class', () => {
    assert.match(adminJs, /if \(structureContext\.deptId === deptId\) renderClassSubjectView\(deptId\);\s*\r?\n\s*if \(typeof renderDepartments === 'function'\) renderDepartments\(\);/);
  });

  it('BUG-091: initial KPI stat cards show dash placeholder instead of false 0', () => {
    assert.match(teacherHtml, /id="tl-stat-total">—</);
    assert.match(teacherHtml, /id="tl-stat-remaining">—</);
    assert.match(adminHtml, /id="trust-stat-total">—</);
    assert.match(adminHtml, /id="trust-stat-locked">—</);
  });

  it('BUG-064: netStore only shows Back online banner after a real offline transition', () => {
    assert.match(netStoreJs, /if \(changedReady && state\.wasOffline\)/);
  });
});
