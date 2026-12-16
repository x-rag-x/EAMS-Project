'use strict';

/**
 * Self-unregistering cleanup Service Worker (H10).
 * Clears any legacy tt-shell-* caches from previously registered browsers
 * and unregisters itself immediately so navigations are never intercepted.
 */
self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys()
      .then(function (keys) {
        return Promise.all(keys.map(function (k) { return caches.delete(k); }));
      })
      .then(function () {
        return self.registration.unregister();
      })
      .then(function () {
        return self.clients.matchAll({ type: 'window' });
      })
      .then(function (clients) {
        clients.forEach(function (client) {
          if (client && typeof client.navigate === 'function') {
            try { client.navigate(client.url); } catch (_) {}
          }
        });
      })
  );
});
