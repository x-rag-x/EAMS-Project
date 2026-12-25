/**
 * public/js/pages/export.boot.js
 * Loaded in <head>: /export/authorize is a page of its own, so the Export Center sidebar and top bar are
 * hidden before first paint (css/export.css). Nothing else.
 */
(function () {
  'use strict';
  if (/^\/export\/authorize\/?$/i.test(window.location.pathname)) {
    document.documentElement.classList.add('export-authorize-only');
  }
})();
