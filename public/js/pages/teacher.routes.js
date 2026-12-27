/**
 * public/js/pages/teacher.routes.js
 * Teacher page addresses (URL plan Task 7b, dev/plan/ongoing/url-routing/PLAN.md). Loaded after teacher.page.js
 * and the scripts it uses (roster, registry, device verification). Pattern: public/js/pages/admin.routes.js.
 *
 *   /teacher/schedule/week        Schedule, Week sub-tab (also timetable, day, library)
 *   /teacher/materials            old Class Materials tab, opens Schedule (`moved` in route.shared.js)
 *   /teacher/classes/defaulters   My Classes, Defaulters sub-tab
 *   /teacher/approvals/od         Approvals, OD queue (the page keeps the queue in ?queue=)
 *   /teacher/attendance?classId=..&date=..&period=..   Take Attendance for a session (query kept as before)
 *   /teacher/approvals/<code>?pop=975phq              a leave request in review
 *
 * Not linked on purpose: dv-modal (opening it issues a device registration ticket), msched (needs the slot
 * it adds or edits), m-free-slot-finder (needs a timetable slot).
 */
(function () {
  'use strict';

  var Router = window.MusterRouter;
  if (!Router || !window.MusterRoute) return;

  // page -> router: record popups report their record
  Router.wrapOpen('openLeaveReviewModal', 'm-leave-review');
  Router.wrapOpen('openODStageReviewModal', 'm-od-stage-review');
  Router.wrapOpen('openODOutcomeVerifyModal', 'm-od-outcome-verify');
  Router.wrapOpen('openStudentDrawer', 'roster-drawer');
  Router.wrapClose('closeStudentDrawer', 'roster-drawer');
  Router.wrapOpen('openChangePwModal', 'changePwModal', function () { return null; });
  Router.wrapClose('closeChangePwModal', 'changePwModal');
  if (window.DeviceVerificationAdvisor && typeof window.DeviceVerificationAdvisor.openAdvisorDisputeModal === 'function') {
    var dva = window.DeviceVerificationAdvisor;
    var origDispute = dva.openAdvisorDisputeModal;
    dva.openAdvisorDisputeModal = function (id) {
      var out = origDispute.apply(this, arguments);
      if (id) Router.popupOpened('dv-dispute-modal', String(id));
      return out;
    };
  }

  // sub-tabs report themselves (a sub-tab change replaces the address)
  function legacyTabNow() { var n = Router.now(); return n && n.legacyTab; }
  Router.wrapAfter('switchSchedTab', function (sub) {
    if (legacyTabNow() === 'sched') Router.go({ legacyTab: 'sched', legacySub: sub });
  });
  Router.wrapAfter('switchMyClassesTab', function (sub) {
    if (legacyTabNow() === 'my-classes') Router.go({ legacyTab: 'my-classes', legacySub: sub || 'stu' });
  });
  Router.wrapAfter('switchRegisterTab', function (sub) {
    if (legacyTabNow() === 'registry') Router.go({ legacyTab: 'registry', legacySub: sub || 'forensic' });
  });
  Router.wrapAfter('switchTeacherLeaveSubTab', function (sub) {
    if (legacyTabNow() === 'my-leaves') Router.go({ legacyTab: 'my-leaves', legacySub: sub || 'apps' });
  });

  function closeById(id) {
    return function () {
      if (id === 'changePwModal' && typeof window.closeChangePwModal === 'function') return window.closeChangePwModal();
      if (id === 'roster-drawer' && typeof window.closeStudentDrawer === 'function') return window.closeStudentDrawer();
      if (id === 'dv-dispute-modal' && window.DeviceVerificationAdvisor && window.DeviceVerificationAdvisor.closeDisputeModal) {
        return window.DeviceVerificationAdvisor.closeDisputeModal();
      }
      if (typeof window.closeModal === 'function') window.closeModal(id);
    };
  }

  // router -> page: open a popup for a typed or shared address. Record popups load their own record and
  // show the page's own error when it cannot be loaded.
  var openers = {
    'm-teacher-apply-leave': function () { window.openTeacherApplyLeaveModal(); },
    'm-advisor-file-leave': function () { window.openAdvisorFileLeaveModal(); },
    'm-faculty-group-od': function () { window.openFacultyGroupODModal(); },
    'changePwModal': function () { window.openChangePwModal(); },
    'm-leave-review': function (ref) { window.openLeaveReviewModal(ref); },
    'm-od-stage-review': function (ref) { window.openODStageReviewModal(ref); },
    'm-od-outcome-verify': function (ref) { window.openODOutcomeVerifyModal(ref); },
    'roster-drawer': function (ref) { window.openStudentDrawer(ref); },
    'dv-dispute-modal': function (ref) { window.DeviceVerificationAdvisor.openAdvisorDisputeModal(ref); }
  };
  var popups = {};
  Object.keys(openers).forEach(function (id) {
    popups[id] = {
      open: function (ref, popTab) { openers[id](ref, popTab); return true; },
      close: closeById(id)
    };
  });
  // Opens after its first answer from the server, so the router has to wait for it
  popups.mgriev = {
    open: function () { return window.openGrievanceForm(5000).then(function () { return true; }); },
    close: closeById('mgriev')
  };

  function showTab(tab, sub) {
    if (tab === 'rep') tab = 'rep-att';
    if (tab === 'approvals') { window.nav('approvals', sub || undefined); return; }
    window.nav(tab);
    if (!sub) return;
    if (tab === 'sched' && typeof window.switchSchedTab === 'function') window.switchSchedTab(sub);
    else if (tab === 'my-classes' && typeof window.switchMyClassesTab === 'function') window.switchMyClassesTab(sub);
    else if (tab === 'registry' && typeof window.switchRegisterTab === 'function') window.switchRegisterTab(sub);
    else if (tab === 'my-leaves' && typeof window.switchTeacherLeaveSubTab === 'function') window.switchTeacherLeaveSubTab(sub);
  }

  window.TeacherRoutes = {
    start: function () { return Router.start({ portal: 'teacher', showTab: showTab, popups: popups }); }
  };

  // teacher.page.js boots before this file loads: take over the address now
  if (window._teacherRoutesLate) {
    window._teacherRoutesLate = false;
    window.TeacherRoutes.start();
  }
})();
