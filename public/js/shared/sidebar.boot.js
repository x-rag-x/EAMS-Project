/**
 * public/js/shared/sidebar.boot.js
 * Loaded in <head> so a saved collapsed sidebar is applied before first paint. Nothing else.
 */
(function () {
  'use strict';
  try {
    if (localStorage.getItem('muster_sb_collapsed') === '1' && window.matchMedia('(min-width: 769px)').matches) {
      document.documentElement.classList.add('msb-collapsed');
    }
  } catch (e) { /* storage blocked: start expanded */ }
})();
