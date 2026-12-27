/**
 * public/js/pages/admin.routes.js
 * Admin page addresses (URL plan Task 7a, dev/plan/ongoing/url-routing/PLAN.md).
 * Loaded after admin.page.js, admin.roles.js and admin.trust.js.
 *
 *   /admin/department                         Departments tab
 *   /admin/class/<dept code>                  Classes & Subjects for one department (e.g. /admin/class/cse)
 *   /admin/access/wardens                     Roles & Access, Wardens sub-tab
 *   /admin/student/<code>?pop=student-detail&pt=trust a student's detail popup on its Trust tab
 *
 * Two directions:
 *  - page -> router: the page's own openers are wrapped so a record popup reports its record (the router
 *    makes a code for it). Popups without a record are reported by openModal_/closeModalBg in admin.page.js.
 *  - router -> page: `popups` below opens a popup for a typed or shared address. Each opener checks the
 *    record is among the ones this person can load; otherwise the router says "not available".
 */
(function () {
  'use strict';

  var Router = window.MusterRouter;
  if (!Router || !window.MusterRoute) return;

  var codeCache = {};

  function makeCode(kind, ref) {
    var key = kind + ':' + ref;
    if (codeCache[key]) return Promise.resolve(codeCache[key]);
    return window.apiCall('POST', '/links', { kind: kind, ref: String(ref) }).then(function (res) {
      var code = res && res.data && res.data.code;
      if (code) codeCache[key] = code;
      return code;
    });
  }

  function resolveCode(code) {
    return window.apiCall('GET', '/links/' + encodeURIComponent(code)).then(function (res) { return res && res.data; });
  }

  function notice(msg) {
    if (typeof window.dbToast === 'function') window.dbToast(msg, 'warn');
  }

  // ── page -> router ────────────────────────────────────────────────────────────────────────────────────
  function wrapOpen(fnName, popupId, refOf) {
    var orig = window[fnName];
    if (typeof orig !== 'function' || orig._musterRouted) return;
    var wrapped = function () {
      var out = orig.apply(this, arguments);
      var ref = refOf ? refOf(arguments) : arguments[0];
      if (ref !== undefined && ref !== null && ref !== '') Router.popupOpened(popupId, String(ref));
      return out;
    };
    wrapped._musterRouted = true;
    window[fnName] = wrapped;
  }

  function wrapClose(fnName, popupId) {
    var orig = window[fnName];
    if (typeof orig !== 'function' || orig._musterRouted) return;
    var wrapped = function () {
      var out = orig.apply(this, arguments);
      Router.popupClosed(popupId);
      return out;
    };
    wrapped._musterRouted = true;
    window[fnName] = wrapped;
  }

  function wrapAfter(fnName, after) {
    var orig = window[fnName];
    if (typeof orig !== 'function' || orig._musterRouted) return;
    var wrapped = function () {
      var out = orig.apply(this, arguments);
      try { after.apply(this, arguments); } catch (e) { /* address only */ }
      return out;
    };
    wrapped._musterRouted = true;
    window[fnName] = wrapped;
  }

  wrapOpen('openDeptModal', 'm-edit-dept');
  wrapOpen('openClassModal', 'm-cls-detail');
  wrapOpen('openSubjectModal', 'm-subj-unified');
  wrapOpen('openStuDetail', 'm-stu-detail');
  wrapOpen('openStuEdit', 'm-stu-edit');
  wrapOpen('openTeacherModal', 'm-tch-detail');
  wrapOpen('openNotifyModal', 'm-notify');
  wrapOpen('openRepresentativeModal', 'm-assign-representatives');
  wrapOpen('openClassAssignModal', 'm-asgn-subj');
  wrapOpen('openAdvisorModal', 'm-assign-advisor', function () { return window.currentClassId; });
  wrapOpen('oaat', 'm-add-asgn-t', function () { return window.currentTeacherId; });
  // admin.roles.js
  wrapOpen('openManagePrivilegesDrawer', 'drawer-backdrop-privileges');
  wrapOpen('openManagePrivilegesModal', 'drawer-backdrop-privileges');
  wrapClose('closeManagePrivilegesDrawer', 'drawer-backdrop-privileges');
  wrapClose('closeManagePrivilegesModal', 'drawer-backdrop-privileges');
  wrapOpen('openManageAdvisorsDrawer', 'drawer-backdrop-advisors');
  wrapClose('closeManageAdvisorsDrawer', 'drawer-backdrop-advisors');
  wrapOpen('openApproveWithChangesModal', 'modal-approve-with-changes');
  wrapClose('closeApproveChangesModal', 'modal-approve-with-changes');
  wrapOpen('openGrantModal', 'modal-delegate-grant');
  wrapClose('closeGrantModal', 'modal-delegate-grant');
  // admin.accounts.js
  wrapOpen('openTeacherAccount', 'm-account-tch');
  wrapOpen('openStudentAccount', 'm-account-stu');
  // admin.trust.js
  wrapOpen('openRevokeDeviceModal', 'm-revoke-device');
  wrapOpen('openAdminDisputeDrawer', 'm-admin-dispute-drawer');
  wrapOpen('openDeviceShareCaseDrawer', 'm-admin-case-drawer');
  wrapOpen('openAdjustScoreModal', 'm-adjust-trust', function () {
    var el = document.getElementById('adjust-student-id');
    return el && el.value;
  });

  // Sub-tabs report themselves (a sub-tab change replaces the address, it is not a new history entry)
  wrapAfter('switchExecutiveTab', function () {
    var act = document.querySelector('.exec-tab-btn.act');
    if (window._currentPage === 'roles' && act) Router.go({ legacyTab: 'roles', legacySub: act.getAttribute('data-tab') });
  });
  wrapAfter('switchTrustSubTab', function (tabName) {
    if (window._currentPage === 'trust') Router.go({ legacyTab: 'trust', legacySub: tabName });
  });

  // ── router -> page ────────────────────────────────────────────────────────────────────────────────────
  /** Resolves with the cached record when this person can load it; rejects otherwise. */
  function cached(collections, list, ref) {
    return new Promise(function (resolve, reject) {
      window.ensureLoaded(collections, null).then(function () {
        // teachers: admin.page.js keeps them in _teacherData (/users is paged, so DB 'users' can be empty);
        // the rest: admin.page.js `const DB` (a global binding, not a window property)
        var rows = list === 'teachers' ? (window._teacherData || []) : (DB.get(list) || []);
        var hit = rows.find(function (r) {
          return String(r._id) === String(ref) || String(r.trackId) === String(ref);
        });
        if (hit) resolve(hit); else reject(new Error('not available'));
      }, reject);
    });
  }

  function opener(collections, list, open) {
    return {
      open: function (ref, popTab) {
        return cached(collections, list, ref).then(function (rec) { open(rec, popTab, ref); return true; });
      }
    };
  }

  function plain(open) {
    return { open: function (ref, popTab) { open(ref, popTab); return true; } };
  }

  var popups = {
    'm-add-dept': plain(function () { window.om('m-add-dept'); }),
    'm-add-class-quick': plain(function () {
      if (window._currentPage !== 'struct') window.nav('struct');
      window.openAddClassModal(window.structureContext && window.structureContext.deptId);
    }),
    'm-add-student': plain(function () { window.openModal_('m-add-student'); }),
    'm-add-teacher': plain(function () { window.om('m-add-teacher'); }),
    'm-create-window': plain(function () { window.openCreateWindowModal(); }),
    'modal-portal-admin': plain(function () { window.openPortalAdminModal(null); }),
    'm-account-tch': plain(function (ref) { window.openTeacherAccount(ref); }),
    'm-account-stu': plain(function (ref) { window.openStudentAccount(ref); }),
    'm-edit-dept': opener(['depts'], 'depts', function (d, pt) { window.openDeptModal(d._id, pt || 'overview'); }),
    'drawer-backdrop-privileges': opener(['depts'], 'depts', function (d) { window.openManagePrivilegesDrawer(d._id); }),
    'drawer-backdrop-advisors': opener(['depts'], 'depts', function (d) { window.openManageAdvisorsDrawer(d._id); }),
    'm-cls-detail': opener(['classes', 'subjects', 'assignments', 'users'], 'classes', function (c, pt) { window.openClassModal(c._id, pt || 'overview'); }),
    'm-assign-advisor': opener(['classes', 'users'], 'classes', function (c) { window.openClassModal(c._id, 'overview'); window.openAdvisorModal(); }),
    'm-assign-representatives': opener(['classes'], 'classes', function (c) { window.openRepresentativeModal(c._id); }),
    'm-asgn-subj': opener(['classes', 'subjects', 'assignments', 'users'], 'classes', function (c) { window.openClassAssignModal(c._id); }),
    'm-subj-unified': opener(['subjects', 'classes', 'assignments', 'users'], 'subjects', function (s, pt) { window.openSubjectModal(s._id, pt || 'overview'); }),
    'm-tch-detail': opener(['users'], 'teachers', function (u, pt) { window.openTeacherModal(u._id, pt || 'overview'); }),
    'm-add-asgn-t': opener(['users', 'classes', 'subjects'], 'teachers', function (u) { window.openTeacherModal(u._id, 'allocations'); window.oaat(); }),
    'modal-delegate-grant': opener(['users'], 'teachers', function (u) { window.openGrantModal(u._id); }),
    // Records loaded by their own popup (students, trust): the popup's loader reports errors itself.
    'm-stu-detail': plain(function (ref, pt) { window.openStuDetail(ref, pt || 'overview'); }),
    'm-stu-edit': plain(function (ref) { window.openStuEdit(ref); }),
    // The trust view is a tab of the student record now: its own old address goes over to the record's
    'm-trust-drawer': plain(function (ref) { setTimeout(function () { Router.popupClosed('m-trust-drawer'); window.openTrustStudentDrawer(ref); }, 0); }),
    'm-admin-dispute-drawer': plain(function (ref) { window.openAdminDisputeDrawer(ref); }),
    'm-admin-case-drawer': plain(function (ref) { window.openDeviceShareCaseDrawer(ref); })
  };

  // close(): Back over a popup's address closes it with the page's own closer
  var closers = {
    'drawer-backdrop-privileges': 'closeManagePrivilegesDrawer',
    'drawer-backdrop-advisors': 'closeManageAdvisorsDrawer',
    'modal-approve-with-changes': 'closeApproveChangesModal',
    'modal-delegate-grant': 'closeGrantModal',
    'modal-portal-admin': 'closePortalAdminModal',
    'm-account-tch': 'closeAccount',
    'm-account-stu': 'closeAccount'
  };
  Object.keys(popups).forEach(function (id) {
    popups[id].close = function () {
      var fn = closers[id] && window[closers[id]];
      if (typeof fn === 'function') fn();
      else if (typeof window.closeModalBg === 'function') window.closeModalBg(id);
    };
  });

  // Sub-tabs: the page's own switchers, called after the tab is shown
  var subSwitch = {
    roles: function (sub) { window.switchExecutiveTab(sub); },
    trust: function (sub) { window.switchTrustSubTab(sub); },
    reports: function (sub) { window.AdminAttendance.show(sub); }
  };

  function allowed(tab) {
    var G = window.Guard;
    if (!G || !G.access || tab === 'profile' || tab === 'notifications' || tab === 'dash') return true;
    return G.canTab('admin', tab);
  }

  function showTab(tab, sub, parsed) {
    if (!allowed(tab)) {
      notice('You do not have access to that part of the admin page.');
      window.nav('dash');
      return;
    }
    // Classes & Subjects for one department: /admin/class/<dept code> (no popup)
    if (tab === 'struct' && parsed && parsed.record && !parsed.pop) {
      // Switch the visible tab immediately so Dashboard is never left on screen while resolving the code
      document.querySelectorAll('.pg').forEach(function (el) { el.classList.remove('act'); });
      var structPg = document.getElementById('pg-struct');
      if (structPg) structPg.classList.add('act');
      document.querySelectorAll('.sb-item').forEach(function (item) { item.classList.remove('act'); });
      var structSb = document.querySelector('.sb-item[data-page="struct"]');
      if (structSb) structSb.classList.add('act');

      resolveCode(parsed.record).then(function (link) {
        if (link && link.kind === 'department') {
          window.structureContext = window.structureContext || {};
          window.structureContext.deptId = link.ref;
          if (link.code) {
            codeCache['department:' + link.ref] = link.code;
            if (link.code !== parsed.record && window.history && window.history.replaceState) {
              var nextUrl = window.MusterRoute.build(Object.assign({}, parsed, { record: link.code }));
              if (nextUrl) window.history.replaceState(window.history.state, '', nextUrl);
            }
          }
          window.nav('struct');
        } else if (link && link.kind === 'class') {
          if (link.code) {
            codeCache['class:' + link.ref] = link.code;
            if (link.code !== parsed.record && window.history && window.history.replaceState) {
              var nextClsUrl = window.MusterRoute.build(Object.assign({}, parsed, { record: link.code }));
              if (nextClsUrl) window.history.replaceState(window.history.state, '', nextClsUrl);
            }
          }
          var openCls = function () {
            var list = (window.DB && typeof window.DB.get === 'function' ? window.DB.get('classes') : []) || [];
            var cls = list.find(function (c) { return c && String(c._id) === String(link.ref); });
            if (cls && cls.deptId) {
              window.structureContext = window.structureContext || {};
              window.structureContext.deptId = String(cls.deptId);
            }
            window.nav('struct');
            if (cls && typeof window.openClassModal === 'function') {
              window.openClassModal(link.ref, 'overview');
            } else {
              notice('That class is not available.');
            }
          };
          if (typeof window.ensureLoaded === 'function') {
            window.ensureLoaded(['classes', 'depts', 'subjects', 'assignments', 'users'], openCls);
          } else {
            openCls();
          }
        } else {
          notice('That department or class is not available.');
          window.nav('struct');
        }
      }, function () {
        notice('That department or class is not available.');
        window.nav('struct');
      }).catch(function () {
        notice('That department or class is not available.');
        window.nav('struct');
      });
      return;
    }
    window.nav(tab);
    if (sub && subSwitch[tab]) subSwitch[tab](sub);
  }

  window.AdminRoutes = {
    start: function () {
      return Router.start({ portal: 'admin', showTab: showTab, popups: popups });
    },
    /** The Classes tab's department (null for the department picker). */
    structDept: function (deptId) {
      if (!deptId) { Router.go({ legacyTab: 'struct' }); return; }
      makeCode('department', deptId).then(function (code) {
        if (code && window._currentPage === 'struct') Router.go({ legacyTab: 'struct', record: code });
      }).catch(function () { /* the address just stays without the department */ });
    }
  };
})();
