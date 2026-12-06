/**
 * public/js/pages/student.routes.js
 * Student page addresses (URL plan Task 7d, dev/plan/ongoing/url-routing/PLAN.md). Loaded after
 * student.page.js and the sx.* scripts. Runs under the strict student policy: no inline handlers.
 *
 *   /student/dashboard  /student/attendance  /student/requests/leave  /student/requests/od  /student/timetable  /student/reports  /student/profile
 *   Old #dashboard, #requests/od links are rewritten. In-page #links (href="#attendance") still work: the
 *   page's hash handler shows the view and writes the new address.
 *
 * Popups linked for a typed address: password change, login activity, device replacement request, self
 * absence. The OD outcome and dispute popups put themselves in the address while open, but their openers
 * need more than the record (event title, delta), so their links open the view only.
 */
(function () {
  'use strict';

  var Router = window.MusterRouter;
  if (!Router || !window.MusterRoute) return;

  Router.wrapOpen('openODOutcomeModal', 'modal-od-outcome');

  var openers = {
    'm-chpw': function () { window.openChangePw(); },
    'm-activity': function () { window.openLoginActivity(); },
    'modal-replacement-request': function () { window.openReplacementModal(); },
    'm-self-absent': function () { window.openSelfAbsentModal(); }
  };
  var popups = {};
  Object.keys(openers).forEach(function (id) {
    popups[id] = {
      open: function () { openers[id](); return true; },
      close: function () { if (typeof window.closeModal === 'function') window.closeModal(id); }
    };
  });

  function showTab(tab, sub) {
    var view = tab;
    if (tab === 'requests') view = sub === 'od' ? 'od' : 'leave';
    window.showView(view, true);
  }

  window.StudentRoutes = {
    start: function () {
      // an old in-app link #requests/od/<request id> focuses that request; the id never enters the new address
      var h = (window.location.hash || '').replace(/^#\/?/, '').split('/');
      if (h[0] === 'requests' && h[2] && window.StudentSx) window.StudentSx.setFocusId(decodeURIComponent(h[2]));
      return Router.start({ portal: 'student', showTab: showTab, popups: popups });
    }
  };
})();
