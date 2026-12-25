'use strict';

// Addresses of the Controller page (/controller): the current ones, and where each old one (/hod, /live/now, ...) now leads.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const R = require('../../public/js/shared/route.shared');

const land = (path) => { const r = R.parse(path); return [r.portal, r.tab, r.sub].filter(Boolean).join('/'); };

describe('Controller page addresses', () => {
  const OLD = {
    '/hod': 'controller/overview',
    '/hod/dashboard': 'controller/overview',
    '/hod/dashboard/overview': 'controller/overview',
    '/hod/dashboard/board': 'controller/live',
    '/hod/dashboard/alerts': 'controller/live',
    '/hod/live/now': 'controller/live',
    '/hod/live/grid': 'controller/live',
    '/hod/live/alerts': 'controller/live',
    '/controller/live/now': 'controller/live',
    '/hod/timetable/verify': 'controller/inbox',
    '/hod/timetable/calendar': 'controller/inbox',
    '/hod/attendance/daily': 'controller/attendance/summary',
    '/hod/attendance/defaulters': 'controller/attendance/shortage',
    '/hod/attendance/records': 'controller/attendance/log',
    '/hod/students/participation': 'controller/students/activities',
    '/hod/staff/compliance': 'controller/staff/directory',
    '/hod/staff/management': 'controller/staff/directory',
    '/hod/broadcast/compose': 'controller/notices/write',
    '/hod/broadcast/history': 'controller/notices/sent',
    '/hod/policy-audit/policy': 'controller/department/policy',
    '/hod/policy-audit/audit': 'controller/department/activity',
  };
  for (const [from, to] of Object.entries(OLD)) {
    it(`${from} leads to /${to}`, () => assert.equal(land(from), to));
  }

  it('current addresses stay as they are', () => {
    for (const p of ['/controller/overview', '/controller/inbox', '/controller/live', '/controller/attendance/reports', '/controller/staff/workload', '/controller/department/hods']) {
      assert.equal('/' + land(p), p);
    }
  });

  it('every old name points at a page and tab that exist', () => {
    const P = R.PORTALS.controller;
    for (const [from, to] of Object.entries(P.moved)) {
      const [tab, sub] = to.split('/');
      assert.ok(P.tabs.some(t => t.seg === tab), `${from} -> ${to}: no page ${tab}`);
      if (sub) assert.ok((P.subs[tab] || []).some(s => s.seg === sub), `${from} -> ${to}: no tab ${sub}`);
    }
  });

  it('other portals keep their own dashboard address', () => {
    assert.equal(land('/teacher/dashboard'), 'teacher/dashboard');
  });
});
