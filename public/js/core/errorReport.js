/**
 * Tells the server when a page fails (POST /api/security/page-error), so somebody can repair it.
 * Sends the message, the file and line, and the page. Never who it was or what they typed.
 */
(function (global) {
  'use strict';

  var MAX = 5; // for each time the page is opened
  var sent = {};
  var count = 0;
  // Not faults of the page: the network, a cancelled request, a refusal the page already explained, a browser add-on
  var IGNORE = /^script error\.?$|ResizeObserver loop|failed to fetch|networkerror|load failed|aborted|extension:\/\//i;

  function place(file, line) {
    if (!file || String(file).indexOf(global.location.origin + '/') !== 0) return '';
    return String(file).slice(global.location.origin.length + 1).split(/[?#]/)[0] + ':' + (Number(line) || 0);
  }
  function fromStack(err) {
    var m = String((err && err.stack) || '').match(/(https?:\/\/[^\s)]+?):(\d+):\d+/);
    return m ? place(m[1], m[2]) : '';
  }
  function report(message, where) {
    var token = null;
    try { token = global.sessionStorage.getItem('eams_token'); } catch (e) { /* storage is closed */ }
    var key = message + where;
    if (!token || !message || !where || IGNORE.test(message) || sent[key] || count >= MAX) return;
    sent[key] = true;
    count++;
    global.fetch('/api/security/page-error', {
      method: 'POST', keepalive: true,
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json', 'X-Background-Request': 'true' },
      body: JSON.stringify({ message: String(message).slice(0, 300), where: where.slice(0, 160), page: global.location.pathname.slice(0, 200) })
    }).catch(function () { /* nothing more to do */ });
  }

  global.addEventListener('error', function (e) {
    if (!e.message) return; // a picture or script that did not load
    report(e.message, place(e.filename, e.lineno));
  });
  global.addEventListener('unhandledrejection', function (e) {
    var err = e.reason;
    if (!err || !err.stack || err.status || err.isHttpError || err._toastShown || err.name === 'AbortError') return;
    report((err.name || 'Error') + ': ' + err.message, fromStack(err));
  });
})(window);
