/**
 * public/js/pages/controller.routes.js
 * HOD / principal page addresses (URL plan Task 7c, dev/plan/ongoing/url-routing/PLAN.md). Loaded after
 * controller.page.js. Pattern: public/js/pages/admin.routes.js.
 *
 *   /hod                                 role default: principal -> Dashboard/Overview, HOD -> Dashboard/Board
 *   /hod/attendance/daily                Attendance, Daily tab (old: controller.html#attendance/daily, still works)
 *   /hod/students/directory/<code>?pop=f5brpz   a student's record
 *
 * Linked popups open for a typed or shared address when their opener needs only the record. Session action
 * popups (cancel, move room, substitute, note) and leave actions need more than the record, so their links
 * open the tab only; their own buttons still put the popup in the address while it is open.
 */
(function () {
  'use strict';

  var Router = window.MusterRouter;
  if (!Router || !window.MusterRoute) return;

  // page -> router
  Router.wrapOpen('openStudentRecordModal', 'student-record-modal');
  Router.wrapClose('closeStudentRecordModal', 'student-record-modal');
  Router.wrapOpen('openClassDrawer', 'class-live-drawer');
  Router.wrapClose('closeClassDrawer', 'class-live-drawer');
  Router.wrapOpen('openODDetailModal', 'm-part-detail');
  Router.wrapOpen('openFacultyLeaveReviewModal', 'm-fl-review');
  Router.wrapOpen('openSubstituteModal', 'substitute-picker-modal');
  Router.wrapClose('closeSubstituteModal', 'substitute-picker-modal');
  Router.wrapOpen('openCancelSessionModal', 'cancel-session-modal');
  Router.wrapClose('closeCancelSessionModal', 'cancel-session-modal');
  Router.wrapOpen('openMoveRoomModal', 'move-room-modal');
  Router.wrapClose('closeMoveRoomModal', 'move-room-modal');
  Router.wrapOpen('openSessionNoteModal', 'session-note-modal');
  Router.wrapClose('closeSessionNoteModal', 'session-note-modal');
  Router.wrapOpen('openSingleLeaveAction', 'leave-action-modal', function (args) { return args[1]; });
  Router.wrapClose('closeLeaveActionModal', 'leave-action-modal');
  Router.wrapOpen('openDirectAssignSubModal', 'm-fl-assign-sub');
  Router.wrapOpen('openMeetDefaultersModal', 'meet-modal', function () { return null; });
  Router.wrapClose('closeMeetDefaultersModal', 'meet-modal');
  Router.wrapOpen('openFacultyLeavePolicyModal', 'm-fl-policy-edit', function () { return null; });
  Router.wrapOpen('openGlobalSearch', 'm-global-search', function () { return null; });
  Router.wrapClose('closeGlobalSearch', 'm-global-search');

  var closers = {
    'student-record-modal': 'closeStudentRecordModal',
    'class-live-drawer': 'closeClassDrawer',
    'substitute-picker-modal': 'closeSubstituteModal',
    'cancel-session-modal': 'closeCancelSessionModal',
    'move-room-modal': 'closeMoveRoomModal',
    'session-note-modal': 'closeSessionNoteModal',
    'leave-action-modal': 'closeLeaveActionModal',
    'meet-modal': 'closeMeetDefaultersModal',
    'm-global-search': 'closeGlobalSearch'
  };

  // router -> page (only openers that need nothing but the record)
  var openers = {
    'student-record-modal': function (ref) { window.openStudentRecordModal(ref); },
    'class-live-drawer': function (ref) { window.openClassDrawer(ref); },
    'm-part-detail': function (ref) { window.openODDetailModal(ref); },
    'm-fl-review': function (ref) { window.openFacultyLeaveReviewModal(ref); },
    'session-note-modal': function (ref) { window.openSessionNoteModal(ref); },
    'meet-modal': function () { window.openMeetDefaultersModal(); },
    'm-fl-policy-edit': function () { window.openFacultyLeavePolicyModal(); },
    'm-global-search': function () { window.openGlobalSearch(); },
    'm-declare-holiday': function () { window.openModal('m-declare-holiday'); },
    'm-extend-lock': function () { window.openModal('m-extend-lock'); }
  };
  var popups = {};
  Object.keys(openers).forEach(function (id) {
    popups[id] = {
      open: function (ref, popTab) { openers[id](ref, popTab); return true; },
      close: function () {
        var fn = closers[id] && window[closers[id]];
        if (typeof fn === 'function') fn();
        else if (typeof window.closeModal === 'function') window.closeModal(id);
      }
    };
  });

  function isPrincipal() {
    if (typeof window !== 'undefined' && window.CtrlAccess) {
      return window.CtrlAccess.isPrincipal;
    }
    return typeof controllerContext !== 'undefined' && controllerContext && controllerContext.role === 'principal';
  }

  function showTab(page, sub) {
    var bare = window.location.pathname.split('/').filter(Boolean).length < 2;
    if (bare || (page === 'dashboard' && !sub)) sub = sub || (isPrincipal() ? 'overview' : 'board');
    window.nav(page, sub || undefined);
  }

  window.ControllerRoutes = {
    start: function () { return Router.start({ portal: 'hod', showTab: showTab, popups: popups }); }
  };
})();
