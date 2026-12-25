'use strict';

// Addresses of the teacher portal: Class Materials became part of My Schedule, and its old address still works.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const R = require('../../public/js/shared/route.shared');

const land = (path) => { const r = R.parse(path); return [r.portal, r.tab, r.sub].filter(Boolean).join('/'); };

describe('Teacher portal addresses', () => {
  it('the old Class Materials address leads to Schedule', () => {
    assert.match(land('/teacher/materials'), /^teacher\/schedule/);
  });
  it('the four schedule views have an address', () => {
    for (const v of ['timetable', 'week', 'day', 'library']) assert.equal(land(`/teacher/schedule/${v}`), `teacher/schedule/${v}`);
  });
  it('an old ?tab=materials link leads to Schedule', () => {
    assert.match(R.fromLegacy('/teacher.html', '?tab=materials', '') || '', /\/teacher\/schedule/);
  });
});
