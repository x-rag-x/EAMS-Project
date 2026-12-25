'use strict';

/**
 * public/board-files/sw.js, for the addresses under /board-files/ only.
 * Opens a class file from the copy that the board stored before (public/js/pages/board.files.js), so a PDF opens without
 * the network. It never asks the server: what is not stored is not found here.
 */
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('fetch', event => {
  event.respondWith(caches.match(event.request).then(copy => copy || new Response('This file is not stored here', { status: 404 })));
});
