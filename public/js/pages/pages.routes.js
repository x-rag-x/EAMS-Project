/**
 * public/js/pages/pages.routes.js
 * Addresses for the pages wired by config (URL plan Tasks 7e-7g, dev/plan/ongoing/url-routing/PLAN.md):
 * control, settings, manage, export, logs, rooms, hostel, home (selector), roles (responsibilities).
 * Loaded BEFORE the page script; the page's own start-up calls window.PageRoutes.start() (function
 * declarations in the page script already exist then). Format of each entry: MusterRouter.simple() in
 * public/js/shared/router.shared.js. Pages with their own wiring: admin, teacher, controller, student,
 * timetable, bulk (<page>.routes.js).
 *
 * open:   popups a typed or shared address opens (by element id -> the page's opener). An opener that finds
 *         no record does nothing, and the router then says "not available". { fn, retry: true } retries while
 *         the page is still loading the list the opener reads.
 * record: openers that report their record (first argument) so the address carries its code.
 * Not linked (open the tab only): popups whose opener needs more than the record or opens on an action.
 */
(function () {
  'use strict';

  var Router = window.MusterRouter;
  var R = window.MusterRoute;
  if (!Router || !R) return;

  function clickTab(selector) {
    return function (tab) {
      var btn = document.querySelector(selector.replace('%s', tab));
      if (btn) btn.click();
    };
  }

  var CONFIG = {
    control: {
      nav: 'nav',
      open: {
        'ug-edit-modal': { fn: 'openUGEdit', retry: true },
        'ug-att-modal': { fn: 'openUGAttEdit', retry: true },
        'm-attendance-date': 'openAttendanceDateModal',
        'roster-drawer': { fn: 'openStudentDrawer', retry: true }
      },
      record: { openUGEdit: 'ug-edit-modal', openUGAttEdit: 'ug-att-modal', openStudentDrawer: 'roster-drawer' },
      close: { 'roster-drawer': 'closeStudentDrawer' }
    },
    settings: { nav: 'nav' },
    manage: {
      nav: 'nav',
      subs: { exam: 'examSubTab' },
      open: {
        'day-modal-bg': { fn: 'openDayModal', retry: true },
        'exam-modal-bg': { fn: 'openExamModal', retry: true },
        'view-att-bg': 'viewHallAtt',
        'admin-modal-bg': 'openAdminModal',
        'year-modal-bg': 'openYearModal',
        'reg-modal-bg': 'openRegulationModal',
        'modal-sm-new-set': 'openNewSetModal'
      },
      record: { openDayModal: 'day-modal-bg', openExamModal: 'exam-modal-bg', viewHallAtt: 'view-att-bg' }
    },
    export: {
      nav: 'nav',
      open: { 'modal-report-config': 'openReportConfig' }
    },
    logs: {
      nav: 'switchSection',
      report: true,
      open: { 'm-log-detail': { fn: 'openLogDetail', retry: true } },
      record: { openLogDetail: 'm-log-detail' },
      close: { 'm-log-detail': 'closeDetailModal' }
    },
    rooms: {
      nav: 'switchMainTab',
      open: {
        'modal-block': 'openAddBlockModal',
        'modal-link-board': { fn: 'openLinkBoardModal', retry: true },
        'modal-register-board': 'openRegisterBoardModal'
      },
      record: { openLinkBoardModal: 'modal-link-board' }
    },
    hostel: {
      nav: clickTab('.hostel-tab-btn[data-tab="%s"]'),
      open: { 'qr-modal': 'openQRModal' },
      close: { 'qr-modal': 'closeQRModal', 'parent-call-modal': 'closeCallModal' },
      record: { openCallModal: 'parent-call-modal' },
      setup: function (api) {
        document.querySelectorAll('.hostel-tab-btn').forEach(function (btn) {
          btn.addEventListener('click', function () { api.go({ legacyTab: btn.getAttribute('data-tab') }); });
        });
      }
    },
    home: { nav: function () {}, close: { 'modal-request-access': 'closeRequestAccessModal' } },
    roles: { nav: function () {}, open: { 'modal-resp': 'openAddRespModal' } }
  };

  var portal = R.portalOf(window.location.pathname);
  var cfg = portal && CONFIG[portal];
  if (!cfg) return;
  cfg.portal = portal;
  window.PageRoutes = Router.simple(cfg);
})();
