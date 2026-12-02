/**
 * public/js/pages/timetable.gate.js
 * Sends a signed-out visitor or a student to the sign-in page before the timetable renders.
 * (Was an inline script in timetable.html, where the Content-Security-Policy blocked it.)
 */
(function() {
  try {
    var token = sessionStorage.getItem('token') || sessionStorage.getItem('eams_token');
    var user = null;
    try { user = JSON.parse(sessionStorage.getItem('user') || sessionStorage.getItem('eams_user')); } catch (e) {}
    var isNotStudent = user && user.role !== 'student' && user.kind !== 'student';
    if (!token || !isNotStudent) {
      // URL plan Task 3: the whole address is returned to, in its new form (/timetable/grid/<workspace>/<class>)
      var here = window.MusterRoute
        ? window.MusterRoute.toAddress(window.location.pathname + window.location.search)
        : '/timetable';
      var ret = encodeURIComponent(here);
      window.location.replace('/index.html?returnUrl=' + ret + '&verify=true');
    }
  } catch (e) {}
})();
