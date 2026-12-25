'use strict';

/** "Open" goes to a real page of the reader's own portal, and is offered only when there is one. */
require('../../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const MusterRoute = require('../../../public/js/shared/route.shared.js');
const { TYPES, REASONS } = require('../../../services/notify/types');
const { pathFor, PATHS, BY_KIND, TARGETS } = require('../../../services/notify/actions');

const EVERYTHING = { pages: { admin: {}, controller: {}, timetable: {}, control: {}, bulk: {} } };
const valid = path => { const at = MusterRoute.parse(path, ''); return Boolean(at && !at.unknown); };

describe('Ring 5 · Notifications · Open links', () => {
  it('every link name used by a type has a target', () => {
    const missing = Object.entries(TYPES).filter(([, def]) => def.link && !PATHS[def.link]).map(([name]) => name);
    assert.deepEqual(missing, []);
  });

  it('every target is a page that exists, for each reader and reason', () => {
    const bad = new Set();
    for (const type of Object.keys(TYPES)) {
      for (const kind of ['', ...Object.keys(TARGETS), ...Object.keys(BY_KIND)]) {
        for (const model of ['Teacher', 'Student']) {
          for (const reason of REASONS) {
            for (const access of [EVERYTHING, { pages: {} }, undefined]) {
              const path = pathFor({ type, kind, model, reason, access });
              if (path && !valid(path)) bad.add(`${type} ${kind} ${model} -> ${path}`);
              if (path && model === 'Student' && !path.startsWith('/student/')) bad.add(`${type} sends a student to ${path}`);
            }
          }
        }
      }
    }
    assert.deepEqual([...bad], []);
  });

  it('chooses the page by reader', () => {
    const to = (type, kind, reason, pages, model = 'Teacher') => pathFor({ type, kind, model, reason, access: { pages } });
    assert.equal(to('leave.requested', 'facultyLeaveHod', 'hod_of', { controller: {} }), '/hod/inbox');
    assert.equal(to('leave.requested', 'studentLeave', 'approver', {}), '/teacher/approvals/leaves');
    assert.equal(to('leave.decided', '', 'own_request', {}), '/teacher/leaves/applications');
    assert.equal(to('leave.decided', 'studentLeave', 'own_request', {}, 'Student'), '/student/requests/leave');
    assert.equal(to('sub.requested', 'substitution', 'chosen', {}), '/teacher/leaves/substitutes');
    assert.equal(to('tt.shared', '', 'chosen', { timetable: {} }), '/timetable/workspaces');
    assert.equal(to('tt.shared', '', 'chosen', {}), '/teacher/schedule');
    assert.equal(to('acc.request', 'accessRequestHod', 'hod_of', {}), null);
    assert.equal(to('ann.circular', '', 'broadcast', {}), null);
  });
});
